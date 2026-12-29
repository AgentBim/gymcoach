select run_test.ok(not (select enabled from chalkup_runs.settings), 'endings gated after migration');
select run_test.ok(not has_schema_privilege('authenticated','chalkup_runs','usage'), 'ledger excludes authenticated table access');
select run_test.ok(not has_function_privilege('anon','public.get_athlete_program_runs(uuid)','execute'), 'anonymous read denied');

-- Exercise the actual timezone helper once, then fix the clock in this
-- disposable database only to cross dates without changing the host clock.
select run_test.reject($$select chalkup_runs.configure('Invalid/Zone',false)$$,'PROGRAM_RUN_TIMEZONE','22023');
select chalkup_runs.configure('America/La_Paz',false);
select run_test.ok(chalkup_runs.today() = (statement_timestamp() at time zone 'America/La_Paz')::date, 'configured timezone');
select run_test.reject($$select chalkup_runs.configure('America/La_Paz',true)$$,'PROGRAM_RUN_SCHEDULER','55000');
create or replace function chalkup_runs.event_time() returns timestamptz language sql stable set search_path = '' as $$
  select (day + local_time) at time zone 'America/La_Paz' from run_test.clock
$$;

set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select run_test.ok((select due from public.get_athlete_program_schedule(run_test.id(11),'2030-01-21','2030-01-21')),
  'gate preserves repeat past proposed end');
select run_test.ok(public.get_athlete_program_runs(run_test.id(16)) @>
  '{"state":"pre_ledger","history_from":null,"enabled":false,"calendar_authoritative":false}',
  'pre-release missing history is distinct from never assigned');
select run_test.ok(public.get_roster_program_runs(array[run_test.id(11),run_test.id(16)]) @>
  '{"enabled":false,"calendar_authoritative":false}', 'coach batch signals legacy reads before first enable');
select run_test.reject($$select public.preview_program_run_choices('[]')$$,'PROGRAM_RUN_DISABLED','55000');
select run_test.reject($$select public.assign_athlete_program_run(run_test.id(18),run_test.id(43),'2030-01-16',null,null)$$,
  'PROGRAM_RUN_DISABLED','55000');
reset role;
select chalkup_runs.tick();
select run_test.ok((chalkup_runs.configure('America/La_Paz',true)->'release_counts') =
  '{"finite":2,"ask_repeating":4,"unassigned":3}'::jsonb, 'cohort counts at seven-day boundary');

set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select run_test.ok((public.get_athlete_program_runs(run_test.id(11))#>>'{head,ends_on}')::date = '2030-01-20',
  'Wednesday start shares Sunday end');
select run_test.ok((public.get_athlete_program_runs(run_test.id(11))#>>'{head,prompt_on}')::date = '2030-01-14', 'Monday prompt');
select run_test.ok(not (select due from public.get_athlete_program_schedule(run_test.id(11),'2030-01-07','2030-01-07')), 'short first week');
select run_test.ok(public.get_athlete_program_runs(run_test.id(11)) @>
  '{"history_from":"2030-01-09","calendar_authoritative":true}', 'explicit first coverage boundary');
select run_test.ok((select due and source = 'pre_ledger' from public.get_athlete_program_schedule(run_test.id(11),'2030-01-06','2030-01-06')),
  'older days preserve the legacy free-day streak rule');
select run_test.ok((public.get_athlete_program_runs(run_test.id(12))#>'{head,ends_on}') = 'null'::jsonb, 'near-end release repeats');
select run_test.ok((public.get_athlete_program_runs(run_test.id(13))#>'{head,ends_on}') = 'null'::jsonb, 'already repeating stays repeating');
select run_test.ok((public.get_athlete_program_runs(run_test.id(16))->'head') @>
  '{"starts_on":"2030-01-13","covers_from":"2030-01-13","ends_on":null,"effective_end":null,"ask":true,"prompt_on":null}',
  'missing historic anchor is initialized as repeating and promptable');
select run_test.ok((select due from public.get_athlete_program_schedule(run_test.id(16),'2030-01-21','2030-01-21')),
  'repeating athlete with no historic anchor stays due after the inferred cycle');
select run_test.ok((public.get_athlete_program_runs(run_test.id(14))->>'state') = 'never_assigned', 'no program remains free');
select run_test.ok((select due from public.get_athlete_program_schedule(run_test.id(14),'2030-01-07','2030-01-07')), 'legacy free due behavior');
select run_test.ok(not (select due from public.get_athlete_program_schedule(run_test.id(11),'2030-01-21','2030-01-21')), 'after-end program day is off');
select run_test.reject($$select public.get_athlete_program_runs(run_test.id(15))$$,'PROGRAM_RUN_SCOPE','42501');
select run_test.reject($$select public.assign_athlete_program_run(run_test.id(18), run_test.id(42), '2030-01-16',null,null)$$,'PROGRAM_RUN_PROGRAM','42501');
select run_test.ok((public.assign_athlete_program_run(run_test.id(19), run_test.id(43), '2030-01-13',null,null,'forever')->'ends_on') = 'null', 'explicit forever');

select public.assign_program_roster(run_test.id(43),'2030-01-16',jsonb_build_array(jsonb_build_object('id',run_test.id(18),'assigned',true)));
select run_test.ok((public.get_athlete_program_runs(run_test.id(18))#>>'{head,ends_on}')::date = '2030-01-27', 'legacy roster creates run');
select run_test.ok(public.get_athlete_program_runs(run_test.id(18)) @>
  '{"state":"queued","tracking_from":"2030-01-13","history_from":"2030-01-16"}', 'queued assignment records tracking and first coverage separately');
select run_test.ok((select source = 'gap' and not due from public.get_athlete_program_schedule(run_test.id(18),'2030-01-14','2030-01-14')),
  'queued assignment creates no due day before coverage');
update public.athletes set program_started_on = '2030-01-22' where id = run_test.id(18);
select run_test.ok((public.get_athlete_program_runs(run_test.id(18))#>>'{head,ends_on}')::date = '2030-02-03', 'legacy start edit recomputes');
update public.programs set duration_weeks = 3 where id = run_test.id(43);
select run_test.ok((public.get_athlete_program_runs(run_test.id(18))#>>'{head,ends_on}')::date = '2030-02-10', 'length edit recomputes');
select run_test.reject($$update public.athletes set program_started_on = '2029-12-03' where id = run_test.id(18)$$,'PROGRAM_RUN_RETROACTIVE','22023');

create function pg_temp.choice(p_athlete int, p_action text, p_program int default null, p_start date default null) returns jsonb
language sql stable as $$
  select jsonb_build_object('athlete_id', run_test.id(p_athlete), 'action', p_action, 'program_id', run_test.id(p_program),
    'start_date', p_start, 'run_id', current_run->>'id', 'version', current_run->>'version')
  from (select public.get_athlete_program_runs(run_test.id(p_athlete))->'head' current_run) q
$$;

select run_test.reject($$select public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(11,'finish')))$$,
  'PROGRAM_RUN_NOT_PROMPTED','55000');
select run_test.ok(public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(16,'repeat')))->'choices'->0->>'action' = 'repeat',
  'coach can act on the unanchored cohort on release day');
reset role;
update run_test.clock set day = '2030-01-14';
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select run_test.reject($$select public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(11,'finish'),
  jsonb_build_object('athlete_id',run_test.id(15),'action','finish')))$$,'PROGRAM_RUN_SCOPE','42501');
select run_test.ok((select count(*) from public.messages) = 0,'foreign athlete rolls group preview back');
select public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(11,'next',43,'2030-01-21'),
  pg_temp.choice(17,'finish'))) as group_preview \gset
select run_test.ok((select count(*) from public.messages) = 0,'preview sends nothing');
select public.commit_program_run_choices((:'group_preview'::jsonb->>'preview_id')::uuid) as group_commit \gset
select run_test.ok(public.commit_program_run_choices((:'group_preview'::jsonb->>'preview_id')::uuid) = :'group_commit'::jsonb,'exact retry');
select run_test.ok((select count(*) from public.messages m where m.sender = 'system' and m.body in
  (select value->>'body' from jsonb_array_elements(:'group_preview'::jsonb->'choices'))) = 2, 'exactly two previewed messages');
select run_test.reject($$select public.assign_athlete_program_run(run_test.id(11),run_test.id(40),'2030-01-28',
  (public.get_athlete_program_runs(run_test.id(11))#>>'{head,id}')::uuid,
  (public.get_athlete_program_runs(run_test.id(11))#>>'{head,version}')::integer)$$,'PROGRAM_RUN_QUEUE_FULL','23514');

reset role;
update run_test.clock set day = '2030-01-20';
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(107)::text,false);
select public.create_schedule_request('2030-01-20','2030-01-22') as request_id \gset
select run_test.reject($$select public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(17,'finish')))$$,'PROGRAM_RUN_SCOPE','42501');
select run_test.reject($$select public.get_athlete_program_schedule(run_test.id(11),'2030-01-20','2030-01-20')$$,'PROGRAM_RUN_SCOPE','42501');
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select public.resolve_schedule_request(:'request_id','approve',run_test.id(21),'2030-01-20');
select run_test.ok((select due and source = 'override' from public.get_athlete_program_schedule(run_test.id(17),'2030-01-22','2030-01-22')),
  'move after end creates personal due day');
select run_test.ok(not (select due from public.get_athlete_program_schedule(run_test.id(17),'2030-01-20','2030-01-20')), 'source rest wins');
reset role;

update run_test.clock set day = '2030-01-21';
select run_test.ok(chalkup_runs.tick() = 1, 'successor activates without a client');
select run_test.ok(chalkup_runs.tick() = 0, 'activation is once only');
select run_test.ok((select active_program_id = run_test.id(43) from public.athletes where id = run_test.id(11)), 'legacy projection moves on start');
select run_test.ok((select active_program_id is null from public.athletes where id = run_test.id(17)), 'legacy pointer cleared on finish');
update public.workouts set archived_at = clock_timestamp() where id = run_test.id(21);

set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(101)::text,false);
select run_test.ok((select workout_id = run_test.id(21) and due from public.get_athlete_program_schedule(run_test.id(11),'2030-01-19','2030-01-19')),
  'historical due day survives activation');
select run_test.ok(exists (select 1 from public.workouts where id = run_test.id(21))
  and exists (select 1 from public.workout_exercises where id = run_test.id(61)),
  'archived late workout and prescription are readable after replacement');
select public.submit_athlete_workout_feedback(run_test.id(21),p_completed_date=>'2030-01-19') as late_feedback \gset
select run_test.reject($$select public.submit_athlete_workout_feedback(run_test.id(21),p_completed_date=>'2030-01-18')$$,'Workout is no longer available%');
select run_test.reject($$select public.submit_athlete_workout_feedback(run_test.id(21),p_completed_date=>'2030-01-21')$$,'Workout is no longer available%');
select run_test.reject($$insert into public.workout_feedback(workout_id,athlete_id,completed_date)
  values (run_test.id(21),run_test.id(11),'2030-01-21')$$,'%row-level security%','42501');
select run_test.ok(public.program_run_feedback_allowed(run_test.id(11),run_test.id(21),'2030-01-19'),
  'the direct insert policy accepts the archived scheduled date');
begin;
insert into public.workout_feedback(workout_id,athlete_id,completed_date)
  values (run_test.id(21),run_test.id(11),'2030-01-19');
rollback;
select public.submit_athlete_workout_feedback_v2(run_test.id(21),run_test.id(81),jsonb_build_object('version',1,'items',jsonb_build_array(
  jsonb_build_object('group','main','row_id',run_test.id(61),'exercise_id',run_test.id(51),'prescribed_sets',3,'completed_sets',3,
    'reps',10,'duration_seconds',null,'rest_seconds',30))),p_completed_date=>'2030-01-20') as v2_id \gset
reset role;
update public.workout_exercises set exercise_id = run_test.id(52) where id = run_test.id(61);
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(101)::text,false);
select run_test.ok(exists (select 1 from public.workout_exercises where id = run_test.id(61))
  and not exists (select 1 from public.exercises where id = run_test.id(52)),
  'entitled late workout prescription row does not extend custom exercise permissions');
select run_test.reject($$select public.submit_athlete_workout_feedback_v2(run_test.id(21),run_test.id(82),
  '{"version":1,"items":[]}',p_completed_date=>'2030-01-20')$$,'This workout has no exercises to log');
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select run_test.ok(public.get_athlete_program_runs(run_test.id(17))->>'state' = 'finished','finished differs from never assigned');
select public.save_program_with_options(run_test.id(40),'Edited after close',null,1,'[]','[]','2030-01-21','next','reset');
select run_test.ok((select due and source = 'override' from public.get_athlete_program_schedule(run_test.id(17),'2030-01-22','2030-01-22')),
  'program save does not rewrite post-end personal moves');
select public.delete_program(run_test.id(40));
select run_test.ok((select due from public.get_athlete_program_schedule(run_test.id(11),'2030-01-19','2030-01-19')),
  'template deletion preserves immutable due dates');
select run_test.ok((select count(*) from public.workout_feedback where id in (run_test.id(71),:'late_feedback',:'v2_id')) = 3,'deletion preserves feedback');
reset role;

update run_test.clock set day = '2030-01-26', local_time = '23:59';
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(101)::text,false);
select run_test.ok(public.submit_athlete_workout_feedback_v2(run_test.id(21),run_test.id(81),null,p_completed_date=>'2030-01-20') = :'v2_id',
  'same v2 retry after the cutoff returns original');
select run_test.ok(not exists (select 1 from public.workouts where id = run_test.id(21)), 'expired late read entitlement does not expose an archived workout');
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select public.get_athlete_program_runs(run_test.id(19))#>>'{head,id}' as undo_run \gset
update public.athletes set active_program_id = null, program_started_on = null where id = run_test.id(19);
select run_test.ok((public.get_athlete_program_runs(run_test.id(19))#>>'{head,closed_at}')::timestamptz = '2030-01-27 03:59+00',
  'closure timestamp uses the same clock as the business date');
update public.athletes set active_program_id = run_test.id(43), program_started_on = '2030-01-13' where id = run_test.id(19);
select run_test.ok(public.get_athlete_program_runs(run_test.id(19))#>>'{head,id}' = :'undo_run', 'legacy removal undo restores original run');
update public.athletes set active_program_id = null, program_started_on = null where id = run_test.id(19);
reset role;
update run_test.clock set day = '2030-01-27', local_time = '00:01';
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
update public.athletes set active_program_id = run_test.id(43), program_started_on = '2030-01-13' where id = run_test.id(19);
select run_test.ok((public.get_athlete_program_runs(run_test.id(19))->'head') @>
  '{"covers_from":"2030-01-27","starts_on":"2030-01-13"}'
  and public.get_athlete_program_runs(run_test.id(19))#>>'{head,id}' <> :'undo_run',
  'after business midnight the legacy write creates a new run even on the same UTC date');
select run_test.ok((select source = 'gap' and not due from public.get_athlete_program_schedule(run_test.id(19),'2030-01-26','2030-01-26')),
  'next-day legacy reassignment preserves the uncovered date');
reset role;
update run_test.clock set day = '2030-01-29', local_time = '12:00';
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select run_test.reject($$update public.programs set duration_weeks = 1 where id = run_test.id(43)$$,'PROGRAM_RUN_RETROACTIVE','22023');
insert into run_test.previews select 'winner', (public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(12,'finish')))->>'preview_id')::uuid;
insert into run_test.previews select 'stale', (public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(12,'repeat')))->>'preview_id')::uuid;
insert into run_test.previews select 'retry', (public.preview_program_run_choices(jsonb_build_array(pg_temp.choice(13,'repeat')))->>'preview_id')::uuid;
select 'PASS program runs contract';
