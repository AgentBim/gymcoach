// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api) }))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'coach' } }) }))
vi.mock('../../lib/exerciseMedia', () => ({ hydrateExerciseMedia: async rows => rows }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))
vi.mock('../../components/Layout', () => ({ default: ({ children }) => <main>{children}</main> }))
import { confirmSignOut } from '../../lib/signOutGuard'
import { WorkoutBuilderRoute } from '../WorkoutBuilder'

const ex = (id, name, over = {}) => ({ id, name, category: 'strength', muscle_group: 'Legs', default_sets: 3, default_reps: 10, default_rest_seconds: 30, ...over })
const library = [ex('bridge', 'Glute Bridge'), ex('squat', 'Box Squat'), ex('row', 'Band Row', { muscle_group: 'Back' }), ex('cat', 'Cat Cow', { category: 'prehab' })]
const row = (id, position) => ({ id: 'row-' + id, exercise_id: id, exercises: library.find(e => e.id === id), position, sets: 3, reps: 10, duration_seconds: null, rest_seconds: 30 })
let root, host, router, db, broken, gate, reads
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const button = name => [...document.querySelectorAll('button')].find(el => el.textContent === name || el.getAttribute('aria-label') === name)
const dialogs = () => [...document.querySelectorAll('dialog')]
const page = () => document.querySelector('main').textContent
const title = () => dialogs().map(d => d.getAttribute('aria-label')).join(' + ')
async function click(el) { expect(el).toBeTruthy(); await act(async () => el.click()); await settle() }
const typeName = value => act(async () => Simulate.change(document.querySelector('input[aria-label="Workout name"]'), { target: { value } }))
const save = () => click(button('Save workout'))
const saves = () => api.rpc.mock.calls.length
const athlete = (id, full_name) => ({ id, full_name, user_id: 'login-' + id, active_program_id: null, program_started_on: null })
const assign = (...ids) => { db.workout_assignments = ids.map(id => ({ athlete_id: id })) }
const holdChecks = () => { let open; gate = new Promise(resolve => { open = resolve }); return async () => { gate = null; open(); await settle() } }
async function open(path = '/plan/workouts/w/edit') {
  const element = <WorkoutBuilderRoute />
  router = createMemoryRouter([{ path: '/plan/workouts/new', element }, { path: '/plan/workouts/:id/edit', element }, { path: '/plan/workouts', element: <p>Workout list</p> }], { initialEntries: [path] })
  await act(async () => root.render(<React.StrictMode><RouterProvider router={router} /></React.StrictMode>))
  await settle()
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const Request = globalThis.Request
  vi.stubGlobal('Request', class extends Request { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  HTMLDialogElement.prototype.showModal = function () { this.open = true; this.querySelector('button')?.focus() }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  broken = false; gate = null; reads = 0
  db = { exercises: library, workout_assignments: [], program_days: [], athlete_day_overrides: [], workout_feedback: [],
    athletes: [athlete('ana', 'Ana P.'), athlete('leo', 'Leo K.'), athlete('maya', 'Maya R.')],
    workouts: { id: 'w', name: 'Leg day', workout_exercises: [row('bridge', 0), row('squat', 1)], workout_prehab: [row('cat', 0)] } }
  api.from.mockImplementation(table => {
    if (table === 'workout_assignments') reads++
    const query = new Proxy({}, { get: (_, method) => method === 'then'
      ? (ok, no) => (async () => { if (table === 'workout_assignments') await gate; return broken && table === 'workout_assignments' ? { error: { message: 'Offline' } } : { data: db[table] } })().then(ok, no)
      : () => query })
    return query
  })
  api.rpc.mockResolvedValue({ data: 'w' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); router?.dispose(); host.remove(); vi.clearAllMocks(); vi.unstubAllGlobals() })

describe('who a workout is assigned to', () => {
  it('shows the athletes, or that there are none', async () => {
    assign('ana', 'leo'); await open()
    expect(page()).toContain('Assigned to 2 athletes: Ana P. and Leo K.')
    assign(); await act(async () => window.dispatchEvent(new Event('focus'))); await settle()
    expect(page()).toContain('Not assigned to any athletes')
  })
  it('never reads a failed check as nobody, and can retry', async () => {
    assign('ana'); broken = true; await open()
    expect(page()).toContain('Couldn’t check who has this workout')
    expect(page()).not.toContain('Not assigned')
    broken = false; await click(button('Retry'))
    expect(page()).toContain('Assigned to 1 athlete: Ana P.')
  })
})

describe('saving over a workout athletes may have started', () => {
  it('asks first, says who and what, and keeps every edit when the coach goes back', async () => {
    assign('ana', 'leo'); await open()
    await click(button('Remove Cat Cow')); await typeName('Leg day 2')
    const saveButton = button('Save workout'); saveButton.focus()
    await save()
    expect(title()).toBe('Save changes for 2 athletes?')
    expect(dialogs()[0].textContent).toContain('Ana P. and Leo K.')
    expect(dialogs()[0].textContent).toContain('Signed in: they keep their ticked sets for the 2 exercises you left the same. Sets ticked for the 1 exercise you removed are dropped.')
    expect(dialogs()[0].textContent).toContain('On a share link, or a page opened before ChalkUP’s latest update: they start the whole workout over.')
    expect(dialogs()[0].textContent).toContain('can’t see who has started')
    expect(saves()).toBe(0)
    await click(button('Keep editing'))
    expect(dialogs()).toHaveLength(0)
    expect(document.activeElement).toBe(saveButton)
    expect(page()).toContain('2 exercises · 0 prehab')
    expect(document.querySelector('input[aria-label="Workout name"]').value).toBe('Leg day 2')
    await save(); await click(button('Save anyway'))
    expect(api.rpc.mock.calls).toEqual([['save_workout', expect.objectContaining({ p_name: 'Leg day 2', p_prehab: [] })]])
    expect(page()).toContain('Saved to your workouts')
  })
  it.each([
    ['only the name changed', () => typeName('Renamed')],
    ['nothing changed', () => {}],
    ['an edit was put back', async () => {
      await click([...document.querySelectorAll('button')].find(b => b.textContent.includes('Glute Bridge') && b.hasAttribute('aria-expanded')))
      await click(button('More sets')); await click(button('Less sets'))
    }],
  ])('saves without asking when %s', async (_, edit) => {
    assign('ana'); await open(); await edit(); await save()
    expect(dialogs()).toHaveLength(0)
    expect(saves()).toBe(1)
  })
  it.each([
    ['adds an exercise', () => click(button('+ Dead Bug'))],
    ['moves one', () => { db.workouts = { ...db.workouts, workout_exercises: [row('squat', 0), row('bridge', 1)] } }],
  ])('saves without asking signed-in athletes’ coach when a save only %s', async (_, edit) => {
    db.exercises = [...library, ex('bug', 'Dead Bug', { category: 'prehab' })]
    assign('ana'); await open(); await edit(); await save()
    expect([dialogs().length, saves()]).toEqual([0, 1])
  })
  it('still asks about an athlete with no login, whose share link starts over after any change', async () => {
    db.exercises = [...library, ex('bug', 'Dead Bug', { category: 'prehab' })]
    db.athletes[1].user_id = null
    assign('ana', 'leo'); await open(); await click(button('+ Dead Bug')); await save()
    expect(title()).toBe('Save changes for 1 athlete?')
    expect(dialogs()[0].textContent).toContain('Leo K.')
    expect(dialogs()[0].textContent).not.toContain('Ana P.')
    expect(dialogs()[0].textContent).toContain('Signed in: they keep every set they have ticked.')
  })
  it('counts a changed dose as starting that exercise again, and says when nothing is kept', async () => {
    assign('ana'); await open()
    await click([...document.querySelectorAll('button')].find(b => b.textContent.includes('Glute Bridge') && b.hasAttribute('aria-expanded')))
    await click(button('More sets')); await save()
    expect(dialogs()[0].textContent).toContain('they keep their ticked sets for the 2 exercises you left the same. They start 1 exercise again.')
    await click(button('Keep editing'))
    db.workouts = { ...db.workouts, workout_exercises: [row('row', 0)], workout_prehab: [] }
    await save()
    expect(dialogs()[0].textContent).toContain('no exercise stays the same, so they start again from the first set')
  })
  it('saves without asking when nobody has it, or everyone has sent today’s workout', async () => {
    await open(); await click(button('Remove Cat Cow')); await save()
    expect([dialogs().length, saves()]).toEqual([0, 1])
    db.workouts = { ...db.workouts, workout_prehab: [] }
    assign('ana'); const d = new Date()
    db.workout_feedback = [{ athlete_id: 'ana', completed_date: [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-') }]
    await click(button('+ Cat Cow')); await save()
    expect([dialogs().length, saves()]).toEqual([0, 2])
  })
  it('does not ask for a new workout', async () => {
    await open('/plan/workouts/new?exercise=bridge'); await typeName('New'); await save()
    expect([dialogs().length, saves(), reads]).toEqual([0, 1, 1])
  })
  it('checks again at save time, for new assignments and for changes made elsewhere', async () => {
    await open(); expect(page()).toContain('Not assigned')
    assign('maya'); await click(button('Remove Cat Cow')); await save()
    expect(dialogs()[0].textContent).toContain('Maya R.')
    await click(button('Keep editing')); await click(button('+ Cat Cow'))
    // The same workout was saved with other exercises in another tab, so a rename here would undo that.
    db.workouts = { ...db.workouts, workout_exercises: [row('row', 0)] }
    await save()
    expect(title()).toBe('Save changes for 1 athlete?')
  })
  it('says when it could not check, then lets the coach retry or save anyway', async () => {
    assign('ana'); await open(); await click(button('Remove Cat Cow'))
    broken = true; await save()
    expect(title()).toBe('Couldn’t check who has this workout')
    expect(dialogs()[0].textContent).toContain('they keep their ticked sets for the 2 exercises you left the same')
    expect(saves()).toBe(0)
    await click(button('Check again'))
    expect(title()).toBe('Couldn’t check who has this workout')
    broken = false; await click(button('Check again'))
    expect(title()).toBe('Save changes for 1 athlete?')
    await click(button('Keep editing')); broken = true; await save(); await click(button('Save anyway'))
    expect(saves()).toBe(1)
  })
  it('still saves a new name without asking when the check fails', async () => {
    assign('ana'); await open(); await typeName('Renamed'); broken = true; await save()
    expect([dialogs().length, saves()]).toEqual([0, 1])
  })
  it('gives up on a slow check after eight seconds', async () => {
    assign('ana'); await open(); await click(button('Remove Cat Cow'))
    vi.useFakeTimers()
    gate = new Promise(() => {})
    await act(async () => button('Save workout').click())
    expect(button('Checking…')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    vi.useRealTimers()
    expect(title()).toBe('Couldn’t check who has this workout')
  })
  it('ignores double taps on Save and Save anyway', async () => {
    assign('ana'); await open(); await click(button('Remove Cat Cow'))
    const before = reads
    const twice = el => act(async () => { el.click(); el.click() })
    await twice(button('Save workout')); await settle()
    expect(reads - before).toBe(1)
    expect(dialogs()).toHaveLength(1)
    // The question stays up while saving, so a second tap can't reach the page behind it.
    let finish; api.rpc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await twice(button('Save anyway')); await settle()
    expect(saves()).toBe(1)
    await click(document.querySelector('dialog .ui-dialog-footer button:last-child')); await click(button('Keep editing'))
    expect(title()).toBe('Save changes for 1 athlete?')
    await act(async () => finish({ data: 'w' })); await settle()
    expect([dialogs().length, saves()]).toEqual([0, 1])
  })
  it('keeps the edits when the save itself fails, and asks again next time', async () => {
    assign('ana'); await open(); await click(button('Remove Cat Cow')); await save()
    api.rpc.mockResolvedValueOnce({ error: { message: 'Offline' } })
    await click(button('Save anyway'))
    expect(document.querySelector('[role=alert]').textContent).toContain('Could not save the workout')
    expect(page()).toContain('0 prehab')
    await save(); await click(button('Save anyway'))
    expect(saves()).toBe(2)
    expect(document.querySelector('[role=alert]')).toBeNull()
  })
})

describe('one dialog at a time', () => {
  it('drops an attempt to leave, or sign out, once the question appears', async () => {
    assign('ana'); await open(); await click(button('Remove Cat Cow'))
    const release = holdChecks(); await save()
    await click(button('Cancel'))
    expect(title()).toBe('Saving workout')
    await release()
    expect(title()).toBe('Save changes for 1 athlete?')
    await click(button('Keep editing'))
    expect(dialogs()).toHaveLength(0)
    expect(router.state.location.pathname).toBe('/plan/workouts/w/edit')
    await click(button('Cancel'))
    expect(title()).toBe('Leave without saving?')
    await click(button('Keep editing'))
    await save()
    let answer; await act(async () => { confirmSignOut().then(value => { answer = value }) }); await settle()
    expect(answer).toBe(false)
    expect(title()).toBe('Save changes for 1 athlete?')
  })
  it('waits for the exercise library to close, then saves the latest edits', async () => {
    assign('ana'); await open(); await click(button('Remove Cat Cow'))
    const release = holdChecks(); await save()
    await click(button('Add exercises')); await release()
    expect(title()).toBe('Exercise library')
    await click(button('Add Band Row')); await click(button('Done · 3 in workout'))
    expect(title()).toBe('Save changes for 1 athlete?')
    await click(button('Save anyway'))
    expect(api.rpc.mock.calls[0][1].p_exercises.map(e => e.exercise_id)).toEqual(['bridge', 'squat', 'row'])
    expect(page()).toContain('Saved to your workouts')
  })
  it('asks after Randomize, and still offers Undo after going back', async () => {
    // Doses the draw can't match, so it always changes every exercise.
    db.workouts.workout_exercises.forEach(r => { r.sets = 5 })
    assign('ana'); await open()
    await click(button('Quick fill')); await click(document.querySelectorAll('[role=menuitem]')[1])
    await click(document.querySelector('dialog .ui-dialog-footer button:last-child'))
    await save()
    expect(title()).toBe('Save changes for 1 athlete?')
    await click(button('Keep editing'))
    expect(document.querySelector('.ui-toast').textContent).toContain('Not saved. Your changes are still here.')
    await click(button('Undo'))
    expect(page()).toContain('2 exercises · 1 prehab')
    await save()
    expect([dialogs().length, saves()]).toEqual([0, 1])
  })
})
