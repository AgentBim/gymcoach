begin;

lock table public.athletes, public.programs, public.program_days, public.athlete_day_overrides
  in share row exclusive mode;

-- Private storage, with authenticated reads through scoped RPCs only.
create schema chalkup_runs;
revoke all on schema chalkup_runs from public, anon, authenticated, service_role;

create table chalkup_runs.settings (
  singleton boolean primary key default true check (singleton),
  timezone text,
  enabled boolean not null default false check (not enabled or timezone is not null),
  last_tick timestamptz
);
insert into chalkup_runs.settings default values;

create table chalkup_runs.release (released_at timestamptz primary key, counts jsonb not null);

create table chalkup_runs.runs (
  id uuid primary key default gen_random_uuid(),
  athlete_id uuid not null references public.athletes(id) on delete cascade deferrable initially deferred,
  coach_id uuid not null,
  program_id uuid not null, -- Deliberately has no FK to the editable template.
  program_name text not null,
  duration_weeks integer not null check (duration_weeks > 0),
  starts_on date not null,
  covers_from date not null check (covers_from >= starts_on),
  ends_on date,
  stops_on date check (stops_on >= covers_from - 1),
  frozen_through date,
  ask boolean not null,
  decision text check (decision in ('finish', 'next')),
  version integer not null default 1,
  activated_at timestamptz,
  closed_at timestamptz,
  close_reason text check (close_reason in ('ended', 'finished', 'replaced', 'unassigned', 'program_deleted', 'canceled', 'shifted')),
  check ((closed_at is null) = (close_reason is null))
);
create index on chalkup_runs.runs (athlete_id, covers_from desc);
create index on chalkup_runs.runs (program_id) where closed_at is null;

create table chalkup_runs.days (
  run_id uuid not null references chalkup_runs.runs(id) on delete cascade,
  day date not null,
  day_type public.day_type not null,
  workout_id uuid, -- Historic identity survives removal.
  notes text,
  source text not null check (source in ('program', 'override')),
  due boolean not null,
  primary key (run_id, day)
);
create index on chalkup_runs.days (workout_id, day) where workout_id is not null;

create table chalkup_runs.previews (
  id uuid primary key default gen_random_uuid(),
  coach_id uuid not null,
  created_at timestamptz not null default statement_timestamp(),
  requested jsonb not null,
  rendered jsonb not null,
  result jsonb
);

-- Save exact installed API definitions for a scoped undo, including any
-- compatible production formatting or grants already in effect.
create table chalkup_runs.original_functions (signature text primary key, definition text not null);
create table chalkup_runs.original_policies (name text primary key, predicate text not null);

revoke all on all tables in schema chalkup_runs from public, anon, authenticated, service_role;

create function chalkup_runs.lock_writes() returns void language sql set search_path = '' as $$
  select pg_advisory_xact_lock(1944939549, 290400)
$$;

create function chalkup_runs.lock_trigger() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform chalkup_runs.lock_writes();
  return null;
end;
$$;

-- All run-affecting DML takes the same transaction lock before its first
-- row lock. Existing RPCs that explicitly lock rows are bridged below.
create function chalkup_runs.legacy_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := chalkup_runs.today();
  v_enabled boolean := exists (select 1 from chalkup_runs.release);
  v_run chalkup_runs.runs;
  v_old chalkup_runs.runs;
  v_projection chalkup_runs.runs;
  v_program public.programs;
  v_mode text := 'ask';
  v_from date;
begin
  v_projection := chalkup_runs.projected(new.id);
  if new.active_program_id is null then new.program_started_on := null; end if;
  if (new.active_program_id, new.program_started_on) is not distinct from
     (v_projection.program_id, v_projection.starts_on) then return new; end if;

  if tg_op = 'UPDATE' then
    if (new.active_program_id, new.program_started_on) is not distinct from
       (old.active_program_id, old.program_started_on) then return new; end if;
    -- An FK SET NULL on program deletion should project any remaining queue.
    if new.active_program_id is null and old.active_program_id is not null
      and not exists (select 1 from public.programs p where p.id = old.active_program_id) then
      new.active_program_id := v_projection.program_id;
      new.program_started_on := v_projection.starts_on;
      return new;
    end if;
    select r.* into v_old from chalkup_runs.runs r
      where r.athlete_id = new.id and r.closed_at is null and r.program_id = old.active_program_id
        and r.starts_on = old.program_started_on
      order by r.covers_from desc limit 1;
  end if;

  if new.active_program_id is not null then
    v_program := chalkup_runs.owned_program(new.active_program_id, new.coach_id);
    if new.program_started_on is null or not isfinite(new.program_started_on) then
      raise exception using errcode = '22023', message = 'PROGRAM_RUN_INPUT';
    end if;
    -- A pending or decided successor may only be changed by undoing the
    -- assignment first. A stale legacy shift cannot replace that successor.
    if exists (select 1 from chalkup_runs.runs r where r.athlete_id = new.id
        and r.closed_at is null and r.covers_from > v_today and r.id is distinct from v_old.id) then
      raise exception using errcode = '23514', message = 'PROGRAM_RUN_QUEUE_FULL';
    end if;
    if v_old.program_id = v_program.id and v_old.ends_on is null then
      v_mode := case when v_old.ask then 'ask_repeating' else 'forever' end;
    end if;
  end if;

  if new.active_program_id is null then
    for v_run in select r.* from chalkup_runs.runs r where r.athlete_id = new.id and r.closed_at is null loop
      perform chalkup_runs.close_run(v_run, v_today - 1,
        case when v_run.covers_from > v_today then 'canceled' else 'unassigned' end);
    end loop;
    return new;
  end if;

  if v_old.id is null then
    -- Program Builder's existing undo restores a just-removed assignment
    -- with the same program and anchor. Earlier due dates stay frozen.
    select r.* into v_run from chalkup_runs.runs r where r.athlete_id = new.id
      order by r.closed_at desc nulls first, r.covers_from desc limit 1;
    if v_run.close_reason in ('unassigned', 'canceled') and v_run.program_id = v_program.id
      and v_run.starts_on = new.program_started_on
      and (v_run.closed_at at time zone coalesce((select timezone from chalkup_runs.settings), current_setting('TimeZone')))::date = v_today
      and (not v_enabled or v_run.ends_on is null or v_run.ends_on >= v_today)
      and v_run.duration_weeks = v_program.duration_weeks then
      delete from chalkup_runs.days where run_id = v_run.id and day = v_run.stops_on + 1;
      update chalkup_runs.runs set closed_at = null, close_reason = null, stops_on = null,
        version = version + 1 where id = v_run.id;
      return new;
    end if;
  end if;

  v_from := new.program_started_on;
  if exists (select 1 from chalkup_runs.runs where athlete_id = new.id) then
    v_from := greatest(v_from, v_today);
  end if;
  for v_run in select r.* from chalkup_runs.runs r where r.athlete_id = new.id and r.closed_at is null loop
    if v_enabled and v_from > v_today and v_run.covers_from <= v_today then
      update chalkup_runs.runs set stops_on = least(stops_on, v_from - 1), ask = false,
        decision = 'next', version = version + 1 where id = v_run.id;
    else
      perform chalkup_runs.close_run(v_run, v_today - 1,
        case when v_run.covers_from > v_today then 'canceled'
             when v_run.program_id = v_program.id then 'shifted' else 'replaced' end);
    end if;
  end loop;
  perform chalkup_runs.add_run(new.id, v_program, new.program_started_on, v_from, v_mode);
  v_projection := chalkup_runs.projected(new.id);
  new.active_program_id := v_projection.program_id;
  new.program_started_on := v_projection.starts_on;
  return new;
end;
$$;

create function chalkup_runs.template_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := chalkup_runs.today();
  v_run chalkup_runs.runs;
  v_end date;
begin
  for v_run in select r.* from chalkup_runs.runs r where r.program_id = old.id and r.closed_at is null loop
    if tg_op = 'DELETE' then
      perform chalkup_runs.close_run(v_run, v_today - 1,
        case when v_run.covers_from > v_today then 'canceled' else 'program_deleted' end);
      continue;
    end if;
    if chalkup_runs.last_day(v_run) < v_today then
      perform chalkup_runs.close_run(v_run, chalkup_runs.last_day(v_run),
        case when v_run.decision = 'finish' then 'finished' when v_run.decision = 'next' then 'replaced' else 'ended' end);
      continue;
    end if;
    if (new.duration_weeks, new.name) is not distinct from (old.duration_weeks, old.name) then continue; end if;
    v_end := v_run.ends_on;
    if v_end is not null and new.duration_weeks <> old.duration_weeks then
      v_end := chalkup_runs.normal_end(v_run.starts_on, new.duration_weeks);
      if v_end < greatest(v_today, v_run.covers_from) then
        raise exception using errcode = '22023', message = 'PROGRAM_RUN_RETROACTIVE';
      end if;
      if v_run.decision is not null then
        raise exception using errcode = '23514', message = 'PROGRAM_RUN_DECIDED';
      end if;
    end if;
    perform chalkup_runs.freeze(v_run, v_today - 1);
    update chalkup_runs.runs set program_name = new.name, duration_weeks = new.duration_weeks,
      ends_on = v_end, version = version + 1 where id = v_run.id;
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create function chalkup_runs.cells_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_run chalkup_runs.runs;
  v_old_program uuid;
  v_new_program uuid;
begin
  if tg_op <> 'INSERT' then v_old_program := old.program_id; end if;
  if tg_op <> 'DELETE' then v_new_program := new.program_id; end if;
  for v_run in select r.* from chalkup_runs.runs r where r.closed_at is null
    and r.program_id in (v_old_program, v_new_program)
    and greatest(r.covers_from - 1, r.frozen_through) < chalkup_runs.today() - 1
  loop
    perform chalkup_runs.freeze(v_run, chalkup_runs.today() - 1);
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create function chalkup_runs.tick() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_today date;
  v_run chalkup_runs.runs;
  v_athlete uuid;
  v_count integer := 0;
  v_affected uuid[] := '{}';
begin
  perform chalkup_runs.lock_writes();
  v_today := chalkup_runs.today();
  for v_run in select r.* from chalkup_runs.runs r where r.closed_at is null
    and (chalkup_runs.last_day(r) < v_today or (r.covers_from <= v_today and r.activated_at is null))
  loop
    if v_run.activated_at is null and v_run.covers_from <= v_today then
      update chalkup_runs.runs set activated_at = chalkup_runs.event_time() where id = v_run.id;
      v_count := v_count + 1;
    end if;
    if chalkup_runs.last_day(v_run) < v_today then
      perform chalkup_runs.close_run(v_run, chalkup_runs.last_day(v_run),
        case when v_run.decision = 'finish' then 'finished' when v_run.decision = 'next' then 'replaced' else 'ended' end);
    end if;
    v_affected := array_append(v_affected, v_run.athlete_id);
  end loop;
  for v_athlete in select distinct unnest(v_affected) loop
    perform chalkup_runs.project(v_athlete);
  end loop;
  update chalkup_runs.settings set last_tick = clock_timestamp();
  return v_count;
end;
$$;

create function chalkup_runs.configure(p_timezone text, p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_today date;
  v_old chalkup_runs.settings;
  v_athlete public.athletes;
  v_counts jsonb := '{}'::jsonb;
begin
  perform chalkup_runs.lock_writes();
  select * into v_old from chalkup_runs.settings;
  if p_enabled is null or p_timezone is null or not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_TIMEZONE';
  end if;
  if v_old.timezone is not null and p_timezone <> v_old.timezone then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_TIMEZONE_LOCKED';
  end if;
  if p_enabled and (v_old.timezone is null or v_old.last_tick is null or v_old.last_tick < clock_timestamp() - interval '5 minutes') then
    raise exception using errcode = '55000', message = 'PROGRAM_RUN_SCHEDULER';
  end if;
  if p_enabled and (exists (
      select 1 from pg_policy p where p.polrelid = 'public.workout_feedback'::regclass
        and p.polname = 'availability: current athlete feedback access'
        and position('program_run_feedback_allowed' in pg_get_expr(p.polwithcheck, p.polrelid)) = 0
    ) or exists (
      select 1 from pg_proc p where p.oid = to_regprocedure('public.issue_scheduled_workout_share(uuid,uuid,date)')
        and position('public.schedule_cell_for_date' in p.prosrc) = 0
    )) then
    raise exception using errcode = '55000', message = 'PROGRAM_RUN_DRAFT_ORDER';
  end if;
  update chalkup_runs.settings set timezone = p_timezone;
  v_today := chalkup_runs.today();
  if p_enabled and not v_old.enabled then
    -- Only first enable classifies the legacy population. Once the gate is on,
    -- configuration can be paused and resumed without reclassifying decisions.
    if not exists (select 1 from chalkup_runs.release) then
      update chalkup_runs.runs r set
        ends_on = case when chalkup_runs.normal_end(r.starts_on, r.duration_weeks) - v_today >= 7
                  then chalkup_runs.normal_end(r.starts_on, r.duration_weeks) end,
        ask = true, version = version + 1
        where r.closed_at is null;

      -- A missing legacy anchor says nothing about the first cycle. The new
      -- anchor gives the calendar a date but leaves the cohort repeating.
      for v_athlete in select a.* from public.athletes a
        where a.active_program_id is not null and a.program_started_on is null
      loop
        perform chalkup_runs.add_run(v_athlete.id, chalkup_runs.owned_program(v_athlete.active_program_id, v_athlete.coach_id),
          v_today, v_today, 'ask_repeating');
        perform chalkup_runs.project(v_athlete.id);
      end loop;
      select jsonb_build_object('finite', count(*) filter (where r.ends_on is not null),
          'ask_repeating', count(*) filter (where r.ends_on is null),
          'unassigned', (select count(*) from public.athletes a where a.active_program_id is null))
        into v_counts from chalkup_runs.runs r where r.closed_at is null;
      insert into chalkup_runs.release values (chalkup_runs.event_time(), v_counts);
    end if;
  end if;
  update chalkup_runs.settings set enabled = p_enabled;
  return jsonb_build_object('business_date', v_today, 'timezone', p_timezone, 'enabled', p_enabled, 'release_counts', v_counts);
end;
$$;

create function chalkup_runs.event_time() returns timestamptz
language sql stable set search_path = '' as $$ select statement_timestamp() $$;

create function chalkup_runs.today() returns date
language sql stable set search_path = '' as $$
  select (chalkup_runs.event_time() at time zone coalesce(timezone, current_setting('TimeZone')))::date
  from chalkup_runs.settings
$$;

create function chalkup_runs.enabled() returns boolean
language sql stable set search_path = '' as $$
  select enabled from chalkup_runs.settings
$$;

create function chalkup_runs.normal_end(p_start date, p_weeks integer) returns date
language sql immutable strict set search_path = '' as $$
  select p_start - extract(isodow from p_start)::integer + p_weeks * 7
$$;

create function chalkup_runs.last_day(p_run chalkup_runs.runs) returns date
language sql stable set search_path = '' as $$
  select least(p_run.stops_on, case when exists (select 1 from chalkup_runs.release) then p_run.ends_on end)
$$;

create function chalkup_runs.raw_cell(p_run chalkup_runs.runs, p_day date)
returns table(day_type public.day_type, workout_id uuid, notes text, source text)
language sql stable set search_path = '' as $$
  select coalesce(o.day_type, d.day_type, 'rest'::public.day_type),
    case when o.id is not null then o.workout_id else d.workout_id end,
    case when o.id is not null then o.notes else d.notes end,
    case when o.id is not null then 'override' else 'program' end
  from (select 1) base
  left join public.athlete_day_overrides o on o.athlete_id = p_run.athlete_id and o.date = p_day
  left join public.program_days d on d.program_id = p_run.program_id
    and d.week_number = 1 + ((p_day - (p_run.starts_on - extract(isodow from p_run.starts_on)::int + 1)) / 7) % p_run.duration_weeks
    and d.day_of_week = extract(isodow from p_day)::int - 1
$$;

create function chalkup_runs.freeze(p_run chalkup_runs.runs, p_through date) returns void
language plpgsql set search_path = '' as $$
declare
  v_first date := greatest(p_run.covers_from, p_run.frozen_through + 1);
  v_last date := least(p_through, chalkup_runs.last_day(p_run));
begin
  if p_run.closed_at is not null or v_last < v_first then return; end if;
  insert into chalkup_runs.days (run_id, day, day_type, workout_id, notes, source, due)
    select p_run.id, v_first + i, c.day_type, c.workout_id, c.notes, c.source,
      c.day_type = 'training' and c.workout_id is not null
    from generate_series(0, v_last - v_first) i
    cross join lateral chalkup_runs.raw_cell(p_run, v_first + i) c;
  update chalkup_runs.runs set frozen_through = v_last where id = p_run.id;
end;
$$;

create function chalkup_runs.close_run(p_run chalkup_runs.runs, p_last date, p_reason text) returns void
language plpgsql set search_path = '' as $$
declare
  v_last date := greatest(p_run.covers_from - 1, least(p_last, chalkup_runs.last_day(p_run)));
begin
  if p_run.closed_at is not null then return; end if;
  perform chalkup_runs.freeze(p_run, v_last);
  -- Retain an already displayed occurrence when today's plan is replaced.
  -- Outside the run's coverage, this occurrence grants late logging only.
  if p_reason in ('replaced','shifted','unassigned','program_deleted') and v_last = chalkup_runs.today() - 1
    and p_run.covers_from <= chalkup_runs.today() and (chalkup_runs.last_day(p_run) is null or chalkup_runs.last_day(p_run) > v_last) then
    insert into chalkup_runs.days (run_id, day, day_type, workout_id, notes, source, due)
      select p_run.id, v_last + 1, c.day_type, c.workout_id, c.notes, c.source, false
      from chalkup_runs.raw_cell(p_run, v_last + 1) c
      where c.workout_id is not null and c.day_type in ('training','recovery')
      on conflict (run_id, day) do nothing;
  end if;
  update chalkup_runs.runs set stops_on = v_last, closed_at = chalkup_runs.event_time(),
    close_reason = p_reason, version = version + 1
    where id = p_run.id;
end;
$$;

create function chalkup_runs.run_on(p_athlete uuid, p_day date) returns chalkup_runs.runs
language sql stable set search_path = '' as $$
  select r from chalkup_runs.runs r
  where r.athlete_id = p_athlete and r.covers_from <= p_day
    and (chalkup_runs.last_day(r) is null or chalkup_runs.last_day(r) >= p_day)
  order by r.covers_from desc, r.id limit 1
$$;

create function chalkup_runs.cell(p_athlete uuid, p_day date)
returns table(day_type public.day_type, workout_id uuid, notes text, source text, due boolean)
language plpgsql stable set search_path = '' as $$
declare
  v_run chalkup_runs.runs := chalkup_runs.run_on(p_athlete, p_day);
begin
  if v_run.frozen_through >= p_day then
    return query select d.day_type, d.workout_id, d.notes, d.source, d.due
      from chalkup_runs.days d where d.run_id = v_run.id and d.day = p_day;
    return;
  end if;
  if v_run.id is not null then
    return query select c.day_type, c.workout_id, c.notes, c.source,
      c.day_type = 'training' and c.workout_id is not null
      from chalkup_runs.raw_cell(v_run, p_day) c;
    return;
  end if;
  return query select o.day_type, o.workout_id, o.notes, 'override'::text,
    o.day_type = 'training' and o.workout_id is not null
    from public.athlete_day_overrides o where o.athlete_id = p_athlete and o.date = p_day;
  if found then return; end if;
  if not exists (select 1 from chalkup_runs.runs r where r.athlete_id = p_athlete) then
    return query select 'training'::public.day_type, null::uuid, null::text, 'free'::text, true;
  else
    return query select 'rest'::public.day_type, null::uuid, null::text, 'gap'::text, false;
  end if;
end;
$$;

create function chalkup_runs.assert_scope(p_athlete uuid, p_coach_only boolean) returns void
language plpgsql stable set search_path = '' as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.athletes a where a.id = p_athlete
      and (a.coach_id = auth.uid() or (not p_coach_only and a.user_id = auth.uid()))
  ) then raise exception using errcode = '42501', message = 'PROGRAM_RUN_SCOPE'; end if;
end;
$$;

create function chalkup_runs.owned_program(p_id uuid, p_coach uuid) returns public.programs
language plpgsql stable set search_path = '' as $$
declare v_program public.programs;
begin
  select * into v_program from public.programs p where p.id = p_id and p.coach_id = p_coach;
  if not found then raise exception using errcode = '42501', message = 'PROGRAM_RUN_PROGRAM'; end if;
  return v_program;
end;
$$;

create function chalkup_runs.add_run(p_athlete uuid, p_program public.programs, p_start date,
  p_from date, p_mode text) returns chalkup_runs.runs
language plpgsql set search_path = '' as $$
declare
  v_today date := chalkup_runs.today();
  v_run chalkup_runs.runs;
  v_end date := case when p_mode = 'ask' then chalkup_runs.normal_end(p_start, p_program.duration_weeks) end;
begin
  if p_start is null or not isfinite(p_start) or p_mode is null or p_mode not in ('ask', 'forever', 'ask_repeating') then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_INPUT';
  end if;
  if v_end < v_today or v_end < p_from then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_RETROACTIVE';
  end if;
  if exists (select 1 from chalkup_runs.runs r where r.athlete_id = p_athlete
    and (chalkup_runs.last_day(r) is null or chalkup_runs.last_day(r) >= greatest(p_from, r.covers_from))
    and (v_end is null or not exists (select 1 from chalkup_runs.release) or r.covers_from <= v_end)) then
    raise exception using errcode = '23514', message = 'PROGRAM_RUN_OVERLAP';
  end if;
  if p_from > v_today and exists (select 1 from chalkup_runs.runs r
    where r.athlete_id = p_athlete and r.covers_from > v_today and r.closed_at is null) then
    raise exception using errcode = '23514', message = 'PROGRAM_RUN_QUEUE_FULL';
  end if;
  insert into chalkup_runs.runs (athlete_id, coach_id, program_id, program_name, duration_weeks,
    starts_on, covers_from, ends_on, ask, activated_at)
  values (p_athlete, p_program.coach_id, p_program.id, p_program.name, p_program.duration_weeks,
    p_start, p_from, v_end, p_mode <> 'forever', case when p_from <= v_today then chalkup_runs.event_time() end)
  returning * into v_run;
  return v_run;
end;
$$;

create function chalkup_runs.projected(p_athlete uuid) returns chalkup_runs.runs
language sql stable set search_path = '' as $$
  select r from chalkup_runs.runs r where r.athlete_id = p_athlete
    and r.closed_at is null and (chalkup_runs.last_day(r) is null or chalkup_runs.last_day(r) >= chalkup_runs.today())
  order by (r.covers_from <= chalkup_runs.today()) desc, r.covers_from limit 1
$$;

create function chalkup_runs.project(p_athlete uuid) returns void
language plpgsql set search_path = '' as $$
declare v_run chalkup_runs.runs := chalkup_runs.projected(p_athlete);
begin
  update public.athletes a set active_program_id = v_run.program_id, program_started_on = v_run.starts_on
    where a.id = p_athlete and (a.active_program_id, a.program_started_on)
      is distinct from (v_run.program_id, v_run.starts_on);
end;
$$;

create function chalkup_runs.head(p_athlete uuid) returns chalkup_runs.runs
language sql stable set search_path = '' as $$
  select r from chalkup_runs.runs r where r.athlete_id = p_athlete
  order by (r.close_reason = 'canceled') asc nulls first, r.covers_from desc,
    r.closed_at desc nulls first, r.id limit 1
$$;

create function chalkup_runs.describe(p_run chalkup_runs.runs) returns jsonb
language sql stable set search_path = '' as $$
  select case when p_run.id is not null then
    (to_jsonb(p_run) - 'frozen_through') || jsonb_build_object(
      'effective_end', chalkup_runs.last_day(p_run),
      'prompt_on', case when p_run.ask and p_run.ends_on is not null then p_run.ends_on - 6 end,
      'status', case when p_run.closed_at is not null or chalkup_runs.last_day(p_run) < chalkup_runs.today() then 'closed'
        when p_run.covers_from > chalkup_runs.today() then 'queued' else 'active' end)
  end
$$;

create function public.program_run_business_date() returns date
language sql stable security definer set search_path = '' as $$ select chalkup_runs.today() $$;

create function chalkup_runs.install_scheduler() returns bigint
language plpgsql set search_path = '' as $$
declare v_job bigint;
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception using errcode = '55000', message = 'PROGRAM_RUN_SCHEDULER';
  end if;
  execute 'select cron.schedule($1, $2, $3)' into v_job
    using 'chalkup-program-runs', '* * * * *', 'select chalkup_runs.tick()';
  return v_job;
end;
$$;

create function public.get_athlete_program_runs(p_athlete_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := chalkup_runs.today();
  v_head chalkup_runs.runs := chalkup_runs.head(p_athlete_id);
begin
  perform chalkup_runs.assert_scope(p_athlete_id, false);
  return jsonb_build_object('business_date', v_today, 'enabled', chalkup_runs.enabled(),
    'state', case when v_head.id is null then 'never_assigned'
      when (chalkup_runs.run_on(p_athlete_id, v_today)).id is not null then 'active'
      when v_head.closed_at is null and v_head.covers_from > v_today then 'queued' else 'finished' end,
    'head', chalkup_runs.describe(v_head),
    'runs', coalesce((select jsonb_agg(chalkup_runs.describe(r) order by r.covers_from, r.id)
      from chalkup_runs.runs r where r.athlete_id = p_athlete_id), '[]'::jsonb));
end;
$$;

create function public.get_athlete_program_schedule(p_athlete_id uuid, p_from date, p_to date)
returns table(day date, run_id uuid, day_type public.day_type, workout_id uuid, notes text, source text, due boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform chalkup_runs.assert_scope(p_athlete_id, false);
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
    or p_to - p_from not between 0 and 1825 then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_RANGE';
  end if;
  return query select p_from + i, (chalkup_runs.run_on(p_athlete_id, p_from + i)).id,
    c.day_type, c.workout_id, c.notes, c.source, c.due
  from generate_series(0, p_to - p_from) i
  cross join lateral chalkup_runs.cell(p_athlete_id, p_from + i) c order by i;
end;
$$;

create function chalkup_runs.require_enabled() returns void
language plpgsql stable set search_path = '' as $$
begin
  if not chalkup_runs.enabled() then raise exception using errcode = '55000', message = 'PROGRAM_RUN_DISABLED'; end if;
end;
$$;

create function public.assign_athlete_program_run(p_athlete_id uuid, p_program_id uuid, p_start date,
  p_expected_run_id uuid, p_expected_version integer, p_end_mode text default 'ask') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_program public.programs;
  v_head chalkup_runs.runs;
  v_run chalkup_runs.runs;
  v_today date;
  v_from date;
begin
  perform chalkup_runs.lock_writes();
  perform chalkup_runs.require_enabled();
  perform chalkup_runs.assert_scope(p_athlete_id, true);
  v_program := chalkup_runs.owned_program(p_program_id, auth.uid());
  v_head := chalkup_runs.head(p_athlete_id);
  if (p_expected_run_id, p_expected_version) is distinct from (v_head.id, v_head.version) then
    raise exception using errcode = '40001', message = 'PROGRAM_RUN_STALE';
  end if;
  if p_start is null or not isfinite(p_start) or p_end_mode is null or p_end_mode not in ('ask','forever') then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_INPUT';
  end if;
  v_today := chalkup_runs.today();
  v_from := case when v_head.id is null then p_start else greatest(p_start, v_today) end;
  if exists (select 1 from chalkup_runs.runs r where r.athlete_id = p_athlete_id
    and r.covers_from > v_today and r.closed_at is null) then
    raise exception using errcode = '23514', message = 'PROGRAM_RUN_QUEUE_FULL';
  end if;
  if v_head.closed_at is null and v_head.id is not null then
    if v_from <= v_today or chalkup_runs.last_day(v_head) < v_today then
      perform chalkup_runs.close_run(v_head, v_today - 1,
        case when chalkup_runs.last_day(v_head) < v_today and v_head.decision is distinct from 'next'
          then case when v_head.decision = 'finish' then 'finished' else 'ended' end else 'replaced' end);
    else
      update chalkup_runs.runs set stops_on = least(stops_on, v_from - 1), decision = 'next',
        ask = false, version = version + 1 where id = v_head.id;
    end if;
  end if;
  v_run := chalkup_runs.add_run(p_athlete_id, v_program, p_start, v_from, p_end_mode);
  perform chalkup_runs.project(p_athlete_id);
  return chalkup_runs.describe(v_run);
end;
$$;

create function chalkup_runs.render_choices(p_coach uuid, p_choices jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_choice record;
  v_run chalkup_runs.runs;
  v_target public.programs;
  v_today date := chalkup_runs.today();
  v_next date;
  v_start date;
  v_finish date;
  v_body text;
  v_result jsonb := '[]'::jsonb;
begin
  perform chalkup_runs.require_enabled();
  if jsonb_typeof(p_choices) is distinct from 'array' or jsonb_array_length(p_choices) not between 1 and 200 then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_INPUT';
  end if;
  if (select count(distinct c.athlete_id) from jsonb_to_recordset(p_choices) c(athlete_id uuid)) <> jsonb_array_length(p_choices) then
    raise exception using errcode = '22023', message = 'PROGRAM_RUN_INPUT';
  end if;
  for v_choice in select * from jsonb_to_recordset(p_choices)
      c(athlete_id uuid, run_id uuid, version integer, action text, program_id uuid, start_date date, end_mode text)
      order by c.athlete_id
  loop
    perform chalkup_runs.assert_scope(v_choice.athlete_id, true);
    v_run := chalkup_runs.head(v_choice.athlete_id);
    if v_run.id is null or (v_run.id, v_run.version) is distinct from (v_choice.run_id, v_choice.version) then
      raise exception using errcode = '40001', message = 'PROGRAM_RUN_STALE';
    end if;
    if not v_run.ask or v_run.covers_from > v_today or (v_run.closed_at is not null and v_run.close_reason <> 'ended')
      or (v_run.ends_on is not null and v_today < v_run.ends_on - 6) then
      raise exception using errcode = '55000', message = 'PROGRAM_RUN_NOT_PROMPTED';
    end if;
    v_next := greatest(v_run.ends_on + 1,
      v_today + (8 - extract(isodow from v_today)::int) % 7);
    if v_run.ends_on is null and v_next = v_today then v_next := v_next + 7; end if;
    v_start := null;
    v_finish := null;
    if v_choice.action = 'finish' and v_choice.program_id is null and v_choice.start_date is null and v_choice.end_mode is null then
      v_finish := coalesce(v_run.ends_on, v_today);
      v_body := format('Your coach chose to finish %s. The program ends on %s.', v_run.program_name, to_char(v_finish, 'YYYY-MM-DD'));
    elsif v_choice.action = 'repeat' and v_choice.program_id is null and v_choice.start_date is null and v_choice.end_mode is null then
      v_target := chalkup_runs.owned_program(v_run.program_id, p_coach);
      if v_run.ends_on < v_today then v_start := v_next; end if;
      v_body := case when v_start is null then format('Your coach chose to keep %s repeating.', v_run.program_name)
        else format('Your coach chose to restart %s on %s and keep it repeating.', v_target.name, to_char(v_start, 'YYYY-MM-DD')) end;
    elsif v_choice.action = 'next' and v_choice.start_date in (v_next, v_next + 7)
      and coalesce(v_choice.end_mode, 'ask') in ('ask', 'forever') then
      v_target := chalkup_runs.owned_program(v_choice.program_id, p_coach);
      v_start := v_choice.start_date;
      v_body := format('Your coach scheduled %s to start on %s.', v_target.name, to_char(v_start, 'YYYY-MM-DD'));
    else
      raise exception using errcode = '22023', message = 'PROGRAM_RUN_INPUT';
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object('athlete_id', v_choice.athlete_id,
      'run_id', v_run.id, 'version', v_run.version, 'action', v_choice.action,
      'program_id', case when v_choice.action = 'next' then v_target.id when v_choice.action = 'repeat' then v_run.program_id end,
      'start_date', v_start, 'finish_date', v_finish,
      'end_mode', case when v_choice.action = 'repeat' then 'forever' when v_choice.action = 'next' then coalesce(v_choice.end_mode,'ask') end,
      'body', v_body));
  end loop;
  return v_result;
end;
$$;

create function public.preview_program_run_choices(p_choices jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_preview chalkup_runs.previews;
begin
  perform chalkup_runs.lock_writes();
  insert into chalkup_runs.previews (coach_id, requested, rendered)
    values (auth.uid(), p_choices, chalkup_runs.render_choices(auth.uid(), p_choices)) returning * into v_preview;
  return jsonb_build_object('preview_id', v_preview.id, 'business_date', chalkup_runs.today(),
    'expires_at', v_preview.created_at + interval '15 minutes', 'choices', v_preview.rendered);
end;
$$;

create function public.commit_program_run_choices(p_preview_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_preview chalkup_runs.previews;
  v_choice record;
  v_run chalkup_runs.runs;
  v_new chalkup_runs.runs;
  v_today date;
  v_message uuid;
  v_result jsonb := '[]'::jsonb;
begin
  perform chalkup_runs.lock_writes();
  select * into v_preview from chalkup_runs.previews where id = p_preview_id and coach_id = auth.uid();
  if not found then raise exception using errcode = '42501', message = 'PROGRAM_RUN_SCOPE'; end if;
  if v_preview.result is not null then return v_preview.result; end if;
  if clock_timestamp() >= v_preview.created_at + interval '15 minutes' then
    raise exception using errcode = '40001', message = 'PROGRAM_RUN_PREVIEW_EXPIRED';
  end if;
  if chalkup_runs.render_choices(auth.uid(), v_preview.requested) is distinct from v_preview.rendered then
    raise exception using errcode = '40001', message = 'PROGRAM_RUN_STALE';
  end if;
  v_today := chalkup_runs.today();
  for v_choice in select * from jsonb_to_recordset(v_preview.rendered)
    c(athlete_id uuid, run_id uuid, version integer, action text, program_id uuid,
      start_date date, finish_date date, end_mode text, body text)
  loop
    select * into strict v_run from chalkup_runs.runs where id = v_choice.run_id;
    v_new := null;
    if v_choice.action = 'finish' then
      if v_choice.finish_date < v_today then
        perform chalkup_runs.close_run(v_run, v_choice.finish_date, 'finished');
        update chalkup_runs.runs set close_reason = 'finished', ask = false, decision = 'finish', version = version + 1
          where id = v_run.id;
      else
        update chalkup_runs.runs set stops_on = least(stops_on, v_choice.finish_date), ask = false,
          decision = 'finish', version = version + 1 where id = v_run.id;
      end if;
    elsif v_choice.action = 'repeat' and v_choice.start_date is null then
      update chalkup_runs.runs set ends_on = null, ask = false, version = version + 1 where id = v_run.id;
    else
      if chalkup_runs.last_day(v_run) < v_today then
        perform chalkup_runs.close_run(v_run, chalkup_runs.last_day(v_run), 'ended');
      end if;
      update chalkup_runs.runs set stops_on = least(stops_on, v_choice.start_date - 1), ask = false,
        decision = 'next', version = version + 1 where id = v_run.id;
      v_new := chalkup_runs.add_run(v_choice.athlete_id, chalkup_runs.owned_program(v_choice.program_id, auth.uid()),
        v_choice.start_date, v_choice.start_date, v_choice.end_mode);
    end if;
    perform chalkup_runs.project(v_choice.athlete_id);
    insert into public.messages (coach_id, athlete_id, sender, kind, body)
      values (auth.uid(), v_choice.athlete_id, 'system', 'schedule_change', v_choice.body) returning id into v_message;
    v_result := v_result || jsonb_build_array(jsonb_build_object('athlete_id', v_choice.athlete_id,
      'run_id', v_run.id, 'next_run_id', v_new.id, 'message_id', v_message));
  end loop;
  v_result := jsonb_build_object('preview_id', p_preview_id, 'choices', v_result);
  update chalkup_runs.previews set result = v_result where id = p_preview_id;
  return v_result;
end;
$$;

-- Keep the scheduled workout accessible to an authenticated athlete for a
-- real occurrence in the submission window, including a prior run.
create function public.program_run_recent_workout(p_workout_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.athletes a join public.workouts w on w.coach_id = a.coach_id
    where a.user_id = auth.uid() and w.id = p_workout_id and w.archived_at is null and (
      exists (select 1 from generate_series(0, 2) i
        cross join lateral chalkup_runs.cell(a.id, chalkup_runs.today() - i) c where c.workout_id = w.id)
      or exists (select 1 from chalkup_runs.days d join chalkup_runs.runs r on r.id = d.run_id
        where r.athlete_id = a.id and d.workout_id = w.id and d.day = r.stops_on + 1
          and d.day between chalkup_runs.today() - 2 and chalkup_runs.today())
    ))
$$;

create function public.program_run_feedback_allowed(p_athlete_id uuid, p_workout_id uuid, p_date date) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today date := chalkup_runs.today();
  v_coach uuid;
  v_expires timestamptz;
  v_released boolean := exists (select 1 from chalkup_runs.release);
begin
  select a.coach_id into v_coach from public.athletes a where a.id = p_athlete_id and a.user_id = auth.uid();
  if v_coach is null or p_date is null or p_date < v_today - 2 or p_date > v_today + (not v_released)::integer then
    return false;
  end if;
  perform 1 from public.workouts w where w.id = p_workout_id and w.coach_id = v_coach and w.archived_at is null for share;
  if not found then return false; end if;
  if exists (select 1 from chalkup_runs.cell(p_athlete_id, p_date) c
      where c.workout_id = p_workout_id and c.day_type in ('training', 'recovery')) then return true; end if;
  if exists (select 1 from chalkup_runs.days d join chalkup_runs.runs r on r.id = d.run_id
      where r.athlete_id = p_athlete_id and d.day = p_date and d.day = r.stops_on + 1 and d.workout_id = p_workout_id) then return true; end if;
  select wa.expires_at into v_expires from public.workout_assignments wa
    where wa.athlete_id = p_athlete_id and wa.workout_id = p_workout_id and wa.revoked_at is null for share;
  return (v_expires > clock_timestamp()) is true;
end;
$$;

create function public.program_run_keep_workout(p_workout_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from chalkup_runs.days d join chalkup_runs.runs r on r.id = d.run_id
    where d.workout_id = p_workout_id and r.coach_id = auth.uid() and d.day >= chalkup_runs.today() - 2)
  or exists (select 1 from public.workouts w join chalkup_runs.runs r on r.program_id = w.source_program_id
    cross join generate_series(0, 2) i
    cross join lateral chalkup_runs.cell(r.athlete_id, chalkup_runs.today() - i) c
    where w.id = p_workout_id and r.coach_id = auth.uid() and r.closed_at is null and c.workout_id = w.id)
$$;

create function public.program_run_save_assignments(p_program_id uuid)
returns table(athlete_id uuid, starts_on date, covers_from date, effective_end date)
language sql stable security definer set search_path = '' as $$
  select r.athlete_id, r.starts_on, r.covers_from, chalkup_runs.last_day(r)
  from chalkup_runs.runs r where r.program_id = p_program_id and r.coach_id = auth.uid() and r.closed_at is null
$$;

-- Record existing assignments without activating finite endings. A historic
-- row without a start is anchored on the chosen business day at first enable.
insert into chalkup_runs.runs (athlete_id, coach_id, program_id, program_name, duration_weeks,
  starts_on, covers_from, ends_on, ask, activated_at)
select a.id, a.coach_id, p.id, p.name, p.duration_weeks, a.program_started_on, a.program_started_on,
  chalkup_runs.normal_end(a.program_started_on, p.duration_weeks), true,
  case when a.program_started_on <= chalkup_runs.today() then chalkup_runs.event_time() end
from public.athletes a join public.programs p on p.id = a.active_program_id and p.coach_id = a.coach_id
where a.program_started_on is not null;

do $$
begin
  if exists (select 1 from public.athletes a join public.programs p on p.id = a.active_program_id
    where a.coach_id <> p.coach_id or not isfinite(a.program_started_on)) then
    raise exception 'PROGRAM_RUN_BASELINE_INVALID_ASSIGNMENT';
  end if;
end;
$$;

create trigger program_run_athletes_write_lock before insert or update of active_program_id, program_started_on or delete on public.athletes
  for each statement execute function chalkup_runs.lock_trigger();
create trigger program_run_legacy_assignment before insert or update of active_program_id, program_started_on on public.athletes
  for each row execute function chalkup_runs.legacy_assignment();
create trigger program_run_programs_write_lock before insert or update or delete on public.programs
  for each statement execute function chalkup_runs.lock_trigger();
create trigger program_run_program_changed before update or delete on public.programs
  for each row execute function chalkup_runs.template_changed();
create trigger program_run_cells_write_lock before insert or update or delete on public.program_days
  for each statement execute function chalkup_runs.lock_trigger();
create trigger program_run_cells_changed before insert or update or delete on public.program_days
  for each row execute function chalkup_runs.cells_changed();
create trigger program_run_overrides_write_lock before insert or update or delete on public.athlete_day_overrides
  for each statement execute function chalkup_runs.lock_trigger();

-- Keep existing RPC signatures and ACLs. Fail the migration if a required
-- installed body differs at a call site instead of replacing an unknown body.
do $bridge$
declare
  v_signature text;
  v_old text;
  v_new text;
  v_access_start integer;
  v_access_end integer;
  v_input text;
  v_marker constant text := 'and not exists (select 1 from public.athlete_day_overrides o where o.workout_id = w.id)';
begin
  foreach v_signature in array array[
    'public.schedule_cell_for_date(uuid,date)',
    'public.assign_program_roster(uuid,date,jsonb)',
    'public.resolve_schedule_request(uuid,text,uuid,date)',
    'public.create_schedule_request(date,date,text)',
    'public.set_athlete_day_overrides(uuid,date,jsonb)',
    'public.save_program(uuid,text,text,integer,jsonb,jsonb)',
    'public.save_program_with_options(uuid,text,text,integer,jsonb,jsonb,date,text,text)',
    'public.delete_program(uuid)',
    'public.submit_athlete_workout_feedback(uuid,text,integer,text,integer,date)',
    'public.submit_athlete_workout_feedback_v2(uuid,uuid,jsonb,text,integer,text,date)'
  ] loop
    v_old := pg_get_functiondef(v_signature::regprocedure);
    insert into chalkup_runs.original_functions values (v_signature, v_old);
    v_old := replace(v_old, E'\r\n', E'\n');
    v_new := v_old;
    if v_signature like 'public.schedule_cell_for_date%' or v_signature like 'public.save_program_with_options%' then
      continue;
    elsif v_signature like 'public.submit_athlete_workout_feedback%' then
      v_new := replace(v_new, 'current_date', 'public.program_run_business_date()');
      v_access_start := strpos(v_new, '  if not exists (' || chr(10) || '    select 1 from public.workout_assignments wa');
      v_access_end := strpos(substr(v_new, greatest(v_access_start, 1)), 'end if;');
      if v_access_start = 0 or v_access_end = 0 then raise exception 'PROGRAM_RUN_BASELINE_FEEDBACK %', v_signature; end if;
      v_input := case when v_signature like '%_v2(%' then 'v_date' else 'coalesce(p_completed_date, public.program_run_business_date())' end;
      v_new := overlay(v_new placing format(E'  if not public.program_run_feedback_allowed(v_athlete_id, p_workout_id, %s) then\n    raise exception ''Workout is no longer available to this athlete or date'';\n  end if;', v_input)
        from v_access_start for v_access_end + length('end if;') - 1);
    elsif v_signature like 'public.save_program(%' or v_signature like 'public.delete_program%' then
      if position(v_marker in v_old) = 0 then raise exception 'PROGRAM_RUN_BASELINE_CLEANUP %', v_signature; end if;
      v_new := replace(v_old, v_marker, v_marker || E'\n     and not public.program_run_keep_workout(w.id)');
      v_new := replace(v_new, E'\nbegin\n', E'\nbegin\n  perform pg_advisory_xact_lock(1944939549, 290400);\n');
    elsif v_signature like 'public.create_schedule_request%' then
      v_new := replace(v_old, 'current_date', 'public.program_run_business_date()');
      if v_new = v_old then continue; end if;
    else
      if v_signature like 'public.resolve_schedule_request%' then
        v_new := replace(v_new, 'coalesce(p_today, current_date)', 'public.program_run_business_date()');
      elsif v_signature like 'public.set_athlete_day_overrides%' then
        v_new := replace(v_new, E'\n  for v_item', E'\n  p_today := public.program_run_business_date();\n  for v_item');
      end if;
      v_new := replace(v_new, 'current_date', 'public.program_run_business_date()');
      v_new := replace(v_new, E'\nbegin\n', E'\nbegin\n  perform pg_advisory_xact_lock(1944939549, 290400);\n');
    end if;
    if v_new = v_old then raise exception 'PROGRAM_RUN_BASELINE_FUNCTION %', v_signature; end if;
    execute v_new;
  end loop;
  v_signature := 'public.issue_scheduled_workout_share(uuid,uuid,date)';
  if to_regprocedure(v_signature) is not null then
    v_old := pg_get_functiondef(v_signature::regprocedure);
    insert into chalkup_runs.original_functions values (v_signature, v_old);
    v_old := replace(v_old, E'\r\n', E'\n');
    v_access_start := strpos(v_old, '  if not exists (' || chr(10) || '    with effective_cell as (');
    v_access_end := strpos(substr(v_old, greatest(v_access_start, 1)), 'end if;');
    if v_access_start = 0 or v_access_end = 0 then raise exception 'PROGRAM_RUN_BASELINE_SCHEDULED_SHARE'; end if;
    v_new := overlay(v_old placing E'  if not exists (\n    select 1 from public.schedule_cell_for_date(p_athlete_id, p_occurrence_date) c\n      where c.workout_id = p_workout_id and c.day_type in (''training'', ''recovery'')\n  ) then raise exception ''The scheduled occurrence is unavailable''; end if;'
      from v_access_start for v_access_end + length('end if;') - 1);
    v_new := replace(v_new, E'\nbegin\n', E'\nbegin\n  perform pg_advisory_xact_lock(1944939549, 290400);\n');
    execute v_new;
  end if;
end;
$bridge$;

create or replace function public.schedule_cell_for_date(p_athlete_id uuid, p_date date)
returns table(day_type public.day_type, workout_id uuid, notes text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform chalkup_runs.assert_scope(p_athlete_id, false);
  return query select c.day_type, c.workout_id, c.notes from chalkup_runs.cell(p_athlete_id, p_date) c
    where c.source in ('program', 'override');
end;
$$;

create or replace function public.save_program_with_options(
  p_program_id uuid, p_name text, p_description text, p_weeks integer, p_workouts jsonb, p_days jsonb,
  p_today date, p_apply text default 'now', p_adjustments text default 'keep'
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_today date;
  v_date date;
  v_run record;
  v_old record;
  v_new jsonb;
  v_week integer;
  v_day integer;
begin
  perform pg_advisory_xact_lock(1944939549, 290400);
  v_today := public.program_run_business_date();
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_today is null or abs(p_today - v_today) > 1 or p_apply is null or p_apply not in ('now','next')
    or p_adjustments is null or p_adjustments not in ('keep','reset')
    or p_weeks is null or p_weeks not between 1 and 12 then raise exception 'Invalid program save options'; end if;

  if p_program_id is not null then
    if not exists (select 1 from public.programs p where p.id = p_program_id and p.coach_id = auth.uid()) then
      raise exception 'Program not found or access denied';
    end if;
    if p_adjustments = 'reset' then
      delete from public.athlete_day_overrides o using public.program_run_save_assignments(p_program_id) r
        where r.athlete_id = o.athlete_id and o.coach_id = auth.uid() and o.date >= greatest(v_today, r.covers_from)
          and (r.effective_end is null or o.date <= r.effective_end)
          and not exists (select 1 from public.workout_feedback f where f.athlete_id = o.athlete_id and f.completed_date = o.date);
    end if;
    if p_apply = 'next' then
      for v_run in select r.* from public.program_run_save_assignments(p_program_id) r
        where r.covers_from <= v_today and (r.effective_end is null or r.effective_end >= v_today)
      loop
        v_week := 1 + ((v_today - date_trunc('week', v_run.starts_on::timestamp)::date) / 7) % p_weeks;
        for v_date in select v_today + i from generate_series(0, 7 - extract(isodow from v_today)::int) i loop
          continue when v_date > v_run.effective_end;
          continue when exists (select 1 from public.workout_feedback f where f.athlete_id = v_run.athlete_id and f.completed_date = v_date);
          select * into v_old from public.get_athlete_program_schedule(v_run.athlete_id, v_date, v_date);
          continue when v_old.source = 'override';
          v_day := extract(isodow from v_date)::int - 1;
          select c into v_new from jsonb_array_elements(p_days) c
            where (c ->> 'week')::integer = v_week and (c ->> 'day')::integer = v_day;
          if v_old.day_type::text is distinct from coalesce(v_new ->> 'day_type', 'rest')
            or v_old.workout_id::text is distinct from (v_new ->> 'workout_id') or v_new ->> 'workout_ref' is not null
            or v_old.notes is distinct from nullif(btrim(v_new ->> 'notes'), '') then
            insert into public.athlete_day_overrides (athlete_id, coach_id, date, day_type, workout_id, notes)
            values (v_run.athlete_id, auth.uid(), v_date, v_old.day_type, v_old.workout_id, v_old.notes)
            on conflict (athlete_id, date) do nothing;
          end if;
        end loop;
      end loop;
    end if;
  end if;
  return public.save_program(p_program_id, p_name, p_description, p_weeks, p_workouts, p_days);
end;
$$;

-- Draft #57 defines a restrictive policy using the old active program. Its
-- other read/archival restrictions remain in force when installed first.
do $$
declare v_predicate text;
begin
  select pg_get_expr(p.polwithcheck, p.polrelid) into v_predicate from pg_policy p
    where p.polrelid = 'public.workout_feedback'::regclass and p.polname = 'availability: current athlete feedback access';
  if found then
    insert into chalkup_runs.original_policies values ('availability: current athlete feedback access', v_predicate);
    alter policy "availability: current athlete feedback access" on public.workout_feedback
      with check (public.program_run_feedback_allowed(athlete_id, workout_id, completed_date));
  else
    create policy "program runs: dated athlete feedback" on public.workout_feedback as restrictive for insert to authenticated
      with check (public.program_run_feedback_allowed(athlete_id, workout_id, completed_date));
  end if;
end;
$$;

create policy "program runs: recent workouts" on public.workouts for select to authenticated
  using (public.program_run_recent_workout(id));
create policy "program runs: recent exercises" on public.workout_exercises for select to authenticated
  using (public.program_run_recent_workout(workout_id));
create policy "program runs: recent prehab" on public.workout_prehab for select to authenticated
  using (public.program_run_recent_workout(workout_id));

revoke all on all functions in schema chalkup_runs from public, anon, authenticated, service_role;
do $$
declare v_function text;
begin
  foreach v_function in array array[
    'public.program_run_business_date()', 'public.get_athlete_program_runs(uuid)',
    'public.get_athlete_program_schedule(uuid,date,date)', 'public.assign_athlete_program_run(uuid,uuid,date,uuid,integer,text)',
    'public.preview_program_run_choices(jsonb)', 'public.commit_program_run_choices(uuid)',
    'public.program_run_recent_workout(uuid)', 'public.program_run_feedback_allowed(uuid,uuid,date)',
    'public.program_run_keep_workout(uuid)', 'public.program_run_save_assignments(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_function);
    execute format('grant execute on function %s to authenticated', v_function);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
