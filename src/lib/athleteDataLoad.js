// A prescription/schedule is one snapshot. Never substitute [] for a failed
// relation query: that could let an athlete complete a workout they never saw.
import { ATHLETE_PORTAL_PROFILE } from './athleteProfile'
import { readAllRows } from './readAllRows'

export const WORKOUT_META = 'id, name, archived_at, workout_exercises(id), workout_prehab(id)'

// How often to look for signal again after a failed refresh.
export const RETRY_MS = 10000

// Replies that mean the server would not accept this login.
const REFUSED = /^(42501|PGRST30[123])$/

// Why a load failed: 'offline' if the server never answered, 'denied' if it
// answered that this person may not see it, otherwise 'other'.
export function loadProblem(error) {
  if (!error) return null
  if (error.denied) return 'denied'
  return error.offline || (error.cause && !error.cause.code) ? 'offline' : 'other'
}

// With an expired login and no signal to renew it, supabase-js sends requests
// as a stranger, who is shown nothing. That would look like lost access.
export async function requireSession(client) {
  const { data } = await client.auth.getSession()
  if (!data.session) throw Object.assign(new Error('Couldn’t check your login. Check your connection and try again.'), { offline: true })
}

export function resultData(result, label) {
  if (result.error) {
    const error = new Error(`Couldn’t load ${label}. Check your connection and try again.`)
    error.cause = result.error
    error.denied = REFUSED.test(result.error.code || '')
    throw error
  }
  return result.data
}

function rows(result, label) {
  const data = resultData(result, label)
  if (!Array.isArray(data)) throw new Error(`Couldn’t load ${label}. Please try again.`)
  return data
}

function prescriptionRows(result, label) {
  const data = rows(result, label)
  if (data.some(row => !row.id || !row.exercises?.id || !Number.isInteger(row.sets) || row.sets < 1)) {
    throw new Error('Some exercises are unavailable or incomplete. Retry, or ask your coach to check this workout.')
  }
  return data
}

export async function loadWorkoutPreview(client, workoutId, hydrate, signal) {
  const [workoutResult, mainResult, prehabResult] = await Promise.all([
    client.from('workouts').select('*').eq('id', workoutId).maybeSingle().abortSignal(signal),
    client.from('workout_exercises').select('*, exercises(*)').eq('workout_id', workoutId).order('position').abortSignal(signal),
    client.from('workout_prehab').select('*, exercises(*)').eq('workout_id', workoutId).order('position').abortSignal(signal),
  ])
  const workout = resultData(workoutResult, 'this workout')
  // Still check relation errors when the parent is unavailable. A transport
  // failure must not be misreported as a deleted or inaccessible workout.
  const exercises = prescriptionRows(mainResult, 'workout exercises')
  const prehabExercises = prescriptionRows(prehabResult, 'prehab exercises')
  if (!workout) return { workout: null, exercises: [], prehabExercises: [] }
  const media = await hydrate(exercises, prehabExercises)
  return { workout, exercises: media.exercises, prehabExercises: media.prehab }
}

export async function loadAthletePortal(client, athleteId, signal, { authoritative = false } = {}) {
  const athlete = resultData(await client.from('athletes').select(ATHLETE_PORTAL_PROFILE)
    .eq('id', athleteId).maybeSingle().abortSignal(signal), 'your athlete profile')
  if (!athlete) throw Object.assign(new Error('Your athlete profile is unavailable. Sign in again or ask your coach to check your access.'), { denied: true })
  const programId = authoritative ? null : athlete.active_program_id
  const [programResult, daysResult, overridesResult, feedbackResult, assignmentsResult] = await Promise.all([
    programId ? client.from('programs').select('id, name, duration_weeks').eq('id', programId).maybeSingle().abortSignal(signal) : { data: null },
    programId ? client.from('program_days').select(`week_number, day_of_week, day_type, workout_id, notes, workouts(${WORKOUT_META})`).eq('program_id', programId).abortSignal(signal) : { data: [] },
    client.from('athlete_day_overrides').select(`date, day_type, workout_id, notes, workouts(${WORKOUT_META})`).eq('athlete_id', athlete.id).abortSignal(signal),
    readAllRows(() => client.from('workout_feedback').select('id, workout_id, completed_date, submitted_at, rpe, emoji_rating, notes, exercises_completed, exercises_total, completion_snapshot, submission_id, workouts(id, name)').eq('athlete_id', athlete.id).order('submitted_at', { ascending: false }).order('id'), signal).then(data => ({ data })),
    client.from('workout_assignments').select(`workouts(${WORKOUT_META})`).eq('athlete_id', athlete.id).is('revoked_at', null).gt('expires_at', new Date().toISOString()).abortSignal(signal),
  ])
  const program = resultData(programResult, 'your program')
  if (programId && !program) throw new Error('Your assigned program is unavailable. Retry, or ask your coach to check your assignment.')
  return {
    athlete, program,
    days: rows(daysResult, 'your schedule'),
    overrides: rows(overridesResult, 'schedule changes'),
    feedback: rows(feedbackResult, 'workout completions'),
    assignments: rows(assignmentsResult, 'assigned workouts'),
  }
}

export async function loadAthleteMessages(client, athleteId, signal) {
  const [messages, threadResult, requests, coachResult] = await Promise.all([
    readAllRows(() => client.from('messages').select('id, sender, kind, body, request_id, created_at')
      .eq('athlete_id', athleteId).order('created_at', { ascending: false }).order('id'), signal),
    client.from('thread_state').select('athlete_read_at').eq('athlete_id', athleteId).maybeSingle().abortSignal(signal),
    readAllRows(() => client.from('schedule_requests').select('id, from_date, to_date, status, note, created_at')
      .eq('athlete_id', athleteId).order('created_at', { ascending: false }).order('id'), signal),
    client.rpc('athlete_coach_name').abortSignal(signal),
  ])
  return {
    messages,
    thread: resultData(threadResult, 'message status'),
    requests,
    coachName: resultData(coachResult, 'your coach') || 'Your coach',
  }
}
