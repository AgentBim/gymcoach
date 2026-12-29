\set ON_ERROR_STOP on

select share_test.ok(to_regnamespace('workout_share_private') is null
  and to_regprocedure('public.issue_scheduled_workout_share(uuid,uuid,date)') is null,
  'rejected migrations leave no new objects');
select share_test.ok((select pg_get_functiondef(proc.oid) = old.definition
  and proc.proacl is not distinct from old.proacl and proc.proowner = old.proowner
  from pg_catalog.pg_proc proc cross join share_test.old_rpc old
  where proc.oid = 'public.submit_workout_feedback(text,text,integer,text,integer)'::regprocedure),
  'rejected migrations preserve the original writer');

\ir ../../supabase/migrations/20261229010000_attribute_shared_workout_feedback.sql

select share_test.ok(
  (select jsonb_agg(to_jsonb(f) order by id) from public.workout_feedback f)
    = (select jsonb_agg(to_jsonb(f) order by id) from share_test.old_feedback f),
  'migration left feedback unchanged');
select share_test.ok(
  (select jsonb_agg(to_jsonb(a) order by id) from public.workout_assignments a)
    = (select jsonb_agg(to_jsonb(a) order by id) from share_test.old_assignments a),
  'migration left assignment links unchanged');
select share_test.ok((select proc.proacl is not distinct from old.proacl and proc.proowner = old.proowner
  from pg_catalog.pg_proc proc cross join share_test.old_rpc old
  where proc.oid = 'public.submit_workout_feedback(text,text,integer,text,integer)'::regprocedure),
  'existing RPC owner and ACL preserved');
select share_test.ok(not has_schema_privilege('anon', 'workout_share_private', 'usage')
  and not has_schema_privilege('authenticated', 'workout_share_private', 'usage')
  and not has_schema_privilege('service_role', 'workout_share_private', 'usage'),
  'internal bindings are private');

set role authenticated;
select set_config('request.jwt.claim.sub', share_test.id(4)::text, false);
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-08')$$, 'Workout is unavailable');
-- Bearer compatibility applies even if a different athlete is signed in.
select public.submit_workout_feedback(lpad('22', 64, '0'), 'good', 6, '  Generic note  ') as generic_feedback \gset
select share_test.ok(not exists (select 1 from public.workout_feedback where id = :'generic_feedback'), 'foreign athlete cannot read feedback');
select set_config('request.jwt.claim.sub', share_test.id(2)::text, false);
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-08')$$, 'Workout is unavailable');
select share_test.ok(not exists (select 1 from public.workout_feedback where id = :'generic_feedback'), 'foreign coach cannot read feedback');
select set_config('request.jwt.claim.sub', share_test.id(3)::text, false);
select share_test.ok((select athlete_id = share_test.id(11) and athlete_name = 'Athlete A'
  and completed_date is null and notes = 'Generic note' and completion_snapshot is null
  from public.workout_feedback where id = :'generic_feedback'), 'rightful athlete reads authoritative generic attribution');
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-08')$$, 'Workout is unavailable');

select set_config('request.jwt.claim.sub', share_test.id(1)::text, false);
select share_test.ok(exists (select 1 from public.workout_feedback where id = :'generic_feedback'), 'own coach reads attributed feedback');
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(12), share_test.id(21), '2030-01-08')$$, 'Athlete is unavailable');
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(20), '2029-12-31')$$, 'The scheduled occurrence is unavailable');
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(30), '2030-01-15')$$, 'The scheduled occurrence is unavailable');
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(22), '2030-01-03')$$, 'This workout already has an assignment for this athlete');
select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-22') as scheduled_token \gset
select share_test.ok(public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-22') = :'scheduled_token', 'issuance retry returns original link');
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-08')$$, 'This workout already has an assignment for this athlete');
select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(31), '2030-01-16') as override_token \gset
select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(32), '2030-01-17') as pre_rotation_token \gset
reset role;

update public.program_days set workout_id = share_test.id(30)
  where program_id = share_test.id(40) and week_number = 2 and day_of_week = 1;
update public.athlete_day_overrides set day_type = 'rest', workout_id = null where date = '2030-01-16';
update public.workout_assignments set assignment_token = repeat('b', 64) where workout_id = share_test.id(32);

set role anon;
select set_config('request.jwt.claim.sub', '', false);
select share_test.reject($$select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(21), '2030-01-22')$$, 'permission denied%', '42501');
select share_test.reject('select * from workout_share_private.occurrences', 'permission denied%', '42501');
select share_test.reject('select * from public.workout_feedback', 'permission denied%', '42501');
select share_test.ok(public.get_shared_workout(:'scheduled_token') -> 'workout' ->> 'id' = share_test.id(21)::text, 'scheduled token opens through the existing read RPC');
select share_test.ok(public.get_shared_workout(:'pre_rotation_token') is null, 'rotated-out URL no longer opens');
select share_test.ok(public.get_shared_workout(repeat('b', 64)) -> 'workout' ->> 'id' = share_test.id(32)::text,
  'replacement URL opens the same workout after rotation');
select share_test.reject(format('select public.submit_workout_feedback(%L)', :'pre_rotation_token'), 'Assignment not found or expired');
select share_test.reject($$select public.submit_workout_feedback('bad-token')$$, 'Invalid assignment token');
select share_test.reject(format('select public.submit_workout_feedback(%L)', lpad(n::text, 64, '0')), 'Assignment not found or expired')
  from unnest(array[23, 24, 25, 28, 29]) n;
select share_test.reject($$select public.submit_workout_feedback(lpad('26', 64, '0'))$$, 'Feedback has already been submitted for this assignment');
select share_test.reject(format('select public.submit_workout_feedback(%L, %L)', :'scheduled_token', 'invalid'), 'Invalid rating');
select public.submit_workout_feedback(:'scheduled_token') as scheduled_feedback \gset
select share_test.reject(format('select public.submit_workout_feedback(%L)', :'scheduled_token'), 'Feedback has already been submitted for this assignment');
select public.submit_workout_feedback(:'override_token') as override_feedback \gset
select public.submit_workout_feedback(repeat('b', 64)) as rotated_feedback \gset
reset role;

select share_test.ok((select completed_date = '2030-01-22' and athlete_id = share_test.id(11)
  from public.workout_feedback where id = :'scheduled_feedback'), 'cyclic program occurrence survives a schedule edit');
select share_test.ok((select completed_date = '2030-01-16' and athlete_id = share_test.id(11)
  from public.workout_feedback where id = :'override_feedback'), 'override occurrence survives a schedule edit');
select share_test.ok((select completed_date is null and athlete_id = share_test.id(11)
  from public.workout_feedback where id = :'rotated_feedback'), 'generic rotation does not inherit an occurrence');

-- Preserve an unsubmitted scheduled URL across the undo exercise.
insert into public.athlete_day_overrides (athlete_id, coach_id, date, day_type, workout_id)
  values (share_test.id(11), share_test.id(1), '2030-01-19', 'training', share_test.id(33));
set role authenticated;
select set_config('request.jwt.claim.sub', share_test.id(1)::text, false);
select public.issue_scheduled_workout_share(share_test.id(11), share_test.id(33), '2030-01-19') as undo_token \gset
reset role;
