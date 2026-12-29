-- Apply only if the deployed RPC still matches 20261229010000 and no later
-- migration depends on the issuance function or the private occurrence table.
begin;

create or replace function public.submit_workout_feedback(
  p_share_token text,
  p_emoji_rating text default null,
  p_rpe integer default null,
  p_notes text default null,
  p_exercises_completed integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_assignment_id uuid;
  v_workout_id uuid;
  v_athlete_name text;
  v_total integer;
  v_feedback_id uuid;
begin
  if p_share_token is null or length(p_share_token) <> 64
     or p_share_token !~ '^[0-9a-f]+$' then
    raise exception 'Invalid assignment token';
  end if;

  select wa.id, wa.workout_id, a.full_name
    into v_assignment_id, v_workout_id, v_athlete_name
  from public.workout_assignments wa
  join public.athletes a on a.id = wa.athlete_id
  where wa.assignment_token = p_share_token
    and wa.revoked_at is null
    and wa.expires_at > now()
  for update of wa;

  if v_assignment_id is null then raise exception 'Assignment not found or expired'; end if;
  select count(*)::integer into v_total from public.workout_exercises where workout_id = v_workout_id;
  if p_emoji_rating is not null and p_emoji_rating not in ('easy', 'good', 'hard', 'veryhard') then raise exception 'Invalid rating'; end if;
  if p_rpe is not null and (p_rpe < 1 or p_rpe > 10) then raise exception 'RPE must be between 1 and 10'; end if;
  if length(coalesce(p_notes, '')) > 1000 then raise exception 'Feedback is too long'; end if;
  if p_exercises_completed < 0 or p_exercises_completed > v_total then raise exception 'Invalid completed exercise count'; end if;

  insert into public.workout_feedback (
    workout_id, assignment_id, share_token, emoji_rating, rpe, notes,
    exercises_completed, exercises_total, athlete_name
  ) values (
    v_workout_id, v_assignment_id, p_share_token,
    p_emoji_rating, p_rpe, nullif(btrim(p_notes), ''),
    p_exercises_completed, v_total, v_athlete_name
  ) returning id into v_feedback_id;
  return v_feedback_id;
exception
  when unique_violation then raise exception 'Feedback has already been submitted for this assignment';
end;
$function$;

drop function if exists public.issue_scheduled_workout_share(uuid, uuid, date);
drop table if exists workout_share_private.occurrences;
drop schema if exists workout_share_private;

commit;
