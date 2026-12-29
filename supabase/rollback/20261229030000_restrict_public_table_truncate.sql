-- Undo only 20261229030000, as postgres, against the reviewed catalog.
-- Serialize with privilege changes. See docs/public-table-privileges.md.
do $undo$
declare
  managed_grants integer;
begin
  if current_user <> 'postgres' then
    raise exception 'Run this undo as the existing postgres migration role';
  end if;

  select count(*) into managed_grants
  from pg_catalog.pg_default_acl d
  cross join lateral pg_catalog.aclexplode(d.defaclacl) a
  where d.defaclrole = 'supabase_admin'::regrole
    and d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r'
    and a.grantor = d.defaclrole and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
    and a.privilege_type = 'TRUNCATE' and not a.is_grantable;

  if managed_grants = 0 then
    alter default privileges for role supabase_admin in schema public
      grant truncate on tables to anon, authenticated;
  elsif managed_grants <> 2 then
    raise exception 'Managed creator defaults have drifted since the migration';
  end if;

  alter default privileges for role postgres in schema public
    grant truncate on tables to anon, authenticated;

  grant truncate on table public.athlete_day_overrides, public.messages,
    public.schedule_requests, public.thread_state to anon, authenticated;
  grant truncate on table public.coaches, public.exercises, public.program_days,
    public.programs, public.workout_assignments, public.workout_exercises,
    public.workout_feedback, public.workout_prehab, public.workouts to authenticated;
  grant execute on function public.submit_athlete_workout_feedback(uuid, text, integer, text, integer, date)
    to public;
end;
$undo$;
