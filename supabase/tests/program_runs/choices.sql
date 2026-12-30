begin;
update run_test.clock set day = '2030-01-14';
insert into public.programs (id,coach_id,name,duration_weeks) values (run_test.id(401),run_test.id(1),'Base plan',2);
insert into public.programs (id,coach_id,name,duration_weeks) values
  (run_test.id(402),run_test.id(1),'Staggered plan',2),(run_test.id(403),run_test.id(1),'Future plan',2);
insert into public.program_days(program_id,week_number,day_of_week,workout_id) values
  (run_test.id(401),1,0,run_test.id(22)), (run_test.id(401),2,0,run_test.id(21));
insert into public.athletes(id,coach_id,full_name)
  select run_test.id(n), run_test.id(1), 'Choice fixture' from generate_series(301,309) n;
select chalkup_runs.add_run(run_test.id(n), p, v.start_on, v.start_on, v.mode)
  from (values (301,'2030-01-07'::date,'ask'), (302,'2030-01-07','ask'), (303,'2030-01-07','ask'),
    (304,'2030-01-07','ask'), (305,'2030-01-07','ask_repeating'), (306,'2029-12-31','ask_repeating'),
    (307,'2030-01-07','ask_repeating'), (308,'2030-01-07','ask'), (309,'2030-01-07','ask')) v(n,start_on,mode)
    cross join public.programs p where p.id = run_test.id(case when n = 306 then 402 else 401 end);
insert into public.workout_feedback(workout_id,athlete_id,completed_date) values
  (run_test.id(22),run_test.id(301),'2030-01-06'), (run_test.id(22),run_test.id(301),'2030-01-07');

set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
create function pg_temp.pick(p_athlete int, p_action text, p_start date default null, p_program int default null) returns jsonb
language sql stable as $$
  select jsonb_build_object('athlete_id',run_test.id(p_athlete),'action',p_action,'start_date',p_start,
    'program_id',run_test.id(p_program),'run_id',head->>'id','version',head->>'version')
  from (select public.get_athlete_program_runs(run_test.id(p_athlete))->'head' head) q
$$;

select run_test.ok((public.get_roster_program_runs(array[run_test.id(302),run_test.id(301)])#>>'{athletes,0,athlete_id}')::uuid = run_test.id(302),
  'batch heads preserve input order');
select run_test.ok(jsonb_array_length(public.get_roster_program_schedule(array[run_test.id(301),run_test.id(302)],'2030-01-14','2030-01-15')->'rows') = 4,
  'batch window includes each requested day per athlete');
select run_test.ok((select count(*) from public.get_athlete_program_schedule(run_test.id(301),'2030-01-06','2030-01-07') s
  where s.due and exists (select 1 from public.workout_feedback f where f.athlete_id = run_test.id(301) and f.completed_date = s.day)) = 2,
  'streak inputs preserve logged dates across pre-ledger and covered days');
select run_test.reject($$select public.get_roster_program_runs(array[run_test.id(301),run_test.id(15)])$$,'PROGRAM_RUN_SCOPE','42501');
select run_test.reject($$select public.get_roster_program_schedule(array[run_test.id(301),run_test.id(15)],'2030-01-14','2030-01-15')$$,'PROGRAM_RUN_SCOPE','42501');
select run_test.reject($$select public.get_roster_program_runs(array[run_test.id(301),run_test.id(301)])$$,'PROGRAM_RUN_INPUT','22023');
select set_config('request.jwt.claim.sub',run_test.id(101)::text,false);
select run_test.reject($$select public.get_roster_program_runs(array[run_test.id(11)])$$,'PROGRAM_RUN_SCOPE','42501');
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);

select public.preview_program_run_choices(jsonb_build_array(
  pg_temp.pick(301,'next','2030-01-21',401) || '{"end_mode":"ask"}',
  pg_temp.pick(302,'next','2030-01-28',401), pg_temp.pick(308,'finish'))) as upcoming \gset
select run_test.ok((:'upcoming'::jsonb#>'{choices,0}') @>
  '{"end_mode":"ask","body":"Next up: Base plan. It starts Monday, Jan 21."}', 'finite repeat copy');
select run_test.ok(:'upcoming'::jsonb#>>'{choices,2,body}' = 'Base plan ends Sunday, Jan 20. Nothing is due after that.', 'before-end finish copy');
select public.commit_program_run_choices((:'upcoming'::jsonb->>'preview_id')::uuid) as upcoming_result \gset
select run_test.ok(public.commit_program_run_choices((:'upcoming'::jsonb->>'preview_id')::uuid) = :'upcoming_result'::jsonb,
  'actual decisions retry without sending again');
select run_test.ok((select count(*) from public.messages where athlete_id in (run_test.id(301),run_test.id(302),run_test.id(308))) = 3,
  'one message per actual decision');
select run_test.ok(public.get_athlete_program_runs(run_test.id(301))->'head' @> '{"starts_on":"2030-01-21","ends_on":"2030-02-03","ask":true}',
  'same-program next Monday starts one round');
select run_test.ok(public.get_athlete_program_runs(run_test.id(302))->'head' @> '{"starts_on":"2030-01-28","ends_on":"2030-02-10","ask":true}',
  'same-program following Monday has a gap and one round');
select run_test.ok((select workout_id = run_test.id(22) from public.get_athlete_program_schedule(run_test.id(301),'2030-01-21','2030-01-21')),
  'same-program restart uses week one');
select run_test.ok(public.get_athlete_program_runs(run_test.id(301)) @>
  '{"current":{"starts_on":"2030-01-07"},"head":{"program_name":"Base plan","starts_on":"2030-01-21","status":"queued"}}',
  'current and head identify separate slots and expose the queued name and start');
select run_test.ok((select workout_name is not null from public.get_athlete_program_schedule(run_test.id(301),'2030-01-21','2030-01-21')),
  'scoped queued workout label is available without workout grants');
select run_test.ok((select workout_name is not null from public.get_athlete_program_schedule(run_test.id(301),'2030-01-07','2030-01-07')),
  'older scheduled workout has a label');
select public.set_athlete_day_overrides(run_test.id(301),'2030-01-14','[{"date":"2030-01-14","day_type":"rest"}]');
select run_test.ok((select source = 'override' and program_day->>'workout_id' = run_test.id(21)::text
  from public.get_athlete_program_schedule(run_test.id(301),'2030-01-14','2030-01-14')),
  'personal override includes the underlying live program cell');
select run_test.reject($$select public.preview_program_run_choices(jsonb_build_array(
  pg_temp.pick(303,'next','2030-01-21',401) || '{"end_mode":"forever"}'))$$,'PROGRAM_RUN_INPUT','22023');
select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(303,'finish')))->>'preview_id' as abandoned \gset
reset role;
update chalkup_runs.previews set created_at = clock_timestamp() - interval '16 minutes' where id = :'abandoned';
set role authenticated;
select run_test.reject(format('select public.commit_program_run_choices(%L)', :'abandoned'), 'PROGRAM_RUN_PREVIEW_EXPIRED','PT409');
select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(303,'next','2030-01-21',403))) as changed_length \gset
select run_test.ok(:'changed_length'::jsonb#>'{choices,0}' @> '{"duration_weeks":2,"next_ends_on":"2030-02-03"}', 'preview includes next program length and end');
update public.programs set duration_weeks = 3 where id = run_test.id(403);
select run_test.reject(format('select public.commit_program_run_choices(%L)', :'changed_length'::jsonb->>'preview_id'), 'PROGRAM_RUN_STALE','PT409');
select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(303,'next','2030-01-21',403))) as removed_target \gset
select public.delete_program(run_test.id(403));
select run_test.reject(format('select public.commit_program_run_choices(%L)', :'removed_target'::jsonb->>'preview_id'), 'PROGRAM_RUN_STALE','PT409');

select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(305,'stop_after_round'),
  pg_temp.pick(306,'stop_after_round'),pg_temp.pick(307,'keep_repeating'))) as settings_preview \gset
select run_test.ok((:'settings_preview'::jsonb#>'{choices,0}') @> '{"finish_date":"2030-01-20","body":null}'
  and (:'settings_preview'::jsonb#>'{choices,1}') @> '{"finish_date":"2030-01-27","body":null}'
  and (:'settings_preview'::jsonb#>'{choices,2}') @> '{"end_mode":"forever","body":null}', 'release settings preview per-athlete dates');
select public.commit_program_run_choices((:'settings_preview'::jsonb->>'preview_id')::uuid) as settings_result \gset
select run_test.ok((select bool_and(value @> '{"message_id":null,"next_run_id":null}')
  from jsonb_array_elements(:'settings_result'::jsonb->'choices')), 'release settings do not create messages or new runs');
select run_test.ok(not exists (select 1 from public.messages where athlete_id in (run_test.id(305),run_test.id(306),run_test.id(307))),
  'no release setting messages persisted');
select run_test.ok(public.get_athlete_program_runs(run_test.id(305))->'head' @>
  '{"ends_on":"2030-01-20","prompt_on":"2030-01-14","ask":true}', 'stop this round prompts in final week');
select run_test.ok(public.get_athlete_program_runs(run_test.id(306))->'head' @>
  '{"ends_on":"2030-01-27","prompt_on":"2030-01-21","ask":true}', 'staggered stop prompts Monday per athlete');
select run_test.ok(public.get_athlete_program_runs(run_test.id(307))->'head' @>
  '{"ends_on":null,"ask":false}', 'keep repeating clears the release prompt');
select run_test.reject($$select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(306,'finish')))$$,'PROGRAM_RUN_NOT_PROMPTED','55000');
update public.programs set duration_weeks = 3 where id = run_test.id(402);
select run_test.ok(public.get_athlete_program_runs(run_test.id(306))->'head' @>
  '{"round_from":"2030-01-14","ends_on":"2030-02-03","prompt_on":"2030-01-28"}', 'resize computes end from the stopped current round');

reset role;
update run_test.clock set day = '2030-01-23';
select chalkup_runs.tick();
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(303,'next','2030-01-28',401),
  pg_temp.pick(304,'finish'),pg_temp.pick(309,'repeat','2030-02-04'))) as ended \gset
select run_test.ok(:'ended'::jsonb#>>'{choices,1,body}' = 'You finished Base plan. Nothing is due right now.', 'already-ended finish copy');
select public.commit_program_run_choices((:'ended'::jsonb->>'preview_id')::uuid);
select run_test.ok(public.get_athlete_program_runs(run_test.id(303))->'head' @>
  '{"starts_on":"2030-01-28","ends_on":"2030-02-10"}', 'ended run can start next Monday without filling the gap');
select run_test.ok(public.get_athlete_program_runs(run_test.id(309))->'head' @>
  '{"starts_on":"2030-02-04","ends_on":"2030-02-17"}', 'ended run can repeat a week later');
select run_test.ok((select source = 'gap' and not due from public.get_athlete_program_schedule(run_test.id(303),'2030-01-21','2030-01-21')),
  'already-ended restart does not create retroactive due dates');
reset role;
update run_test.clock set day = '2027-03-12';
insert into public.athletes(id,coach_id,full_name) values (run_test.id(310),run_test.id(1),'Future start regression');
insert into public.workout_feedback(workout_id,athlete_id,completed_date)
  select run_test.id(22),run_test.id(310),'2027-03-07'::date - i from generate_series(0,55) i;
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
create function pg_temp.future_start_streak() returns bigint language sql as $$
  with calendar as (
    select s.day, s.due, exists (
      select 1 from public.workout_feedback f where f.athlete_id = run_test.id(310) and f.completed_date = s.day
    ) as logged
    from public.get_athlete_program_schedule(run_test.id(310),'2027-01-10','2027-03-11') s
  )
  select count(*) from calendar
  where logged and day > coalesce((select max(day) from calendar where due and not logged), '-infinity'::date)
$$;
select public.assign_athlete_program_run(run_test.id(310),run_test.id(401),'2027-03-13',null,null);
select run_test.ok(pg_temp.future_start_streak() = 56, 'initial queued start preserves the 56-day streak');
update public.athletes set program_started_on = '2027-03-18' where id = run_test.id(310);
select run_test.ok(pg_temp.future_start_streak() = 56
  and (select bool_and(not due) from public.get_athlete_program_schedule(run_test.id(310),'2027-03-08','2027-03-11')),
  'shifting first future start from March 13 to March 18 preserves the 56-day streak');
reset role;
select chalkup_runs.configure('America/La_Paz',false);
set role authenticated;
select run_test.ok(public.get_roster_program_runs(array[run_test.id(303)]) @>
  '{"enabled":false,"calendar_authoritative":true}', 'a pause preserves the released calendar');
select run_test.reject($$select public.preview_program_run_choices(jsonb_build_array(pg_temp.pick(305,'finish')))$$,'PROGRAM_RUN_DISABLED','55000');
reset role;
rollback;
select 'PASS FrontEnd choices, scoped batch reads and date boundaries';
