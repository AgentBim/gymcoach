create schema run_test;
grant usage on schema run_test to authenticated, anon;
create function run_test.id(p_number int) returns uuid language sql immutable as $$
  select ('87400000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid
$$;
create function run_test.ok(p_ok boolean, p_note text) returns void language plpgsql as $$
begin
  if p_ok is distinct from true then raise exception 'Assertion failed: %', p_note; end if;
end;
$$;
create function run_test.reject(p_sql text, p_message text, p_state text default null) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'Expected error: %', p_message;
exception when others then
  if sqlerrm not like p_message or (p_state is not null and sqlstate <> p_state) then raise; end if;
end;
$$;

create table run_test.clock (day date not null, local_time time not null default '12:00');
insert into run_test.clock (day) values ('2030-01-13');
create table run_test.previews (key text primary key, id uuid not null);
grant select, insert on run_test.previews to authenticated;
create function run_test.preview_id(p_key text) returns uuid language sql stable as $$
  select id from run_test.previews where key = p_key
$$;

insert into auth.users(id) select run_test.id(n) from unnest(array[1,2,101,102,103,104,105,106,107,108,109]) n;
insert into public.coaches(id,full_name,email) values
  (run_test.id(1),'Synthetic Coach A','coach-a@example.test'), (run_test.id(2),'Synthetic Coach B','coach-b@example.test');
insert into public.programs(id,coach_id,name,duration_weeks) values
  (run_test.id(40),run_test.id(1),'Two weeks',2), (run_test.id(41),run_test.id(1),'One week',1),
  (run_test.id(42),run_test.id(2),'Foreign plan',1), (run_test.id(43),run_test.id(1),'Alternate',2);

insert into public.athletes(id,coach_id,user_id,full_name,active_program_id,program_started_on) values
  (run_test.id(11),run_test.id(1),run_test.id(101),'Boundary',run_test.id(40),'2030-01-09'),
  (run_test.id(12),run_test.id(1),run_test.id(102),'Near end',run_test.id(41),'2030-01-08'),
  (run_test.id(13),run_test.id(1),run_test.id(103),'Repeating',run_test.id(41),'2029-12-24'),
  (run_test.id(14),run_test.id(1),run_test.id(104),'Never assigned',null,null),
  (run_test.id(15),run_test.id(2),run_test.id(105),'Other coach',run_test.id(42),'2030-01-01'),
  (run_test.id(16),run_test.id(1),run_test.id(106),'No historic anchor',run_test.id(43),null),
  (run_test.id(17),run_test.id(1),run_test.id(107),'Second boundary',run_test.id(40),'2030-01-10'),
  (run_test.id(18),run_test.id(1),run_test.id(108),'New assignment',null,null),
  (run_test.id(19),run_test.id(1),run_test.id(109),'New forever',null,null);

insert into public.workouts(id,coach_id,name,share_token,program_generated,source_program_id) values
  (run_test.id(21),run_test.id(1),'Synthetic original',lpad('21',64,'0'),true,run_test.id(40)),
  (run_test.id(22),run_test.id(1),'Synthetic alternate',lpad('22',64,'0'),false,null),
  (run_test.id(23),run_test.id(2),'Synthetic foreign',lpad('23',64,'0'),false,null);
insert into public.exercises(id,coach_id,name,description,muscle_group,difficulty,is_custom)
  values (run_test.id(51),null,'Shared exercise','Test exercise','Arms','Easy',false),
         (run_test.id(52),run_test.id(1),'Custom exercise','Test exercise','Arms','Easy',true);
insert into public.workout_exercises(id,workout_id,exercise_id,position,sets,reps,rest_seconds)
  values (run_test.id(61),run_test.id(21),run_test.id(51),0,3,10,30);
insert into public.program_days(program_id,week_number,day_of_week,workout_id)
  select run_test.id(40), w, d, run_test.id(21) from generate_series(1,2) w cross join unnest(array[0,2,5,6]) d;
insert into public.program_days(program_id,week_number,day_of_week,workout_id) values
  (run_test.id(41),1,0,run_test.id(22)), (run_test.id(42),1,0,run_test.id(23)),
  (run_test.id(43),1,0,run_test.id(22)), (run_test.id(43),2,0,run_test.id(22));
insert into public.workout_feedback(id,workout_id,athlete_id,completed_date)
  values (run_test.id(71),run_test.id(21),run_test.id(11),'2030-01-09');
