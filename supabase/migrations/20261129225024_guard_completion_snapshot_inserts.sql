-- Table INSERT is an existing athlete API, so the detailed contract must be
-- checked by RLS as well as by the v2 RPC. Keep legacy aggregate-only inserts
-- working while preventing fabricated names/prescriptions in new snapshots.
create function public.completion_snapshot_matches_prescription(
  p_workout_id uuid,
  p_snapshot jsonb,
  p_exercises_completed integer,
  p_exercises_total integer
)
returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  v_prescription jsonb;
  v_row jsonb;
  v_input jsonb;
  v_main_completed integer := 0;
  v_main_total integer := 0;
begin
  if auth.uid() is null or p_snapshot is null
    or jsonb_typeof(p_snapshot) is distinct from 'object'
    or p_snapshot->'version' is distinct from '1'::jsonb
    or jsonb_typeof(p_snapshot->'items') is distinct from 'array'
    or octet_length(p_snapshot::text) > 262144
  then return false; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'group', r.kind, 'row_id', r.id, 'exercise_id', r.exercise_id,
      'name', e.name, 'prescribed_sets', r.sets, 'reps', r.reps,
      'duration_seconds', r.duration_seconds, 'rest_seconds', r.rest_seconds
    ) order by r.group_order, r.position, r.id), '[]'::jsonb)
    into v_prescription
    from (
      select 'prehab' as kind, 0 as group_order, id, exercise_id, position, sets, reps, duration_seconds, rest_seconds
        from public.workout_prehab where workout_id = p_workout_id
      union all
      select 'main', 1, id, exercise_id, position, sets, reps, duration_seconds, rest_seconds
        from public.workout_exercises where workout_id = p_workout_id
    ) r join public.exercises e on e.id = r.exercise_id;

  if jsonb_array_length(v_prescription) = 0
    or jsonb_array_length(p_snapshot->'items') <> jsonb_array_length(v_prescription)
    or p_snapshot->>'prescription_version' is distinct from md5(v_prescription::text)
    or p_snapshot->>'workout_name' is distinct from (select name from public.workouts where id = p_workout_id)
  then return false; end if;

  for v_row in select value from jsonb_array_elements(v_prescription) loop
    select value into v_input from jsonb_array_elements(p_snapshot->'items')
      where value->>'group' = v_row->>'group' and value->>'row_id' = v_row->>'row_id';
    if jsonb_typeof(v_input) is distinct from 'object' then return false; end if;
    if not found or (select count(*) from jsonb_array_elements(p_snapshot->'items')
        where value->>'group' = v_row->>'group' and value->>'row_id' = v_row->>'row_id') <> 1
      or (v_input - 'completed_sets') is distinct from v_row
      or jsonb_typeof(v_input->'completed_sets') is distinct from 'number'
      or (v_input->>'completed_sets') !~ '^(0|[1-9][0-9]*)$'
    then return false; end if;
    if (v_input->>'completed_sets')::numeric > (v_row->>'prescribed_sets')::numeric then return false; end if;
    if v_row->>'group' = 'main' then
      v_main_total := v_main_total + 1;
      if v_input->'completed_sets' = v_row->'prescribed_sets' then v_main_completed := v_main_completed + 1; end if;
    end if;
  end loop;
  return p_exercises_completed is not distinct from v_main_completed
    and p_exercises_total is not distinct from v_main_total;
end;
$function$;

revoke all on function public.completion_snapshot_matches_prescription(uuid, jsonb, integer, integer) from public, anon;
grant execute on function public.completion_snapshot_matches_prescription(uuid, jsonb, integer, integer) to authenticated;

alter policy "athletes can insert own workout_feedback" on public.workout_feedback
  with check (
    exists (select 1 from public.athletes where athletes.id = workout_feedback.athlete_id and athletes.user_id = auth.uid())
    and (completion_snapshot is null or public.completion_snapshot_matches_prescription(
      workout_id, completion_snapshot, exercises_completed, exercises_total
    ))
  );
