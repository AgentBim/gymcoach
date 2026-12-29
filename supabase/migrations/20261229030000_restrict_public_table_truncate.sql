-- The ACL preconditions keep the companion undo exact for the reviewed catalog.
do $migration$
declare
  app_grants text[];
  managed_locked boolean := false;
  legacy_rpc constant regprocedure :=
    'public.submit_athlete_workout_feedback(uuid,text,integer,text,integer,date)'::regprocedure;
  public_schema constant oid := 'public'::regnamespace;
  anon_role constant oid := 'anon'::regrole;
  authenticated_role constant oid := 'authenticated'::regrole;
  postgres_role constant oid := 'postgres'::regrole;
  managed_role constant oid := 'supabase_admin'::regrole;
begin
  if current_user <> 'postgres' then
    raise exception 'Run this migration as the existing postgres migration role';
  end if;

  select array_agg(c.relname::text || ':' || a.grantee::regrole::text
                   order by c.relname::text collate "C", a.grantee::regrole::text collate "C")
    into app_grants
    from pg_catalog.pg_class c
    cross join lateral pg_catalog.aclexplode(c.relacl) a
    where c.relnamespace = public_schema and c.relkind in ('r', 'p', 'f')
      and c.relowner = postgres_role and a.grantor = postgres_role
      and a.grantee in (anon_role, authenticated_role)
      and a.privilege_type = 'TRUNCATE' and not a.is_grantable;

  if app_grants is distinct from array[
    'athlete_day_overrides:anon', 'athlete_day_overrides:authenticated',
    'coaches:authenticated', 'exercises:authenticated',
    'messages:anon', 'messages:authenticated',
    'program_days:authenticated', 'programs:authenticated',
    'schedule_requests:anon', 'schedule_requests:authenticated',
    'thread_state:anon', 'thread_state:authenticated',
    'workout_assignments:authenticated', 'workout_exercises:authenticated',
    'workout_feedback:authenticated', 'workout_prehab:authenticated',
    'workouts:authenticated'
  ] then
    raise exception 'Public table TRUNCATE grants differ from the reviewed undo scope';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid = legacy_rpc and p.proowner = postgres_role
      and exists (
        select 1 from pg_catalog.aclexplode(p.proacl) a
        where a.grantee = 0 and a.grantor = postgres_role
          and a.privilege_type = 'EXECUTE' and not a.is_grantable
      )
      and not exists (
        select 1 from pg_catalog.aclexplode(p.proacl) a
        where a.grantee = anon_role and a.privilege_type = 'EXECUTE'
      )
  ) then
    raise exception 'Legacy feedback EXECUTE grants differ from the reviewed undo scope';
  end if;

  if exists (
    select 1
    from (values (postgres_role), (managed_role)) as owner(role_id)
    cross join (values (anon_role), (authenticated_role)) as client(role_id)
    where not exists (
      select 1 from pg_catalog.pg_default_acl d
      cross join lateral pg_catalog.aclexplode(d.defaclacl) a
      where d.defaclrole = owner.role_id and d.defaclnamespace = public_schema
        and d.defaclobjtype = 'r' and a.grantor = owner.role_id
        and a.grantee = client.role_id and a.privilege_type = 'TRUNCATE'
        and not a.is_grantable
    )
  ) then
    raise exception 'Creator defaults differ from the reviewed undo scope';
  end if;

  revoke truncate on table public.athlete_day_overrides, public.messages,
    public.schedule_requests, public.thread_state from anon, authenticated;
  revoke truncate on table public.coaches, public.exercises, public.program_days,
    public.programs, public.workout_assignments, public.workout_exercises,
    public.workout_feedback, public.workout_prehab, public.workouts from authenticated;
  revoke execute on function public.submit_athlete_workout_feedback(uuid, text, integer, text, integer, date)
    from public, anon;

  alter default privileges for role postgres in schema public
    revoke truncate on tables from anon, authenticated;

  begin
    alter default privileges for role supabase_admin in schema public
      revoke truncate on tables from anon, authenticated;
  exception when insufficient_privilege then
    managed_locked := true;
    raise warning 'supabase_admin public table defaults retain TRUNCATE for anon/authenticated. Managed owner access is required to change those defaults.';
  end;

  if exists (
    select 1 from pg_catalog.pg_class c
    where c.relnamespace = public_schema and c.relkind in ('r', 'p', 'f')
      and (pg_catalog.has_table_privilege(anon_role, c.oid, 'TRUNCATE')
        or pg_catalog.has_table_privilege(authenticated_role, c.oid, 'TRUNCATE'))
  ) then
    raise exception 'Effective client TRUNCATE remains on a public table';
  end if;

  if pg_catalog.has_function_privilege(anon_role, legacy_rpc::oid, 'EXECUTE')
    or not pg_catalog.has_function_privilege(authenticated_role, legacy_rpc::oid, 'EXECUTE')
  then
    raise exception 'Legacy feedback EXECUTE did not resolve to the expected client privileges';
  end if;

  if exists (
    select 1 from pg_catalog.pg_default_acl d
    cross join lateral pg_catalog.aclexplode(d.defaclacl) a
    where (d.defaclrole = postgres_role or (d.defaclrole = managed_role and not managed_locked))
      and d.defaclnamespace in (0, public_schema) and d.defaclobjtype = 'r'
      and a.privilege_type = 'TRUNCATE'
      and (case when a.grantee = 0 then true
        else pg_catalog.pg_has_role(anon_role, a.grantee, 'USAGE')
          or pg_catalog.pg_has_role(authenticated_role, a.grantee, 'USAGE') end)
  ) then
    raise exception 'A creator default still confers client TRUNCATE';
  end if;
end;
$migration$;
