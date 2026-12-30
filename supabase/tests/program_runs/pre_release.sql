begin;
set local timezone = 'UTC';
create or replace function chalkup_runs.event_time() returns timestamptz language sql stable set search_path = '' as $$
  select '2030-01-14 01:00+00'::timestamptz
$$;
select chalkup_runs.configure('America/La_Paz', false);
select run_test.ok(chalkup_runs.today() = '2030-01-13' and public.program_run_edit_date(null) = '2030-01-14',
  'gated calendar distinguishes the business day and legacy validation date');
insert into public.programs(id,coach_id,name,duration_weeks) values (run_test.id(451),run_test.id(1),'Legacy rotations',2);
insert into public.program_days(program_id,week_number,day_of_week,workout_id)
  select run_test.id(451), w, d, run_test.id(22) from generate_series(1,2) w cross join unnest(array[0,6]) d;
insert into public.athletes(id,coach_id,full_name,active_program_id,program_started_on) values
  (run_test.id(452),run_test.id(1),'Repeater',run_test.id(451),'2029-09-12'),
  (run_test.id(453),run_test.id(1),'Override',run_test.id(451),'2029-09-12'),
  (run_test.id(454),run_test.id(1),'Move',run_test.id(451),'2029-09-12'),
  (run_test.id(455),run_test.id(1),'Missing date',run_test.id(451),null),
  (run_test.id(456),run_test.id(1),'Roster change',null,null);
insert into public.schedule_requests(id,coach_id,athlete_id,from_date,to_date)
  values (run_test.id(457),run_test.id(1),run_test.id(454),'2030-01-13','2030-01-15');

set local role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,true);
select public.save_program_with_options(run_test.id(451),'Still repeats',null,3,'[]',
  (select jsonb_agg(jsonb_build_object('week',w,'day',d,'day_type','training','workout_id',run_test.id(22)))
    from generate_series(1,3) w cross join unnest(array[0,6]) d), '2030-01-13','now','keep');
select public.save_program_with_options(run_test.id(451),'Shorter, still repeats',null,1,'[]',
  (select jsonb_agg(jsonb_build_object('week',1,'day',d,'day_type','training','workout_id',run_test.id(22)))
    from unnest(array[0,6]) d), '2030-01-13','now','keep');
update public.athletes set program_started_on = '2029-10-03' where id = run_test.id(453);
select public.assign_program_roster(run_test.id(451),'2029-10-04',jsonb_build_array(
  jsonb_build_object('id',run_test.id(452),'previous_program',run_test.id(451),'previous_start','2029-09-12','assigned',true),
  jsonb_build_object('id',run_test.id(456),'assigned',true)));
select run_test.ok((select active_program_id = run_test.id(451) and program_started_on = '2029-10-03'
  from public.athletes where id = run_test.id(453)), 'multi-cycle start shift works before release');
select run_test.ok((select count(*) from public.athletes where id in (run_test.id(452),run_test.id(456))
  and program_started_on = '2029-10-04') = 2, 'legacy mixed roster with historic start dates works before release');

update public.athletes set active_program_id = null where id = run_test.id(455);
update public.athletes set active_program_id = run_test.id(451), program_started_on = null where id = run_test.id(455);
select run_test.ok(public.get_athlete_program_runs(run_test.id(455))->>'state' = 'pre_ledger', 'legacy undo restores assignment without a date');
select public.set_athlete_day_overrides(run_test.id(453),'2030-01-13','[{"date":"2030-01-13","day_type":"rest"}]');
select run_test.reject($$select public.set_athlete_day_overrides(run_test.id(453),'2030-01-11','[]')$$,'Invalid date');
select run_test.reject($$select public.resolve_schedule_request(run_test.id(457),'approve',run_test.id(22),'2030-01-11')$$,'Invalid date');
select public.resolve_schedule_request(run_test.id(457),'approve',run_test.id(22),'2030-01-13');
select run_test.ok(exists(select 1 from public.athlete_day_overrides where athlete_id = run_test.id(454)
  and date = '2030-01-15' and workout_id = run_test.id(22)), 'Sunday move works Monday UTC');
select public.save_program_with_options(run_test.id(451),'Sunday only',null,1,'[]','[]','2030-01-13','next','keep');
select run_test.ok(exists(select 1 from public.athlete_day_overrides where athlete_id = run_test.id(456)
  and date = '2030-01-13' and workout_id = run_test.id(22)) and not exists(select 1 from public.athlete_day_overrides
  where athlete_id = run_test.id(456) and date > '2030-01-13'), 'Sunday leave-this-week does not retain Monday');
select run_test.ok(exists(select 1 from public.athlete_day_overrides where athlete_id = run_test.id(453)
  and date = '2030-01-13' and day_type = 'rest'), 'Sunday personal override remains');
rollback;
select 'PASS legacy edits before first release';
