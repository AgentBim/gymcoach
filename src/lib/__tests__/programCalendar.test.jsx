// @vitest-environment jsdom
// The app's real loading code against an in-memory server that follows the
// program-run contract: switch absent, off, on and paused.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ world: null }))
vi.mock('../supabase', () => ({ supabase: new Proxy({}, { get: (_, key) => api.world.client[key] }) }))
import { AthletePortalProvider, useAthletePortal } from '../../hooks/useAthletePortal'
import { athleteStats, buildWeek, programInWeek, programProgress } from '../athleteWeek'
import { loadAthleteSchedule, planFor } from '../athleteSchedule'
import { calendarIsOn, loadRosterRuns, resetCalendarForTests } from '../programCalendar'
import { impactForWeek } from '../programImpact'
import { computeSingleAthleteStreak } from '../streakData'
import { dayFor } from '../streaks'
import { useRoster } from '../useRoster'
import { loadWorkoutReach } from '../workoutReach'
import { createWorld, MISSING, OFFLINE, shift } from './support/calendarWorld'

// Mondays: Jan 4, 11, 18, 25, Feb 1. A two-week program from Jan 4 ends Sun Jan 17.
const START = '2027-01-04'
const END = '2027-01-17'
const cells = (weeks, days = [0, 2, 4], w = 'w') => Array.from({ length: weeks }, (_, i) => days.map(day_of_week => ({ week_number: i + 1, day_of_week, workout_id: `${w}${i + 1}` }))).flat()
const A = { id: 'A', duration_weeks: 2, cells: cells(2) }
const B = { id: 'B', duration_weeks: 3, cells: cells(3, [1, 3], 'b') }
const onA = (over = {}) => ({ id: 'ana', active_program_id: 'A', program_started_on: START, ...over })
const dates = (from, to) => { const list = []; for (let d = from; d <= to; d = shift(d, 1)) list.push(d); return list }
const doAll = (world, id, from, to) => dates(from, to).forEach(d => { if (world.runs.rpc.get_athlete_program_schedule({ p_athlete_id: id, p_from: d, p_to: d })[0].due) world.log(id, d) })

let root, host, seen
const settle = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(0) }) }
function Portal() { seen.portal = useAthletePortal(); return null }
function Roster() { seen.roster = useRoster('coach'); return null }
async function open(id = 'ana') {
  if (root) await act(async () => root.unmount())
  root = createRoot(host); seen = {}
  await act(async () => root.render(<><AthletePortalProvider athlete={{ id }}><Portal /></AthletePortalProvider><Roster /></>))
  await settle()
  return seen
}
const setClock = iso => vi.setSystemTime(new Date(iso))
/** A world where the switch goes on before the first program ends. */
function start({ on = '2027-01-08', today = on, ...rest } = {}) {
  const world = api.world = createWorld({ today: on, programs: [A, B], athletes: [onA()], ...rest })
  world.runs.configure(true)
  world.today = today
  setClock(`${today}T10:00:00`)
  return world
}
const move = (world, today) => { world.today = today; world.runs.tick(); setClock(`${today}T10:00:00`) }
const both = async (id = 'ana') => {
  const { portal, roster } = await open(id)
  const row = roster.rows.find(r => r.athlete.id === id)
  const hub = await computeSingleAthleteStreak(id)
  expect(row.streak, 'coach list and athlete').toBe(portal.streak)
  expect(hub.streak, 'athlete page and athlete').toBe(portal.streak)
  return { portal, row, streak: portal.streak }
}
const kinds = (portal, monday) => buildWeek({ monday, ...portal }).map(d => d.status)

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); resetCalendarForTests()
  host = document.createElement('div'); document.body.append(host); root = null; seen = {}
})
afterEach(async () => { if (root) await act(async () => root.unmount()); host.remove(); vi.useRealTimers() })

describe('before the switch is on', () => {
  const world = over => { const w = api.world = createWorld({ today: '2027-01-20', programs: [A], athletes: [onA()], logs: [['ana', '2027-01-18']], ...over }); setClock('2027-01-20T10:00:00'); return w }
  const reads = w => w.calls.filter(([name]) => name.includes('program_runs')).length

  it.each([['not installed', false], ['installed but off', true]])('%s: repeats the program, shows no error, and is asked about once', async (_, installed) => {
    const w = world(); w.installed = installed
    const { portal, roster } = await open()
    expect(portal).toMatchObject({ error: null, ready: true, today: '2027-01-20', streak: 1 })
    expect(portal.planFor('2027-01-20')).toMatchObject({ kind: 'due', workoutId: 'w1' })
    expect(portal.athlete.calendar).toBeUndefined()
    expect(roster.rows[0]).toMatchObject({ weekLabel: 'WEEK 1 OF 2', streak: 1 })
    const asked = reads(w)
    expect(asked).toBe(1) // two screens opened at once here
    for (let i = 0; i < 5; i++) { await act(async () => { await seen.portal.refresh(); await seen.roster.reload() }) }
    await settle(8 * 60000)
    expect(reads(w)).toBe(asked)
    expect(w.calls.some(([name]) => name.includes('schedule') && name.startsWith('get_'))).toBe(false)
    await settle(4 * 60000)
    expect(reads(w)).toBe(asked + 1)
  })
  it('notices the switch without a reload', async () => {
    const w = world({ today: '2027-01-08', logs: [] }); setClock('2027-01-08T10:00:00')
    await open(); expect(seen.portal.athlete.calendar).toBeUndefined()
    w.runs.configure(true)
    await settle(11 * 60000)
    expect(seen.portal.athlete.calendar.today).toBe('2027-01-08')
  })
  it.each([['lost signal', OFFLINE, 'offline'], ['a refused login', { code: '42501', message: 'PROGRAM_RUN_SCOPE' }, 'denied'], ['a server fault', { code: '57014', message: 'timeout' }, 'other']])('does not read %s as not installed', async (_, error, problem) => {
    const w = world(); w.fail = name => name.includes('program_runs') && error
    const { portal, roster } = await open()
    expect(portal).toMatchObject({ hasData: false, problem })
    expect(roster).toMatchObject({ hasData: false, error: expect.any(Error) })
    w.fail = null
    await act(async () => { await seen.portal.refresh() })
    expect(seen.portal.ready).toBe(true)
  })
})

describe('once the server calendar has been in charge', () => {
  it.each([['not installed', MISSING], ['no signal', OFFLINE]])('never repeats a program again (%s), even after a reload of the page', async (_, error) => {
    const w = start({ today: '2027-01-20' })
    await open()
    expect(seen.portal.planFor('2027-01-20').kind).toBe('rest')
    w.fail = name => name.startsWith('get_') && error
    await act(async () => { await seen.portal.refresh(); await seen.roster.reload() })
    expect(seen.portal.planFor('2027-01-20').kind).toBe('rest') // the last good copy
    expect(seen.portal.ready).toBe(false)
    expect(seen.roster).toMatchObject({ hasData: true, error: expect.any(Error) })
    vi.resetModules()
    expect((await import('../programCalendar')).calendarIsOn()).toBe(true)
    await expect(computeSingleAthleteStreak('ana')).rejects.toThrow()
    await expect(loadAthleteSchedule('ana', '2027-01-20')).rejects.toThrow()
    await expect(loadWorkoutReach(w.client, { workoutId: 'w1', coachId: 'coach' })).rejects.toThrow()
  })
  it('stays in charge while choices are paused', async () => {
    const w = start(); w.runs.configure(false); move(w, '2027-01-20')
    const { portal } = await open()
    expect(w.runs.rpc.get_roster_program_runs({ p_athlete_ids: [] })).toMatchObject({ enabled: false, calendar_authoritative: true })
    expect(portal.planFor('2027-01-20').kind).toBe('rest')
    expect(calendarIsOn()).toBe(true)
  })
  it('refuses a schedule that comes back short', async () => {
    const w = start()
    const real = w.runs.rpc.get_athlete_program_schedule
    w.runs.rpc.get_athlete_program_schedule = args => real(args).slice(1)
    expect((await open()).portal).toMatchObject({ hasData: false, error: expect.objectContaining({ message: expect.stringContaining('incomplete') }) })
  })
})

describe('what screens show around the end', () => {
  it.each([['last day', END], ['day after', '2027-01-18'], ['two weeks after', '2027-01-31']])('%s: nothing due or missed, and the streak is kept', async (_, today) => {
    const w = start(); doAll(w, 'ana', START, END); move(w, today)
    const { portal, row, streak } = await both()
    expect(streak).toBe(6)
    expect(row).toMatchObject({ todayDue: false, needsAttention: false, noProgram: today > END })
    expect(row.weekLabel).toBe(today > END ? '' : 'WEEK 2 OF 2')
    expect(dates('2027-01-18', '2027-02-14').some(d => portal.planFor(d).kind !== 'rest')).toBe(false)
    if (today > END) expect(kinds(portal, '2027-01-18')).toEqual(Array(7).fill('rest'))
    expect(kinds(portal, '2027-01-11')).toEqual(['done', 'rest', 'done', 'rest', 'done', 'rest', 'rest'])
    expect(programInWeek(portal.athlete, portal.program, '2027-01-11')).toMatchObject({ week: 2, weeks: 2 })
    expect(programInWeek(portal.athlete, portal.program, '2027-01-18')).toBeNull()
  })
  it('counts someone who joined mid-week only from then', async () => {
    const w = start({ athletes: [onA({ program_started_on: '2027-01-06' })] })
    doAll(w, 'ana', '2027-01-06', END); move(w, END)
    const { portal, streak } = await both()
    expect(streak).toBe(5)
    expect(kinds(portal, START).slice(0, 3)).toEqual(['rest', 'rest', 'done'])
    expect(programProgress({ ...portal, completedDates: portal.completed })).toEqual({ done: 5, total: 5, week: 2 })
    expect(athleteStats({ ...portal }).followThrough).toBe(100)
  })
  it('keeps the streak through a gap, a lined-up program and its start', async () => {
    const w = start(); doAll(w, 'ana', START, END); move(w, '2027-01-14')
    w.runs.choose('ana', 'next', { programId: 'B', start: '2027-01-25' })
    let now = await both()
    expect(now.row.weekLabel).toBe('WEEK 2 OF 2') // still on the first one
    expect(now.portal.program.id).toBe('A')
    move(w, '2027-01-20')
    now = await both()
    expect(now).toMatchObject({ streak: 6, row: { weekLabel: 'STARTS MON', todayDue: false, noProgram: false } })
    expect(now.portal.planFor('2027-01-26')).toMatchObject({ kind: 'due', workoutId: 'b1', name: 'Workout b1' })
    expect(programInWeek(now.portal.athlete, now.portal.program, '2027-01-25')).toMatchObject({ name: 'Program B', week: 1, weeks: 3 })
    move(w, '2027-01-26'); w.log('ana', '2027-01-26')
    expect(await both()).toMatchObject({ streak: 7, row: { weekLabel: 'WEEK 1 OF 3', todayDue: true } })
  })
  it('keeps the streak through a repeat, and starts it at week 1', async () => {
    const w = start(); doAll(w, 'ana', START, END); move(w, '2027-01-15')
    w.runs.choose('ana', 'next'); move(w, '2027-01-18')
    const { portal, streak } = await both()
    expect(streak).toBe(6)
    expect(portal.planFor('2027-01-18')).toMatchObject({ kind: 'due', workoutId: 'w1' })
    expect(programProgress({ ...portal, completedDates: portal.completed })).toEqual({ done: 0, total: 6, week: 1 })
  })
  it('keeps the streak after finish, and a missed day before the end still breaks it', async () => {
    const w = start({ athletes: [onA(), onA({ id: 'leo' })] })
    doAll(w, 'ana', START, END); doAll(w, 'leo', START, '2027-01-14'); move(w, END)
    w.runs.choose('ana', 'finish'); w.runs.choose('leo', 'finish'); move(w, '2027-02-20')
    expect(await both('ana')).toMatchObject({ streak: 6, row: { noProgram: true, needsAttention: false } })
    expect((await both('leo')).streak).toBe(0)
  })
  it('keeps the streak when the coach replaces the program part way', async () => {
    const w = start(); doAll(w, 'ana', START, '2027-01-12'); move(w, '2027-01-13')
    w.runs.legacyAssign('ana', 'B', '2027-01-13')
    const { portal, streak } = await both()
    expect(streak).toBe(4)
    expect(portal.program.id).toBe('B')
  })
  it('counts a personal day after the end as due, and missed if skipped', async () => {
    const w = start(); doAll(w, 'ana', START, END)
    w.db.athlete_day_overrides.push({ id: 'o', athlete_id: 'ana', date: '2027-01-20', day_type: 'training', workout_id: 'moved', notes: null })
    move(w, '2027-01-20')
    let now = await both()
    expect(now.portal.planFor('2027-01-20')).toMatchObject({ kind: 'due', source: 'override', name: 'Workout moved' })
    expect(now).toMatchObject({ streak: 6, row: { todayDue: true } })
    move(w, '2027-01-21')
    now = await both()
    expect(now.streak).toBe(0)
    expect(kinds(now.portal, '2027-01-18')[2]).toBe('missed')
  })
  it('leaves an athlete with no program as they were', async () => {
    const w = start({ athletes: [{ id: 'ana' }], logs: [['ana', '2027-01-06'], ['ana', '2027-01-07']] })
    const { portal, streak } = await both()
    expect(streak).toBe(2)
    expect(portal.planFor(w.today)).toMatchObject({ kind: 'due', source: 'free', workoutId: null })
    expect(portal.athlete.calendar.state).toBe('never_assigned')
  })
  it('reads days before the ledger, for a program with no start date, as not on a program', async () => {
    const w = start({ athletes: [onA({ program_started_on: null })], logs: [['ana', '2027-01-06'], ['ana', '2027-01-07']] })
    expect((await both()).streak).toBe(2)
    // The state the contract calls pre_ledger: attached, but with no run at all.
    w.runs.state.runs.length = 0
    w.db.athletes[0].program_started_on = null
    const { portal, streak } = await both()
    expect(portal.athlete.calendar.state).toBe('pre_ledger')
    expect(portal.program).toBeNull()
    expect(streak).toBe(2)
  })
  it.each(['2027-01-19T10:00:00', '2027-01-17T10:00:00'])('uses the business date, not the device’s (%s)', async device => {
    const w = start(); doAll(w, 'ana', START, '2027-01-13')
    w.runs.choose('ana', 'next') // a repeat from Jan 11 on is not possible yet, so line it up
    w.today = '2027-01-18'; w.runs.tick(); setClock(device)
    const { portal, row } = await both()
    expect(portal.today).toBe('2027-01-18')
    expect(row.todayDue).toBe(true)
    expect(seen.roster.today).toBe('2027-01-18')
  })
  it('keeps a log a phone ahead of the business date had already counted', async () => {
    const w = api.world = createWorld({ today: '2027-01-08', programs: [{ ...A, cells: cells(2, [0, 1, 2, 3, 4, 5, 6]) }], athletes: [onA()] })
    dates(START, '2027-01-09').forEach(d => w.log('ana', d))
    setClock('2027-01-09T01:00:00')
    const before = (await both()).streak
    w.runs.configure(true); resetCalendarForTests()
    expect((await both()).streak).toBe(before)
  })
})

it('preserves all 56 days when the initial March 13 start moves to March 18', async () => {
  const w = start({ on: '2027-03-12', athletes: [{ id: 'ana' }] })
  dates('2027-01-11', '2027-03-07').forEach(d => w.log('ana', d))
  for (const start of ['2027-03-13', '2027-03-18']) {
    w.runs.legacyAssign('ana', 'A', start)
    const { portal, row, streak } = await both()
    expect(streak).toBe(56)
    expect(row).toMatchObject({ todayDue: false, needsAttention: false })
    expect(portal.athlete.calendar).toMatchObject({
      current: null, queued: { program_name: 'Program A', starts_on: start },
    })
    for (const day of dates('2027-03-08', shift(start, -1))) {
      expect(portal.planFor(day).kind).toBe('rest')
    }
    expect(kinds(portal, '2027-03-08')).not.toContain('missed')
  }
})

it('names historical and queued occurrences even when workout metadata is hidden', async () => {
  const w = start({ today: '2027-01-14' })
  w.runs.choose('ana', 'next', { programId: 'B', start: '2027-01-25' })
  w.hiddenWorkouts = new Set(['w2', 'b1'])
  // Deny the metadata rows while keeping the scoped schedule labels visible.
  const rpc = w.runs.rpc.get_athlete_program_schedule
  w.runs.rpc.get_athlete_program_schedule = args => rpc(args).map(row => ({
    ...row, workout_name: row.workout_name && 'Label from schedule',
  }))
  const { portal, row } = await both()
  expect(row.programName).toBe('Program A')
  expect(row.athlete.calendar.head).toMatchObject({ program_name: 'Program B', starts_on: '2027-01-25' })
  for (const date of ['2027-01-13', '2027-01-26']) {
    expect(portal.planFor(date)).toMatchObject({ name: 'Label from schedule', workout: null })
    expect(planFor(await loadAthleteSchedule('ana', date), date).name).toBe('Label from schedule')
  }
})

describe('other coach screens', () => {
  it('leaves an ended program out of who a workout reaches, and keeps lined-up ones', async () => {
    const w = start({ athletes: [onA(), onA({ id: 'leo' }), { id: 'maya' }] })
    move(w, '2027-01-14'); w.runs.choose('leo', 'next', { programId: 'B', start: '2027-01-25' })
    const reach = async workoutId => { const r = await loadWorkoutReach(w.client, { workoutId, coachId: 'coach' }); return [r.reached.map(a => a.id), r.openNow.map(a => a.id)] }
    expect(await reach('w2')).toEqual([['ana', 'leo'], []])
    move(w, '2027-01-15'); expect(await reach('w2')).toEqual([['ana', 'leo'], ['ana', 'leo']])
    expect(await reach('w1')).toEqual([[], []]) // week 1 is behind them and will not come round
    move(w, '2027-01-18'); expect(await reach('w2')).toEqual([[], []])
    expect(await reach('b1')).toEqual([['leo'], []])
    w.db.athlete_day_overrides.push({ id: 'o', coach_id: 'coach', athlete_id: 'maya', date: '2027-01-20', day_type: 'training', workout_id: 'w2', notes: null })
    expect(await reach('w2')).toEqual([['maya'], []])
  })
  it('warns about a program save only for weeks somebody still reaches', async () => {
    const w = start({ athletes: [onA(), onA({ id: 'leo' })] }); move(w, '2027-01-14')
    w.runs.choose('leo', 'next', { programId: 'A', start: '2027-01-25' })
    const { client } = w
    const on = async (...ids) => { const list = await loadRosterRuns(client, w.db.athletes.filter(a => ids.includes(a.id))); return list.map(a => ({ ...a, programRuns: a.calendar.runs.filter(r => r.program_id === 'A' && r.status !== 'closed') })) }
    const impact = (athletes, week, weeks = 2) => impactForWeek({ athletes, week, weeks, today: w.today })
    expect(impact(await on('ana', 'leo'), 2)).toMatchObject({ live: true, affected: ['ana', 'leo'] })
    expect(impact(await on('ana'), 1).head).toBe('Nobody reaches it')
    expect(impact(await on('leo'), 1).text).toContain('Mon, Jan 25')
    expect(impact(await on('ana'), 3, 3).text).toContain('Mon, Jan 18') // a longer program would carry on
  })
  it('knows the plan behind a move request, before and after the end', async () => {
    const w = start({ today: '2027-01-15' })
    expect(planFor(await loadAthleteSchedule('ana', '2027-01-15'), '2027-01-15')).toEqual({ kind: 'due', workoutId: 'w2', name: 'Workout w2' })
    expect(planFor(await loadAthleteSchedule('ana', '2027-01-18'), '2027-01-18')).toEqual({ kind: 'rest', workoutId: null, name: '' })
    expect(w.calls.filter(([n]) => n === 'program_days')).toHaveLength(1) // only while the switch was still unknown
  })
  it('previews unsaved day changes, and going back to the program', async () => {
    const w = start(); w.db.athlete_day_overrides.push({ id: 'o', athlete_id: 'ana', date: '2027-01-15', day_type: 'rest', workout_id: null, notes: null })
    const { portal } = await open()
    const look = (changes, date) => dayFor({ calendar: portal.athlete.calendar.withChanges(changes) }, null, null, null, date)
    expect(look({}, '2027-01-15')).toMatchObject({ kind: 'rest', source: 'override' })
    expect(look({ '2027-01-15': 'revert' }, '2027-01-15')).toMatchObject({ kind: 'due', source: 'program', workoutId: 'w2' })
    expect(look({ '2027-01-20': 'revert' }, '2027-01-20')).toMatchObject({ kind: 'rest', source: 'gap' })
    expect(look({ '2027-01-20': { day_type: 'training', workout_id: 'x' } }, '2027-01-20')).toMatchObject({ kind: 'due', source: 'override', workoutId: 'x' })
  })
})

describe('a large roster', () => {
  const many = n => Array.from({ length: n }, (_, i) => onA({ id: `a${String(i).padStart(4, '0')}` }))
  const roster = async () => { if (root) await act(async () => root.unmount()); root = createRoot(host); await act(async () => root.render(<Roster />)); await settle(); return seen.roster }

  it('is read in batches inside the server’s limits', async () => {
    const w = start({ athletes: many(450) })
    expect((await roster()).rows).toHaveLength(450)
    const sizes = name => w.calls.filter(([n]) => n === name).map(([, a]) => a.p_athlete_ids.length)
    expect(sizes('get_roster_program_runs').sort((a, b) => b - a)).toEqual([200, 200, 50, 0])
    expect(sizes('get_roster_program_schedule')).toEqual([80, 80, 80, 80, 80, 50])
    const args = w.calls.find(([name]) => name === 'get_roster_program_schedule')[1]
    expect(() => w.runs.rpc.get_roster_program_schedule({ ...args, p_athlete_ids: w.db.athletes.slice(0, 81).map(a => a.id) }))
      .toThrow('PROGRAM_RUN_RANGE')
  })
  it('fails as a whole when one batch fails, and keeps the last good list', async () => {
    const w = start({ athletes: many(450) })
    w.fail = (name, args) => name === 'get_roster_program_schedule' && args.p_athlete_ids.includes('a0449') && OFFLINE
    expect(await roster()).toMatchObject({ hasData: false, rows: [], error: expect.any(Error) })
    w.fail = null; await act(async () => { await seen.roster.reload() })
    expect(seen.roster).toMatchObject({ hasData: true, error: null })
    w.fail = (name, args) => name === 'get_roster_program_runs' && args.p_athlete_ids.includes('a0449') && OFFLINE
    await act(async () => { await seen.roster.reload() })
    expect(seen.roster).toMatchObject({ hasData: true, error: expect.any(Error) }); expect(seen.roster.rows).toHaveLength(450)
  })
  it('follows only unbroken streaks further back, however long', async () => {
    const w = start({ on: '2027-01-08', athletes: [onA({ program_started_on: '2024-01-01' }), onA({ id: 'leo', program_started_on: '2024-01-01' })] })
    dates('2024-01-01', '2027-01-07').filter(d => [1, 3, 5].includes(new Date(`${d}T12:00:00`).getDay())).forEach(d => { w.log('ana', d); if (d !== '2026-12-30') w.log('leo', d) })
    const { streak } = await both()
    expect(streak).toBeGreaterThan(460)
    const windows = w.calls.filter(([name]) => name === 'get_athlete_program_schedule')
      .map(([, args]) => args)
    expect(windows).toHaveLength(4) // two windows each for the portal and hub streak
    for (const [first, second] of [windows.slice(0, 2), windows.slice(2)]) {
      expect(first.p_to).toBe(shift(first.p_from, 899))
      expect(second.p_from).toBe(shift(first.p_to, 1))
    }
    expect(() => w.runs.rpc.get_athlete_program_schedule({ ...windows[0], p_to: shift(windows[0].p_from, 900) }))
      .toThrow('PROGRAM_RUN_RANGE')
    const older = w.calls.filter(([n, a]) => n === 'get_roster_program_schedule' && a.p_to < '2026-11-14')
    expect(older.length).toBeGreaterThan(0)
    expect(older.every(([, a]) => a.p_athlete_ids.join() === 'ana')).toBe(true)
  })
})

describe('generated histories', () => {
  // Small repeatable generator, so a failure can be run again by its seed.
  const random = seed => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }

  it('coach and athlete agree on every streak, and turning the switch on loses none', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      resetCalendarForTests()
      const r = random(seed), int = n => Math.floor(r() * n), pick = list => list[int(list.length)]
      const program = id => { const weeks = 1 + int(5); return { id, duration_weeks: weeks, cells: Array.from({ length: weeks }, (_, w) => [0, 1, 2, 3, 4, 5, 6].filter(() => r() < 0.5).map(d => ({ week_number: w + 1, day_of_week: d, day_type: pick(['training', 'training', 'training', 'recovery', 'rest']), workout_id: r() < 0.9 ? `${id}${w}${d}` : null }))).flat() } }
      const on = shift(START, 20 + int(60))
      const people = ['p', 'q', 's'].map(id => r() < 0.15 ? { id } : { id, active_program_id: pick(['X', 'Y']), program_started_on: shift(on, 6 - int(70)) })
      const w = api.world = createWorld({ today: on, programs: [program('X'), program('Y')], athletes: people })
      const effort = 0.85 + r() * 0.15
      const live = (from, to) => dates(from, to).forEach(d => { if (d > w.today) { w.today = d; w.runs.tick() }
        people.forEach(({ id }) => { const day = w.runs.rpc.get_athlete_program_schedule({ p_athlete_id: id, p_from: d, p_to: d })[0]
          if (day.due ? r() < effort : r() < 0.08) w.log(id, d) }) })
      const override = date => { const id = pick(people).id; if (!w.db.athlete_day_overrides.some(o => o.athlete_id === id && o.date === date)) w.db.athlete_day_overrides.push({ id: `${id}${date}`, athlete_id: id, date, day_type: pick(['training', 'rest', 'recovery']), workout_id: 'moved', notes: null }) }
      for (let i = 0; i < 6; i++) override(shift(on, int(40) - 20))
      live(shift(on, -60), shift(on, -1))
      setClock(`${on}T10:00:00`)
      const before = Object.fromEntries((await open('p')).roster.rows.map(x => [x.athlete.id, x.streak]))
      w.runs.configure(true); resetCalendarForTests()
      const check = async label => {
        const list = (await open(pick(people).id)).roster
        expect(list.error, `seed ${seed} ${label}`).toBeNull()
        for (const { id } of people) expect(list.rows.find(x => x.athlete.id === id).streak, `seed ${seed} ${label} ${id}`).toBe((await computeSingleAthleteStreak(id)).streak)
        return Object.fromEntries(list.rows.map(x => [x.athlete.id, x.streak]))
      }
      const after = await check('switch on')
      people.forEach(({ id }) => expect(after[id], `seed ${seed} ${id} lost days`).toBeGreaterThanOrEqual(before[id]))
      for (let step = 0; step < 4; step++) {
        const day = w.today
        const had = new Set(w.runs.state.runs.map(x => x.athlete_id)), begun = new Set(w.runs.state.runs.filter(x => x.covers_from <= day).map(x => x.athlete_id))
        const same = await check(`step ${step} before`)
        for (const { id } of people) {
          const { head } = w.runs.rpc.get_athlete_program_runs({ p_athlete_id: id })
          try {
            if (head?.ask && head.status !== 'queued' && (!head.prompt_on || head.prompt_on <= day)) { if (r() < 0.6) w.runs.choose(id, pick(['next', 'next', 'finish']), { programId: pick(['X', 'Y', undefined]) }) }
            else if (r() < 0.2) w.runs.legacyAssign(id, pick(['X', 'Y']), shift(day, int(9)))
          } catch (e) { expect(e.message).toMatch(/^PROGRAM_RUN_/) }
        }
        // The server leaves out the days of a first program's own part week, so choosing one can forgive a
        // missed day, and moving one that has not begun moves which days those are.
        const chosen = await check(`step ${step} after choices`)
        people.forEach(({ id }) => {
          if (begun.has(id)) expect(chosen[id], `seed ${seed} step ${step} ${id}`).toBe(same[id])
          else if (!had.has(id)) expect(chosen[id], `seed ${seed} step ${step} ${id}`).toBeGreaterThanOrEqual(same[id])
        })
        live(day, shift(day, 5 + int(15))); setClock(`${w.today}T10:00:00`)
      }
      await check('end')
    }
  }, 120000)
})
