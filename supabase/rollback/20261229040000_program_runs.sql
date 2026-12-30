begin;
set local lock_timeout = '3s';

lock table public.athletes, public.programs, public.program_days, public.athlete_day_overrides,
  public.workouts, public.workout_assignments, public.workout_exercises, public.workout_prehab,
  public.workout_feedback
  in share row exclusive mode;

do $$
declare v_original record;
begin
  if to_regnamespace('chalkup_runs') is null then raise exception 'PROGRAM_RUN_UNDO_NOT_INSTALLED'; end if;
  for v_original in select * from chalkup_runs.applied_functions loop
    if pg_get_functiondef(to_regprocedure(v_original.signature)) is distinct from v_original.definition then
      raise exception 'PROGRAM_RUN_UNDO_DRIFT %', v_original.signature;
    end if;
  end loop;
  if exists (select 1 from chalkup_runs.applied_policy a left join pg_policy p
    on p.polname = a.name and p.polrelid = a.relation
    where (to_jsonb(p) - 'oid') is distinct from a.definition) then
    raise exception 'PROGRAM_RUN_UNDO_DRIFT policy';
  end if;
  if to_regclass('cron.job') is not null and to_regprocedure('cron.unschedule(text)') is not null then
    if exists (select 1 from cron.job where jobname = 'chalkup-program-runs' and username = current_user) then
      execute 'select cron.unschedule(''chalkup-program-runs'')';
    end if;
  end if;
  for v_original in select definition from chalkup_runs.original_functions loop
    execute v_original.definition;
  end loop;
  select * into v_original from chalkup_runs.original_policies
    where name = 'availability: current athlete feedback access';
  if found then
    execute format('alter policy %I on public.workout_feedback with check (%s)', v_original.name, v_original.predicate);
  else
    drop policy "program runs: dated athlete feedback" on public.workout_feedback;
  end if;
end;
$$;

drop policy "program runs: recent workouts" on public.workouts;
drop policy "program runs: recent exercises" on public.workout_exercises;
drop policy "program runs: recent prehab" on public.workout_prehab;
drop trigger program_run_athletes_write_lock on public.athletes;
drop trigger program_run_legacy_assignment on public.athletes;
drop trigger program_run_programs_write_lock on public.programs;
drop trigger program_run_program_changed on public.programs;
drop trigger program_run_cells_write_lock on public.program_days;
drop trigger program_run_cells_changed on public.program_days;
drop trigger program_run_overrides_write_lock on public.athlete_day_overrides;
drop trigger program_run_workouts_write_lock on public.workouts;
drop trigger program_run_workout_assignments_write_lock on public.workout_assignments;
drop trigger program_run_workout_exercises_write_lock on public.workout_exercises;
drop trigger program_run_workout_prehab_write_lock on public.workout_prehab;

drop function public.program_run_business_date();
drop function public.program_run_edit_date(date);
drop function public.get_athlete_program_runs(uuid);
drop function public.get_athlete_program_schedule(uuid,date,date);
drop function public.get_roster_program_runs(uuid[]);
drop function public.get_roster_program_schedule(uuid[],date,date);
drop function public.assign_athlete_program_run(uuid,uuid,date,uuid,integer,text);
drop function public.preview_program_run_choices(jsonb);
drop function public.commit_program_run_choices(uuid);
drop function public.program_run_recent_workout(uuid);
drop function public.program_run_feedback_allowed(uuid,uuid,date);
drop function public.program_run_keep_workout(uuid);
drop function public.program_run_save_assignments(uuid);

-- Retain the ledger, due dates, committed previews and system messages.
-- Disarm the job entrypoint even if an external scheduler has not stopped yet.
drop function chalkup_runs.install_scheduler();
drop function chalkup_runs.tick();
drop function chalkup_runs.configure(text,boolean);
update chalkup_runs.settings set enabled = false;
do $$
begin
  if to_regnamespace('chalkup_runs_retired_20261229040000') is null then
    alter schema chalkup_runs rename to chalkup_runs_retired_20261229040000;
  else
    execute format('alter schema chalkup_runs rename to %I', 'chalkup_runs_retired_' || txid_current());
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
