// The server's calendar of program runs (docs/handoffs/program-runs.md). Once
// the server says its calendar is authoritative, an athlete row carries one as
// `athlete.calendar`, and streaks.js#dayFor answers from it instead of
// repeating the program. Until then nothing here changes what a screen shows.
import { resultData } from './athleteDataLoad'
import { classifyCell, shiftDateStr } from './streaks'

// How long "not installed" or "not switched on" is believed before asking again.
const ASK_AGAIN_MS = 10 * 60000
// The only reply that means the functions are not in this database.
const NOT_INSTALLED = 'PGRST202'
const KEY = 'chalkup:server-calendar'

// Inclusive server limits.
const ATHLETE_DAYS = 900
const ROSTER_IDS = 200
const ROSTER_DAYS = 62
const ROSTER_ROWS = 5000
const HISTORY_DAYS = 1825 // as far back as a streak is counted
// Longest program is 12 weeks: enough either side for a whole round of it.
const ROUND_DAYS = 84

let askAfter = 0
let switchedOn = false
let asking = null
try { switchedOn = sessionStorage.getItem(KEY) === '1' } catch { /* Storage may be unavailable. */ }

/** Has the server calendar been in charge at any time in this device session? It is never handed back. */
export const calendarIsOn = () => switchedOn

export function resetCalendarForTests() {
  askAfter = 0; switchedOn = false; asking = null
  try { sessionStorage.removeItem(KEY) } catch { /* Storage may be unavailable. */ }
}

const call = (client, name, args, signal) => {
  const query = client.rpc(name, args)
  return signal ? query.abortSignal(signal) : query
}

// null means: calculate the schedule as before. Anything but a clear "not
// installed" or "not switched on" throws, so lost signal is never read as either.
async function readRuns(client, name, args, signal) {
  if (switchedOn) return askRuns(client, name, args, signal)
  // Two parts of a page asking at once: the second waits for the first's "no".
  if (asking) await asking.catch(() => {})
  if (!switchedOn && Date.now() < askAfter) return null
  const mine = asking = askRuns(client, name, args, signal)
  try { return await mine } finally { if (asking === mine) asking = null }
}

async function askRuns(client, name, args, signal) {
  const result = await call(client, name, args, signal)
  if (!switchedOn && result.error?.code === NOT_INSTALLED) { askAfter = Date.now() + ASK_AGAIN_MS; return null }
  const data = resultData(result, 'the schedule')
  if (typeof data?.calendar_authoritative !== 'boolean' || !data.business_date) throw new Error('Couldn’t load the schedule. Please try again.')
  if (data.calendar_authoritative && !switchedOn) {
    switchedOn = true
    try { sessionStorage.setItem(KEY, '1') } catch { /* Kept in memory. */ }
  }
  if (!data.calendar_authoritative) {
    if (switchedOn) throw incomplete()
    askAfter = Date.now() + ASK_AGAIN_MS
    return null
  }
  return data
}

const span = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
const batches = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))
const incomplete = () => new Error('The schedule came back incomplete. Please try again.')

/**
 * @param runs  run objects, oldest first
 * @param rows  schedule rows for one athlete
 */
function createCalendar({ today, state, history_from: historyFrom, tracking_from: trackingFrom, current, head, runs, rows = [] }) {
  const days = new Map(rows.map(r => [r.day, r]))
  const covers = (run, from, to = from) => run.covers_from <= to && (!run.effective_end || (run.effective_end >= from && run.effective_end >= run.covers_from))
  const runOn = date => runs.filter(run => covers(run, date)).pop() || null
  function dayOn(date) {
    const row = days.get(date)
    if (!row) return { kind: 'rest', source: 'gap', dayType: 'rest', workoutId: null, notes: null }
    const cell = classifyCell(row, row.source)
    return { ...cell, kind: row.due ? 'due' : cell.kind === 'optional' ? 'optional' : 'rest', workoutName: row.workout_name }
  }
  return {
    today, state, historyFrom, trackingFrom, runs, days, dayOn, runOn, current, head,
    queued: head?.status === 'queued' ? head : null,
    /** Before their first program: never shown as missed. A personal day still counts. */
    beforeStart: date => !!historyFrom && date < historyFrom && dayOn(date).source !== 'override',
    /** The run to name a week after: today's if it is in that week, else the latest one in it. */
    runInWeek(monday) {
      const sunday = shiftDateStr(monday, 6)
      return (monday <= today && today <= sunday && runOn(today)) || runs.filter(run => covers(run, monday, sunday)).pop() || null
    },
    /** The same calendar with a coach's unsaved day changes on top. */
    withChanges(changes) {
      const changed = date => {
        const change = changes[date]
        if (!change) return dayOn(date)
        if (change !== 'revert') return classifyCell(change, 'override')
        const row = days.get(date)
        if (row?.source !== 'override') return dayOn(date)
        if (row.run_id) return classifyCell(row.program_day || { day_type: 'rest' }, 'program')
        if (state === 'never_assigned' || state === 'pre_ledger') {
          return { kind: 'due', source: 'free', dayType: 'training', workoutId: null, notes: null }
        }
        return classifyCell({ day_type: 'rest' }, 'gap')
      }
      return { ...this, dayOn: changed }
    },
  }
}

/** Attach the calendar while keeping legacy fields for existing write comparisons. */
export function withCalendar(athlete, calendar) {
  if (!calendar) return athlete
  return { ...athlete, calendar }
}

// ── one athlete ──

/** Read alongside the athlete, before it is known whether there is a calendar. */
export const readAthleteRuns = (client, athleteId, signal) => readRuns(client, 'get_athlete_program_runs', { p_athlete_id: athleteId }, signal)

/**
 * @param runs   what readAthleteRuns gave
 * @param logged dates with a completion, so a streak is followed back to its start
 * @param only   one date, for a screen that needs nothing else
 */
export async function loadAthleteCalendar(client, runs, { logged = [], only, allLogged = false }, signal) {
  if (!Object.hasOwn(runs, 'current')) throw incomplete()
  const today = runs.business_date
  const oldest = shiftDateStr(today, -HISTORY_DAYS)
  const wanted = [...logged, !allLogged && runs.history_from, shiftDateStr(today, -ROUND_DAYS)].filter(Boolean).sort()[0]
  let from = only || (allLogged || wanted > oldest ? wanted : oldest)
  const to = only || shiftDateStr(today, ROUND_DAYS)
  const windows = []
  for (; from <= to; from = shiftDateStr(from, ATHLETE_DAYS)) {
    const end = shiftDateStr(from, ATHLETE_DAYS - 1)
    windows.push([from, end < to ? end : to])
  }
  const rows = (await Promise.all(windows.map(async ([p_from, p_to]) => {
    const data = resultData(await call(client, 'get_athlete_program_schedule', { p_athlete_id: runs.athlete_id, p_from, p_to }, signal), 'the schedule')
    if (data?.length !== span(p_from, p_to) || data.some((row, i) => row.day !== shiftDateStr(p_from, i))) throw incomplete()
    return data
  }))).flat()
  return createCalendar({ ...runs, today, rows })
}

/** Workouts the calendar names that the screen has not loaded: another run's, or a removed one's. */
export async function loadCalendarWorkouts(client, calendar, known, select, signal, since = '') {
  const needsWorkout = row => row.day >= since && row.workout_id && !known[row.workout_id]
    && (select !== 'id, name' || !row.workout_name)
  const ids = [...new Set([...calendar.days.values()].filter(needsWorkout).map(row => row.workout_id))]
  const found = await Promise.all(batches(ids, 100).map(async batch => {
    const query = client.from('workouts').select(select).in('id', batch)
    return resultData(await (signal ? query.abortSignal(signal) : query), 'the scheduled workouts') || []
  }))
  return found.flat()
}

// ── a coach's roster ──

/** Read alongside the roster, before its athletes are known. An empty list asks only for the switch. */
export const rosterCalendarIsOn = async (client, signal) => switchedOn || !!(await readRuns(client, 'get_roster_program_runs', { p_athlete_ids: [] }, signal))

/** Each athlete with a calendar of runs, but no days yet. One failed batch fails them all. */
export async function loadRosterRuns(client, athletes, signal) {
  const read = await Promise.all(batches(athletes, ROSTER_IDS).map(async batch => {
    const data = await readRuns(client, 'get_roster_program_runs', { p_athlete_ids: batch.map(a => a.id) }, signal)
    if (data.athletes?.length !== batch.length || data.athletes.some(s => !Object.hasOwn(s, "current"))) throw incomplete()
    return data
  }))
  const today = read[0]?.business_date
  if (read.some(r => r.business_date !== today)) throw incomplete()
  const byId = new Map(read.flatMap(r => r.athletes).map(s => [s.athlete_id, s]))
  return athletes.map(athlete => {
    const summary = byId.get(athlete.id)
    if (!summary) throw incomplete()
    const { current, head } = summary
    const runs = [current, head?.id !== current?.id ? head : null].filter(Boolean)
    return withCalendar(athlete, createCalendar({ ...summary, today, runs }))
  })
}

async function addDays(client, athletes, from, to, signal) {
  const days = span(from, to)
  const size = Math.min(ROSTER_IDS, Math.floor(ROSTER_ROWS / days))
  await Promise.all(batches(athletes, size).map(async batch => {
    const byId = new Map(batch.map(a => [a.id, a.calendar.days]))
    const data = resultData(await call(client, 'get_roster_program_schedule', { p_athlete_ids: [...byId.keys()], p_from: from, p_to: to }, signal), 'the schedule')
    if (!data?.calendar_authoritative || data.business_date !== batch[0].calendar.today || data.rows?.length !== days * batch.length) throw incomplete()
    const seen = new Set()
    for (const row of data.rows) {
      const key = row.athlete_id + ':' + row.day
      if (!byId.has(row.athlete_id) || row.day < from || row.day > to || seen.has(key)) throw incomplete()
      seen.add(key)
      byId.get(row.athlete_id).set(row.day, row)
    }
  }))
}

/** Adds the days of `windows` × 62 days from `from` to athletes from loadRosterRuns. */
export async function loadRosterDays(client, athletes, from, windows, signal) {
  await Promise.all(Array.from({ length: windows }, (_, i) => {
    const start = shiftDateStr(from, i * ROSTER_DAYS)
    return addDays(client, athletes, start, shiftDateStr(start, ROSTER_DAYS - 1), signal)
  }))
}

/**
 * The days a roster needs: this week, and back as far as each athlete's streak
 * is still unbroken. Most need one window.
 * @param stillOpen (athlete, from) => could days before `from` still change what is shown?
 */
export async function loadRosterHistory(client, athletes, stillOpen, signal) {
  if (!athletes.length) return
  const { today } = athletes[0].calendar
  const oldest = shiftDateStr(today, -HISTORY_DAYS)
  let from = shiftDateStr(today, 7 - ROSTER_DAYS)
  await loadRosterDays(client, athletes, from, 1, signal)
  for (let windows = 1; from > oldest; windows *= 2) {
    const open = athletes.filter(a => stillOpen(a, from))
    if (!open.length) return
    from = shiftDateStr(from, -windows * ROSTER_DAYS)
    await loadRosterDays(client, open, from, windows, signal)
  }
}
