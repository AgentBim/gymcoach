// The server's calendar of program runs (docs/handoffs/program-runs.md). Once
// the server says its calendar is authoritative, an athlete row carries one as
// `athlete.calendar`, and streaks.js#dayFor answers from it instead of
// repeating the program. Until then nothing here changes what a screen shows.
import { resultData } from './athleteDataLoad'
import { classifyCell, resolveProgramCell, shiftDateStr } from './streaks'

// How long "not installed" or "not switched on" is believed before asking again.
const ASK_AGAIN_MS = 10 * 60000
// The only reply that means the functions are not in this database.
const NOT_INSTALLED = 'PGRST202'
const KEY = 'chalkup:server-calendar'

// Server limits. A list of rows is cut at 1,000 by default, so one athlete's
// days are read in shorter windows than the 1,826 the function itself allows.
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
  if (!switchedOn) { askAfter = Date.now() + ASK_AGAIN_MS; return null }
  return data
}

const span = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
const batches = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))
const incomplete = () => new Error('The schedule came back incomplete. Please try again.')

/**
 * @param runs  run objects, oldest first
 * @param rows  schedule rows for one athlete
 */
function createCalendar({ today, state, historyFrom, runs, rows = [] }) {
  const days = new Map(rows.map(r => [r.day, r]))
  const covers = (run, from, to = from) => run.covers_from <= to && (!run.effective_end || (run.effective_end >= from && run.effective_end >= run.covers_from))
  const runOn = date => runs.filter(run => covers(run, date)).pop() || null
  function dayOn(date) {
    const row = days.get(date)
    if (!row) return { kind: 'rest', source: 'gap', dayType: 'rest', workoutId: null, notes: null }
    if (row.source === 'program' || row.source === 'override') return classifyCell(row, row.source)
    // No run that day: every day counts for someone who never had a program,
    // as it did before their first one. Nothing counts between or after runs.
    return row.due ? { kind: 'due', source: 'free', dayType: 'training', workoutId: null, notes: null }
      : { kind: 'rest', source: 'gap', dayType: 'rest', workoutId: null, notes: null }
  }
  return {
    today, state, historyFrom, runs, days, dayOn, runOn,
    /** The run in force today, else the one lined up, else null. */
    current: runOn(today) || runs.find(run => run.status === 'queued') || null,
    /** Before their first program: never shown as missed. A personal day still counts. */
    beforeStart: date => !!historyFrom && date < historyFrom && dayOn(date).source !== 'override',
    /** The run to name a week after: today's if it is in that week, else the latest one in it. */
    runInWeek(monday) {
      const sunday = shiftDateStr(monday, 6)
      return (monday <= today && today <= sunday && runOn(today)) || runs.filter(run => covers(run, monday, sunday)).pop() || null
    },
    /** The same calendar with a coach's unsaved day changes on top. */
    withChanges(changes, cellsByProgram) {
      const changed = date => {
        const change = changes[date]
        if (!change) return dayOn(date)
        if (change !== 'revert') return classifyCell(change, 'override')
        const run = runOn(date)
        const at = run && resolveProgramCell(run.starts_on, run.duration_weeks, date)
        const cell = run && cellsByProgram.get(run.program_id)?.get(`${at.week_number}:${at.day_of_week}`)
        return classifyCell(cell || { day_type: 'rest' }, run ? 'program' : 'gap')
      }
      return { ...this, dayOn: changed }
    },
  }
}

/** The athlete as the server's calendar has them. Their program is the current run's, or none. */
export function withCalendar(athlete, calendar) {
  if (!calendar) return athlete
  return { ...athlete, calendar, active_program_id: calendar.current?.program_id || null, program_started_on: calendar.current?.starts_on || null }
}

// ── one athlete ──

/** Read alongside the athlete, before it is known whether there is a calendar. */
export const readAthleteRuns = (client, athleteId, signal) => readRuns(client, 'get_athlete_program_runs', { p_athlete_id: athleteId }, signal)

/**
 * @param runs   what readAthleteRuns gave
 * @param logged dates with a completion, so a streak is followed back to its start
 * @param only   one date, for a screen that needs nothing else
 */
export async function loadAthleteCalendar(client, runs, { logged = [], only }, signal) {
  const today = runs.business_date
  const oldest = shiftDateStr(today, -HISTORY_DAYS)
  const wanted = [...logged, runs.history_from, shiftDateStr(today, -ROUND_DAYS)].filter(Boolean).sort()[0]
  let from = only || (wanted > oldest ? wanted : oldest)
  const to = only || shiftDateStr(today, ROUND_DAYS)
  const windows = []
  for (; from <= to; from = shiftDateStr(from, ATHLETE_DAYS)) {
    const end = shiftDateStr(from, ATHLETE_DAYS - 1)
    windows.push([from, end < to ? end : to])
  }
  const rows = (await Promise.all(windows.map(async ([p_from, p_to]) => {
    const data = resultData(await call(client, 'get_athlete_program_schedule', { p_athlete_id: runs.athlete_id, p_from, p_to }, signal), 'the schedule')
    if (data?.length !== span(p_from, p_to)) throw incomplete()
    return data
  }))).flat()
  return createCalendar({ today, state: runs.state, historyFrom: runs.history_from, runs: runs.runs, rows })
}

/** Workouts the calendar names that the screen has not loaded: another run's, or a removed one's. */
export async function loadCalendarWorkouts(client, calendar, known, select, signal, since = '') {
  const ids = [...new Set([...calendar.days.values()].filter(r => r.day >= since && r.workout_id && !known[r.workout_id]).map(r => r.workout_id))]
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
    if (data.athletes?.length !== batch.length) throw incomplete()
    return data
  }))
  const today = read[0]?.business_date
  const byId = new Map(read.flatMap(r => r.athletes).map(s => [s.athlete_id, s]))
  return athletes.map(athlete => {
    const summary = byId.get(athlete.id)
    if (!summary) throw incomplete()
    const { head, state } = summary
    const runs = head ? [head] : []
    // With a program lined up, head is that one. The one in force is known only
    // from the athlete's own fields, which the server keeps on the current run.
    if (state === 'active' && head.covers_from > today && athlete.active_program_id) {
      runs.unshift({ program_id: athlete.active_program_id, starts_on: athlete.program_started_on, covers_from: athlete.program_started_on, effective_end: shiftDateStr(head.covers_from, -1), status: 'active', endUnknown: true })
    }
    return withCalendar(athlete, createCalendar({ today, state, historyFrom: summary.history_from, runs }))
  })
}

async function addDays(client, athletes, from, to, signal) {
  const days = span(from, to)
  const size = Math.min(ROSTER_IDS, Math.floor(ROSTER_ROWS / days))
  await Promise.all(batches(athletes, size).map(async batch => {
    const byId = new Map(batch.map(a => [a.id, a.calendar.days]))
    const data = resultData(await call(client, 'get_roster_program_schedule', { p_athlete_ids: [...byId.keys()], p_from: from, p_to: to }, signal), 'the schedule')
    if (data?.rows?.length !== days * batch.length) throw incomplete()
    data.rows.forEach(row => byId.get(row.athlete_id).set(row.day, row))
  }))
}

/**
 * When a lined-up program hides the current run, the current one is only known
 * to end before it, perhaps weeks before. The days themselves say when.
 */
export async function loadRosterEnds(client, athletes, signal) {
  const unsure = athletes.filter(a => a.calendar.current?.endUnknown)
  if (!unsure.length) return
  const { today } = unsure[0].calendar
  await loadRosterDays(client, unsure, today, 2, signal) // longer than the longest program
  unsure.forEach(({ calendar: { days, current } }) => {
    const runId = days.get(today).run_id
    let last = today
    while (last < current.effective_end && days.get(shiftDateStr(last, 1))?.run_id === runId) last = shiftDateStr(last, 1)
    current.effective_end = last
  })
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
