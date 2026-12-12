-- Preserve the legacy feedback API while recording exactly which sets were
-- completed. The new RPC is SECURITY INVOKER: existing athlete/coach RLS
-- remains responsible for visibility and insertion permissions.
alter table public.workout_feedback add column completion_snapshot jsonb;
alter table public.workout_feedback add column submission_id uuid;

create unique index workout_feedback_athlete_submission_idx
  on public.workout_feedback (athlete_id, submission_id)
  where submission_id is not null;

alter table public.workout_feedback add constraint feedback_completion_snapshot_shape
  check (completion_snapshot is null or coalesce((
    jsonb_typeof(completion_snapshot) = 'object'
    and completion_snapshot->'version' = '1'::jsonb
    and jsonb_typeof(completion_snapshot->'items') = 'array'
  ), false));

create function public.submit_athlete_workout_feedback_v2(
  p_workout_id uuid,
  p_submission_id uuid,
  p_completion jsonb,
  p_emoji_rating text default null,
  p_rpe integer default null,
  p_notes text default null,
  p_completed_date date default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_athlete_id uuid;
  v_athlete_name text;
  v_date date := coalesce(p_completed_date, current_date);
  v_existing public.workout_feedback%rowtype;
  v_feedback_id uuid;
  v_workout_name text;
  v_prescription jsonb;
  v_items jsonb := '[]'::jsonb;
  v_row jsonb;
  v_input jsonb;
  v_completed integer;
  v_main_completed integer := 0;
  v_main_total integer := 0;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select id, full_name into v_athlete_id, v_athlete_name
    from public.athletes where user_id = auth.uid();
  if v_athlete_id is null then raise exception 'No athlete profile linked to this account'; end if;
  if p_submission_id is null then raise exception 'A submission identifier is required'; end if;

  -- A response can be lost after a successful insert. Retry the same draft
  -- without creating a second completion, even if its prescription changed.
  select * into v_existing from public.workout_feedback
    where athlete_id = v_athlete_id and submission_id = p_submission_id;
  if found then
    if v_existing.workout_id is distinct from p_workout_id or v_existing.completed_date is distinct from v_date then
      raise exception 'This submission belongs to another workout or date';
    end if;
    return v_existing.id;
  end if;

  if not exists (
    select 1 from public.workout_assignments wa
    where wa.workout_id = p_workout_id and wa.athlete_id = v_athlete_id
      and wa.revoked_at is null and wa.expires_at > now()
  ) and not exists (
    select 1 from public.program_days pd join public.athletes a on a.active_program_id = pd.program_id
    where pd.workout_id = p_workout_id and a.id = v_athlete_id
  ) and not exists (
    select 1 from public.athlete_day_overrides o
    where o.workout_id = p_workout_id and o.athlete_id = v_athlete_id
  ) then raise exception 'Workout is no longer available to this athlete'; end if;

  select name into v_workout_name from public.workouts where id = p_workout_id;
  if not found then raise exception 'Workout is no longer available to this athlete'; end if;
  if p_emoji_rating is not null and p_emoji_rating not in ('easy', 'good', 'hard', 'veryhard') then raise exception 'Invalid rating'; end if;
  if p_rpe is not null and (p_rpe < 1 or p_rpe > 10) then raise exception 'RPE must be between 1 and 10'; end if;
  if length(coalesce(p_notes, '')) > 1000 then raise exception 'Feedback is too long'; end if;
  if v_date < current_date - 2 or v_date > current_date + 1 then raise exception 'Invalid completion date'; end if;
  if p_completion is null or jsonb_typeof(p_completion) is distinct from 'object'
    or p_completion->'version' is distinct from '1'::jsonb
    or jsonb_typeof(p_completion->'items') is distinct from 'array'
    or octet_length(p_completion::text) > 262144
  then raise exception 'Invalid completion record'; end if;

  -- Capture the whole prescription in a single read. Names and doses are
  -- authoritative server values; client-supplied labels are never stored.
  select coalesce(jsonb_agg(jsonb_build_object(
      'group', r.kind, 'row_id', r.id, 'exercise_id', r.exercise_id,
      'name', e.name, 'prescribed_sets', r.sets, 'reps', r.reps,
      'duration_seconds', r.duration_seconds, 'rest_seconds', r.rest_seconds
    ) order by r.group_order, r.position, r.id), '[]'::jsonb)
    into v_prescription
    from (
      select 'prehab' as kind, 0 as group_order, id, exercise_id, position, sets, reps, duration_seconds, rest_seconds
        from public.workout_prehab where workout_id = p_workout_id
      union all
      select 'main', 1, id, exercise_id, position, sets, reps, duration_seconds, rest_seconds
        from public.workout_exercises where workout_id = p_workout_id
    ) r join public.exercises e on e.id = r.exercise_id;

  if jsonb_array_length(v_prescription) = 0 then raise exception 'This workout has no exercises to log'; end if;
  if jsonb_array_length(p_completion->'items') <> jsonb_array_length(v_prescription) then
    raise exception 'Workout prescription changed. Return to the workout and review it before sending.';
  end if;

  for v_row in select value from jsonb_array_elements(v_prescription) loop
    select value into v_input from jsonb_array_elements(p_completion->'items')
      where value->>'group' = v_row->>'group' and value->>'row_id' = v_row->>'row_id';
    if not found or (select count(*) from jsonb_array_elements(p_completion->'items')
       where value->>'group' = v_row->>'group' and value->>'row_id' = v_row->>'row_id') <> 1
      or v_input->'exercise_id' is distinct from v_row->'exercise_id'
      or v_input->'prescribed_sets' is distinct from v_row->'prescribed_sets'
      or coalesce(v_input->'reps', 'null'::jsonb) is distinct from v_row->'reps'
      or coalesce(v_input->'duration_seconds', 'null'::jsonb) is distinct from v_row->'duration_seconds'
      or v_input->'rest_seconds' is distinct from v_row->'rest_seconds'
    then raise exception 'Workout prescription changed. Return to the workout and review it before sending.'; end if;
    if jsonb_typeof(v_input->'completed_sets') is distinct from 'number'
      or (v_input->>'completed_sets') !~ '^(0|[1-9][0-9]*)$'
      or (v_input->>'completed_sets')::numeric > (v_row->>'prescribed_sets')::numeric
    then raise exception 'Invalid completed set count'; end if;
    v_completed := (v_input->>'completed_sets')::integer;
    v_items := v_items || jsonb_build_array(v_row || jsonb_build_object('completed_sets', v_completed));
    if v_row->>'group' = 'main' then
      v_main_total := v_main_total + 1;
      if v_completed = (v_row->>'prescribed_sets')::integer then v_main_completed := v_main_completed + 1; end if;
    end if;
  end loop;

  insert into public.workout_feedback (
    workout_id, athlete_id, athlete_name, completed_date, emoji_rating, rpe,
    notes, exercises_completed, exercises_total, submission_id, completion_snapshot
  ) values (
    p_workout_id, v_athlete_id, v_athlete_name, v_date, p_emoji_rating, p_rpe,
    nullif(btrim(coalesce(p_notes, '')), ''), v_main_completed, v_main_total, p_submission_id,
    jsonb_build_object('version', 1, 'prescription_version', md5(v_prescription::text),
      'workout_name', v_workout_name, 'captured_at', now(), 'items', v_items)
  ) on conflict (athlete_id, submission_id) where submission_id is not null do nothing
    returning id into v_feedback_id;
  if v_feedback_id is null then
    select id into v_feedback_id from public.workout_feedback
      where athlete_id = v_athlete_id and submission_id = p_submission_id
        and workout_id = p_workout_id and completed_date = v_date;
    if v_feedback_id is null then raise exception 'This submission belongs to another workout or date'; end if;
  end if;
  return v_feedback_id;
end;
$function$;

revoke all on function public.submit_athlete_workout_feedback_v2(uuid, uuid, jsonb, text, integer, text, date) from public, anon;
grant execute on function public.submit_athlete_workout_feedback_v2(uuid, uuid, jsonb, text, integer, text, date) to authenticated;

comment on column public.workout_feedback.completion_snapshot is
  'Versioned, server-validated prescription and completed sets, including prehab; null for legacy feedback.';
