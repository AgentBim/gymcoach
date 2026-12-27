create function public.renew_workout_assignments(p_workout_id uuid, p_athlete_ids uuid[])
returns table(athlete_id uuid, assignment_token text)
language plpgsql security invoker set search_path = ''
as $$
declare
  v_coach uuid := auth.uid();
begin
  perform 1 from public.workouts where id = p_workout_id and coach_id = v_coach for update;
  if not found then raise exception 'Workout is unavailable'; end if;
  if exists (
    select 1 from unnest(p_athlete_ids) as requested(id)
    where not exists (select 1 from public.athletes where id = requested.id and coach_id = v_coach)
  ) then raise exception 'An athlete is unavailable'; end if;

  insert into public.workout_assignments as current_assignment (workout_id, athlete_id, coach_id)
    select p_workout_id, id, v_coach from (select distinct unnest(p_athlete_ids) as id) ids
    on conflict on constraint workout_assignments_workout_id_athlete_id_key do update
      set revoked_at = null, assigned_at = excluded.assigned_at, expires_at = excluded.expires_at,
          assignment_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
      where current_assignment.revoked_at is not null or current_assignment.expires_at <= now();

  return query
    select wa.athlete_id, wa.assignment_token from public.workout_assignments wa
      where wa.workout_id = p_workout_id and wa.athlete_id = any(p_athlete_ids);
end;
$$;

revoke execute on function public.renew_workout_assignments(uuid, uuid[]) from public, anon;
grant execute on function public.renew_workout_assignments(uuid, uuid[]) to authenticated;
