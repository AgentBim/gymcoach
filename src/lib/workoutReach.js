// Which athletes a saved workout reaches, and who could be partway through it
// now. A coach can never see who has started: sets live only on the athlete's
// device until they send the workout (runState.js), so this says "could be".
import { readAllRows } from './readAllRows'
import { dayFor, formatDateOnly, resolveDay, todayLocal } from './streaks'
import { loadRosterDays, loadRosterRuns, rosterCalendarIsOn } from './programCalendar'

const HOUR = 3600000
const ROW = 'exercise_id, position, sets, reps, duration_seconds, rest_seconds'

/** Every date that is "today" somewhere, as athletes train on their own device's date. */
export function liveDates(now = Date.now()) {
  return [...new Set([now - 12 * HOUR, now, now + 14 * HOUR].map(t => new Date(t).toISOString().slice(0, 10)))]
}

/**
 * Pure part of loadWorkoutReach. An athlete can have the workout as an extra
 * (which is also their share link), through their program, and as a personal
 * change to one day; each is counted once.
 *
 * Athletes from loadRosterRuns carry a calendar, with days from today on if a
 * program of theirs has the workout. Once that program ends they are left out.
 *
 * reached  everyone who has it, now or on a later day of their program
 * openNow  those who could be partway through: it is on offer to them today
 *          and they have not sent today's workout
 */
export function resolveReach({ workoutId, athletes, assignments, programDays, overrides, feedback, now = Date.now() }) {
  const deviceDates = liveDates(now)
  const deviceToday = formatDateOnly(new Date(now))
  const extra = new Set(assignments.map(a => a.athlete_id))
  const logged = new Set(feedback.map(f => `${f.athlete_id}:${f.completed_date}`))
  const programs = new Map()
  programDays.forEach(d => {
    // Rest days ignore their workout, and weeks past the program's end never come up.
    if (!['training', 'recovery'].includes(d.day_type || 'training') || d.week_number > d.programs.duration_weeks) return
    if (!programs.has(d.program_id)) programs.set(d.program_id, { program: { id: d.program_id, ...d.programs }, cells: new Map() })
    programs.get(d.program_id).cells.set(`${d.week_number}:${d.day_of_week}`, d)
  })
  const changes = new Map()
  overrides.forEach(o => {
    if (!changes.has(o.athlete_id)) changes.set(o.athlete_id, new Map())
    changes.get(o.athlete_id).set(o.date, o)
  })

  const reached = []
  const openNow = []
  athletes.forEach(a => {
    const { calendar } = a
    const today = calendar?.today || deviceToday
    const dates = calendar ? [today] : deviceDates
    const days = changes.get(a.id) || new Map()
    const plan = !calendar && a.program_started_on ? programs.get(a.active_program_id) : undefined
    const onDay = date => (calendar && !calendar.days.has(date) ? resolveDay(date, null, null, null, days)
      : dayFor(a, plan?.program, plan?.cells, days, date)).workoutId === workoutId
    const coming = calendar ? [...days.keys(), ...calendar.days.keys()].filter(date => date >= today) : [...days.keys()]
    // Lined up to start after the last day loaded.
    const later = calendar?.runs.some(r => programs.has(r.program_id) && r.covers_from > today && !calendar.days.has(r.covers_from))
    if (!extra.has(a.id) && !plan && !later && !coming.some(onDay)) return
    reached.push(a)
    const extraNow = extra.has(a.id) && !logged.has(`${a.id}:${today}`)
    // Program and personal days show only in the portal, which needs a login.
    const dayNow = !!a.user_id && dates.some(date => onDay(date) && !logged.has(`${a.id}:${date}`))
    if (extraNow || dayNow) openNow.push(a)
  })
  return { reached, openNow }
}

/** @returns { reached, openNow, rows: { main, prehab } } with rows as stored right now */
export async function loadWorkoutReach(client, { workoutId, coachId }, signal) {
  const now = Date.now()
  const dates = liveDates(now)
  const from = [...dates, todayLocal()].sort()[0]
  const asking = rosterCalendarIsOn(client, signal)
  asking.catch(() => {}) // reported below, after the check's own errors
  const [workout, roster, assignments, programDays, overrides, feedback] = await Promise.all([
    client.from('workouts').select(`id, workout_exercises(${ROW}), workout_prehab(${ROW})`).eq('id', workoutId).single().abortSignal(signal),
    readAllRows(() => client.from('athletes').select('id, full_name, user_id, active_program_id, program_started_on')
      .eq('coach_id', coachId).order('full_name').order('id'), signal),
    readAllRows(() => client.from('workout_assignments').select('athlete_id')
      .eq('workout_id', workoutId).is('revoked_at', null).gt('expires_at', new Date(now).toISOString()).order('id'), signal),
    readAllRows(() => client.from('program_days').select('program_id, week_number, day_of_week, day_type, workout_id, programs(duration_weeks)')
      .eq('workout_id', workoutId).order('id'), signal),
    // Every change, not just this workout's: another workout on a day replaces the program's.
    readAllRows(() => client.from('athlete_day_overrides').select('athlete_id, date, day_type, workout_id')
      .eq('coach_id', coachId).gte('date', from).order('id'), signal),
    readAllRows(() => client.from('workout_feedback').select('athlete_id, completed_date')
      .in('completed_date', [...new Set([...dates, todayLocal()])]).order('id'), signal),
  ])
  if (workout.error || !workout.data) throw new Error('Could not load the workout.', { cause: workout.error })
  const { workout_exercises: main, workout_prehab: prehab } = workout.data
  if (!Array.isArray(main) || !Array.isArray(prehab)) throw new Error('Could not load the workout.')
  let athletes = roster
  if (await asking) {
    athletes = await loadRosterRuns(client, roster, signal)
    const programs = new Set(programDays.map(d => d.program_id))
    const planned = athletes.filter(a => a.calendar.runs.some(r => r.status !== 'closed' && programs.has(r.program_id)))
    // Two windows cover a whole round of the longest program.
    if (planned.length) await loadRosterDays(client, planned, athletes[0].calendar.today, 2, signal)
  }
  return { ...resolveReach({ workoutId, athletes, assignments, programDays, overrides, feedback, now }), rows: { main, prehab } }
}

/** 'Ana', 'Ana and Leo', 'Ana, Leo and Maya', 'Ana, Leo, Maya and 4 more' */
export function nameSome(athletes, max = 3) {
  const names = athletes.map(a => a.full_name)
  if (names.length > max) return `${names.slice(0, max).join(', ')} and ${names.length - max} more`
  return names.length < 2 ? names[0] || '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

export const countAthletes = n => `${n} athlete${n === 1 ? '' : 's'}`
