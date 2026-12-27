-- Preserve every existing note, then keep it out of the athlete profile entirely.
-- The empty legacy column lets installed portal clients continue to select '*'.
lock table public.athletes in access exclusive mode;

create table public.athlete_coach_notes (
  athlete_id uuid primary key references public.athletes(id) on delete cascade,
  notes text
);
alter table public.athlete_coach_notes enable row level security;
revoke all on public.athlete_coach_notes from public, anon, authenticated;
grant select, insert, update on public.athlete_coach_notes to authenticated;

create policy "Coaches can read their own roster notes" on public.athlete_coach_notes
  for select to authenticated
  using (exists (
    select 1 from public.athletes a
    where a.id = athlete_id and a.coach_id = (select auth.uid())
  ));

create policy "Coaches can add their own roster notes" on public.athlete_coach_notes
  for insert to authenticated
  with check (exists (
    select 1 from public.athletes a
    where a.id = athlete_id and a.coach_id = (select auth.uid())
  ));

create policy "Coaches can update their own roster notes" on public.athlete_coach_notes
  for update to authenticated
  using (exists (
    select 1 from public.athletes a
    where a.id = athlete_id and a.coach_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.athletes a
    where a.id = athlete_id and a.coach_id = (select auth.uid())
  ));

insert into public.athlete_coach_notes (athlete_id, notes)
  select id, notes from public.athletes where notes is not null;

do $$
begin
  if exists (
    select 1 from public.athletes a
    left join public.athlete_coach_notes n on n.athlete_id = a.id
    where a.notes is not null and a.notes is distinct from n.notes
  ) then
    raise exception 'Coach notes did not copy. No data was moved.';
  end if;
end;
$$;

update public.athletes set notes = null where notes is not null;
alter table public.athletes add constraint athletes_legacy_notes_empty check (notes is null);
drop policy if exists "athletes can update own row" on public.athletes;

-- Keep signing in, program assignment, coach-side streak caching and legacy
-- invite links working, but keep authenticated clients out of login binding.
revoke insert, update, truncate, trigger, references on public.athletes from public, anon, authenticated;
revoke insert (user_id, email, notes), update (id, coach_id, user_id, email, notes, created_at)
  on public.athletes from public, anon, authenticated;
grant insert (coach_id, full_name, group_name, level) on public.athletes to authenticated;
grant update (full_name, group_name, level, invite_token, invite_sent_at, active_program_id,
  program_started_on, current_streak, streak_last_computed_date) on public.athletes to authenticated;

-- Updating the athlete and their note is one transaction. RLS applies to both.
create function public.save_coach_athlete_profile(
  p_athlete_id uuid, p_full_name text, p_group_name text, p_level text, p_notes text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then raise exception 'Sign in first'; end if;
  if nullif(btrim(p_full_name), '') is null then raise exception 'Name is required'; end if;

  if p_athlete_id is null then
    insert into public.athletes (coach_id, full_name, group_name, level)
      values (v_user, btrim(p_full_name), nullif(btrim(p_group_name), ''), nullif(btrim(p_level), ''))
      returning id into v_id;
  else
    update public.athletes
      set full_name = btrim(p_full_name), group_name = nullif(btrim(p_group_name), ''), level = nullif(btrim(p_level), '')
      where id = p_athlete_id and coach_id = v_user
      returning id into v_id;
  end if;
  if v_id is null then raise exception 'Athlete not found'; end if;

  insert into public.athlete_coach_notes (athlete_id, notes)
    values (v_id, nullif(btrim(p_notes), ''))
    on conflict (athlete_id) do update set notes = excluded.notes;
  return v_id;
end;
$$;

revoke all on function public.save_coach_athlete_profile(uuid,text,text,text,text) from public, anon;
grant execute on function public.save_coach_athlete_profile(uuid,text,text,text,text) to authenticated;
notify pgrst, 'reload schema';
