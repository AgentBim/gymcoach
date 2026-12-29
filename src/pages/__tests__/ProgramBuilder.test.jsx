// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
const view = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api) }))
vi.mock('../../hooks/useAuth', () => {
  const auth = { user: { id: 'coach' } }
  return { useAuth: () => auth }
})
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => view.mobile }))
vi.mock('../../lib/exerciseMedia', () => ({ hydrateExerciseMedia: async rows => rows }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))
// Stands in for the sidebar and bottom nav, which are plain router links.
vi.mock('../../components/Layout', () => ({ default: ({ children }) => <main><Link to="/athletes">Athletes</Link>{children}</main> }))
import ProgramBuilder from '../ProgramBuilder'

const NEW = '/plan/programs/new'
const EXISTING = '/plan/programs/program'
const exercise = (id, muscle_group) => ({ id, name: id, category: 'strength', muscle_group, default_sets: 3, default_reps: 10, default_rest_seconds: 60 })
const pool = ['Legs', 'Chest', 'Back', 'Shoulders', 'Arms', 'Core'].flatMap(group => [1, 2, 3].map(n => exercise(`${group} ${n}`, group)))
const day = { week_number: 1, day_of_week: 0, day_type: 'training', workout_id: 'workout', notes: '', workouts: { id: 'workout', name: 'Leg day', workout_exercises: [], workout_prehab: [] } }

let root, host, router, failing, athletes
const onProgram = { id: 'athlete', full_name: 'Test Athlete', active_program_id: 'program', program_started_on: '2026-01-05' }
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const find = name => [...document.querySelectorAll('button, a')].find(el => name instanceof RegExp ? name.test(el.textContent) : el.textContent.trim() === name || el.getAttribute('aria-label') === name)
async function click(name) {
  const el = find(name)
  expect(el, String(name)).toBeTruthy()
  await act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })))
  await settle()
}
const nameInput = () => document.querySelector('[aria-label="Program name"]')
const rename = value => act(async () => Simulate.change(nameInput(), { target: { value } }))
const path = () => router.state.location.pathname
const warning = () => [...document.querySelectorAll('dialog')].find(el => el.textContent.includes('Leave without saving?'))
const reloadIsWarned = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
async function mount(start) {
  const page = text => <p>{text}</p>
  router = createMemoryRouter([
    { path: NEW, element: <ProgramBuilder /> },
    { path: '/plan/programs/:id', element: <ProgramBuilder /> },
    { path: '/plan/programs', element: page('Program list') },
    { path: '/plan/workouts', element: page('Workout list') },
    { path: '/plan/workouts/:id/edit', element: page('Workout editor') },
    { path: '/athletes', element: page('Athlete list') },
  ], { initialEntries: ['/plan/programs', start], initialIndex: 1 })
  await act(async () => root.render(<React.StrictMode><RouterProvider router={router} /></React.StrictMode>))
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // Undici's Request rejects jsdom's AbortSignal; these routes have no loaders.
  const Request = globalThis.Request
  vi.stubGlobal('Request', class extends Request { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  vi.stubGlobal('confirm', vi.fn(() => true))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  Element.prototype.scrollIntoView = () => {}
  view.mobile = false
  failing = new Set(); athletes = []
  api.from.mockImplementation(table => {
    const rows = { programs: { id: 'program', name: 'Original', duration_weeks: 1 }, program_days: [day], exercises: pool, athletes }
    const query = { select: () => query, eq: () => query, update: () => ({ eq: async () => ({ error: null }) }), or: () => query, in: () => query, gte: () => query, order: () => query, single: () => query, abortSignal: () => query,
      then: (resolve, reject) => Promise.resolve(failing.has(table) ? { data: null, error: new Error('Offline') } : { data: rows[table] || [] }).then(resolve, reject) }
    return query
  })
  api.rpc.mockResolvedValue({ data: 'program' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  expect(window.confirm).not.toHaveBeenCalled() // one prompt, never a second browser one
  await act(async () => root.unmount())
  router.dispose(); host.remove(); vi.clearAllMocks(); vi.unstubAllGlobals()
})

describe('leaving the program builder', () => {
  it.each([
    ['sidebar', () => click('Athletes'), '/athletes'],
    ['Plan tab', () => click('Workouts'), '/plan/workouts'],
    ['browser Back', async () => { await act(async () => router.navigate(-1)); await settle() }, '/plan/programs'],
  ])('warns before losing edits through the %s', async (_, go, target) => {
    await mount(EXISTING)
    await rename('Renamed')
    await go()
    expect(warning()).toBeTruthy()
    expect(path()).toBe(EXISTING)

    await click('Keep editing')
    expect(warning()).toBeUndefined()
    expect(nameInput().value).toBe('Renamed')

    await go()
    await click('Discard changes')
    expect(path()).toBe(target)
  })

  it('warns before a reload only while there are unsaved edits', async () => {
    await mount(EXISTING)
    expect(reloadIsWarned()).toBe(false)
    await rename('Renamed')
    expect(reloadIsWarned()).toBe(true)
    await click('Save program')
    expect(reloadIsWarned()).toBe(false)
  })

  it('leaves without a prompt when nothing changed', async () => {
    await mount(EXISTING)
    await click('Workouts')
    expect(path()).toBe('/plan/workouts')
  })

  it('protects a generated draft that has not been saved', async () => {
    await mount(NEW)
    await click('Program tools')
    await click(/Generate full program/)
    await click('Preview ›')
    await click('Apply to draft')
    expect(reloadIsWarned()).toBe(true)
    await click('Workouts')
    expect(warning()).toBeTruthy()
    expect(path()).toBe(NEW)
  })

  it('shows one prompt for the mobile back button', async () => {
    view.mobile = true
    await mount(EXISTING)
    await rename('Renamed')
    await click('Back to programs')
    expect(warning()).toBeTruthy()
    await click('Discard changes')
    expect(path()).toBe('/plan/programs')
  })

  it('opens the new program after its first save, then guards later edits', async () => {
    await mount(NEW)
    await rename('Original')
    await click('Save program')
    expect(warning()).toBeUndefined()
    expect(path()).toBe(EXISTING)
    expect(router.state.historyAction).toBe('REPLACE')
    await rename('Renamed')
    await click('Athletes')
    expect(warning()).toBeTruthy()
    expect(path()).toBe(EXISTING)
  })

  it('keeps protecting the draft when the save fails', async () => {
    api.rpc.mockResolvedValue({ error: new Error('Offline') })
    await mount(NEW)
    await rename('Original')
    await click('Save program')
    expect(document.body.textContent).toContain('Offline')
    expect(path()).toBe(NEW)
    await click('Athletes')
    expect(warning()).toBeTruthy()
  })

  it('holds navigation while a save is running', async () => {
    let finish
    api.rpc.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await mount(EXISTING)
    await rename('Renamed')
    await click('Save program')
    await click('Athletes')
    expect(document.querySelector('dialog').textContent).toContain('Wait for saving to finish')
    expect(find('Discard changes')).toBeUndefined()
    expect(path()).toBe(EXISTING)
    await act(async () => finish({ data: 'program' }))
    await settle()
    expect(path()).toBe('/athletes')
  })
})

describe('loading a program before it can be saved', () => {
  const savedDays = [{ week: 1, day: 0, day_type: 'training', workout_id: 'workout', workout_ref: null, notes: null }]

  // Adapted from the failed-request test written for the original fix.
  it.each(['program_days', 'programs'])('blocks editing after a failed %s load and keeps the schedule once it is retried', async table => {
    failing.add(table)
    await mount(EXISTING)
    expect(document.querySelector('[role="status"]').textContent).toContain('Couldn’t load program schedule')
    expect(nameInput()).toBeNull()
    expect(find('Save program')).toBeUndefined()

    failing.clear()
    await click('Retry')
    expect(nameInput().value).toBe('Original')
    await rename('Renamed')
    await click('Save program')
    expect(api.rpc).toHaveBeenCalledExactlyOnceWith('save_program_with_options', expect.objectContaining({ p_program_id: 'program', p_name: 'Renamed', p_days: savedDays }))
  })

  it('cannot save over the schedule when the reload after a save fails', async () => {
    await mount(EXISTING)
    await rename('Renamed')
    api.rpc.mockImplementation(async () => { failing.add('program_days'); return { data: 'program' } })
    await click('Save program')
    expect(document.body.textContent).toContain('Couldn’t load program schedule')
    expect(find('Save program')).toBeUndefined()
    failing.clear()
    await click('Retry')
    expect(find('Week 1 Mon: Leg day')).toBeTruthy()
  })

  it('will not save until it knows who will see the change', async () => {
    athletes = [onProgram]
    failing.add('athletes')
    await mount(EXISTING)
    await rename('Renamed')
    expect(document.body.textContent).toContain('Couldn’t load athletes')
    expect(document.body.textContent).not.toContain('0 athletes')
    expect(find('Save program').disabled).toBe(true)
    await click('Save program')
    expect(api.rpc).not.toHaveBeenCalled()

    failing.clear()
    await click('Retry')
    expect(nameInput().value).toBe('Renamed')
    await click('Save program')
    const confirm = [...document.querySelectorAll('dialog')].find(el => el.textContent.includes('Who sees it'))
    expect(confirm.textContent).toContain('Test Athlete, in their portal')
    expect(api.rpc).not.toHaveBeenCalled()
    await act(async () => [...confirm.querySelectorAll('button')].find(el => el.textContent === 'Save program').click())
    await settle()
    expect(api.rpc).toHaveBeenCalledExactlyOnceWith('save_program_with_options', expect.objectContaining({ p_apply: 'next', p_days: savedDays }))
  })

  it('stops saving when the athlete list goes stale after a change', async () => {
    athletes = [{ ...onProgram, active_program_id: null }]
    await mount(EXISTING)
    await rename('Renamed')
    await click('Assign athletes')
    failing.add('athletes')
    await click(/^TA?.*Test Athlete.*Add$/)
    expect(find('Save program').disabled).toBe(true)
    failing.clear()
    athletes = [onProgram]
    await click('Retry')
    await click('Save program')
    expect(document.body.textContent).toContain('Who sees it')
    expect(api.rpc).not.toHaveBeenCalled()
  })

  it('does not need the athlete list to save a new program', async () => {
    failing.add('athletes')
    await mount(NEW)
    await rename('Original')
    await click('Save program')
    expect(api.rpc).toHaveBeenCalledOnce()
    expect(path()).toBe(EXISTING)
  })
})
