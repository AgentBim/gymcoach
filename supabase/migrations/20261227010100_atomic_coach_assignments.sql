create function public.assign_program_roster(p_program_id uuid, p_start date, p_changes jsonb)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  v_coach uuid := auth.uid();
  v_change record;
  v_athlete public.athletes%rowtype;
begin
  if v_coach is null or p_start is null or not exists (
    select 1 from public.programs where id = p_program_id and coach_id = v_coach
  ) then raise exception 'Program or start date is unavailable'; end if;

  for v_change in
    select * from jsonb_to_recordset(p_changes)
      as c(id uuid, previous_program uuid, previous_start date, assigned boolean)
    order by c.id
  loop
    select * into v_athlete from public.athletes
      where id = v_change.id and coach_id = v_coach for update;
    if not found or v_change.assigned is null
      or v_athlete.active_program_id is distinct from v_change.previous_program
      or v_athlete.program_started_on is distinct from v_change.previous_start
      or (not v_change.assigned and v_athlete.active_program_id is distinct from p_program_id)
    then raise exception 'An athlete assignment changed. Reload and try again.'; end if;

    update public.athletes
      set active_program_id = case when v_change.assigned then p_program_id end,
          program_started_on = case when v_change.assigned then p_start end
      where id = v_change.id;
  end loop;
end;
$$;

create function public.assign_workout_roster(
  p_workout_id uuid, p_add uuid[], p_remove uuid[] default '{}', p_expected uuid[] default null
)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  v_coach uuid := auth.uid();
begin
  perform 1 from public.workouts where id = p_workout_id and coach_id = v_coach
    and not program_generated and archived_at is null for update;
  if not found then raise exception 'Workout is unavailable'; end if;

  if p_expected is not null and p_expected is distinct from array(
    select athlete_id from public.workout_assignments
    where workout_id = p_workout_id and revoked_at is null and expires_at > now()
    order by athlete_id
  ) then raise exception 'Workout assignments changed. Reload and try again.'; end if;

  if exists (
    select 1 from unnest(p_add || p_remove) as requested(id)
    where not exists (select 1 from public.athletes where id = requested.id and coach_id = v_coach)
  ) then raise exception 'An athlete is unavailable'; end if;

  insert into public.workout_assignments as current_assignment (workout_id, athlete_id, coach_id)
    select p_workout_id, id, v_coach from (select distinct unnest(p_add) as id) ids
    on conflict (workout_id, athlete_id) do update
      set revoked_at = null, assigned_at = excluded.assigned_at, expires_at = excluded.expires_at,
          assignment_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
      where current_assignment.revoked_at is not null or current_assignment.expires_at <= now();

  update public.workout_assignments set revoked_at = now()
    where workout_id = p_workout_id and athlete_id = any(p_remove) and revoked_at is null;
end;
$$;

revoke execute on function public.assign_program_roster(uuid, date, jsonb) from public, anon;
grant execute on function public.assign_program_roster(uuid, date, jsonb) to authenticated;
revoke execute on function public.assign_workout_roster(uuid, uuid[], uuid[], uuid[]) from public, anon;
grant execute on function public.assign_workout_roster(uuid, uuid[], uuid[], uuid[]) to authenticated;
