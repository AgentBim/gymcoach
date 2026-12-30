select run_test.ok(to_regprocedure('public.get_athlete_program_runs(uuid)') is null, 'new APIs removed');
select run_test.ok(not exists (select 1 from chalkup_runs_retired_20261229040000.original_functions o
  where o.definition is distinct from pg_get_functiondef(o.signature::regprocedure)), 'exact original function definitions restored');
select run_test.ok(not exists (select 1 from chalkup_runs_retired_20261229040000.original_policies o
  left join pg_policy p on p.polname = o.name and p.polrelid = 'public.workout_feedback'::regclass
  where o.predicate is distinct from pg_get_expr(p.polwithcheck,p.polrelid)), 'exact draft policy restored');
select run_test.ok(not exists (select 1 from pg_trigger
  where tgname in ('program_run_workouts_write_lock','program_run_workout_assignments_write_lock',
    'program_run_workout_exercises_write_lock','program_run_workout_prehab_write_lock')), 'availability writer triggers removed');
select run_test.ok(not has_schema_privilege('authenticated','chalkup_runs_retired_20261229040000','usage'), 'archived ledger remains private');
select run_test.ok((select count(*) from chalkup_runs_retired_20261229040000.days) > 0, 'archived due dates retained');
select run_test.ok((select count(*) from public.messages where sender = 'system') = 5, 'system messages retained');
select run_test.ok((select count(*) from public.workout_feedback where workout_id = run_test.id(21)) = 3, 'prior and newer feedback retained');
select 'PASS independent undo';
