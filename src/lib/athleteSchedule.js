// One athlete's schedule inputs (program, its cells, personal overrides) plus
// the workout names they reference. Used where a screen needs "what is X
// doing on date D" for a single athlete, e.g. a schedule request in the Inbox.
import { supabase } from './supabase'
import { dayFor } from './streaks'
import { calendarIsOn, loadAthleteCalendar, loadCalendarWorkouts, readAthleteRuns, withCalendar } from './programCalendar'

/** @param date the day the screen will ask planFor about */
export async function loadAthleteSchedule(athleteId, date) {
  const reading = readAthleteRuns(supabase, athleteId)
  reading.catch(() => {}) // reported below, after the athlete's own errors
  const dated = async runs => {
    const calendar = await loadAthleteCalendar(supabase, runs, { only: date })
    const row = calendar.days.get(date)
    const workouts = row.workout_name ? [] : await loadCalendarWorkouts(supabase, calendar, {}, 'id, name')
    return { athlete: withCalendar({ id: athleteId }, calendar), names: Object.fromEntries(workouts.map(w => [w.id, w.name])) }
  }
  if (calendarIsOn()) return dated(await reading)
  const { data: athlete, error } = await supabase.from('athletes').select('id, full_name, active_program_id, program_started_on, current_streak').eq('id', athleteId).single()
  if (error || !athlete) throw new Error('Could not load the athlete schedule.')
  const [progRes, daysRes, ovRes] = await Promise.all([
    athlete.active_program_id ? supabase.from('programs').select('id, name, duration_weeks').eq('id', athlete.active_program_id).single() : Promise.resolve({ data: null }),
    athlete.active_program_id
      ? supabase.from('program_days').select('week_number, day_of_week, day_type, workout_id, notes, workouts(id, name)').eq('program_id', athlete.active_program_id)
      : Promise.resolve({ data: [] }),
    supabase.from('athlete_day_overrides').select('date, day_type, workout_id, notes, workouts(id, name)').eq('athlete_id', athleteId),
  ])
  if ([progRes, daysRes, ovRes].some(result => result.error)) throw new Error('Could not load the athlete schedule.')
  const cells = new Map()
  const names = {}
  ;(daysRes.data || []).forEach(d => {
    cells.set(`${d.week_number}:${d.day_of_week}`, { workout_id: d.workout_id, day_type: d.day_type, notes: d.notes })
    if (d.workouts) names[d.workouts.id] = d.workouts.name
  })
  const overrides = new Map()
  ;(ovRes.data || []).forEach(o => {
    overrides.set(o.date, { day_type: o.day_type, workout_id: o.workout_id, notes: o.notes })
    if (o.workouts) names[o.workouts.id] = o.workouts.name
  })
  const runs = await reading
  return runs ? dated(runs) : { athlete, program: progRes.data || null, cells, overrides, names }
}

/** What the athlete is scheduled to do on a date: { kind, workoutId, name }. */
export function planFor(schedule, date) {
  const d = dayFor(schedule.athlete, schedule.program, schedule.cells, schedule.overrides, date)
  return { kind: d.kind, workoutId: d.workoutId, name: d.workoutId ? d.workoutName || schedule.names[d.workoutId] || 'Workout' : '' }
}
