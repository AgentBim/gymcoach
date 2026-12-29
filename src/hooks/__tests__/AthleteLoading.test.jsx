// @vitest-environment jsdom
import React, { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), auth: { getSession: async () => ({ data: { session: {} } }) }, owner: 'first-user' }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api) }))
vi.mock('../useAuth', () => ({ useAuth: () => ({ user: { id: api.owner } }) }))
vi.mock('../useAthleteAuth', () => ({ useAthleteAuth: () => ({ athlete: { id: 'athlete-a', active_program_id: null, program_started_on: null } }) }))
vi.mock('../../lib/exerciseMedia', () => ({ hydrateWorkoutMedia: async (exercises, prehab) => ({ exercises, prehab }) }))
vi.mock('../../lib/streakData', () => ({ computeStreaks: athletes => new Map(athletes.map(a => [a.id, { streak: 2, todayLogged: false }])) }))
import { useWorkoutPreview } from '../../lib/useWorkoutPreview'
import { AthletePortalProvider, useAthletePortal } from '../useAthletePortal'
import AthletePortalLayout from '../../pages/athlete/AthletePortalLayout'

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
let host, root, state, results, signals, mounts, unmounts
const athlete = { id: 'athlete-a', active_program_id: null, program_started_on: null }
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
function Workout({ id }) { state = useWorkoutPreview(id); return <span>{state.workout?.name || 'No workout'}</span> }
function Portal() { state = useAthletePortal(); return <span>{state.athlete.id}:{state.feedback?.length ?? 'loading'}</span> }
function Landing() { state = useAthletePortal(); useEffect(() => { mounts++; return () => { unmounts++ } }, []); return <button>Workout progress stays here</button> }
const portalTree = person => <AthletePortalProvider athlete={person}><Portal /></AthletePortalProvider>
const layoutTree = () => <MemoryRouter initialEntries={['/athlete']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Routes><Route path="/athlete" element={<AthletePortalLayout />}><Route index element={<Landing />} /></Route></Routes></MemoryRouter>

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  api.owner = 'first-user'; signals = []
  mounts = 0; unmounts = 0
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  results = {
    athletes: { data: athlete },
    workouts: { data: { id: 'workout', name: 'Session' } }, workout_exercises: { data: [{ id: 'row', sets: 3, exercises: { id: 'exercise', name: 'Bridge' } }] }, workout_prehab: { data: [] },
    athlete_day_overrides: { data: [] }, workout_feedback: { data: [] }, workout_assignments: { data: [] }, messages: { data: [] }, thread_state: { data: null }, schedule_requests: { data: [] }, athlete_coach_name: { data: 'Coach' },
  }
  const request = table => {
    const response = results[table]
    const query = { select: () => query, range: () => query, eq: () => query, order: () => query, is: () => query, gt: () => query, maybeSingle: () => query,
      abortSignal: signal => { signals.push(signal); return query }, then: (resolve, reject) => Promise.resolve(response).then(resolve, reject) }
    return query
  }
  api.from.mockImplementation(request); api.rpc.mockImplementation(request)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks() })

describe('workout loading lifecycle', () => {
  it('preserves a complete snapshot on failed refresh and blocks completion until a successful retry', async () => {
    await act(async () => root.render(<Workout id="workout" />)); await settle()
    expect(state).toMatchObject({ hasData: true, ready: true, loading: false, error: null })
    results.workout_prehab = { error: { message: 'Offline' }, data: null }
    await act(async () => { await state.reload() })
    expect(state).toMatchObject({ hasData: true, ready: false, loading: false, error: expect.any(Error), workout: { name: 'Session' } })
    const pending = deferred(); results.workout_prehab = pending.promise
    let retried
    await act(async () => { retried = state.reload() })
    expect(state).toMatchObject({ refreshing: true, ready: false, workout: { name: 'Session' } })
    await act(async () => { pending.resolve({ data: [] }); await retried })
    expect(state).toMatchObject({ ready: true, error: null })
  })
  it('does not expose a previous workout while a different workout or account is loading', async () => {
    await act(async () => root.render(<Workout id="workout" />)); await settle()
    const pending = deferred(); results.workouts = pending.promise
    await act(async () => root.render(<Workout id="different" />))
    expect(state).toMatchObject({ loading: true, hasData: false, workout: null, ready: false })
    await act(async () => { pending.resolve({ data: { id: 'different', name: 'Second session' } }) }); await settle()
    const next = deferred(); results.workouts = next.promise; api.owner = 'second-user'
    await act(async () => root.render(<Workout id="different" />))
    expect(state).toMatchObject({ loading: true, hasData: false, workout: null })
    await act(async () => { next.resolve({ data: null }) }); await settle()
    expect(state).toMatchObject({ loading: false, unavailable: true, workout: null })
  })
  it('ignores a superseded request even when its server ignores cancellation', async () => {
    const pending = deferred(); results.workouts = pending.promise
    await act(async () => root.render(<Workout id="old" />))
    const oldSignals = [...signals]
    results.workouts = { data: { id: 'new', name: 'Latest session' } }
    await act(async () => root.render(<Workout id="new" />)); await settle()
    expect(oldSignals.every(signal => signal.aborted)).toBe(true)
    await act(async () => pending.resolve({ data: { id: 'old', name: 'Late stale session' } })); await settle()
    expect(state.workout.name).toBe('Latest session')
  })
})

describe('athlete portal loading lifecycle', () => {
  it('renders a first-load error with Retry and keeps athlete screens unmounted until the full snapshot succeeds', async () => {
    results.workout_feedback = { error: { message: 'Offline' }, data: null }
    await act(async () => root.render(layoutTree())); await settle()
    expect(document.body.textContent).toContain('Your training couldn’t load')
    expect(document.body.textContent).not.toContain('Workout progress stays here')
    expect(mounts).toBe(0)
    results.workout_feedback = { data: [] }
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry').click()); await settle()
    expect(document.body.textContent).toContain('Workout progress stays here')
    expect(mounts).toBe(1)
  })
  it('keeps an active athlete screen mounted and focused during background refresh and failure', async () => {
    await act(async () => root.render(layoutTree())); await settle()
    const progressButton = [...document.querySelectorAll('button')].find(button => button.textContent === 'Workout progress stays here')
    progressButton.focus()
    const pending = deferred(); results.athlete_day_overrides = pending.promise
    let request
    await act(async () => { request = state.refresh() })
    expect(document.body.textContent).toContain('Updating your training…')
    expect(document.activeElement).toBe(progressButton)
    await act(async () => { pending.resolve({ error: { message: 'Offline' }, data: null }); await request })
    expect(document.body.textContent).toContain('Showing the last loaded schedule and completions')
    expect(document.activeElement).toBe(progressButton)
    expect(mounts).toBe(1); expect(unmounts).toBe(0)
  })
  it('retains successful completions when refresh fails and exposes Retry without resetting the schedule', async () => {
    results.workout_feedback = { data: [{ id: 'completed', completed_date: '2026-11-28' }] }
    await act(async () => root.render(portalTree(athlete))); await settle()
    expect(state).toMatchObject({ hasData: true, ready: true, loading: false })
    results.athlete_day_overrides = { error: { message: 'Offline' }, data: null }
    await act(async () => { expect(await state.refresh()).toBe(false) })
    expect(state).toMatchObject({ hasData: true, ready: false, loading: false, error: expect.any(Error) })
    expect(state.feedbackByDate.get('2026-11-28').id).toBe('completed')
    results.athlete_day_overrides = { data: [] }
    await act(async () => { expect(await state.refresh()).toBe(true) })
    expect(state.ready).toBe(true)
  })
  it('does not reload for equivalent athlete object identities and clears data when the owner changes', async () => {
    await act(async () => root.render(portalTree(athlete))); await settle()
    const calls = api.from.mock.calls.length
    await act(async () => root.render(portalTree({ ...athlete }))); await settle()
    expect(api.from.mock.calls).toHaveLength(calls)
    const pending = deferred(); results.athlete_day_overrides = pending.promise
    results.athletes = { data: { ...athlete, id: 'athlete-b' } }
    await act(async () => root.render(portalTree({ ...athlete, id: 'athlete-b' })))
    expect(state).toMatchObject({ loading: true, hasData: false, athlete: { id: 'athlete-b' } })
    expect(state.feedback).toBeUndefined()
    await act(async () => pending.resolve({ data: [] })); await settle()
    expect(state).toMatchObject({ loading: false, hasData: true, ready: true })
  })
})
