// A prescription/schedule is one snapshot. Never substitute [] for a failed
// relation query: that could let an athlete complete a workout they never saw.
const META = 'id, name, archived_at, workout_exercises(id), workout_prehab(id)'

function resultData(result, label) {
  if (result.error) {
    const error = new Error(`Couldn’t load ${label}. Check your connection and try again.`)
    error.cause = result.error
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

export async function loadAthletePortal(client, athlete, signal) {
  const programId = athlete.active_program_id
  const [programResult, daysResult, overridesResult, feedbackResult, assignmentsResult, messagesResult, threadResult, requestsResult, coachResult] = await Promise.all([
    programId ? client.from('programs').select('id, name, duration_weeks').eq('id', programId).maybeSingle().abortSignal(signal) : { data: null },
    programId ? client.from('program_days').select(`week_number, day_of_week, day_type, workout_id, notes, workouts(${META})`).eq('program_id', programId).abortSignal(signal) : { data: [] },
    client.from('athlete_day_overrides').select(`date, day_type, workout_id, notes, workouts(${META})`).eq('athlete_id', athlete.id).abortSignal(signal),
    client.from('workout_feedback').select('id, workout_id, completed_date, submitted_at, rpe, emoji_rating, notes, exercises_completed, exercises_total, completion_snapshot, submission_id, workouts(id, name)').eq('athlete_id', athlete.id).order('submitted_at', { ascending: false }).abortSignal(signal),
    client.from('workout_assignments').select(`workouts(${META})`).eq('athlete_id', athlete.id).is('revoked_at', null).gt('expires_at', new Date().toISOString()).abortSignal(signal),
    client.from('messages').select('id, sender, kind, body, request_id, created_at').eq('athlete_id', athlete.id).order('created_at').abortSignal(signal),
    client.from('thread_state').select('athlete_read_at').eq('athlete_id', athlete.id).maybeSingle().abortSignal(signal),
    client.from('schedule_requests').select('id, from_date, to_date, status, note, created_at').eq('athlete_id', athlete.id).order('created_at').abortSignal(signal),
    client.rpc('athlete_coach_name').abortSignal(signal),
  ])
  const program = resultData(programResult, 'your program')
  if (programId && !program) throw new Error('Your assigned program is unavailable. Retry, or ask your coach to check your assignment.')
  return {
    program,
    days: rows(daysResult, 'your schedule'),
    overrides: rows(overridesResult, 'schedule changes'),
    feedback: rows(feedbackResult, 'workout completions'),
    assignments: rows(assignmentsResult, 'assigned workouts'),
    messages: rows(messagesResult, 'coach messages'),
    thread: resultData(threadResult, 'message status'),
    requests: rows(requestsResult, 'schedule requests'),
    coachName: resultData(coachResult, 'your coach') || 'Your coach',
  }
}
