\set ON_ERROR_STOP on
select visibility_test.check_baseline();
select visibility_test.assert_true(not exists (
  (table visibility_test.program_rpcs_before except all table visibility_test.program_rpcs_now)
  union all
  (table visibility_test.program_rpcs_now except all table visibility_test.program_rpcs_before)
), 'original program RPCs restored');
select visibility_test.assert_true(to_regnamespace('athlete_workout_availability') is null,
  'private helpers removed');
select visibility_test.assert_true(not exists (
  (select * from visibility_test.policies_before except all select * from pg_policies where schemaname = 'public')
  union all
  (select * from pg_policies where schemaname = 'public' except all select * from visibility_test.policies_before)
), 'original policies restored');
