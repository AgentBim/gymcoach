\set ON_ERROR_STOP on
select visibility_test.check_baseline();
begin;
select set_config('request.jwt.claims', '{}', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', visibility_test.id(3)::text, true);
select visibility_test.assert_true(
  not has_schema_privilege('athlete_workout_availability', 'USAGE'),
  'policy helpers are inaccessible by qualified name');
select visibility_test.check_visibility(n, n in (101, 104, 105, 106, 107))
from generate_series(101, 108) n;
select visibility_test.assert_true(
  (select count(*) from public.workout_assignments) = 3, 'only active athlete assignments');
select visibility_test.reject_sends(n, 10) from unnest(array[102, 103, 108]) n;
select visibility_test.reject('select visibility_test.send_direct(101, 11)',
  '^42501$', 'row-level security|permission denied');

-- All three access paths work. An expired or revoked assignment does not
-- override a separate program or override path to an unarchived workout.
select visibility_test.assert_true(visibility_test.send_legacy(n) is not null, 'legacy ' || n)
from unnest(array[101, 104, 105]) n;
select visibility_test.assert_true(visibility_test.send_v2(n, n + 500) is not null, 'v2 ' || n)
from unnest(array[101, 104, 105]) n;
select visibility_test.send_direct(n, 10) from unnest(array[101, 104, 105]) n;
select visibility_test.send_v2(106, 606) as history_id \gset
select visibility_test.assert_true(visibility_test.send_v2(106, 606) = :'history_id'::uuid,
  'same v2 submission returns the original ID');
select visibility_test.reject('select visibility_test.send_v2(101, 606)',
  '^P0001$', 'This submission belongs to another workout or date');

select set_config('request.jwt.claim.sub', visibility_test.id(4)::text, true);
select visibility_test.check_visibility(101, false);
select visibility_test.reject_sends(101, 11);
select visibility_test.assert_true(not exists (select 1 from public.workout_feedback),
  'foreign athlete history');

select set_config('request.jwt.claim.sub', visibility_test.id(2)::text, true);
select visibility_test.check_visibility(106, false);
select visibility_test.reject('select visibility_test.send_direct(106, 10)',
  '^42501$', 'row-level security|permission denied');
select visibility_test.assert_true(public.archive_workouts(array[visibility_test.id(106)]) = 0,
  'foreign coach cannot archive');
select visibility_test.assert_true(not exists (select 1 from public.workout_feedback),
  'foreign coach history');

select set_config('request.jwt.claim.sub', visibility_test.id(1)::text, true);
select visibility_test.assert_true(public.archive_workouts(array[visibility_test.id(106)]) = 1,
  'own coach archives even with program and override references');
select visibility_test.assert_true((public.delete_workouts(array[visibility_test.id(107)])->>'deleted')::int = 1,
  'own coach deletes candidate without history');
select visibility_test.check_visibility(106, true);
select visibility_test.assert_true(
  (select count(*) from public.workout_feedback where workout_id = visibility_test.id(106)) = 2,
  'coach sees both archived history rows');
select visibility_test.assert_true(
  (select revoked_at is not null from public.workout_assignments where id = visibility_test.id(206)),
  'archive revokes the assignment');

select set_config('request.jwt.claim.sub', visibility_test.id(3)::text, true);
select visibility_test.check_visibility(106, true);
select visibility_test.assert_true(visibility_test.send_legacy(106) is not null,
  'active program and override survive archive');
select visibility_test.send_direct(106, 10);
select visibility_test.check_visibility(107, false);
select visibility_test.reject_sends(107, 10);
select set_config('request.jwt.claim.sub', visibility_test.id(1)::text, true);
delete from public.program_days where workout_id = visibility_test.id(106);
select set_config('request.jwt.claim.sub', visibility_test.id(3)::text, true);
select visibility_test.check_visibility(106, true);
select visibility_test.assert_true(visibility_test.send_v2(106, 607) is not null,
  'applicable override alone permits archived workout');
select set_config('request.jwt.claim.sub', visibility_test.id(1)::text, true);
delete from public.athlete_day_overrides where workout_id = visibility_test.id(106);
select set_config('request.jwt.claim.sub', visibility_test.id(3)::text, true);
select visibility_test.check_visibility(106, false);
select visibility_test.reject_sends(106, 10);
select visibility_test.assert_true(visibility_test.send_v2(106, 606) = :'history_id'::uuid,
  'lost-response retry survives archive');
select visibility_test.assert_true(
  (select count(*) from public.workout_feedback where workout_id = visibility_test.id(106)) = 5
  and (select notes from public.workout_feedback where id = visibility_test.id(901)) = 'Existing history',
  'athlete sees unchanged feedback and the committed completion');

set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
begin
  if has_table_privilege('public.workouts', 'SELECT') then
    perform visibility_test.check_visibility(101, false);
  else
    perform visibility_test.reject('select * from public.workouts', '^42501$', 'permission denied');
  end if;
  perform visibility_test.reject('select visibility_test.send_legacy(101)',
    '^(42501|P0001)$', 'Authentication required|permission denied');
  perform visibility_test.reject('select visibility_test.send_v2(101, 699)',
    '^(42501|P0001)$', 'Authentication required|permission denied');
  perform visibility_test.reject('select visibility_test.send_direct(101, 10)',
    '^42501$', 'row-level security|permission denied');
  if has_function_privilege('public.get_shared_workout(text)', 'EXECUTE') then
    perform visibility_test.assert_true(public.get_shared_workout(visibility_test.token(201)) is not null,
      'active share link');
    perform visibility_test.assert_true(public.get_shared_workout(visibility_test.token(202)) is null,
      'expired share link');
    perform visibility_test.assert_true(public.get_shared_workout(visibility_test.token(203)) is null,
      'revoked share link');
    perform visibility_test.assert_true(public.get_shared_workout(visibility_test.token(206)) is null,
      'archived and revoked share link');
    perform visibility_test.assert_true(public.get_shared_workout(visibility_test.token(207)) is null,
      'deleted share link');
  else
    perform visibility_test.reject('select public.get_shared_workout(visibility_test.token(201))',
      '^42501$', 'permission denied');
  end if;
  if has_function_privilege('public.submit_workout_feedback(text,text,integer,text,integer)', 'EXECUTE') then
    perform visibility_test.assert_true(
      public.submit_workout_feedback(visibility_test.token(201), 'good', 5, null, 0) is not null,
      'active share submission');
    perform visibility_test.reject('select public.submit_workout_feedback(visibility_test.token(201))',
      '^P0001$', 'already been submitted');
    perform visibility_test.reject(
      format('select public.submit_workout_feedback(visibility_test.token(%s))', n),
      '^P0001$', 'not found or expired')
    from unnest(array[202, 203, 206, 207]) n;
  else
    perform visibility_test.reject('select public.submit_workout_feedback(visibility_test.token(201))',
      '^42501$', 'permission denied');
  end if;
end
$$;
rollback;
select visibility_test.check_baseline();
