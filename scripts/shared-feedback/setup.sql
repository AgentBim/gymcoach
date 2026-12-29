\set ON_ERROR_STOP on

-- Use only in the fresh, isolated PostgreSQL cluster described in the handoff.
do $$
begin
  if current_database() <> 'chalkup_share_test'
    or to_regnamespace('auth') is not null
    or exists (select 1 from pg_class where relnamespace = 'public'::regnamespace)
  then raise exception 'Expected an empty chalkup_share_test database'; end if;
end;
$$;

\ir ../media/fixtures/baseline.sql
\ir ../../supabase/rollback/20261229010000_attribute_shared_workout_feedback.sql

-- Bring only the exercised parts of the older test fixture up to the
-- supplied catalog. The migration ledger and unrelated DDL are omitted.
alter table public.workout_assignments add unique (assignment_token);
alter table public.workouts add column archived_at timestamptz;
alter table public.workout_feedback alter column id set default gen_random_uuid();
alter table public.workout_feedback add column completion_snapshot jsonb, add column submission_id uuid;
create unique index workout_feedback_assignment_once_key
  on public.workout_feedback (assignment_id) where assignment_id is not null;
create unique index workout_feedback_athlete_submission_idx
  on public.workout_feedback (athlete_id, submission_id) where submission_id is not null;
create table public.athlete_day_overrides (
  athlete_id uuid not null references public.athletes(id) on delete cascade,
  coach_id uuid not null references public.coaches(id) on delete cascade,
  date date not null,
  day_type public.day_type not null,
  workout_id uuid references public.workouts(id) on delete set null,
  unique (athlete_id, date)
);
alter table public.athlete_day_overrides enable row level security;

revoke execute on function public.submit_workout_feedback(text, text, integer, text, integer) from public;
grant execute on function public.submit_workout_feedback(text, text, integer, text, integer)
  to anon, authenticated, service_role;

create schema share_test;
grant usage on schema share_test to anon, authenticated;
create function share_test.id(n integer) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function share_test.ok(passed boolean, label text) returns void language plpgsql as $$
begin
  if passed is distinct from true then raise exception 'Check failed: %', label; end if;
end;
$$;
create function share_test.reject(statement text, expected text, expected_state text default 'P0001')
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Statement unexpectedly succeeded';
exception when others then
  if sqlstate is distinct from expected_state or sqlerrm not like expected then raise; end if;
end;
$$;

insert into auth.users(id) select share_test.id(n) from generate_series(1, 4) n;
insert into public.coaches (id, full_name, email) values
  (share_test.id(1), 'Coach A', 'a@example.test'),
  (share_test.id(2), 'Coach B', 'b@example.test');
insert into public.athletes (id, coach_id, user_id, full_name) values
  (share_test.id(11), share_test.id(1), share_test.id(3), 'Athlete A'),
  (share_test.id(12), share_test.id(2), share_test.id(4), 'Athlete B');
insert into public.workouts (id, coach_id, name, share_token)
  select share_test.id(n), share_test.id(1), 'Synthetic workout ' || n, 'unused-' || n
  from generate_series(20, 33) n;
insert into public.programs (id, coach_id, name, duration_weeks)
  values (share_test.id(40), share_test.id(1), 'Synthetic plan', 2);
update public.athletes set active_program_id = share_test.id(40), program_started_on = '2030-01-02'
  where id = share_test.id(11);
insert into public.program_days (program_id, week_number, day_of_week, workout_id) values
  (share_test.id(40), 1, 0, share_test.id(20)),
  (share_test.id(40), 1, 1, share_test.id(30)),
  (share_test.id(40), 1, 3, share_test.id(22)),
  (share_test.id(40), 2, 1, share_test.id(21));
insert into public.athlete_day_overrides (athlete_id, coach_id, date, day_type, workout_id) values
  (share_test.id(11), share_test.id(1), '2030-01-15', 'rest', null),
  (share_test.id(11), share_test.id(1), '2030-01-16', 'recovery', share_test.id(31)),
  (share_test.id(11), share_test.id(1), '2030-01-17', 'training', share_test.id(32));
insert into public.workout_assignments (id, workout_id, athlete_id, coach_id, assignment_token, expires_at)
  select share_test.id(n + 100), share_test.id(n), share_test.id(11),
    share_test.id(case when n = 28 then 2 else 1 end), lpad(n::text, 64, '0'),
    case when n = 23 then now() - interval '1 day' else now() + interval '1 day' end
  from generate_series(22, 29) n;
update public.workout_assignments set revoked_at = now() where workout_id = share_test.id(24);
update public.workouts set archived_at = now() where id = share_test.id(25);
delete from public.workouts where id = share_test.id(29);
insert into public.workout_feedback (workout_id, assignment_id, share_token, athlete_name)
  values (share_test.id(26), share_test.id(126), lpad('26', 64, '0'), 'Athlete A');
create table share_test.old_feedback as select * from public.workout_feedback;
create table share_test.old_assignments as select * from public.workout_assignments;
create table share_test.old_rpc as
  select pg_get_functiondef(oid) as definition, proacl, proowner
  from pg_proc where oid = 'public.submit_workout_feedback(text,text,integer,text,integer)'::regprocedure;
