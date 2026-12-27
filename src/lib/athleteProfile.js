// The athlete portal needs only these fields; never add coach-side fields here.
export const ATHLETE_PORTAL_PROFILE = 'id, full_name, active_program_id, program_started_on, current_streak, streak_last_computed_date'

export const COACH_ATHLETE_PROFILE = 'id, full_name, group_name, level, email, user_id, invite_token, active_program_id, program_started_on, athlete_coach_notes(notes)'

export function coachNotes(profile) {
  return profile.athlete_coach_notes?.notes ?? ''
}

export async function loadCoachAthlete(supabase, id, coachId) {
  return supabase.from('athletes').select(COACH_ATHLETE_PROFILE).eq('id', id).eq('coach_id', coachId).single()
}
