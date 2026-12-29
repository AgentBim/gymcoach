\set ON_ERROR_STOP on

create table share_test.before_undo as select * from public.workout_feedback;
create table share_test.assignments_before_undo as select * from public.workout_assignments;
select assignment_token as undo_token from public.workout_assignments
where workout_id = share_test.id(33) \gset
\ir ../../supabase/rollback/20261229010000_attribute_shared_workout_feedback.sql

select share_test.ok(to_regnamespace('workout_share_private') is null
  and to_regprocedure('public.issue_scheduled_workout_share(uuid,uuid,date)') is null, 'undo removes new objects');
select share_test.ok((select pg_get_functiondef(proc.oid) = old.definition
  and proc.proacl is not distinct from old.proacl and proc.proowner = old.proowner
  from pg_catalog.pg_proc proc cross join share_test.old_rpc old
  where proc.oid = 'public.submit_workout_feedback(text,text,integer,text,integer)'::regprocedure),
  'undo restores previous RPC body, owner and ACL');
select share_test.ok(
  (select jsonb_agg(to_jsonb(f) order by id) from public.workout_feedback f)
    = (select jsonb_agg(to_jsonb(f) order by id) from share_test.before_undo f),
  'undo preserved all feedback');
select share_test.ok(
  (select jsonb_agg(to_jsonb(a) order by id) from public.workout_assignments a)
    = (select jsonb_agg(to_jsonb(a) order by id) from share_test.assignments_before_undo a),
  'undo preserved all links');
select share_test.ok((select count(*) = 1 from public.workout_feedback
  where assignment_id = share_test.id(127) and athlete_id = share_test.id(11) and completed_date is null
    and notes = 'winner'), 'concurrent writes produced exactly the winning row');

set role anon;
select share_test.ok(public.get_shared_workout(:'undo_token') -> 'workout' ->> 'id' = share_test.id(33)::text,
  'issued link still opens after undo');
select public.submit_workout_feedback(:'undo_token') as after_undo \gset
select share_test.reject(format('select public.submit_workout_feedback(%L)', :'undo_token'),
  'Feedback has already been submitted for this assignment');
reset role;
select share_test.ok((select athlete_id is null and completed_date is null
  from public.workout_feedback where id = :'after_undo'), 'undo restores legacy submission behavior');
