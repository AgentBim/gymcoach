// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ portal: null, preview: null, listeners: new Set(), rpc: vi.fn(), result: null, signals: [] }))
vi.mock('../../hooks/useAthletePortal', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = listener => { api.listeners.add(listener); return () => api.listeners.delete(listener) }
  return { useAthletePortal: () => useSyncExternalStore(subscribe, () => api.portal) }
})
vi.mock('../../lib/useWorkoutPreview', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = listener => { api.listeners.add(listener); return () => api.listeners.delete(listener) }
  return { useWorkoutPreview: () => useSyncExternalStore(subscribe, () => api.preview) }
})
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: api.rpc } }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))
import AthleteRun from '../athlete/AthleteRun'
import AthleteFinish from '../athlete/AthleteFinish'
import AthleteToday from '../athlete/AthleteToday'
import { clearRun, readRun, runItems, runPrescriptionSignature, writeRun } from '../../lib/runState'

const date = '2026-11-29'
const OFFLINE = Object.assign(new Error('Offline'), { offline: true })
const workoutId = 'workout'
let root, host, router, owner, serial = 0
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const settle = async () => { await act(async () => { if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0); else await new Promise(resolve => setTimeout(resolve, 0)) }) }
const button = name => [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === name || el.textContent.trim() === name)
const setButton = (name, set) => [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label')?.startsWith(`${name}, set ${set},`))
const sendButton = () => [...document.querySelectorAll('button')].find(el => el.textContent.startsWith('Send to Coach'))
async function click(element) { expect(element).toBeTruthy(); await act(async () => element.click()); await settle() }
async function changeNote(note) { await act(async () => Simulate.change(document.querySelector('textarea[aria-label="Note for coach"]'), { target: { value: note } })); await settle() }
async function publish(patch) { await act(async () => { Object.assign(api, patch); api.listeners.forEach(listener => listener()) }); await settle() }
function completePreview() {
  const bridge = { id: 'bridge', name: 'Glute Bridge', description: 'Keep your hips level.' }
  const hold = { id: 'hold', name: 'Squat Hold', description: 'Hold steady.' }
  const warmup = { id: 'warmup', name: 'Warm Up', description: 'Move slowly.' }
  return {
    workout: { id: workoutId, name: 'Athlete session' },
    exercises: [
      { id: 'm1', exercise_id: bridge.id, exercises: bridge, sets: 3, reps: 10, duration_seconds: null, rest_seconds: 30 },
      { id: 'm2', exercise_id: hold.id, exercises: hold, sets: 2, reps: null, duration_seconds: 20, rest_seconds: 0 },
    ],
    prehabExercises: [{ id: 'p1', exercise_id: warmup.id, exercises: warmup, sets: 1, reps: 6, duration_seconds: null, rest_seconds: 20 }],
    ready: true, loading: false, refreshing: false, error: null, failed: null, hasData: true, unavailable: false, reload: vi.fn(),
  }
}
function seed(done, feedback = { feel: null, rpe: null, note: '' }) {
  const signature = runPrescriptionSignature(runItems(api.preview.exercises, api.preview.prehabExercises))
  writeRun(...owner, state => ({ ...state, done, feedback, prescriptionSignature: signature }))
  return signature
}
async function mount(screen = 'run') {
  router = createMemoryRouter([
    { path: '/athlete', element: <AthleteToday /> },
    { path: '/athlete/run/:workoutId', element: <AthleteRun /> },
    { path: '/athlete/finish/:workoutId', element: <AthleteFinish /> },
    { path: '/athlete/coach', element: <p>Coach inbox</p> },
  ], { initialEntries: [screen === 'today' ? '/athlete' : `/athlete/${screen}/${workoutId}?date=${date}`], future: { v7_relativeSplatPath: true } })
  await act(async () => root.render(<RouterProvider router={router} future={{ v7_startTransition: true }} />))
  await settle()
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const NativeRequest = globalThis.Request
  vi.stubGlobal('Request', class extends NativeRequest { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  HTMLDialogElement.prototype.showModal = function () { this.open = true; this.querySelector('button')?.focus() }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); sessionStorage.clear(); api.signals = []; api.listeners.clear()
  api.preview = completePreview()
  const athlete = { id: `athlete-workout-test-${++serial}`, full_name: 'Test Athlete', active_program_id: null, program_started_on: null }
  owner = [athlete.id, date, workoutId]; clearRun(...owner)
  const meta = { id: workoutId, name: 'Athlete session', exercises: 2, prehab: 1 }
  api.portal = {
    athlete, today: date, program: null, coachName: 'Sam Coach', streak: 0, ready: true, error: null, loading: false, refreshing: false, hasData: true,
    openWorkouts: new Map(), problem: null, failed: null, feedbackByDate: new Map(), feedback: [], messages: [], requests: [], assigned: [meta], cells: new Map(), overrides: new Map(), meta: { [workoutId]: meta },
    planFor: day => day === date ? { kind: 'due', workoutId, workout: meta, name: meta.name } : { kind: 'rest', workoutId: null, workout: null },
    refresh: vi.fn().mockResolvedValue(true),
  }
  api.result = Promise.resolve({ data: 'feedback-receipt' })
  api.rpc.mockImplementation(() => ({ abortSignal: signal => { api.signals.push(signal); return api.result } }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); router?.dispose(); host.remove(); clearRun(...owner)
  api.listeners.clear(); vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals()
})

describe('athlete set tracking and keyboard flow', () => {
  it('disables future sets and focuses the next exercise, then the final finish action', async () => {
    await mount()
    await click(setButton('Warm Up', 1))
    expect(document.activeElement).toBe(document.querySelector('h2#heading-em1'))
    const locked = setButton('Glute Bridge', 3)
    expect(locked.disabled).toBe(true)
    await click(locked)
    expect(readRun(...owner).done.em1).toBeUndefined()
    await click(setButton('Glute Bridge', 1)); await click(setButton('Glute Bridge', 2)); await click(setButton('Glute Bridge', 3))
    expect(document.activeElement).toBe(document.querySelector('h2#heading-em2'))
    await click(setButton('Squat Hold', 1)); await click(setButton('Squat Hold', 2))
    expect(document.activeElement).toBe(button('Finish workout'))
    expect(document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('6')
    expect(document.querySelector('[role="progressbar"]').getAttribute('aria-valuemax')).toBe('6')
  })
  it('resumes recorded sets after a title-only update with unchanged prescription IDs', async () => {
    seed({ pp1: 1, em1: 2 })
    api.preview = { ...api.preview, workout: { ...api.preview.workout, name: 'Renamed athlete session' } }
    await mount()
    expect(document.querySelector('h1').textContent).toBe('Renamed athlete session')
    expect(document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('3')
    expect(setButton('Glute Bridge', 3).disabled).toBe(false)
    expect(document.body.textContent).not.toContain('Your coach changed this workout')
    await click(setButton('Glute Bridge', 3))
    expect(readRun(...owner).done.em1).toBe(3)
  })
  it('clears an existing rest when the next completed set has zero rest', async () => {
    await mount(); await click(setButton('Warm Up', 1)); await click(setButton('Glute Bridge', 1))
    expect(document.querySelector('[role="timer"][aria-label="Rest time remaining"]')).toBeTruthy()
    await click(button('Open Squat Hold, 0 of 2 sets complete')); await click(setButton('Squat Hold', 1))
    expect(readRun(...owner).rest).toBeNull()
    expect(document.querySelector('[role="timer"][aria-label="Rest time remaining"]')).toBeNull()
  })
  it.each([true, false])('skips rest without losing or stealing keyboard focus (rest control focused: %s)', async inside => {
    seed({ pp1: 1 })
    await mount(); await click(setButton('Glute Bridge', 1))
    const skip = button('Skip rest'), outside = setButton('Glute Bridge', 2)
    await act(async () => (inside ? skip : outside).focus())
    await click(skip)
    expect(document.querySelector('[role="timer"][aria-label="Rest time remaining"]')).toBeNull()
    expect(document.activeElement).toBe(inside ? document.querySelector('h2#heading-em1') : outside)
  })
  it.each([true, false])('expires rest without losing or stealing keyboard focus (rest control focused: %s)', async inside => {
    vi.useFakeTimers()
    seed({ pp1: 1 })
    await mount(); await click(setButton('Glute Bridge', 1))
    const outside = setButton('Glute Bridge', 2)
    await act(async () => (inside ? button('+15s') : outside).focus())
    await act(async () => vi.advanceTimersByTimeAsync(30000)); await settle()
    expect(readRun(...owner).rest).toBeNull()
    expect(document.querySelector('[role="timer"][aria-label="Rest time remaining"]')).toBeNull()
    expect(document.activeElement).toBe(inside ? document.querySelector('h2#heading-em1') : outside)
  })
  it('cancels a hold timer invalidated by undo and never marks a timed set automatically', async () => {
    seed({ pp1: 1, em1: 3 })
    await mount(); await click(setButton('Squat Hold', 1)); await click(button('Start hold'))
    expect(readRun(...owner).hold).toMatchObject({ rowKey: 'em2', set: 2 })
    expect(readRun(...owner).done.em2).toBe(1)
    await click(setButton('Squat Hold', 1))
    expect(readRun(...owner).hold).toBeNull()
    expect(readRun(...owner).done.em2).toBe(0)
  })
  it('shows Retry for a failed prescription and blocks a workout that never loaded, then keeps going when a refresh fails', async () => {
    const good = api.preview
    api.preview = { ...good, workout: null, exercises: [], prehabExercises: [], ready: false, hasData: false, error: new Error('Offline'), failed: OFFLINE, reload: vi.fn(() => { api.preview = good; api.listeners.forEach(listener => listener()); return Promise.resolve(true) }) }
    api.portal = { ...api.portal, ready: false, problem: 'offline' }
    await mount()
    expect(document.body.textContent).toContain('Your full workout could not be loaded')
    expect(document.querySelector('[role="progressbar"]')).toBeNull()
    await click(button('Retry workout'))
    expect(setButton('Warm Up', 1).disabled).toBe(false)
    await publish({ preview: { ...good, error: OFFLINE, failed: OFFLINE, ready: false } })
    expect(setButton('Warm Up', 1).disabled).toBe(false)
    expect(button('Review and finish early').disabled).toBe(false)
  })
})

describe('athlete workout review and delivery', () => {
  it('sends partial main and prehab sets together with feedback', async () => {
    seed({ pp1: 1, em1: 2, em2: 1 })
    await mount('finish'); await click(button('Effort 4')); await changeNote('Knee felt comfortable.')
    expect(sendButton().disabled).toBe(true)
    await click(document.querySelector('input[type="checkbox"]')); await click(sendButton())
    expect(api.rpc).toHaveBeenCalledTimes(1)
    const [name, payload] = api.rpc.mock.calls[0]
    expect(name).toBe('submit_athlete_workout_feedback_v2')
    expect(payload).toMatchObject({ p_workout_id: workoutId, p_completed_date: date, p_rpe: 4, p_notes: 'Knee felt comfortable.', p_completion: { version: 1 } })
    expect(payload.p_completion.items.map(({ group, row_id, prescribed_sets, completed_sets }) => ({ group, row_id, prescribed_sets, completed_sets }))).toEqual([
      { group: 'prehab', row_id: 'p1', prescribed_sets: 1, completed_sets: 1 },
      { group: 'main', row_id: 'm1', prescribed_sets: 3, completed_sets: 2 },
      { group: 'main', row_id: 'm2', prescribed_sets: 2, completed_sets: 1 },
    ])
    expect(document.body.textContent).toContain('Workout sent')
    expect(readRun(...owner).done).toEqual({})
  })
  it('preserves feedback when returning to sets and reopening the review', async () => {
    seed({ pp1: 1, em1: 1 })
    await mount('finish'); await click(button('Effort 4')); await changeNote('Save this note for coach.')
    await click(button('Return to workout'))
    expect(router.state.location.pathname).toBe('/athlete/run/workout')
    await click(button('Review and finish early'))
    expect(document.querySelector('textarea[aria-label="Note for coach"]').value).toBe('Save this note for coach.')
    expect(button('Effort 4').getAttribute('aria-pressed')).toBe('true')
    expect(readRun(...owner).done).toEqual({ pp1: 1, em1: 1 })
  })
  it('requires deliberate early-finish confirmation even when zero sets are done', async () => {
    await mount('finish'); await click(button('Effort 4'))
    expect(document.body.textContent).toContain('ending this workout without completing any sets')
    expect(sendButton().disabled).toBe(true)
    await click(sendButton())
    expect(api.rpc).not.toHaveBeenCalled()
    await click(document.querySelector('input[type="checkbox"]')); await click(sendButton())
    expect(api.rpc.mock.calls[0][1].p_completion.items.every(item => item.completed_sets === 0)).toBe(true)
  })
  it('keeps the success view when the portal receipt arrives before the RPC response', async () => {
    seed({ pp1: 1, em1: 3, em2: 2 }, { feel: 'good', rpe: null, note: '' })
    const submissionId = readRun(...owner).submissionId
    const response = deferred(); api.result = response.promise
    await mount('finish'); await act(async () => sendButton().focus()); await click(sendButton())
    expect(document.body.textContent).toContain('Sending…')
    expect(document.activeElement).toBe(document.querySelector('h1'))
    expect(document.activeElement.textContent).toBe('Confirm saved submission')
    expect([...document.querySelectorAll('[role="status"]')].some(el => el.textContent === 'Sending your workout…')).toBe(true)
    await publish({ portal: { ...api.portal, feedbackByDate: new Map([[date, { id: 'receipt', workout_id: workoutId, submission_id: submissionId }]]) } })
    expect(document.body.textContent).toContain('Workout sent')
    expect(router.state.location.pathname).toBe('/athlete/finish/workout')
    await act(async () => response.resolve({ data: 'receipt' })); await settle()
    expect(document.body.textContent).toContain('Workout sent')
    expect(router.state.location.pathname).toBe('/athlete/finish/workout')
    expect(document.activeElement.textContent).toBe('Workout sent')
  })
  it('recovers a saved submission after leaving and retries the identical payload even when the workout cannot reload', async () => {
    seed({ pp1: 1, em1: 1 }, { feel: 'hard', rpe: 7, note: 'Stopped early.' })
    api.result = Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
    await mount('finish'); await click(document.querySelector('input[type="checkbox"]')); await click(sendButton())
    const originalPayload = api.rpc.mock.calls[0][1]
    expect(document.body.textContent).toContain('could not confirm delivery')
    await publish({ preview: { ...api.preview, workout: null, exercises: [], prehabExercises: [], hasData: false, ready: false, error: OFFLINE, failed: OFFLINE } })
    expect(button('Retry saved submission').disabled).toBe(false)
    await click(button('Save and return to Today')); await click(button('Confirm saved submission'))
    expect(document.body.textContent).toContain('Confirm saved submission')
    api.result = Promise.resolve({ data: 'receipt' })
    await click(button('Retry saved submission'))
    expect(api.rpc).toHaveBeenCalledTimes(2)
    expect(api.rpc.mock.calls[1][1]).toEqual(originalPayload)
    expect(document.body.textContent).toContain('Workout sent')
  })
  it('times out after 15 seconds, aborts the request and safely retries the same saved payload', async () => {
    vi.useFakeTimers()
    seed({ pp1: 1, em1: 3, em2: 2 }, { feel: 'good', rpe: 5, note: 'Full session.' })
    const delayed = deferred(); api.result = delayed.promise
    await mount('finish'); await click(sendButton())
    const originalPayload = api.rpc.mock.calls[0][1]
    await act(async () => vi.advanceTimersByTimeAsync(14999)); await settle()
    expect(button('Sending…').disabled).toBe(true)
    expect(api.signals[0].aborted).toBe(false)
    await act(async () => vi.advanceTimersByTimeAsync(1)); await settle()
    expect(api.signals[0].aborted).toBe(true)
    expect(document.body.textContent).toContain('could not confirm delivery')
    expect(button('Retry saved submission').disabled).toBe(false)
    api.result = Promise.resolve({ data: 'retried-receipt' })
    await click(button('Retry saved submission'))
    expect(api.rpc).toHaveBeenCalledTimes(2)
    expect(api.rpc.mock.calls[1][1]).toEqual(originalPayload)
    expect(document.body.textContent).toContain('Workout sent')
    await act(async () => delayed.resolve({ data: 'late-original-receipt' })); await settle()
    expect(document.body.textContent).toContain('Workout sent')
    expect(router.state.location.pathname).toBe('/athlete/finish/workout')
  })
})

describe('when the coach changes a workout in progress', () => {
  // As save_workout stores a change: every row gets a new id.
  const resave = (edit = rows => rows, version = 'v2') => {
    const next = ({ exercises: api.preview.exercises, prehab: api.preview.prehabExercises })
    const { exercises, prehab } = { ...next, ...edit(next) }
    const fresh = (rows, lane) => rows.map((row, i) => ({ ...row, id: `${version}-${lane}${i}` }))
    return { ...api.preview, exercises: fresh(exercises, 'm'), prehabExercises: fresh(prehab, 'p'), loadedAt: Date.now() }
  }
  const moreHolds = ({ exercises }) => ({ exercises: exercises.map(row => row.id === 'm2' || row.exercise_id === 'hold' ? { ...row, sets: 4 } : row) })
  const notice = () => document.querySelector('.is-coach-update')?.textContent || ''
  const sentItems = () => api.rpc.mock.calls.at(-1)[1].p_completion.items.map(it => [it.row_id, it.completed_sets, it.prescribed_sets])
  const reject = { data: null, error: { code: 'P0001', message: 'Workout prescription changed. Return to the workout and review it before sending.' } }

  it('keeps unchanged sets, restarts the changed row, and lets the athlete carry on', async () => {
    seed({ pp1: 1, em1: 2, em2: 1 }, { feel: 'hard', rpe: 7, note: 'Tight hip' })
    const before = readRun(...owner)
    api.preview = resave(moreHolds)
    await mount()
    expect(notice()).toContain('We kept your sets for 2 exercises. 1 changed, so start that one again.')
    expect(document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('3')
    expect(button('Open Squat Hold, 0 of 4 sets complete, changed by your coach, start again')).toBeTruthy()
    const after = readRun(...owner)
    expect(after).toMatchObject({ done: { 'pv2-p0': 1, 'ev2-m0': 2 }, feedback: before.feedback, startedAt: before.startedAt, submissionId: before.submissionId })
    await click(setButton('Glute Bridge', 3))
    expect(readRun(...owner).done['ev2-m0']).toBe(3)
    expect(document.activeElement).toBe(document.querySelector('h2#heading-ev2-m1'))
    await click(button('Got it'))
    expect(notice()).toBe('')
    expect(document.body.textContent).toContain('Changed by your coach. Start again.')
  })
  it('sends exactly the current workout from the review page, once the early finish is agreed again', async () => {
    seed({ pp1: 1, em1: 3, em2: 2 }, { feel: 'good', rpe: null, note: '' })
    api.preview = resave(moreHolds)
    await mount('finish')
    expect(notice()).toContain('Your workout has not been sent yet')
    expect(sendButton().disabled).toBe(true)
    await click(document.querySelector('input[type="checkbox"]'))
    await publish({ preview: resave(({ exercises }) => ({ exercises: [...exercises].reverse() }), 'v3') })
    expect(document.querySelector('input[type="checkbox"]').checked).toBe(false)
    await click(document.querySelector('input[type="checkbox"]')); await click(sendButton())
    expect(sentItems()).toEqual([['v3-p0', 1, 1], ['v3-m0', 0, 4], ['v3-m1', 3, 3]])
    expect(document.body.textContent).toContain('Workout sent')
    expect(localStorage.getItem(`chalkup:run:${owner.join(':')}`)).toBeNull()
  })
  it('recovers when the server says the page was out of date', async () => {
    seed({ pp1: 1, em1: 3, em2: 2 }, { feel: 'good', rpe: 5, note: 'Keep me' })
    const latest = resave(moreHolds)
    api.preview = { ...api.preview, loadedAt: 1, reload: vi.fn(() => { api.preview = { ...latest, loadedAt: Date.now() }; api.listeners.forEach(listener => listener()); return Promise.resolve(true) }) }
    const { reload } = api.preview
    api.result = Promise.resolve(reject)
    await mount('finish'); await click(sendButton()); await settle()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Not sent, because your coach changed this workout')
    expect(notice()).toContain('Not sent. Your coach updated this workout. We kept your sets for 2 exercises. 1 changed')
    expect(readRun(...owner)).toMatchObject({ pendingSubmission: null, feedback: { feel: 'good', rpe: 5, note: 'Keep me' } })
    expect(sendButton().disabled).toBe(true)
    api.result = Promise.resolve({ data: 'receipt' })
    await click(document.querySelector('input[type="checkbox"]')); await click(sendButton())
    expect(sentItems()).toEqual([['v2-p0', 1, 1], ['v2-m0', 3, 3], ['v2-m1', 0, 4]])
  })
  it('does not touch a submission that may have arrived, then keeps its sets if it turns out it did not', async () => {
    seed({ pp1: 1, em1: 3, em2: 2 }, { feel: 'good', rpe: null, note: '' })
    api.result = Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
    await mount('finish'); await click(sendButton())
    const first = api.rpc.mock.calls[0][1]
    await publish({ preview: resave(moreHolds) })
    expect(readRun(...owner).pendingSubmission.payload).toEqual(first)
    expect(document.body.textContent).toContain('Your coach has changed this workout since')
    api.result = Promise.resolve(reject)
    await click(button('Retry saved submission'))
    expect(api.rpc.mock.calls[1][1]).toEqual(first)
    expect(notice()).toContain('We kept your sets for 2 exercises')
    expect(readRun(...owner).done).toEqual({ 'pv2-p0': 1, 'ev2-m0': 3 })
  })
  it('leaves the draft alone and loads the workout again when another tab has a newer version', async () => {
    const newer = resave(moreHolds)
    writeRun(...owner, state => ({ ...state, done: { 'pv2-p0': 1, 'ev2-m0': 2 }, prescriptionAt: Date.now() - 1000,
      prescriptionSignature: runPrescriptionSignature(runItems(newer.exercises, newer.prehabExercises)) }))
    const saved = JSON.stringify(readRun(...owner))
    const reload = vi.fn()
    api.preview = { ...api.preview, loadedAt: Date.now() - 5000, reload }
    await mount()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(setButton('Glute Bridge', 3).disabled).toBe(true)
    await click(setButton('Glute Bridge', 3))
    expect(JSON.stringify(readRun(...owner))).toBe(saved)
    await publish({ preview: { ...newer, loadedAt: Date.now(), reload } })
    await click(setButton('Glute Bridge', 3))
    expect(readRun(...owner).done).toEqual({ 'pv2-p0': 1, 'ev2-m0': 3 })
    expect(notice()).toBe('')
  })
  it('waits for a good load before moving anything', async () => {
    seed({ pp1: 1, em1: 2 })
    const saved = readRun(...owner)
    api.preview = { ...resave(moreHolds), ready: false, error: OFFLINE, failed: OFFLINE }
    await mount()
    expect(readRun(...owner)).toEqual(saved)
    expect(setButton('Glute Bridge', 3).disabled).toBe(true)
    await publish({ preview: { ...api.preview, ready: true, error: null, failed: null } })
    expect(readRun(...owner).done).toEqual({ 'pv2-p0': 1, 'ev2-m0': 2 })
  })
  it('says so when a saved version can’t be read, and starts clean', async () => {
    writeRun(...owner, state => ({ ...state, done: { em1: 2 }, prescriptionSignature: '[["broken' }))
    await mount()
    expect(notice()).toContain('We couldn’t match your saved sets to this workout, so it starts from the beginning')
    expect(readRun(...owner).done).toEqual({})
    expect(setButton('Warm Up', 1).disabled).toBe(false)
  })
  it('still lets the athlete start over on purpose', async () => {
    seed({ em1: 2 }); api.preview = resave(moreHolds)
    await mount(); await click(button('Start over')); await click(button('Clear and start over'))
    expect(readRun(...owner)).toMatchObject({ done: {}, coachUpdate: null })
    await click(setButton('Warm Up', 1))
    expect(readRun(...owner).done).toEqual({ 'pv2-p0': 1 })
  })
})


describe('standalone workouts alongside the training schedule', () => {
  const standalone = { id: 'standalone', name: 'Standalone assignment', exercises: 2, prehab: 1 }
  function useSchedule(kind, logged = false) {
    const scheduled = api.portal.assigned[0]
    const onSchedule = kind === 'due' ? scheduled : null
    const plan = { kind, workoutId: onSchedule?.id || null, workout: onSchedule }
    api.portal = {
      ...api.portal,
      program: { id: 'program', name: 'Training plan', duration_weeks: 1 },
      athlete: { ...api.portal.athlete, program_started_on: date },
      assigned: onSchedule ? [scheduled, standalone] : [standalone],
      planFor: day => day === date ? plan : { kind: 'rest', workout: null, workoutId: null },
      feedbackByDate: logged ? new Map([[date, { workouts: scheduled }]]) : new Map(),
    }
    return scheduled
  }
  const assignedSection = () => document.querySelector('section[aria-labelledby="assigned-workouts-title"]')
  it.each(['due', 'rest'])('shows a separate launchable assignment on a program %s day', async kind => {
    const scheduled = useSchedule(kind)
    await mount('today')
    const section = assignedSection()
    expect(section.textContent).toContain(standalone.name)
    expect(section.textContent).not.toContain(scheduled.name)
    const buttons = [...document.querySelectorAll('button')].filter(el => el.textContent === 'Start workout')
    expect(buttons).toHaveLength(kind === 'due' ? 2 : 1)
    expect(document.body.textContent).toContain(kind === 'due' ? scheduled.name : 'Rest day')
    if (kind === 'due') expect(section.textContent).toContain('You can log only one workout today')
    await click(section.querySelector('button'))
    expect(router.state.location.pathname).toBe('/athlete/run/standalone')
    expect(router.state.location.search).toBe('?date=' + date)
  })
  it('lists assignments but never offers a second start after any workout is logged', async () => {
    useSchedule('due', true)
    await mount('today')
    const section = assignedSection()
    expect(section.textContent).toContain(standalone.name)
    expect(section.textContent).toContain('You already logged a workout today')
    expect(section.querySelector('button')).toBeNull()
    expect(button('Start workout')).toBeUndefined()
  })
})
