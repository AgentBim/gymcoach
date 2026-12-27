// Supabase-backed wrapper around streaks.js: fetches what's needed to
// evaluate an athlete's (or a roster's worth of athletes') streak, advances
// the cache, persists it, and returns the number to display. Both the
// athlete portal and coach views go through this so their numbers can't
// drift apart from each other or from the underlying rule.
import { supabase } from './supabase'
import { advanceStreakCache, isDueOnDate, displayStreak, todayLocal, shiftDateStr } from './streaks'

export async function fetchProgramDaysByProgramIds(programIds, signal) {
  const map = new Map() // programId -> Map(cellKey -> { workout_id })
  if (programIds.length === 0) return map
  const { data, error } = await supabase
    .from('program_days')
    .select('program_id, week_number, day_of_week, workout_id, day_type, notes')
    .in('program_id', programIds)
    .abortSignal(signal)
  if (error || !Array.isArray(data)) throw new Error('Couldn’t load program schedules.')
  data.forEach(d => {
    if (!map.has(d.program_id)) map.set(d.program_id, new Map())
    map.get(d.program_id).set(`${d.week_number}:${d.day_of_week}`, { workout_id: d.workout_id, day_type: d.day_type, notes: d.notes })
  })
  return map
}

export async function fetchOverridesByAthleteIds(athleteIds, signal) {
  const map = new Map() // athleteId -> Map('YYYY-MM-DD' -> { day_type, workout_id, notes })
  if (athleteIds.length === 0) return map
  const { data, error } = await supabase
    .from('athlete_day_overrides')
    .select('athlete_id, date, day_type, workout_id, notes')
    .in('athlete_id', athleteIds)
    .abortSignal(signal)
  if (error || !Array.isArray(data)) throw new Error('Couldn’t load schedule adjustments.')
  data.forEach(r => {
    if (!map.has(r.athlete_id)) map.set(r.athlete_id, new Map())
    map.get(r.athlete_id).set(r.date, { day_type: r.day_type, workout_id: r.workout_id, notes: r.notes })
  })
  return map
}

export async function fetchCompletedDatesByAthleteIds(athleteIds, signal) {
  const map = new Map() // athleteId -> Set(dateStr)
  if (athleteIds.length === 0) return map
  const { data, error } = await supabase
    .from('workout_feedback')
    .select('athlete_id, completed_date')
    .in('athlete_id', athleteIds)
    .not('completed_date', 'is', null)
    .abortSignal(signal)
  if (error || !Array.isArray(data)) throw new Error('Couldn’t load workout completions.')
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
 * Fire-and-forgets a persist of any athlete whose cache advanced.
 */
export async function batchComputeStreaks(athleteRows, programsById) {
  const ids = athleteRows.map(a => a.id)
  const programIds = [...new Set(athleteRows.map(a => a.active_program_id).filter(Boolean))]
  const [programDaysMap, completedMap, overridesMap] = await Promise.all([
    fetchProgramDaysByProgramIds(programIds),
    fetchCompletedDatesByAthleteIds(ids),
    fetchOverridesByAthleteIds(ids),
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
export function computeStreaks(athleteRows, programsById, programDaysMap, completedMap, overridesMap = new Map(), { persist = true } = {}) {
  const today = todayLocal()
  const yesterday = shiftDateStr(today, -1)
  const result = new Map()
  const toPersist = []

  for (const a of athleteRows) {
    const program = a.active_program_id ? programsById.get(a.active_program_id) : null
    const cellMap = program ? (programDaysMap.get(a.active_program_id) || new Map()) : new Map()
    const overrides = overridesMap.get(a.id)
    const dueCheck = (dateStr) => isDueOnDate(dateStr, program, a.program_started_on, cellMap, overrides)
    const completedDates = completedMap.get(a.id) || new Set()

    const advance = advanceStreakCache({
      cachedStreak: a.current_streak || 0,
      lastComputedDate: a.streak_last_computed_date,
      throughDate: yesterday,
      completedDates,
      dueCheck,
    })

    const { due: todayDue, workoutId: todayWorkoutId } = dueCheck(today)
    const todayLogged = completedDates.has(today)
    const streak = displayStreak(advance.streak, todayDue, todayLogged)

    result.set(a.id, { streak, todayDue, todayWorkoutId, todayLogged })

    if (advance.streak !== (a.current_streak || 0) || advance.lastComputedDate !== a.streak_last_computed_date) {
      toPersist.push({ id: a.id, current_streak: advance.streak, streak_last_computed_date: advance.lastComputedDate })
    }
  }

  if (persist) {
    // Cache writes belong to coach views. UPDATE avoids attempting a partial
    // athlete INSERT, which needs required profile fields before ON CONFLICT.
    for (const { id, ...cache } of toPersist) {
      supabase.from('athletes').update(cache).eq('id', id).then(({ error }) => {
        if (error) console.error('Failed to persist streak cache', error)
      }).catch(error => console.error('Failed to persist streak cache', error))
    }
  }

  return result
}

/** Convenience wrapper for a single athlete (portal / profile views). */
export async function computeSingleAthleteStreak(athleteId) {
  const { data: athlete, error } = await supabase
    .from('athletes')
    .select('id, active_program_id, program_started_on, current_streak, streak_last_computed_date, programs:active_program_id(id, duration_weeks)')
    .eq('id', athleteId)
    .single()

  if (error) throw new Error('Couldn’t load the athlete.')
  if (!athlete) return null

  const program = athlete.programs || null
  const programsById = new Map(program ? [[program.id, program]] : [])
  const row = {
    id: athlete.id,
    active_program_id: athlete.active_program_id,
    program_started_on: athlete.program_started_on,
    current_streak: athlete.current_streak,
    streak_last_computed_date: athlete.streak_last_computed_date,
  }
  const results = await batchComputeStreaks([row], programsById)
  return results.get(athleteId)
}
