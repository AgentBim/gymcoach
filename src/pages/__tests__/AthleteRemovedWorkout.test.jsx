// @vitest-environment jsdom
// What an athlete sees once their coach has removed or renamed a workout. This
// uses the real loading code: a removed workout comes back as null.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), auth: { getSession: async () => ({ data: { session: {} } }) } }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api) }))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('../../hooks/useAthleteAuth', () => ({ useAthleteAuth: () => ({ signOut: vi.fn() }) }))
vi.mock('../../lib/exerciseMedia', () => ({ hydrateWorkoutMedia: async (exercises, prehab) => ({ exercises, prehab }) }))
import { AthletePortalProvider } from '../../hooks/useAthletePortal'
import AthleteCoach from '../athlete/AthleteCoach'
import AthleteFinish from '../athlete/AthleteFinish'
import AthleteProgress from '../athlete/AthleteProgress'
import AthleteToday from '../athlete/AthleteToday'
import AthleteWeek from '../athlete/AthleteWeek'
import { clearRun, readRun, runItems, runPrescriptionSignature, writeRun } from '../../lib/runState'

const today = '2026-12-18' // a Friday
const owner = ['athlete', today, 'workout']
const athlete = { id: 'athlete', full_name: 'Robin Example', active_program_id: 'program', program_started_on: '2026-12-14' }
const bridge = { id: 'row', exercise_id: 'bridge', sets: 3, reps: 10, duration_seconds: null, rest_seconds: 0, exercises: { id: 'bridge', name: 'Glute Bridge' } }
const saved = name => ({ version: 1, workout_name: name, items: [{ group: 'main', row_id: 'r', name: 'Goblet Squat', prescribed_sets: 3, completed_sets: 2 }] })
const log = (date, completion_snapshot, workouts = null) => ({ id: date, workout_id: `gone-${date}`, completed_date: date, submitted_at: `${date}T12:00:00Z`, rpe: 7, completion_snapshot, workouts })
const refusal = (code, message) => ({ data: null, error: { code, message } })
const REMOVED = refusal('P0001', 'Workout is no longer available to this athlete')
let host, root, router, rows, selects, submit

const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }
const text = () => document.body.textContent
const button = name => [...document.querySelectorAll('button')].find(el => el.textContent.trim().startsWith(name))
async function click(element) { expect(element).toBeTruthy(); await act(async () => element.click()); await settle() }
async function open(path) {
  router = createMemoryRouter([{ path: '/athlete', element: <AthletePortalProvider athlete={athlete}><Outlet /></AthletePortalProvider>, children: [
    { index: true, element: <AthleteToday /> }, { path: 'week', element: <AthleteWeek /> }, { path: 'progress', element: <AthleteProgress /> },
    { path: 'coach', element: <AthleteCoach /> }, { path: 'finish/:workoutId', element: <AthleteFinish /> },
  ] }], { initialEntries: [path], future: { v7_relativeSplatPath: true } })
  await act(async () => root.render(<RouterProvider router={router} future={{ v7_startTransition: true }} />))
  await settle()
}

// The pages expect the layout to hold them back until the portal has loaded.
vi.mock('../../hooks/useAthletePortal', async original => {
  const actual = await original()
  const Loaded = ({ children }) => actual.useAthletePortal().hasData ? children : null
  return { ...actual, AthletePortalProvider: ({ children, ...props }) => <actual.AthletePortalProvider {...props}><Loaded>{children}</Loaded></actual.AthletePortalProvider> }
})

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ now: new Date(`${today}T12:00:00`) })
  const NativeRequest = globalThis.Request
  vi.stubGlobal('Request', class extends NativeRequest { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  window.scrollTo = () => {}
  localStorage.clear(); sessionStorage.clear(); clearRun(...owner); selects = {}
  rows = {
    athletes: athlete, programs: { id: 'program', name: 'Winter Block', duration_weeks: 1 },
    program_days: [], athlete_day_overrides: [], workout_assignments: [], workout_feedback: [],
    workouts: null, workout_exercises: [], workout_prehab: [], messages: [], schedule_requests: [], thread_state: null,
  }
  const request = read => {
    const query = { then: (resolve, reject) => Promise.resolve(read()).then(resolve, reject) }
    for (const name of ['range', 'eq', 'order', 'is', 'gt', 'maybeSingle', 'abortSignal']) query[name] = () => query
    return query
  }
  api.from.mockImplementation(table => ({ select: columns => { selects[table] = columns; return request(() => ({ data: rows[table] })) } }))
  submit = REMOVED
  api.rpc.mockImplementation(name => request(() => name === 'athlete_coach_name' ? { data: 'Sam Coach' } : submit))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); router?.dispose(); host.remove(); clearRun(...owner)
  vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals()
})

describe('the name of a logged workout', () => {
  const pickDay = date => click([...document.querySelectorAll('button[aria-pressed]')].find(el => el.textContent === String(Number(date.slice(8)))))
  const weekRow = i => document.querySelectorAll('button[aria-expanded]')[i]

  beforeEach(() => {
    rows.workout_feedback = [
      log('2026-12-17', { version: 1, workout_name: 42, items: [null] }),
      log('2026-12-16', null),
      log('2026-12-15', saved('Push Day'), { id: 'renamed', name: 'Upper Body A' }),
      log('2026-12-14', saved('Leg Strength')),
    ]
  })

  it('is the one saved with the log on Progress, and every log still counts', async () => {
    await open('/athlete/progress')
    expect(selects.workout_feedback).toContain('completion_snapshot')
    expect(text()).toContain('This month4sessions')
    for (const [date, name] of [['2026-12-14', 'Leg Strength'], ['2026-12-15', 'Push Day'], ['2026-12-16', 'Workout'], ['2026-12-17', 'Workout']]) {
      await pickDay(date)
      expect([...document.querySelectorAll('div')].some(el => el.children.length === 0 && el.textContent === name)).toBe(true)
    }
    expect(text()).not.toContain('Upper Body A')
  })
  it('is on Week, which lists what was logged when the workout itself is gone', async () => {
    await open('/athlete/week')
    expect([0, 1, 2, 3].map(i => weekRow(i).textContent.replace(/^\w{3}\d+/i, ''))).toEqual(['Leg Strength', 'Push Day', 'Workout', 'Workout'].map(name => `${name}Done · RPE 7`))
    await click(weekRow(0))
    expect(text()).toContain('2/3 sets completed')
    expect(text()).toContain('Goblet Squat')
    await click(weekRow(2))
    expect(text()).toContain('This workout is unavailable')
  })
  it('is on Today and in the Coach thread', async () => {
    rows.workout_feedback.unshift(log(today, saved('Friday Lift')))
    await open('/athlete')
    expect(text()).toContain('Friday Lift logged')
    await act(async () => router.navigate('/athlete/coach')); await settle()
    for (const name of ['Friday Lift', 'Push Day', 'Leg Strength', 'a workout']) expect(text()).toContain(`You logged ${name}`)
  })
  it('does not leave a scheduled day blank or offer to start a workout that is gone', async () => {
    rows.program_days = [{ week_number: 1, day_of_week: 4, day_type: 'training', workout_id: 'gone', notes: null, workouts: null }]
    await open('/athlete/week')
    expect(weekRow(4).textContent).toContain('Workout unavailable')
    expect(document.querySelector('a[href*="/athlete/run/"]')).toBeNull()
  })
})

describe('when the server refuses a workout', () => {
  const show = () => { rows.workouts = { id: 'workout', name: 'Friday Full Body' }; rows.workout_exercises = [bridge] }
  const hide = () => { rows.workouts = null; rows.workout_exercises = [] }
  const alert = () => document.querySelector('[role="alert"]')?.textContent
  beforeEach(() => {
    show()
    writeRun(...owner, state => ({ ...state, done: { erow: 3 }, feedback: { feel: 'good', rpe: null, note: '' }, prescriptionSignature: runPrescriptionSignature(runItems([bridge], [])) }))
  })
  const kept = () => expect(readRun(...owner)).toMatchObject({ done: { erow: 3 }, feedback: { feel: 'good' }, pendingSubmission: null })

  it('says it was removed or has expired, keeps the sets and offers the Coach inbox', async () => {
    await open(`/athlete/finish/workout?date=${today}`)
    await click(button('Send to Coach'))
    expect(alert()).toBe('Not sent. This workout was removed or has expired, so it can’t be logged. Your sets are still saved on this device. Message your coach if you think this is a mistake.')
    kept()
    await click(button('Open Coach inbox'))
    expect(router.state.location.pathname).toBe('/athlete/coach')
  })
  it('still says so when an unconfirmed send is retried and the workout is already hidden', async () => {
    submit = { data: null, error: { message: 'Failed to fetch' } }
    await open(`/athlete/finish/workout?date=${today}`)
    await click(button('Send to Coach'))
    expect(alert()).toContain('ready to retry safely')
    await act(async () => router.navigate('/athlete')); hide()
    await act(async () => router.navigate(`/athlete/finish/workout?date=${today}`)); await settle()
    submit = REMOVED
    await click(button('Retry saved submission'))
    expect(alert()).toContain('Not sent. This workout was removed or has expired')
    kept()
  })
  it.each([
    ['an access-rule refusal, which has more than one cause', '42501', 'new row violates row-level security policy for table "workout_feedback"', 'Your workout could not be sent.'],
    ['another refusal', 'P0001', 'This workout has no exercises to log', 'This workout has no exercises to log.'],
  ])('does not call %s a removal', async (_, code, message, shown) => {
    submit = refusal(code, message)
    await open(`/athlete/finish/workout?date=${today}`)
    await click(button('Send to Coach'))
    expect(alert()).toBe(`${shown} Your draft is saved. Review your workout and try again.`)
    kept()
  })
})
