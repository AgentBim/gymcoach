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
as $function$
declare
  v_user_id uuid := auth.uid();
  v_program_id uuid;
  v_expires_at timestamptz;
begin
  -- Reject unrelated athlete IDs before acquiring any row locks.
  if v_user_id is null or not exists (
    select 1 from public.athletes a
    where a.id = p_athlete_id and a.user_id = v_user_id
  ) then return false; end if;

  -- Archive and roster edits take the workout lock before assignment locks.
  perform 1 from public.workouts w
  where w.id = p_workout_id and w.archived_at is null
  for share;
  if not found then return false; end if;

  select a.active_program_id into v_program_id
  from public.athletes a
  where a.id = p_athlete_id and a.user_id = v_user_id
  for share;
  if not found then return false; end if;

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

  select wa.expires_at into v_expires_at
  from public.workout_assignments wa
  where wa.workout_id = p_workout_id and wa.athlete_id = p_athlete_id
    and wa.revoked_at is null
  for share;
  -- Use the clock after waiting for a row lock, even in a long transaction.
  return found and v_expires_at > clock_timestamp();
end;
$function$;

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

create policy "availability: unarchived workouts or coach"
  on public.workouts as restrictive for select to authenticated
  using (archived_at is null or coach_id = (select auth.uid()));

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
