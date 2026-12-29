begin;

create schema athlete_workout_availability;
revoke all on schema athlete_workout_availability from public, anon, authenticated, service_role;

-- Policy-only helper. Reading workouts as the caller here would recurse
-- through the workout SELECT policy's assignment lookup.
create function athlete_workout_availability.is_unarchived(p_workout_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from public.workouts w
    where w.id = p_workout_id and w.archived_at is null
  );
$function$;

-- The invoker RPCs and direct inserts converge on this check. Keep the
-- workout and one valid access path locked until the write transaction ends.
create function athlete_workout_availability.lock_feedback_access(
  p_workout_id uuid, p_athlete_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '1500ms'
as $function$
declare
  v_user_id uuid := auth.uid();
  v_initial_program_id uuid;
  v_program_id uuid;
  v_archived_at timestamptz;
  v_expires_at timestamptz;
begin
  -- No row locks for a foreign athlete or workout.
  select a.active_program_id into v_initial_program_id
  from public.athletes a
  join public.workouts w on w.id = p_workout_id and w.coach_id = a.coach_id
  where a.id = p_athlete_id and a.user_id = v_user_id;
  if not found then return false; end if;

  -- Program writers lock the parent before touching days or generated
  -- workouts. Read the days in a fresh statement after waiting for a save,
  -- which replaces day rows even when the workout remains scheduled.
  if v_initial_program_id is not null then
    perform 1 from public.programs p where p.id = v_initial_program_id for share;
  end if;

  -- Archive and roster edits take the workout lock before assignment locks.
  select w.archived_at into v_archived_at
  from public.workouts w where w.id = p_workout_id for share;
  if not found then return false; end if;

  select a.active_program_id into v_program_id
  from public.athletes a
  where a.id = p_athlete_id and a.user_id = v_user_id
  for share;
  if not found then return false; end if;
  if v_program_id is not null and v_program_id is distinct from v_initial_program_id then
    raise exception using errcode = '40001', message = 'Training plan changed. Retry your submission.';
  end if;

  perform 1 from public.program_days d
  where d.program_id = v_program_id and d.workout_id = p_workout_id
  order by d.id
  limit 1
  for share;
  if found then return true; end if;

  perform 1 from public.athlete_day_overrides o
  where o.athlete_id = p_athlete_id and o.workout_id = p_workout_id
  order by o.id
  limit 1
  for share;
  if found then return true; end if;

  if v_archived_at is not null then return false; end if;

  select wa.expires_at into v_expires_at
  from public.workout_assignments wa
  where wa.workout_id = p_workout_id and wa.athlete_id = p_athlete_id
    and wa.revoked_at is null
  for share;
  -- Use the clock after waiting for a row lock, even in a long transaction.
  return found and v_expires_at > clock_timestamp();
end;
$function$;

-- save_program already updates the program row before editing children.
-- Pin the same parent at the entry points that otherwise touch children
-- first. Preserve the installed bodies, owners, ACLs and signatures.
do $bridge$
declare
  v_signature text;
  v_definition text;
  v_lock constant text := E'  perform 1 from public.programs p\n'
    || E'    where p.id = p_program_id and p.coach_id = auth.uid() for update;\n';
begin
  foreach v_signature in array array[
    'public.delete_program(uuid)',
    'public.save_program_with_options(uuid,text,text,integer,jsonb,jsonb,date,text,text)'
  ] loop
    v_definition := replace(pg_get_functiondef(v_signature::regprocedure), E'\r\n', E'\n');
    if strpos(v_definition, E'\nbegin\n') = 0 or strpos(v_definition, v_lock) <> 0 then
      raise exception 'Unexpected program RPC definition: %', v_signature;
    end if;
    execute replace(v_definition, E'\nbegin\n', E'\nbegin\n' || v_lock);
  end loop;
end;
$bridge$;

revoke all on function athlete_workout_availability.is_unarchived(uuid)
  from public, anon, authenticated, service_role;
revoke all on function athlete_workout_availability.lock_feedback_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function athlete_workout_availability.is_unarchived(uuid) to authenticated;
grant execute on function athlete_workout_availability.lock_feedback_access(uuid, uuid) to authenticated;

-- Restrictive policies intersect with the existing ownership and snapshot
-- checks. Owners retain coach reads, including archived workout history.
create policy "availability: current assignments or coach"
  on public.workout_assignments as restrictive for select to authenticated
  using (
    coach_id = (select auth.uid())
    or (revoked_at is null and expires_at > statement_timestamp()
        and athlete_workout_availability.is_unarchived(workout_id))
  );

create policy "availability: visible workout for exercises"
  on public.workout_exercises as restrictive for select to authenticated
  using (exists (select 1 from public.workouts w where w.id = workout_exercises.workout_id));

create policy "availability: visible workout for prehab"
  on public.workout_prehab as restrictive for select to authenticated
  using (exists (select 1 from public.workouts w where w.id = workout_prehab.workout_id));

create policy "availability: current athlete feedback access"
  on public.workout_feedback as restrictive for insert to authenticated
  with check (athlete_workout_availability.lock_feedback_access(workout_id, athlete_id));

commit;
