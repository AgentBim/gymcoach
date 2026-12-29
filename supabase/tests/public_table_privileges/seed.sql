-- Synthetic fixtures shared by the sequential and multi-connection checks.
do $guard$
begin
  if current_database() <> 'chalkup_privileges_test' or current_user <> 'postgres'
    or current_setting('server_version_num')::integer / 10000 <> 17
  then
    raise exception 'Use the dedicated PostgreSQL 17 chalkup_privileges_test harness as postgres';
  end if;
end;
$guard$;

insert into auth.users (id) values
  ('30000000-0000-4000-8000-000000000001'),
  ('30000000-0000-4000-8000-000000000002'),
  ('30000000-0000-4000-8000-000000000003'),
  ('30000000-0000-4000-8000-000000000004');
insert into public.coaches (id, full_name, email) values
  ('30000000-0000-4000-8000-000000000001', 'Fixture Coach', 'coach@example.test'),
  ('30000000-0000-4000-8000-000000000002', 'Foreign Coach', 'foreign-coach@example.test');
insert into public.athletes (id, coach_id, full_name, user_id) values
  ('30000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000001',
    'Rightful Athlete', '30000000-0000-4000-8000-000000000003'),
  ('30000000-0000-4000-8000-000000000006', '30000000-0000-4000-8000-000000000001',
    'Foreign Athlete', '30000000-0000-4000-8000-000000000004');
insert into public.workouts (id, coach_id, name, share_token)
  select ('30000000-0000-4000-8000-00000000001' || n)::uuid,
    '30000000-0000-4000-8000-000000000001', 'Fixture workout ' || n, repeat(n::text, 64)
  from generate_series(0, 4) as n;
insert into public.exercises (id, name, description, muscle_group, difficulty) values
  ('30000000-0000-4000-8000-000000000020', 'Fixture Exercise', 'Synthetic', 'Legs', 'Easy');
insert into public.workout_exercises (id, workout_id, exercise_id, sets, reps, rest_seconds) values
  ('30000000-0000-4000-8000-000000000021', '30000000-0000-4000-8000-000000000010',
    '30000000-0000-4000-8000-000000000020', 3, 10, 30);
insert into public.workout_assignments (workout_id, athlete_id, coach_id, assignment_token, expires_at, revoked_at)
  select ('30000000-0000-4000-8000-00000000001' || n)::uuid,
    '30000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000001',
    repeat(chr(97 + n), 64), now() + case when n = 1 then interval '-1 day' else interval '1 day' end,
    case when n = 2 then now() end
  from generate_series(0, 4) as n;
delete from public.workout_assignments where assignment_token = repeat('d', 64);
delete from public.workouts where id = '30000000-0000-4000-8000-000000000013';
insert into public.workout_feedback (id, workout_id, athlete_id, athlete_name, completed_date, notes)
values ('30000000-0000-4000-8000-000000000022', '30000000-0000-4000-8000-000000000010',
  '30000000-0000-4000-8000-000000000005', 'Rightful Athlete', current_date, 'Existing fixture row');
