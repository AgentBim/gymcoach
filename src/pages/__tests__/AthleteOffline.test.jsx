// @vitest-environment jsdom
// The athlete screens on the real loading code, with only the server replaced.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ athlete: null, net: null, tables: null, sent: [], supabase: {} }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api.supabase) }))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('../../hooks/useAthleteAuth', () => ({ useAthleteAuth: () => ({ athlete: api.athlete }) }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))
vi.mock('../../lib/exerciseMedia', () => ({ hydrateWorkoutMedia: async (exercises, prehab) => ({ exercises, prehab }) }))
import AthletePortalLayout from '../athlete/AthletePortalLayout'
import AthleteToday from '../athlete/AthleteToday'
import AthleteRun from '../athlete/AthleteRun'
import AthleteFinish from '../athlete/AthleteFinish'
import { readRun, runItems, runPrescriptionSignature } from '../../lib/runState'

const date = '2026-11-29'
let root, host, router, serial = 0
const NETWORK = { message: 'TypeError: Failed to fetch', code: '' }
const row = (id, name, sets) => ({ id, exercise_id: `x-${name}`, exercises: { id: `x-${name}`, name }, sets, reps: 10, duration_seconds: null, rest_seconds: 0 })
const wait = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(0) }) }
const text = () => document.body.textContent
const button = name => [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label')?.startsWith(name) || el.textContent.trim().startsWith(name))
const set = (name, n) => button(`${name}, set ${n},`)
async function click(element) { expect(element).toBeTruthy(); await act(async () => element.click()); await wait() }
const done = () => readRun(api.athlete.id, date, 'workout').done
async function signal(on, { told = true } = {}) {
  api.net.up = on
  if (told) await act(async () => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) })
  await wait()
}
async function mount(path = `/athlete/run/workout?date=${date}`) {
  router = createMemoryRouter([{ path: '/athlete', element: <AthletePortalLayout />, children: [
    { index: true, element: <AthleteToday /> }, { path: 'run/:workoutId', element: <AthleteRun /> }, { path: 'finish/:workoutId', element: <AthleteFinish /> },
  ] }], { initialEntries: [path], future: { v7_relativeSplatPath: true } })
  await act(async () => root.render(<RouterProvider router={router} future={{ v7_startTransition: true }} />))
  await wait()
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); vi.setSystemTime(new Date(`${date}T10:00:00`))
  const NativeRequest = globalThis.Request
  vi.stubGlobal('Request', class extends NativeRequest { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); sessionStorage.clear()
  api.athlete = { id: `offline-${++serial}`, full_name: 'Test Athlete', active_program_id: null, program_started_on: null }
  api.net = { up: true, session: true, before: null, after: null }
  api.sent = []
  const meta = { id: 'workout', name: 'Legs A', archived_at: null, workout_exercises: [{ id: 'a' }], workout_prehab: [] }
  api.tables = {
    athletes: api.athlete, workouts: { id: 'workout', name: 'Legs A' },
    workout_exercises: [row('r1', 'Squat', 3), row('r2', 'Lunge', 2)], workout_prehab: [],
    workout_assignments: [{ workouts: meta }], athlete_day_overrides: [], workout_feedback: [], messages: [], schedule_requests: [], thread_state: null,
  }
  const query = answer => {
    const q = { then: (yes, no) => Promise.resolve().then(answer).then(yes, no) }
    for (const name of ['select', 'eq', 'is', 'gt', 'order', 'range', 'maybeSingle', 'abortSignal']) q[name] = () => q
    return q
  }
  api.supabase.auth = { getSession: async () => ({ data: { session: api.net.session ? {} : null } }) }
  api.supabase.from = table => query(() => api.net.up ? api.net.refuse?.[table] || { data: api.tables[table], error: null } : { data: null, error: NETWORK })
  // As submit_athlete_workout_feedback_v2: one row for each submission id.
  api.supabase.rpc = (name, payload) => query(() => {
    if (name === 'athlete_coach_name') return api.net.up ? { data: 'Sam Coach' } : { data: null, error: NETWORK }
    api.sent.push(payload)
    if (!api.net.up || api.net.lose === 'request') return { data: null, error: NETWORK }
    if (!api.tables.workout_feedback.some(f => f.submission_id === payload.p_submission_id)) {
      api.tables.workout_feedback = [...api.tables.workout_feedback, { id: `f${api.sent.length}`, workout_id: 'workout', completed_date: payload.p_completed_date, submission_id: payload.p_submission_id, completion_snapshot: payload.p_completion }]
    }
    return api.net.lose === 'reply' ? { data: null, error: NETWORK } : { data: 'receipt', error: null }
  })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); router.dispose(); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('an open workout without signal', () => {
  it.each([true, false])('stays usable through many failed refreshes, and sends without a reload (phone notices: %s)', async told => {
    await mount(); await click(set('Squat', 1))
    await signal(false, { told })
    await wait(200000)
    expect(text()).toContain('Offline · sets kept')
    expect(text()).toContain('Your sets are kept on this phone')
    await click(set('Squat', 2)); await click(set('Squat', 2)); await click(set('Squat', 2)); await click(set('Squat', 3))
    await click(set('Lunge', 1)); await click(set('Lunge', 2))
    expect(done()).toEqual({ er1: 3, er2: 2 })

    await click(button('Finish workout'))
    await click(button('Good'))
    await act(async () => Simulate.change(document.querySelector('textarea'), { target: { value: 'Felt strong' } }))
    await wait(120000)
    expect(button('Waiting for signal').disabled).toBe(true)
    expect(text()).toContain('You can send as soon as signal is back')
    await click(button('Return to workout')); await click(button('Open Lunge')); expect(set('Lunge', 2).disabled).toBe(false)
    await click(button('Finish workout'))

    await signal(true, { told }); await wait(told ? 0 : 20000)
    expect(text()).not.toContain('offline')
    await click(button('Send to Coach Sam'))
    expect(text()).toContain('Workout sent')
    expect(api.tables.workout_feedback).toHaveLength(1)
    expect(api.sent[0]).toMatchObject({ p_notes: 'Felt strong', p_emoji_rating: 'good' })
    expect(api.sent[0].p_completion.items.map(it => it.completed_sets)).toEqual([3, 2])
  })
  it('can be left for Today, resumed and started over', async () => {
    await mount(); await click(set('Squat', 1)); await signal(false); await wait(30000)
    await act(async () => document.querySelector('[aria-label="Save and leave workout"]').click()); await wait()
    expect(text()).toContain('You’re offline.')
    await click(button('Resume workout')); await click(set('Squat', 2))
    expect(done()).toEqual({ er1: 2 })
    await click(button('Start over')); await click(button('Clear and start over'))
    await click(set('Squat', 1))
    expect(done()).toEqual({ er1: 1 })
  })
  it('holds Send the moment the phone loses signal', async () => {
    await mount(); await click(button('Review and finish early')); await click(button('Good'))
    await signal(false)
    expect(button('Waiting for signal').disabled).toBe(true)
  })
  it('keeps the message steady while it tries again', async () => {
    await mount(); await signal(false, { told: false }); await wait(60000)
    let release; const from = api.supabase.from
    api.supabase.from = () => { const q = from('athletes'); q.then = (yes, no) => new Promise(r => { release = r }).then(yes, no); return q }
    await wait(10000)
    expect(release).toBeTruthy()
    expect(text()).toContain('Offline · sets kept')
    expect(text()).not.toContain('Updating your training')
    expect(set('Squat', 1).disabled).toBe(false)
    api.supabase.from = from
  })
  it('does not mistake a login it could not renew for lost access', async () => {
    await mount(); await click(set('Squat', 1))
    api.net.session = false; api.tables.athletes = null; api.tables.workouts = null
    await wait(60000)
    expect(text()).toContain('Offline')
    await click(set('Squat', 2))
    expect(done()).toEqual({ er1: 2 })
  })
  it('keeps unchanged sets when the coach changed the workout meanwhile', async () => {
    await mount(); await click(set('Squat', 1)); await click(set('Squat', 2)); await signal(false); await wait(90000)
    await click(set('Squat', 3)); await click(set('Lunge', 1)); await click(button('Review and finish early'))
    api.tables.workout_exercises = [row('n1', 'Squat', 3), row('n2', 'Lunge', 4)]
    await signal(true)
    expect(done()).toEqual({ en1: 3 })
    expect(text()).toContain('We kept your sets for 1 exercise. 1 changed, so start that one again.')
    expect(readRun(api.athlete.id, date, 'workout').prescriptionSignature)
      .toBe(runPrescriptionSignature(runItems(api.tables.workout_exercises, [])))
  })
})

describe('what still stops a workout', () => {
  it.each([['the athlete is gone', () => { api.tables.athletes = null }], ['the login is refused', () => { api.net.refuse = { athletes: { data: null, error: { code: '42501', message: 'permission denied' } } } }]])('when %s, also if signal is lost afterwards', async (_, remove) => {
    await mount(); await click(set('Squat', 1)); remove(); await wait(60000)
    expect(set('Squat', 2).disabled).toBe(true)
    expect(button('Review and finish early').disabled).toBe(true)
    await signal(false); await wait(90000)
    expect(set('Squat', 2).disabled).toBe(true)
    expect(done()).toEqual({ er1: 1 })
    api.tables.athletes = api.athlete; api.net.refuse = null
    await signal(true)
    expect(set('Squat', 2).disabled).toBe(false)
  })
  it('a workout that never loaded', async () => {
    await mount('/athlete'); await signal(false); await click(button('Start workout')); await wait(20000)
    for (let i = 0; i < 25; i++) { await wait(1000); expect(text()).toContain('Your full workout could not be loaded') }
    expect(set('Squat', 1)).toBeUndefined()
    await signal(true)
    expect(set('Squat', 1).disabled).toBe(false)
  })
  it('a workout the coach took away', async () => {
    await mount(); await click(button('Review and finish early'))
    api.tables.workouts = null; api.tables.workout_exercises = []
    await click(button('Return to workout'))
    expect(text()).toContain('no longer have access')
    await signal(false); await wait(30000)
    expect(set('Squat', 1)).toBeUndefined()
  })
})

describe('signal lost while sending', () => {
  it.each(['request', 'reply'])('logs one workout when the %s is lost, however often Send is pressed', async lose => {
    await mount(); await click(set('Squat', 1)); await click(button('Review and finish early')); await click(button('Good')); await click(document.querySelector('input[type="checkbox"]'))
    api.net.lose = lose
    const send = button('Send to Coach Sam')
    await act(async () => { send.click(); send.click(); send.click() }); await wait()
    expect(api.sent).toHaveLength(1)
    await signal(false); await wait(90000)
    expect(button('Waiting for signal').disabled).toBe(true)
    expect(text()).toContain('1 of 5 sets complete')
    api.net.lose = null; await signal(true)
    if (lose === 'request') { const retry = button('Retry saved submission'); await act(async () => { retry.click(); retry.click() }); await wait() }
    expect(text()).toContain('Workout sent')
    expect(new Set(api.sent.map(p => p.p_submission_id)).size).toBe(1)
    expect(api.tables.workout_feedback).toHaveLength(1)
    expect(api.tables.workout_feedback[0].completion_snapshot.items.map(it => it.completed_sets)).toEqual([1, 0])
  })
})
