-- Repair databases where 0014 was previously recorded with a local policy correction.
drop policy if exists "athletes manage own thread state" on public.thread_state;
create policy "athletes manage own thread state" on public.thread_state
  for all to authenticated
  using (exists (select 1 from public.athletes a where a.id = thread_state.athlete_id and a.user_id = auth.uid()))
  with check (exists (select 1 from public.athletes a where a.id = thread_state.athlete_id and a.user_id = auth.uid() and a.coach_id = thread_state.coach_id));


create function public.schedule_cell_for_date(p_athlete_id uuid, p_date date)
returns table(day_type public.day_type, workout_id uuid, notes text)
language sql stable security invoker set search_path = ''
as $$
  select o.day_type, o.workout_id, o.notes
    from public.athlete_day_overrides o
    where o.athlete_id = p_athlete_id and o.date = p_date
  union all
  select d.day_type, d.workout_id, d.notes
    from public.athletes a
    join public.programs p on p.id = a.active_program_id
    join public.program_days d on d.program_id = p.id
      and d.week_number = 1 + (((date_trunc('week', p_date)::date -
        date_trunc('week', a.program_started_on)::date) / 7) % nullif(p.duration_weeks, 0))
      and d.day_of_week = extract(isodow from p_date)::int - 1
    where a.id = p_athlete_id and p_date >= a.program_started_on
      and not exists (select 1 from public.athlete_day_overrides o where o.athlete_id = a.id and o.date = p_date)
$$;

revoke execute on function public.schedule_cell_for_date(uuid, date) from public, anon;
grant execute on function public.schedule_cell_for_date(uuid, date) to authenticated;

create or replace function public.resolve_schedule_request(p_request_id uuid, p_action text, p_workout_id uuid default null, p_today date default null)
returns void
language plpgsql
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.schedule_requests%rowtype;
  v_athlete public.athletes%rowtype;
  v_source record;
  v_target record;
  v_today date := coalesce(p_today, current_date);
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  if p_action is null or p_action not in ('approve', 'decline') then
    raise exception 'Invalid action';
  end if;
  if abs(v_today - current_date) > 1 then
    raise exception 'Invalid date';
  end if;
  select * into v_req from public.schedule_requests where id = p_request_id and coach_id = v_uid for update;
  if v_req.id is null then
    raise exception 'Request not found';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'That request was already answered';
  end if;

  if p_action = 'approve' then
    if v_req.to_date is null or v_req.to_date = v_req.from_date then
      raise exception 'That request has no new day to move to';
    end if;
    if v_req.from_date < v_today or v_req.to_date < v_today then
      raise exception 'Only upcoming days can be moved';
    end if;
    select * into v_athlete from public.athletes
      where id = v_req.athlete_id and coach_id = v_uid for update;
    if not found then raise exception 'Athlete not found'; end if;
    if v_athlete.active_program_id is not null then
      perform 1 from public.programs where id = v_athlete.active_program_id for share;
    end if;
    select * into v_source from public.schedule_cell_for_date(v_req.athlete_id, v_req.from_date);
    select * into v_target from public.schedule_cell_for_date(v_req.athlete_id, v_req.to_date);
    if v_source.day_type is distinct from 'training' or v_source.workout_id is null
      or v_source.workout_id is distinct from p_workout_id then
      raise exception 'The source workout changed or is unavailable. Reload the schedule.';
    end if;
    if v_target.workout_id is not null or v_target.day_type = 'competition' then
      raise exception 'The destination already has a planned session';
    end if;
    if exists (select 1 from public.workout_feedback f where f.athlete_id = v_req.athlete_id and f.completed_date in (v_req.from_date, v_req.to_date)) then
      raise exception 'One of those days is already logged and can''t change';
    end if;
    if p_workout_id is not null and not public.workout_owned_by_coach(p_workout_id, v_uid) then
      raise exception 'Workout not found';
    end if;
    insert into public.athlete_day_overrides (athlete_id, coach_id, date, day_type, workout_id)
    values (v_req.athlete_id, v_uid, v_req.from_date, 'rest', null)
    on conflict (athlete_id, date) do update set day_type = 'rest', workout_id = null, notes = null;
    insert into public.athlete_day_overrides (athlete_id, coach_id, date, day_type, workout_id, notes)
    values (v_req.athlete_id, v_uid, v_req.to_date, 'training', p_workout_id, v_source.notes)
    on conflict (athlete_id, date) do update
      set day_type = excluded.day_type, workout_id = excluded.workout_id, notes = excluded.notes;
    insert into public.messages (coach_id, athlete_id, sender, kind, body, request_id)
    values (v_uid, v_req.athlete_id, 'system', 'schedule_change',
      to_char(v_req.from_date, 'FMDay, Mon FMDD') || ' moved to ' || to_char(v_req.to_date, 'FMDay, Mon FMDD') || ', as you asked.', v_req.id);
  end if;

  update public.schedule_requests
     set status = case p_action when 'approve' then 'approved' else 'declined' end,
         resolved_at = now()
   where id = v_req.id;

  insert into public.thread_state (athlete_id, coach_id, coach_read_at)
  values (v_req.athlete_id, v_uid, now())
  on conflict (athlete_id) do update set coach_read_at = now();
end;
$function$;
