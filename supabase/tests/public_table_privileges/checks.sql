\set ON_ERROR_STOP on
begin;
\ir seed.sql
set local search_path = public, pg_catalog;
select set_config('chalkup.expect_managed_revoke', :'expect_managed_revoke', true);

create temporary view privilege_state as
  select 'table:' || c.relname as object, a.*
  from pg_class c cross join lateral aclexplode(c.relacl) a
  where c.relnamespace = 'public'::regnamespace
  union all
  select 'routine:' || p.oid::regprocedure::text, a.*
  from pg_proc p cross join lateral aclexplode(p.proacl) a
  where p.pronamespace = 'public'::regnamespace
  union all
  select 'defaults:' || d.defaclrole::regrole::text || ':' || d.defaclnamespace::text || ':' || d.defaclobjtype::text, a.*
  from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a;
create temporary table before_privileges as select * from privilege_state;
create temporary table before_feedback as select * from public.workout_feedback;
create temporary table expected_revokes as
  select * from before_privileges where
    (object like 'table:%' and privilege_type = 'TRUNCATE' and grantee in ('anon'::regrole, 'authenticated'::regrole))
    or (object = 'routine:submit_athlete_workout_feedback(uuid,text,integer,text,integer,date)'
        and privilege_type = 'EXECUTE' and grantee = 0)
    or (object in ('defaults:postgres:' || 'public'::regnamespace::oid || ':r',
                   'defaults:supabase_admin:' || 'public'::regnamespace::oid || ':r')
        and privilege_type = 'TRUNCATE' and grantee in ('anon'::regrole, 'authenticated'::regrole)
        and (grantor = 'postgres'::regrole or current_setting('chalkup.expect_managed_revoke')::boolean));

\ir ../../migrations/20261229030000_restrict_public_table_truncate.sql

do $check$
begin
  if exists (
    (select * from before_privileges except all select * from privilege_state)
    except all select * from expected_revokes
  ) or exists (
    select * from expected_revokes intersect all select * from privilege_state
  ) or exists (
    select * from privilege_state except all select * from before_privileges
  ) then
    raise exception 'Unexpected ACL changes or missing revokes';
  end if;
  if (select count(*) from expected_revokes) <>
    (case when current_setting('chalkup.expect_managed_revoke')::boolean then 22 else 20 end)
  then
    raise exception 'Synthetic ACL fixture differs from the reviewed baseline';
  end if;
  if exists (
    (select * from public.workout_feedback except all select * from before_feedback)
    union all (select * from before_feedback except all select * from public.workout_feedback)
  ) then
    raise exception 'Migration changed existing feedback';
  end if;
end;
$check$;

create table public.chalkup_default_probe (id integer);
do $check$
begin
  if has_table_privilege('anon', 'public.chalkup_default_probe', 'TRUNCATE')
    or has_table_privilege('authenticated', 'public.chalkup_default_probe', 'TRUNCATE')
    or not has_table_privilege('anon', 'public.chalkup_default_probe', 'REFERENCES')
    or not has_table_privilege('authenticated', 'public.chalkup_default_probe', 'TRIGGER')
  then
    raise exception 'New postgres-owned tables have incorrect defaults';
  end if;
end;
$check$;
drop table public.chalkup_default_probe;

savepoint feedback_flows;

set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $check$
declare
  token text;
begin
  begin
    perform public.submit_athlete_workout_feedback('30000000-0000-4000-8000-000000000010');
    raise exception 'Anonymous legacy call unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.submit_athlete_workout_feedback_v2('30000000-0000-4000-8000-000000000010', gen_random_uuid(), '{}');
    raise exception 'Anonymous v2 call unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  foreach token in array array[repeat('b', 64), repeat('c', 64), repeat('d', 64)] loop
    if public.get_shared_workout(token) is not null then
      raise exception 'Expired, revoked or removed link still loads';
    end if;
    begin
      perform public.submit_workout_feedback(token);
      raise exception 'Expired, revoked or removed link accepted feedback';
    exception when raise_exception then
      if sqlerrm <> 'Assignment not found or expired' then raise; end if;
    end;
  end loop;
  if public.get_shared_workout(repeat('a', 64)) -> 'workout' ->> 'name' is distinct from 'Fixture workout 0' then
    raise exception 'Valid shared workout did not load';
  end if;
  if public.submit_workout_feedback(repeat('a', 64)) is null then
    raise exception 'Valid shared feedback returned no ID';
  end if;
  begin
    perform public.submit_workout_feedback(repeat('a', 64));
    raise exception 'Duplicate share send unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm <> 'Feedback has already been submitted for this assignment' then raise; end if;
  end;
end;
$check$;

set local role authenticated;
do $check$
declare
  workout constant uuid := '30000000-0000-4000-8000-000000000010';
  submission constant uuid := '30000000-0000-4000-8000-000000000023';
  completion constant jsonb := '{"version":1,"items":[{"group":"main","row_id":"30000000-0000-4000-8000-000000000021","exercise_id":"30000000-0000-4000-8000-000000000020","prescribed_sets":3,"completed_sets":3,"reps":10,"duration_seconds":null,"rest_seconds":30}]}';
  actor_uid text;
  unavailable_workout uuid;
  first_id uuid;
begin
  foreach actor_uid in array array['30000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000002'] loop
    perform set_config('request.jwt.claim.sub', actor_uid, true);
    if exists (select 1 from public.workout_feedback where workout_id = workout) then
      raise exception 'Foreign athlete or coach can read feedback';
    end if;
    begin
      perform public.submit_athlete_workout_feedback_v2(workout, submission, completion);
      raise exception 'Foreign athlete or coach unexpectedly submitted v2 feedback';
    exception when raise_exception then
      if sqlerrm not in ('No athlete profile linked to this account', 'Workout is no longer available to this athlete') then
        raise;
      end if;
    end;
    begin
      perform public.submit_athlete_workout_feedback(workout);
      raise exception 'Foreign athlete or coach unexpectedly submitted legacy feedback';
    exception when raise_exception then
      if sqlerrm not in ('No athlete profile linked to this account', 'Workout not found') then raise; end if;
    end;
  end loop;

  perform set_config('request.jwt.claim.sub', '30000000-0000-4000-8000-000000000003', true);
  foreach unavailable_workout in array array[
    '30000000-0000-4000-8000-000000000011'::uuid,
    '30000000-0000-4000-8000-000000000012'::uuid,
    '30000000-0000-4000-8000-000000000013'::uuid
  ] loop
    begin
      perform public.submit_athlete_workout_feedback_v2(unavailable_workout, submission, completion);
      raise exception 'Expired, revoked or removed workout accepted v2 feedback';
    exception when raise_exception then
      if sqlerrm <> 'Workout is no longer available to this athlete' then raise; end if;
    end;
  end loop;
  if public.submit_athlete_workout_feedback(workout, p_exercises_completed => 1) is null then
    raise exception 'Rightful athlete could not use the legacy RPC';
  end if;
  first_id := public.submit_athlete_workout_feedback_v2(workout, submission, completion);
  if first_id is null or public.submit_athlete_workout_feedback_v2(workout, submission, completion) is distinct from first_id then
    raise exception 'Rightful athlete did not get one stable v2 feedback ID';
  end if;
  if public.submit_workout_feedback(repeat('e', 64)) is null then
    raise exception 'Authenticated share visitor did not get a feedback ID';
  end if;

  perform set_config('request.jwt.claim.sub', '30000000-0000-4000-8000-000000000001', true);
  if (select count(*) from public.workout_feedback where workout_id = workout) <> 4 then
    raise exception 'Owning coach should see the existing, shared, legacy and v2 rows';
  end if;
end;
$check$;

reset role;
rollback to feedback_flows;

\ir ../../rollback/20261229030000_restrict_public_table_truncate.sql

do $check$
begin
  if exists (
    (select * from privilege_state except all select * from before_privileges)
    union all (select * from before_privileges except all select * from privilege_state)
  ) then
    raise exception 'Undo did not restore the exact ACL entries';
  end if;
  if exists (
    (select * from public.workout_feedback except all select * from before_feedback)
    union all (select * from before_feedback except all select * from public.workout_feedback)
  ) then
    raise exception 'Undo changed existing feedback';
  end if;
end;
$check$;
rollback;
