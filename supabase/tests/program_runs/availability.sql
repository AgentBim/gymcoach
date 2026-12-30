-- Each race owns an isolated athlete, workout and program. The workout is
-- scheduled today and yesterday, so program deletion retains entitlement
-- while a save removing today's cell leaves only the past occurrence.
create function run_test.availability_fixture(p_base integer, p_generated boolean, p_operation text)
returns void language plpgsql as $$
declare
  v_day date := chalkup_runs.today();
  v_program uuid := run_test.id(p_base + 2);
  v_workout uuid := run_test.id(p_base + 3);
begin
  insert into auth.users (id) values (run_test.id(p_base + 1));
  insert into public.programs (id, coach_id, name, duration_weeks)
  values (v_program, run_test.id(1), 'Availability test', 2);
  insert into public.workouts (id, coach_id, name, share_token, program_generated, source_program_id, archived_at)
  values (v_workout, run_test.id(1), 'Availability test', lpad(p_base::text, 64, '0'), p_generated,
    case when p_generated then v_program end,
    case when p_operation in ('restore', 'assignment', 'override', 'offday') then clock_timestamp() end);
  insert into public.athletes (id, coach_id, user_id, full_name, active_program_id, program_started_on)
  values (run_test.id(p_base), run_test.id(1), run_test.id(p_base + 1), 'Availability test',
    case when p_operation not in ('assignment', 'override') then v_program end,
    case when p_operation not in ('assignment', 'override') then v_day - 1 end);
  if p_operation = 'assignment' then
    insert into public.workout_assignments (athlete_id, coach_id, workout_id, assignment_token)
    values (run_test.id(p_base), run_test.id(1), v_workout, lpad((p_base + 1)::text, 64, '0'));
  elsif p_operation = 'override' then
    insert into public.athlete_day_overrides (athlete_id, coach_id, workout_id, date, day_type)
    values (run_test.id(p_base), run_test.id(1), v_workout, v_day - 1, 'training');
  else
    insert into public.program_days (program_id, week_number, day_of_week, workout_id)
    select v_program, w, d, v_workout from generate_series(1, 2) w cross join generate_series(0, 6) d
    where p_operation <> 'offday' or d = extract(isodow from v_day - 1)::integer - 1;
  end if;
end;
$$;
revoke all on function run_test.availability_fixture(integer,boolean,text) from public;

create function run_test.clear_availability_fixtures(p_first integer, p_last integer) returns void
language plpgsql as $$
begin
  delete from public.athletes where id between run_test.id(p_first) and run_test.id(p_last);
  delete from public.workouts where id between run_test.id(p_first + 3) and run_test.id(p_last + 3);
  delete from public.programs where id between run_test.id(p_first + 2) and run_test.id(p_last + 2);
  delete from auth.users where id between run_test.id(p_first + 1) and run_test.id(p_last + 1);
end;
$$;
revoke all on function run_test.clear_availability_fixtures(integer,integer) from public;
