begin;

drop policy "availability: current athlete feedback access" on public.workout_feedback;
drop policy "availability: visible workout for prehab" on public.workout_prehab;
drop policy "availability: visible workout for exercises" on public.workout_exercises;
drop policy "availability: unarchived workouts or coach" on public.workouts;
drop policy "availability: current assignments or coach" on public.workout_assignments;
drop function athlete_workout_availability.lock_feedback_access(uuid, uuid);
drop function athlete_workout_availability.is_unarchived(uuid);
drop schema athlete_workout_availability;

commit;
