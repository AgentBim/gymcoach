begin;

drop policy "availability: current athlete feedback access" on public.workout_feedback;
drop policy "availability: visible workout for prehab" on public.workout_prehab;
drop policy "availability: visible workout for exercises" on public.workout_exercises;
drop policy "availability: current assignments or coach" on public.workout_assignments;
drop function athlete_workout_availability.lock_feedback_access(uuid, uuid);
drop function athlete_workout_availability.is_unarchived(uuid);
drop schema athlete_workout_availability;

do $bridge$
declare
  v_signature text;
  v_definition text;
  v_lock constant text := E'  perform 1 from public.programs p\n'
    || E'    where p.id = p_program_id and p.coach_id = auth.uid() for update;\n';
begin
  foreach v_signature in array array[
    'public.delete_program(uuid)',
    'public.save_program_with_options(uuid,text,text,integer,jsonb,jsonb,date,text,text)'
  ] loop
    v_definition := pg_get_functiondef(v_signature::regprocedure);
    if strpos(v_definition, E'\nbegin\n' || v_lock) = 0 then
      raise exception 'Undo later program migrations before undoing workout availability: %', v_signature;
    end if;
    execute replace(v_definition, E'\nbegin\n' || v_lock, E'\nbegin\n');
  end loop;
end;
$bridge$;

commit;
