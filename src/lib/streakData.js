import { supabase } from './supabase'
import { dueFor, displayStreak, shiftDateStr, todayFor, walkBackwardStreak } from './streaks'
import { readAllRows } from './readAllRows'
import { calendarIsOn, loadAthleteCalendar, readAthleteRuns, withCalendar } from './programCalendar'

export async function fetchProgramDaysByProgramIds(programIds, signal) {
  const map = new Map() // programId -> Map(cellKey -> { workout_id })
  if (programIds.length === 0) return map
  const data = await readAllRows(() => supabase
    .from('program_days')
    .select('program_id, week_number, day_of_week, workout_id, day_type, notes')
    .in('program_id', programIds).order('id'), signal)
  data.forEach(d => {
    if (!map.has(d.program_id)) map.set(d.program_id, new Map())
    map.get(d.program_id).set(`${d.week_number}:${d.day_of_week}`, { workout_id: d.workout_id, day_type: d.day_type, notes: d.notes })
  })
  return map
}

export async function fetchOverridesByAthleteIds(athleteIds, signal) {
  const map = new Map() // athleteId -> Map('YYYY-MM-DD' -> { day_type, workout_id, notes })
  if (athleteIds.length === 0) return map
  const data = await readAllRows(() => supabase
    .from('athlete_day_overrides')
    .select('athlete_id, date, day_type, workout_id, notes')
    .in('athlete_id', athleteIds).order('id'), signal)
  data.forEach(r => {
    if (!map.has(r.athlete_id)) map.set(r.athlete_id, new Map())
    map.get(r.athlete_id).set(r.date, { day_type: r.day_type, workout_id: r.workout_id, notes: r.notes })
  })
  return map
}

export async function fetchCompletedDatesByAthleteIds(athleteIds, signal) {
  const map = new Map() // athleteId -> Set(dateStr)
  if (athleteIds.length === 0) return map
  const data = await readAllRows(() => supabase
    .from('workout_feedback')
    .select('athlete_id, completed_date')
    .in('athlete_id', athleteIds)
    .not('completed_date', 'is', null).order('id'), signal)
  data.forEach(row => {
    if (!map.has(row.athlete_id)) map.set(row.athlete_id, new Set())
    map.get(row.athlete_id).add(row.completed_date)
  })
  return map
}

/**
 * athleteRows: [{ id, active_program_id, program_started_on, current_streak, streak_last_computed_date }]
 * programsById: Map(program_id -> { id, duration_weeks })
 * Returns Map(athleteId -> { streak, todayDue, todayWorkoutId, todayLogged }).
 */
export async function batchComputeStreaks(athleteRows, programsById, signal) {
  const ids = athleteRows.map(a => a.id)
  const programIds = [...new Set(athleteRows.map(a => a.active_program_id).filter(Boolean))]
  const [programDaysMap, completedMap, overridesMap] = await Promise.all([
    fetchProgramDaysByProgramIds(programIds, signal),
    fetchCompletedDatesByAthleteIds(ids, signal),
    fetchOverridesByAthleteIds(ids, signal),
  ])
  return computeStreaks(athleteRows, programsById, programDaysMap, completedMap, overridesMap)
}

/**
 * Same as batchComputeStreaks but over rows the caller already fetched, so
 * screens that need the raw data too (Today, Athletes) don't query twice.
 * programDaysMap: Map(programId -> Map(cellKey -> { workout_id }))
 * completedMap:   Map(athleteId -> Set('YYYY-MM-DD'))
 * overridesMap:   Map(athleteId -> Map('YYYY-MM-DD' -> { day_type, workout_id, notes })), optional
 */
export function computeStreaks(athleteRows, programsById, programDaysMap, completedMap, overridesMap = new Map()) {
  const result = new Map()

  for (const a of athleteRows) {
    const today = todayFor(a)
    const program = a.active_program_id ? programsById.get(a.active_program_id) : null
    const cellMap = program ? (programDaysMap.get(a.active_program_id) || new Map()) : new Map()
    const overrides = overridesMap.get(a.id)
    const dueCheck = (dateStr) => dueFor(a, program, cellMap, overrides, dateStr)
    const completedDates = completedMap.get(a.id) || new Set()

    // Treat the saved cutoff as legacy data. A late completion or a schedule
    // edit can change a day earlier than that cutoff.
    const elapsedStreak = walkBackwardStreak(today, completedDates, dueCheck)
    const { due: todayDue, workoutId: todayWorkoutId } = dueCheck(today)
    const todayLogged = completedDates.has(today)
    // A phone ahead of the business date may have logged "tomorrow" just before
    // the server calendar took over. That day already counted, so it stays.
    const ahead = a.calendar && completedDates.has(shiftDateStr(today, 1)) ? 1 : 0
    const streak = displayStreak(elapsedStreak, todayDue, todayLogged) + ahead

    result.set(a.id, { streak, todayDue, todayWorkoutId, todayLogged })
  }

  return result
}

/** Convenience wrapper for a single athlete (portal / profile views). */
export async function computeSingleAthleteStreak(athleteId, signal) {
  const reading = readAthleteRuns(supabase, athleteId, signal)
  reading.catch(() => {}) // reported below, after the athlete's own error
  const { data: athlete, error } = await supabase
    .from('athletes')
    .select('id, active_program_id, program_started_on, current_streak, streak_last_computed_date, programs:active_program_id(id, duration_weeks)')
    .eq('id', athleteId)
    .abortSignal(signal)
    .single()

  if (error) throw new Error('Could not load the athlete streak.', { cause: error })
  if (!athlete) return null

  // Once the server calendar is in charge, nothing is repeated on the device.
  const dated = async runs => {
    const completed = await fetchCompletedDatesByAthleteIds([athleteId], signal)
    const calendar = await loadAthleteCalendar(supabase, runs, { logged: [...(completed.get(athleteId) || [])] }, signal)
    return computeStreaks([withCalendar(athlete, calendar)], new Map(), new Map(), completed).get(athleteId)
  }
  if (calendarIsOn()) return dated(await reading)

  const program = athlete.programs || null
  const programsById = new Map(program ? [[program.id, program]] : [])
  const row = {
    id: athlete.id,
    active_program_id: athlete.active_program_id,
    program_started_on: athlete.program_started_on,
    current_streak: athlete.current_streak,
    streak_last_computed_date: athlete.streak_last_computed_date,
  }
  const results = await batchComputeStreaks([row], programsById, signal)
  const runs = await reading
  return runs ? dated(runs) : results.get(athleteId)
}
