insert into public.programs(id,coach_id,name,duration_weeks) values (run_test.id(3300),run_test.id(1),'Large roster',2);
insert into public.program_days(program_id,week_number,day_of_week,workout_id) values
  (run_test.id(3300),1,0,run_test.id(22)), (run_test.id(3300),2,0,run_test.id(22));
insert into public.athletes(id,coach_id,full_name)
  select run_test.id(n),run_test.id(1),'Load fixture' from generate_series(3301,3500) n;
select chalkup_runs.add_run(run_test.id(n), p, chalkup_runs.today()-365, chalkup_runs.today()-365, 'forever')
from generate_series(3301,3400) n cross join public.programs p where p.id = run_test.id(3300);
set role authenticated;
select set_config('request.jwt.claim.sub',run_test.id(1)::text,false);
select run_test.ok(jsonb_array_length(public.get_roster_program_runs(array(select run_test.id(n)
  from generate_series(3301,3500) n))->'athletes') = 200, 'full batch roster');
select run_test.ok((select count(*) from (values (1825,926), (925,26), (25,0)) slices(first_offset,last_offset)
  cross join lateral public.get_athlete_program_schedule(run_test.id(3301),
  public.program_run_business_date()-slices.first_offset,public.program_run_business_date()-slices.last_offset)) = 1826,'paged five-year schedule');
select run_test.reject($$select * from public.get_athlete_program_schedule(run_test.id(3301),
  public.program_run_business_date()-900,public.program_run_business_date())$$,'PROGRAM_RUN_RANGE','22023');
