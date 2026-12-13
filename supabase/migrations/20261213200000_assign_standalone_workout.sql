-- A coach can reassign an expired or revoked workout without reactivating its old share URL.
create function public.assign_standalone_workout(p_workout_id uuid, p_athlete_ids uuid[])
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_coach uuid := (select auth.uid());
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_expected integer;
begin
  if v_coach is null then
    raise exception 'Sign in again before assigning a workout.' using errcode = '42501';
  end if;
  if not exists (
    select from public.workouts
    where id = p_workout_id and coach_id = v_coach and not program_generated and archived_at is null
  ) then
    raise exception 'This standalone workout is no longer available.' using errcode = '42501';
  end if;
  select count(distinct id) into v_expected from pg_catalog.unnest(p_athlete_ids) as ids(id);
  if v_expected = 0 then
    raise exception 'Choose at least one athlete.' using errcode = '22023';
  end if;
  if v_expected <> (
    select count(*) from public.athletes where id = any(p_athlete_ids) and coach_id = v_coach
  ) then
    raise exception 'One or more athletes are no longer on your roster.' using errcode = '42501';
  end if;

  insert into public.workout_assignments as a
    (workout_id, athlete_id, coach_id, assigned_at, assignment_token, expires_at, revoked_at)
  select p_workout_id, athlete.id, v_coach, v_now,
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') ||
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    v_now + interval '180 days', null
  from public.athletes athlete
  where athlete.id = any(p_athlete_ids) and athlete.coach_id = v_coach
  order by athlete.id
  on conflict (workout_id, athlete_id) do update
  set assigned_at = excluded.assigned_at,
      assignment_token = excluded.assignment_token,
      expires_at = excluded.expires_at,
      revoked_at = null
  where a.revoked_at is not null or a.expires_at <= v_now;
end;
$$;
revoke all on function public.assign_standalone_workout(uuid, uuid[]) from public, anon;
grant execute on function public.assign_standalone_workout(uuid, uuid[]) to authenticated;
