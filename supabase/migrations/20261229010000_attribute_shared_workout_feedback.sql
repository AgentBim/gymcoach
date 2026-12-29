-- A share token's occurrence is captured at issuance. Existing assignments
-- have no provenance for a date and deliberately have no binding.
begin;

-- Keep index DDL from racing the preflight and the writer replacement.
lock table public.workout_feedback in share update exclusive mode;
set local search_path = pg_catalog;

do $preflight$
begin
  if not exists (
    select 1
    from pg_catalog.pg_index idx
    where idx.indexrelid = to_regclass('public.workout_feedback_assignment_once_key')
      and idx.indrelid = 'public.workout_feedback'::regclass
      and idx.indisunique and idx.indisvalid and idx.indisready and idx.indislive and idx.indimmediate
      and pg_get_indexdef(idx.indexrelid) =
        'CREATE UNIQUE INDEX workout_feedback_assignment_once_key ON public.workout_feedback USING btree (assignment_id) WHERE (assignment_id IS NOT NULL)'
  ) then
    raise exception 'Expected an enforcing public.workout_feedback_assignment_once_key index';
  end if;
end;
$preflight$;

create schema workout_share_private;
revoke all on schema workout_share_private from public, anon, authenticated, service_role;

create table workout_share_private.occurrences (
  assignment_id uuid primary key references public.workout_assignments(id) on delete cascade,
  assignment_token text not null unique,
  athlete_id uuid not null,
  workout_id uuid not null,
  coach_id uuid not null,
  occurrence_date date not null
);
alter table workout_share_private.occurrences enable row level security;
revoke all on workout_share_private.occurrences from public, anon, authenticated, service_role;

-- Issue a fresh link for a date selected on the coach's calendar. An active
-- retry for the same occurrence returns the original token.
create function public.issue_scheduled_workout_share(
  p_athlete_id uuid,
  p_workout_id uuid,
  p_occurrence_date date
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_coach_id uuid := auth.uid();
  v_assignment public.workout_assignments%rowtype;
  v_token text;
begin
  if v_coach_id is null or p_occurrence_date is null or not isfinite(p_occurrence_date) then
    raise exception 'A coach and occurrence date are required';
  end if;

  -- Match the roster writer's workout-first lock order.
  perform 1 from public.workouts w
  where w.id = p_workout_id and w.coach_id = v_coach_id and w.archived_at is null
  for no key update;
  if not found then raise exception 'Workout is unavailable'; end if;

  perform 1 from public.athletes a
  where a.id = p_athlete_id and a.coach_id = v_coach_id
  for share;
  if not found then raise exception 'Athlete is unavailable'; end if;

  select wa.* into v_assignment
  from public.workout_assignments wa
  where wa.workout_id = p_workout_id and wa.athlete_id = p_athlete_id
  for update;
  if found then
    select o.assignment_token into v_token
    from workout_share_private.occurrences o
    where o.assignment_id = v_assignment.id
      and o.assignment_token = v_assignment.assignment_token
      and o.athlete_id = p_athlete_id and o.workout_id = p_workout_id
      and o.coach_id = v_coach_id and o.occurrence_date = p_occurrence_date
      and v_assignment.coach_id = v_coach_id and v_assignment.revoked_at is null
      and v_assignment.expires_at > clock_timestamp();
    if found then return v_token; end if;
    raise exception 'This workout already has an assignment for this athlete';
  end if;

  -- Verify the effective cell in one snapshot. An override, including a
  -- rest day, takes precedence. Weeks cycle from the start week's Monday.
  -- Keep this independent of the schedule-move migration's helper.
  if not exists (
    with effective_cell as (
      select o.day_type, o.workout_id, o.coach_id
      from public.athlete_day_overrides o
      where o.athlete_id = p_athlete_id and o.date = p_occurrence_date
      union all
      select d.day_type, d.workout_id, p.coach_id
      from public.athletes a
      join public.programs p on p.id = a.active_program_id
      join public.program_days d on d.program_id = p.id
        and d.week_number = 1 + (((p_occurrence_date - a.program_started_on
          + extract(isodow from a.program_started_on)::integer - 1) / 7)
          % nullif(p.duration_weeks, 0))
        and d.day_of_week = extract(isodow from p_occurrence_date)::integer - 1
      where a.id = p_athlete_id and p_occurrence_date >= a.program_started_on
        and not exists (
          select 1 from public.athlete_day_overrides o
          where o.athlete_id = p_athlete_id and o.date = p_occurrence_date
        )
    )
    select 1 from effective_cell
    where coach_id = v_coach_id and workout_id = p_workout_id
      and day_type in ('training', 'recovery')
  ) then raise exception 'The scheduled occurrence is unavailable'; end if;

  insert into public.workout_assignments (workout_id, athlete_id, coach_id, assignment_token)
  values (p_workout_id, p_athlete_id, v_coach_id,
    replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (workout_id, athlete_id) do nothing
  returning * into v_assignment;
  if not found then raise exception 'This workout already has an assignment for this athlete'; end if;

  insert into workout_share_private.occurrences (
    assignment_id, assignment_token, athlete_id, workout_id, coach_id, occurrence_date
  ) values (
    v_assignment.id, v_assignment.assignment_token, p_athlete_id,
    p_workout_id, v_coach_id, p_occurrence_date
  );
  return v_assignment.assignment_token;
end;
$function$;

revoke all on function public.issue_scheduled_workout_share(uuid, uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.issue_scheduled_workout_share(uuid, uuid, date) to authenticated;

create or replace function public.submit_workout_feedback(
  p_share_token text,
  p_emoji_rating text default null,
  p_rpe integer default null,
  p_notes text default null,
  p_exercises_completed integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_assignment public.workout_assignments%rowtype;
  v_occurrence workout_share_private.occurrences%rowtype;
  v_athlete_name text;
  v_completed_date date := null;
  v_total integer;
  v_feedback_id uuid;
begin
  if p_share_token is null or length(p_share_token) <> 64
     or p_share_token !~ '^[0-9a-f]+$' then
    raise exception 'Invalid assignment token';
  end if;

  select wa.* into v_assignment from public.workout_assignments wa
  where wa.assignment_token = p_share_token;
  if not found then raise exception 'Assignment not found or expired'; end if;

  -- Keep the workout and athlete valid through the insert. Recheck the full
  -- assignment after acquiring its lock, since renewals can rotate tokens.
  perform 1 from public.workouts w
  where w.id = v_assignment.workout_id and w.coach_id = v_assignment.coach_id
    and w.archived_at is null
  for share;
  if not found then raise exception 'Assignment not found or expired'; end if;

  select a.full_name into v_athlete_name from public.athletes a
  where a.id = v_assignment.athlete_id and a.coach_id = v_assignment.coach_id
  for share;
  if not found then raise exception 'Assignment not found or expired'; end if;

  perform 1 from public.workout_assignments wa
  where wa.id = v_assignment.id and wa.assignment_token = p_share_token
    and wa.workout_id = v_assignment.workout_id and wa.athlete_id = v_assignment.athlete_id
    and wa.coach_id = v_assignment.coach_id and wa.revoked_at is null
  for update;
  if not found then raise exception 'Assignment not found or expired'; end if;
  -- Check expiration after any lock wait.
  if not exists (
    select 1 from public.workout_assignments wa
    where wa.id = v_assignment.id and wa.expires_at > clock_timestamp()
  ) then raise exception 'Assignment not found or expired'; end if;

  select o.* into v_occurrence from workout_share_private.occurrences o
  where o.assignment_token = p_share_token;
  if found then
    if v_occurrence.assignment_id <> v_assignment.id or v_occurrence.athlete_id <> v_assignment.athlete_id
      or v_occurrence.workout_id <> v_assignment.workout_id or v_occurrence.coach_id <> v_assignment.coach_id
    then raise exception 'Assignment not found or expired'; end if;
    v_completed_date := v_occurrence.occurrence_date;
  end if;

  select count(*)::integer into v_total from public.workout_exercises where workout_id = v_assignment.workout_id;
  if p_emoji_rating is not null and p_emoji_rating not in ('easy', 'good', 'hard', 'veryhard') then raise exception 'Invalid rating'; end if;
  if p_rpe is not null and (p_rpe < 1 or p_rpe > 10) then raise exception 'RPE must be between 1 and 10'; end if;
  if length(coalesce(p_notes, '')) > 1000 then raise exception 'Feedback is too long'; end if;
  if p_exercises_completed < 0 or p_exercises_completed > v_total then raise exception 'Invalid completed exercise count'; end if;

  insert into public.workout_feedback (
    workout_id, assignment_id, athlete_id, share_token, emoji_rating, rpe, notes,
    exercises_completed, exercises_total, athlete_name, completed_date
  ) values (
    v_assignment.workout_id, v_assignment.id, v_assignment.athlete_id, p_share_token,
    p_emoji_rating, p_rpe, nullif(btrim(p_notes), ''),
    p_exercises_completed, v_total, v_athlete_name, v_completed_date
  ) on conflict (assignment_id) where assignment_id is not null do nothing
  returning id into v_feedback_id;
  if v_feedback_id is null then
    raise exception 'Feedback has already been submitted for this assignment';
  end if;
  return v_feedback_id;
end;
$function$;

commit;
