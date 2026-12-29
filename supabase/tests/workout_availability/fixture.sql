\set ON_ERROR_STOP on
begin;
create schema visibility_test;
grant usage on schema visibility_test to authenticated, anon;

create function visibility_test.id(n integer) returns uuid
language sql immutable strict as $$
  select ('ca120000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function visibility_test.token(n integer) returns text
language sql immutable strict as $$ select lpad(to_hex(n), 64, '0') $$;

create function visibility_test.assert_true(condition boolean, label text) returns void
language plpgsql as $$
begin
  if condition is distinct from true then raise exception 'Failed: %', label; end if;
end
$$;

create function visibility_test.reject(sql_text text, expected_code text, message_pattern text)
returns void language plpgsql as $$
begin
  execute sql_text;
  raise exception 'Expected rejection for: %', sql_text;
exception when others then
  if sqlstate !~ expected_code or sqlerrm !~ message_pattern then raise; end if;
end
$$;

select visibility_test.assert_true(
  not exists (select 1 from auth.users)
  and not exists (select 1 from public.workouts)
  and not exists (select 1 from public.workout_feedback),
  'fixture requires a fresh schema-only database');

insert into auth.users (id, email)
select visibility_test.id(n), 'visibility-' || n || '@example.test'
from generate_series(1, 4) n;
insert into public.coaches (id, email, full_name)
values (visibility_test.id(1), 'visibility-1@example.test', 'Coach'),
       (visibility_test.id(2), 'visibility-2@example.test', 'Foreign coach');
insert into public.programs (id, coach_id, name)
values (visibility_test.id(20), visibility_test.id(1), 'Active program');
insert into public.athletes (id, coach_id, user_id, full_name, active_program_id, program_started_on)
values (visibility_test.id(10), visibility_test.id(1), visibility_test.id(3), 'Athlete',
        visibility_test.id(20), current_date),
       (visibility_test.id(11), visibility_test.id(2), visibility_test.id(4), 'Foreign athlete', null, null);

-- 101 assigned, 102 expired, 103 revoked, 104 active program with expired
-- assignment, 105 override with revoked assignment, 106 archive with all
-- access paths, 107 hard-delete candidate, 108 never assigned.
insert into public.workouts (id, coach_id, name, share_token)
select visibility_test.id(n), visibility_test.id(1), 'Workout ' || n, visibility_test.token(n)
from generate_series(101, 108) n;
insert into public.workout_assignments (id, workout_id, athlete_id, coach_id, assignment_token, expires_at, revoked_at)
select visibility_test.id(n + 100), visibility_test.id(n), visibility_test.id(10),
       visibility_test.id(1), visibility_test.token(n + 100),
       now() + case when n in (102, 104) then interval '-1 day' else interval '1 day' end,
       case when n in (103, 105) then now() end
from generate_series(101, 107) n;
insert into public.program_days (program_id, week_number, day_of_week, workout_id)
values (visibility_test.id(20), 1, 0, visibility_test.id(104)),
       (visibility_test.id(20), 1, 1, visibility_test.id(106));
insert into public.athlete_day_overrides (coach_id, athlete_id, date, day_type, workout_id)
values (visibility_test.id(1), visibility_test.id(10), current_date, 'training', visibility_test.id(105)),
       (visibility_test.id(1), visibility_test.id(10), current_date + 1, 'training', visibility_test.id(106));

insert into public.exercises (id, name, description, muscle_group, difficulty, is_custom)
values (visibility_test.id(30), 'Test exercise', 'Synthetic exercise', 'Legs', 'Easy', false);
insert into public.workout_exercises (id, workout_id, exercise_id, position, sets, reps, rest_seconds)
select visibility_test.id(n + 200), visibility_test.id(n), visibility_test.id(30), 0, 2, 8, 30
from generate_series(101, 108) n;
insert into public.workout_prehab (id, workout_id, exercise_id, position, sets, reps, rest_seconds)
select visibility_test.id(n + 300), visibility_test.id(n), visibility_test.id(30), 0, 1, 8, 20
from generate_series(101, 108) n;

create function visibility_test.completion(n integer) returns jsonb
language sql immutable as $$
  select jsonb_build_object('version', 1, 'items', jsonb_build_array(
    jsonb_build_object('group', 'prehab', 'row_id', visibility_test.id(n + 300),
      'exercise_id', visibility_test.id(30), 'prescribed_sets', 1, 'reps', 8,
      'rest_seconds', 20, 'completed_sets', 1),
    jsonb_build_object('group', 'main', 'row_id', visibility_test.id(n + 200),
      'exercise_id', visibility_test.id(30), 'prescribed_sets', 2, 'reps', 8,
      'rest_seconds', 30, 'completed_sets', 2)
  ))
$$;

create function visibility_test.send_v2(n integer, submission integer) returns uuid
language sql volatile as $$
  select public.submit_athlete_workout_feedback_v2(
    visibility_test.id(n), visibility_test.id(submission), visibility_test.completion(n),
    'good', 5, 'Synthetic feedback', current_date)
$$;

create function visibility_test.send_legacy(n integer) returns uuid
language sql volatile as $$
  select public.submit_athlete_workout_feedback(visibility_test.id(n), 'good', 5, null, 0, current_date)
$$;

create function visibility_test.send_direct(n integer, athlete integer) returns void
language sql volatile as $$
  insert into public.workout_feedback (workout_id, athlete_id, completed_date)
  values (visibility_test.id(n), visibility_test.id(athlete), current_date)
$$;

create function visibility_test.check_visibility(n integer, visible boolean) returns void
language sql stable as $$
  select visibility_test.assert_true(
    exists (select 1 from public.workouts where id = visibility_test.id(n)) = visible
    and exists (select 1 from public.workout_exercises where workout_id = visibility_test.id(n)) = visible
    and exists (select 1 from public.workout_prehab where workout_id = visibility_test.id(n)) = visible,
    'workout and prescription visibility for ' || n);
$$;

create function visibility_test.reject_sends(n integer, athlete integer) returns void
language plpgsql as $$
begin
  perform visibility_test.reject(format('select visibility_test.send_legacy(%s)', n),
    '^(42501|P0001)$', 'Workout not found|row-level security');
  perform visibility_test.reject(format('select visibility_test.send_v2(%s, 999)', n),
    '^P0001$', 'Workout is no longer available');
  perform visibility_test.reject(format('select visibility_test.send_direct(%s, %s)', n, athlete),
    '^42501$', 'row-level security|permission denied');
end
$$;

-- Capture all fixture rows and existing API definitions/ACLs. No persistent
-- row changes should come from installing or undoing the migration.
create view visibility_test.data_now as
select 'workouts' as kind, to_jsonb(w) as data from public.workouts w
union all select 'exercises', to_jsonb(w) from public.workout_exercises w
union all select 'prehab', to_jsonb(w) from public.workout_prehab w
union all select 'assignments', to_jsonb(w) from public.workout_assignments w
union all select 'days', to_jsonb(w) from public.program_days w
union all select 'overrides', to_jsonb(w) from public.athlete_day_overrides w
union all select 'feedback', to_jsonb(w) from public.workout_feedback w;

insert into public.workout_feedback (id, workout_id, athlete_id, athlete_name, completed_date, notes)
values (visibility_test.id(901), visibility_test.id(106), visibility_test.id(10),
        'Athlete', current_date, 'Existing history');
create table visibility_test.data_before as table visibility_test.data_now;

create view visibility_test.acl_now as
select p.oid::text as object_id, pg_get_functiondef(p.oid) as definition, p.proacl::text as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in
  ('get_shared_workout', 'submit_workout_feedback', 'submit_athlete_workout_feedback',
   'submit_athlete_workout_feedback_v2', 'archive_workouts', 'assign_workout_roster')
union all
select c.oid::text, c.relname::text, c.relacl::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p');
create table visibility_test.acl_before as table visibility_test.acl_now;
create table visibility_test.policies_before as
select * from pg_policies where schemaname = 'public';
create view visibility_test.program_rpcs_now as
select p.oid, replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') as definition, p.proacl::text as acl
from pg_proc p where p.oid in (
  'public.delete_program(uuid)'::regprocedure,
  'public.save_program_with_options(uuid,text,text,integer,jsonb,jsonb,date,text,text)'::regprocedure
);
create table visibility_test.program_rpcs_before as table visibility_test.program_rpcs_now;

create function visibility_test.check_baseline() returns void language sql as $$
  select visibility_test.assert_true(not exists (
    (table visibility_test.data_before except all table visibility_test.data_now)
    union all
    (table visibility_test.data_now except all table visibility_test.data_before)
  ), 'existing rows unchanged');
  select visibility_test.assert_true(not exists (
    (table visibility_test.acl_before except all table visibility_test.acl_now)
    union all
    (table visibility_test.acl_now except all table visibility_test.acl_before)
  ), 'existing RPCs and grants unchanged');
$$;
commit;
