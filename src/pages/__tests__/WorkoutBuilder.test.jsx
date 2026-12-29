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
import { WorkoutBuilderRoute } from '../WorkoutBuilder'

const strength = { id: 'bridge', name: 'Glute Bridge', category: 'strength', muscle_group: 'Legs', default_sets: 3, default_reps: 10, default_rest_seconds: 30 }
const prehab = { ...strength, id: 'cat', name: 'Cat Cow', category: 'prehab' }
let root, host, router, failExercises, exerciseRows, existing
const withIds = rows => rows.map(row => ({ exercise_id: row.exercises.id, ...row }))
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const button = name => [...document.querySelectorAll('button')].find(el => el.textContent === name || el.getAttribute('aria-label') === name)
async function click(el) { expect(el).toBeTruthy(); await act(async () => el.click()); await settle() }
async function mount(path) {
  router = createMemoryRouter([{ path: '/plan/workouts/new', element: <WorkoutBuilderRoute /> }, { path: '/plan/workouts/:id/edit', element: <WorkoutBuilderRoute /> }, { path: '/plan/workouts', element: <p>Workout list</p> }], { initialEntries: [path] })
  await act(async () => root.render(<React.StrictMode><RouterProvider router={router} /></React.StrictMode>))
  await settle()
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // Undici's Request rejects jsdom's AbortSignal; these routes have no loaders.
  const Request = globalThis.Request
  vi.stubGlobal('Request', class extends Request { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  HTMLDialogElement.prototype.showModal = function () { this.open = true; this.querySelector('button')?.focus() }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  failExercises = false; exerciseRows = [strength, prehab]; existing = null
  api.from.mockImplementation(table => {
    const query = { select: () => query, or: () => query, order: () => query, eq: () => query, is: () => query, gt: () => query, gte: () => query, in: () => query, range: () => query, single: () => query, abortSignal: () => query,
      then: (resolve, reject) => Promise.resolve(table === 'exercises' ? (failExercises ? { error: new Error('Offline') } : { data: exerciseRows }) : { data: table === 'workouts' ? existing && { ...existing, workout_exercises: withIds(existing.workout_exercises), workout_prehab: withIds(existing.workout_prehab) } : [] }).then(resolve, reject) }
    return query
  })
  api.rpc.mockResolvedValue({ data: 'saved-workout' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); router?.dispose(); host.remove(); sessionStorage.clear(); vi.clearAllMocks(); vi.unstubAllGlobals() })

describe('workout handoff and navigation protection', () => {
  it('adds the selected strength exercise and requires a deliberate discard before leaving', async () => {
    await mount('/plan/workouts/new?exercise=bridge')
    expect(document.body.textContent).toContain('1 exercises · 0 prehab')
    expect(document.body.textContent).toContain('Glute Bridge added')
    await click(button('Cancel'))
    expect(document.querySelector('dialog')?.textContent).toContain('Leave without saving?')
    await click(button('Keep editing'))
    expect(router.state.location.pathname).toBe('/plan/workouts/new')
    await click(button('Cancel')); await click(button('Discard changes'))
    expect(router.state.location.pathname).toBe('/plan/workouts')
  })
  it('places a prehab handoff in prehab instead of main exercises', async () => {
    await mount('/plan/workouts/new?exercise=cat')
    expect(document.body.textContent).toContain('0 exercises · 1 prehab')
  })
  it('does not duplicate an exercise already in an existing workout', async () => {
    existing = { id: 'existing', name: 'Leg day', workout_exercises: [{ exercises: strength, sets: 3, reps: 10, rest_seconds: 30, position: 0 }], workout_prehab: [] }
    await mount('/plan/workouts/existing/edit?exercise=bridge')
    expect(document.body.textContent).toContain('already in this workout')
    expect(document.body.textContent).toContain('1 exercises · 0 prehab')
    await click(button('Cancel'))
    expect(router.state.location.pathname).toBe('/plan/workouts')
  })
  it('offers Retry for a failed handoff load and applies the exercise only after success', async () => {
    failExercises = true
    await mount('/plan/workouts/new?exercise=bridge')
    expect(document.body.textContent).toContain('Couldn’t load selected exercise')
    expect(document.body.textContent).not.toContain('Glute Bridge added')
    failExercises = false
    await click(button('Retry'))
    expect(document.body.textContent).toContain('Glute Bridge added')
  })
  it('never exposes an editable empty form when an existing workout fails to load', async () => {
    await mount('/plan/workouts/missing/edit')
    expect(document.body.textContent).toContain('Couldn’t load workout')
    expect(document.querySelector('input[aria-label="Workout name"]')).toBeNull()
  })
  it('opens the saved edit URL after creation and reloads the persisted workout from that URL', async () => {
    await mount('/plan/workouts/new?exercise=bridge')
    await act(async () => Simulate.change(document.querySelector('input[aria-label="Workout name"]'), { target: { value: 'Saved session' } }))
    await click(button('Save workout'))
    expect(router.state.location.pathname).toBe('/plan/workouts/saved-workout/edit')
    expect(router.state.location.search).toBe('')
    expect(router.state.historyAction).toBe('REPLACE')
    expect(document.body.textContent).toContain('Saved to your workouts')
    expect(api.rpc.mock.calls).toHaveLength(1)
    await act(async () => root.unmount())
    router.dispose()
    root = createRoot(host)
    existing = { id: 'saved-workout', name: 'Saved session', workout_exercises: [{ exercises: strength, sets: 3, reps: 10, rest_seconds: 30, position: 0 }], workout_prehab: [] }
    await mount('/plan/workouts/saved-workout/edit')
    expect(document.querySelector('input[aria-label="Workout name"]').value).toBe('Saved session')
    expect(document.body.textContent).toContain('1 exercises · 0 prehab')
    expect(api.rpc.mock.calls).toHaveLength(1)
    await act(async () => router.navigate('/plan/workouts/new')); await settle()
    expect(document.querySelector('input[aria-label="Workout name"]').value).toBe('')
    expect(document.body.textContent).toContain('0 exercises · 0 prehab')
  })
  it('keeps edits made during a save dirty and preserves a zero rest interval', async () => {
    exerciseRows = [{ ...strength, default_rest_seconds: 0 }]
    await mount('/plan/workouts/new?exercise=bridge')
    const input = document.querySelector('input[aria-label="Workout name"]')
    await act(async () => Simulate.change(input, { target: { value: 'Original name' } }))
    let finish
    api.rpc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await click(button('Save workout'))
    await act(async () => Simulate.change(input, { target: { value: 'Newer edits' } }))
    await act(async () => finish({ data: 'saved-workout' })); await settle()
    expect(api.rpc.mock.calls[0][1].p_exercises[0].rest_seconds).toBe(0)
    expect(router.state.location.pathname).toBe('/plan/workouts/saved-workout/edit')
    expect(document.querySelector('input[aria-label="Workout name"]').value).toBe('Newer edits')
    expect(document.body.textContent).toContain('Save again to keep your latest edits')
    await click(button('Cancel'))
    expect(document.querySelector('dialog')?.textContent).toContain('Leave without saving?')
    await click(button('Keep editing'))
    await click(button('Save workout'))
    expect(api.rpc.mock.calls[1][1]).toMatchObject({ p_workout_id: 'saved-workout', p_name: 'Newer edits' })
    expect(router.state.location.pathname).toBe('/plan/workouts/saved-workout/edit')
    expect(document.body.textContent).toContain('Saved to your workouts')
  })
})

const names = dialog => [...dialog.querySelectorAll('section strong')].map(el => el.textContent)

describe('standalone workout generation', () => {
  const step = { ...strength, id: 'step', name: 'Low step-up', default_sets: 4, default_reps: 8, default_rest_seconds: 0 }
  const squat = { ...strength, id: 'squat', name: 'High box squat' }
  const row = { ...strength, id: 'row', name: 'Band row', muscle_group: 'Back' }

  async function openGenerator() {
    await click(button('Quick fill'))
    await click([...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.startsWith('Generate by body part')))
    return document.querySelector('dialog[open]')
  }

  it('previews a shortfall, allows removal, appends to the draft, and writes only on explicit Save', async () => {
    exerciseRows = [strength, step, step, squat, row, prehab]
    existing = { id: 'existing', name: 'Existing draft', workout_exercises: [{ exercises: strength, sets: 5, reps: 12, rest_seconds: 45, position: 0 }], workout_prehab: [{ exercises: prehab, sets: 1, reps: 3, rest_seconds: 10, position: 0 }] }
    await mount('/plan/workouts/existing/edit')
    const dialog = await openGenerator()
    expect(button('Preview exercises').disabled).toBe(true)
    await click(button('Legs'))
    await click(button('Preview exercises'))
    expect(dialog.textContent).toContain('Only 2 of 6')
    expect(dialog.textContent).not.toContain('Glute Bridge')
    expect(dialog.textContent).not.toContain('Band row')
    expect(dialog.textContent).not.toContain('Cat Cow')
    expect(api.rpc).not.toHaveBeenCalled()
    await click([...dialog.querySelectorAll('label')].find(el => el.textContent.includes('High box squat')).querySelector('input'))
    await click(button('Remove 1'))
    await click(button('Add 1 to workout'))
    expect(document.body.textContent).toContain('2 exercises · 1 prehab')
    expect(api.rpc).not.toHaveBeenCalled()
    await click(button('Save workout'))
    expect(api.rpc).toHaveBeenCalledTimes(1)
    expect(api.rpc).toHaveBeenCalledWith('save_workout', expect.objectContaining({
      p_workout_id: 'existing', p_name: 'Existing draft', p_is_ai_generated: false,
      p_exercises: [
        { exercise_id: 'bridge', position: 0, sets: 5, reps: 12, rest_seconds: 45, duration_seconds: null },
        { exercise_id: 'step', position: 1, sets: 4, reps: 8, rest_seconds: 0, duration_seconds: null },
      ],
      p_prehab: [expect.objectContaining({ exercise_id: 'cat', sets: 1 })],
    }))
  })

  it('uses the chosen count, keeps the preview when body parts change, and closes without changing the draft', async () => {
    exerciseRows = [strength, step, squat, row, prehab]
    await mount('/plan/workouts/new')
    const dialog = await openGenerator()
    await click(button('Legs'))
    await act(async () => Simulate.change(dialog.querySelector('select'), { target: { value: '2' } }))
    await click(button('Preview exercises'))
    expect(dialog.textContent).toContain('Found 2 exercises.')
    const before = names(dialog)
    expect(dialog.querySelectorAll('section input[type="checkbox"]')).toHaveLength(2)
    await click(button('Back'))
    expect(names(dialog)).toEqual(before)
    expect(button('Add all 2 to workout')).toBeTruthy()
    await click(button('Close Generate by body part'))
    expect(document.body.textContent).toContain('0 exercises · 0 prehab')
    expect(api.rpc).not.toHaveBeenCalled()
  })
})

describe('Quick fill', () => {
  const lib = ['Arms', 'Back', 'Legs', 'Core', 'Shoulders'].flatMap(g => [1, 2, 3].map(n => ({ ...strength, id: g + n, name: g + ' move ' + n, muscle_group: g })))
  const saved = () => ({ id: 'existing', name: 'Prep A', workout_exercises: [
    { exercises: strength, sets: 5, reps: 12, rest_seconds: 90, position: 0 }, { exercises: { ...strength, id: 'mine', name: 'My own lift' }, sets: 4, reps: 6, rest_seconds: 120, position: 1 },
  ], workout_prehab: [{ exercises: prehab, sets: 1, reps: 3, rest_seconds: 10, position: 0 }] })
  const page = () => document.querySelector('main').textContent
  const choose = async name => { await click(button('Quick fill')); await click([...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.startsWith(name))) }
  const randomize = async () => { await choose('Randomize'); await click(document.querySelector('dialog .ui-dialog-footer button:last-child')) }
  const toast = () => document.querySelector('.ui-toast')?.textContent
  const typeName = value => act(async () => Simulate.change(document.querySelector('input[aria-label="Workout name"]'), { target: { value } }))
  const openSaved = async () => { exerciseRows = [strength, prehab, ...lib]; existing = saved(); await mount('/plan/workouts/existing/edit') }

  it('says what Randomize replaces and changes nothing until the coach agrees', async () => {
    await openSaved()
    await click(button('Quick fill'))
    expect(document.querySelector('[role=menu]').textContent).toContain('Replaces your 2 exercises')
    await click([...document.querySelectorAll('[role=menuitem]')][1])
    const dialog = document.querySelector('dialog[open]')
    expect(dialog.textContent).toContain('This replaces your 2 exercises')
    expect(dialog.textContent).toContain('Your 1 prehab exercise stays')
    await click(button('Close Randomize workout'))
    expect(page()).toContain('My own lift')
    await randomize()
    expect(page()).toContain('6 exercises · 1 prehab')
    expect(page()).not.toContain('My own lift')
  })
  it('undoes repeated Randomize and a later Generate back to the original', async () => {
    await openSaved()
    await randomize(); await randomize()
    await choose('Generate'); await click(button('Full body')); await click(button('Preview exercises'))
    await click([...document.querySelectorAll('dialog button')].find(b => /^Add all \d/.test(b.textContent)))
    expect(page()).toContain('12 exercises')
    await click(button('Undo'))
    expect(page()).toContain('2 exercises · 1 prehab')
    await click(button('Save workout'))
    expect(api.rpc.mock.calls[0][1].p_exercises.map(e => [e.exercise_id, e.sets, e.rest_seconds])).toEqual([['bridge', 5, 90], ['mine', 4, 120]])
  })
  it('undoes a Generate on its own', async () => {
    await openSaved()
    await choose('Generate'); await click(button('Core')); await click(button('Preview exercises')); await click(button('Add all 3 to workout'))
    expect(page()).toContain('5 exercises')
    await click(button('Undo'))
    expect(page()).toContain('2 exercises · 1 prehab')
  })
  it('restarts the ten seconds each time', async () => {
    await openSaved()
    const setTimer = vi.spyOn(globalThis, 'setTimeout')
    const timers = () => setTimer.mock.calls.filter(call => call[1] === 10000).length
    await randomize(); const first = timers()
    await randomize()
    expect(first).toBeGreaterThan(0)
    expect(timers()).toBeGreaterThan(first)
    setTimer.mockRestore()
  })
  it('asks before Undo drops changes made after a fill, and can return to them', async () => {
    await openSaved()
    await randomize()
    await click(button('Remove Cat Cow'))
    await click(button('Undo'))
    expect(document.querySelector('dialog[open]').textContent).toContain('You made changes after using Quick fill')
    await click(button('Keep current workout'))
    expect(page()).toContain('6 exercises · 0 prehab')
    const kept = page().match(/\w+ move \d/g)
    await randomize()
    await click(button('Undo')); await click(button('Go back to my edited version'))
    expect(page().match(/\w+ move \d/g)).toEqual(kept)
    await click(button('Undo')); await click(button('Go back to original'))
    expect(page()).toContain('My own lift')
    expect(page()).toContain('2 exercises · 1 prehab')
  })
  it('does not treat a new name as something Undo would lose', async () => {
    await openSaved(); await randomize(); await typeName('Renamed'); await click(button('Undo'))
    expect(document.querySelector('dialog[open]')).toBeNull()
    expect(page()).toContain('My own lift')
    expect(document.querySelector('input[aria-label="Workout name"]').value).toBe('Renamed')
  })
  it('drops Undo once the workout is saved', async () => {
    await openSaved(); await randomize(); await click(button('Save workout'))
    expect(toast()).toContain('Saved Prep A')
    expect(button('Undo')).toBeUndefined()
  })
  it('never replaces a workout with nothing', async () => {
    await openSaved(); await act(async () => root.unmount()); router.dispose(); root = createRoot(host)
    exerciseRows = [prehab]; await mount('/plan/workouts/existing/edit')
    await choose('Randomize')
    const dialog = document.querySelector('dialog[open]')
    expect(dialog.textContent).toContain('no strength exercises')
    expect(dialog.querySelector('.ui-dialog-footer button:last-child').disabled).toBe(true)
    await click(dialog.querySelector('.ui-dialog-footer button'))
    expect(page()).toContain('2 exercises · 1 prehab')
  })
  it('labels Quick fill in the empty workout', async () => {
    await mount('/plan/workouts/new')
    expect([...document.querySelectorAll('button')].filter(b => b.textContent === 'Quick fill')).toHaveLength(1)
  })
  it('keeps unselected body parts on the shared button colours, before and after choosing', async () => {
    await openSaved(); await choose('Generate')
    const plain = button('Preview exercises').style
    for (const part of ['Legs', 'Full body']) {
      expect(button(part).style.color).toBe(plain.color)
      await click(button(part))
      expect(button(part).style.color).toBe('var(--ac)')
      expect(button(part).style.border).toContain('var(--ac)')
      await click(button(part))
      expect(button(part).style.color).toBe(plain.color)
      expect(button(part).style.border).toBe(plain.border)
    }
  })
  it('explains a missing name or exercise and goes to the name field', async () => {
    exerciseRows = lib
    await mount('/plan/workouts/new')
    await click(button('Save workout'))
    const input = document.querySelector('input[aria-label="Workout name"]')
    expect(document.activeElement).toBe(input)
    expect(document.getElementById(input.getAttribute('aria-describedby')).textContent).toBe('Name this workout to save it.')
    await typeName('New one'); await click(button('Save workout'))
    expect(document.querySelector('[role=alert]').textContent).toBe('Add at least one exercise to save.')
    expect(api.rpc).not.toHaveBeenCalled()
  })
  it('shows a failed save beside Save and still offers Undo', async () => {
    await openSaved(); await randomize()
    api.rpc.mockResolvedValueOnce({ error: { message: 'Offline' } })
    await click(button('Save workout'))
    expect(button('Save workout').parentElement.querySelector('[role=alert]').textContent).toContain('Could not save the workout')
    expect(button('Undo')).toBeTruthy()
    await click(button('Save workout'))
    expect(document.querySelector('[role=alert]')).toBeNull()
  })

  describe('selecting, re-rolling and removing in the preview', () => {
    const dialog = () => document.querySelector('dialog[open]')
    const list = () => names(dialog())
    const row = name => [...dialog().querySelectorAll('section label')].find(l => l.textContent.startsWith(name))
    const box = name => row(name).querySelector('input')
    const pick = async (...all) => { for (const name of all) await click(box(name)) }
    const tally = () => [...dialog().querySelectorAll('.ui-dialog-footer [role=status]')][1]?.textContent
    const heard = () => dialog().querySelector('.ui-dialog-footer [role=status]').textContent.trim()
    const include = () => click([...dialog().querySelectorAll('label')].find(l => l.textContent.startsWith('Include prehab')).querySelector('input'))
    const count = () => dialog().querySelector('select')
    const pickCount = value => act(async () => Simulate.change(count(), { target: { value: String(value) } }))
    const fresh = () => list().filter(name => row(name).textContent.endsWith('New'))
    const same = (now, was) => now.map((name, i) => name === was[i])
    const part = name => name.split(' ')[0]
    const make = (g, n, category = 'strength') => Array.from({ length: n }, (_, i) => ({ ...strength, id: g + category + i, name: `${g} ${category} ${i}`, muscle_group: g, category }))
    let clock
    const wait = () => { clock += 1000 }
    beforeEach(() => { clock = 1000; vi.spyOn(performance, 'now').mockImplementation(() => clock) })
    afterEach(() => vi.restoreAllMocks())
    async function preview(rows, parts, n = 6, withPrehab) {
      exerciseRows = [strength, prehab, ...rows]; existing = saved()
      await mount('/plan/workouts/existing/edit'); await choose('Generate')
      for (const p of parts) await click(button(p))
      await pickCount(n)
      if (withPrehab) await include()
      await click(button('Preview exercises')); wait()
    }

    it('starts with nothing selected, tallies, and always offers to add everything', async () => {
      await preview([...make('Core', 9), ...make('Core', 3, 'prehab')], ['Core'], 6, true)
      expect(dialog().querySelectorAll('section input:checked')).toHaveLength(0)
      expect(dialog().querySelectorAll('section button')).toHaveLength(0)
      expect(tally()).toBe('0 of 8 selected')
      expect(button('Re-roll all 8')).toBeTruthy()
      expect(button('Remove').getAttribute('aria-disabled')).toBe('true')
      await click(button('Remove')); expect(list()).toHaveLength(8)
      await pick(list()[0], list()[7])
      expect(tally()).toBe('2 of 8 selected')
      expect(button('Re-roll 2')).toBeTruthy()
      expect(button('Remove 2')).toBeTruthy()
      expect(row(list()[0]).dataset.selected).toBe('true')
      await click(button('Add all 6 + 2 prehab'))
      expect(page()).toContain('8 exercises · 3 prehab')
    })
    it('re-rolls exactly the selected ones in place, marks them new, and clears the selection', async () => {
      await preview([...make('Legs', 9), ...make('Core', 9)], ['Legs', 'Core'])
      const was = list(); await pick(was[0], was[4])
      const roll = button('Re-roll 2'); roll.focus(); await click(roll)
      const now = list()
      expect(same(now, was)).toEqual([false, true, true, true, false, true])
      expect(now.map(part)).toEqual(was.map(part))
      expect(fresh()).toEqual([now[0], now[4]])
      expect(tally()).toBe('0 of 6 selected')
      expect(heard()).toBe('Re-rolled 2 exercises. The other 4 stayed.')
      expect(document.activeElement).toBe(roll)
      expect(roll.textContent).toBe('Re-roll all 6')
    })
    it('never lets a quick extra press reach Re-roll all, and Undo takes a re-roll back', async () => {
      await preview(make('Core', 20), ['Core'])
      const was = list(); await pick(was[1]); await click(button('Re-roll 1'))
      const now = list()
      for (let i = 0; i < 4; i++) { clock += 500; await click(button('Re-roll all 6')); expect(list()).toEqual(now) }
      await click(button('Undo'))
      expect(list()).toEqual(was)
      expect(tally()).toBe('1 of 6 selected')
      await pick(was[1]); wait(); await click(button('Re-roll all 6'))
      expect(list().some(name => was.includes(name))).toBe(false)
      expect(fresh()).toHaveLength(6)
    })
    it('keeps exercises with no alternative and says why on their rows', async () => {
      // Both Core exercises, then four of the six Back ones.
      await preview([...make('Core', 2), ...make('Back', 6)], ['Core'])
      await click(button('Back')); await pick(list()[5]); await click(button('Re-roll 1')); wait()
      const core = list().slice(0, 2)
      expect(list().map(part)).toEqual(['Core', 'Core', 'Back', 'Back', 'Back', 'Back'])
      await click(button('Re-roll all 6'))
      expect(list().slice(0, 2)).toEqual(core)
      expect(list().map(part)).toEqual(['Core', 'Core', 'Back', 'Back', 'Back', 'Back'])
      expect(heard()).toBe('Re-rolled 2 of 6. Nothing else matches for the other 4, so they stay.')
      expect(row(core[0]).textContent).toContain('No other Core exercise to swap in.')
      await pick(core[0]); await click(button('Re-roll 1'))
      expect(heard()).toBe('Nothing else matches, so your list is unchanged.')
      expect(button('Undo')).toBeUndefined()
      expect(tally()).toBe('0 of 6 selected')

    })
    it('swaps prehab only for prehab', async () => {
      await preview([...make('Core', 9), ...make('Core', 4, 'prehab')], ['Core'], 3, true)
      const was = list(); await pick(was[3]); await click(button('Re-roll 1'))
      expect(same(list(), was)).toEqual([true, true, true, false, true])
      wait(); await click(button('Re-roll all 5'))
      expect(list().map(n => n.includes('prehab'))).toEqual([false, false, false, true, true])
    })
    it('removes the selected ones without filling the gap later, and undoes it', async () => {
      await preview([...make('Core', 9), ...make('Back', 9), ...make('Core', 3, 'prehab')], ['Core'], 4, true)
      const was = list(); await pick(was[1], was[5]); await click(button('Remove 2'))
      const left = was.filter((_, i) => i !== 1 && i !== 5)
      expect(list()).toEqual(left)
      expect(count().value).toBe('3')
      await click(button('Re-roll all 4')); expect(list()).toEqual(left)
      await click(button('Undo'))
      expect(list()).toEqual(was); expect(count().value).toBe('4')
      await click(button('Remove 2')); await click(button('Back'))
      expect(list()).toEqual(left)
      expect(button('Undo')).toBeUndefined()
      await pickCount(5)
      expect(list()).toHaveLength(6)
      expect(list()).not.toContain(was[1])
      expect(fresh()).toHaveLength(2)
    })
    it('offers a way back after removing everything', async () => {
      await preview(make('Core', 9), ['Core'], 3)
      const was = list(); await pick(...was); await click(button('Remove 3'))
      expect(list()).toEqual([])
      expect(dialog().textContent).toContain('Your list is empty. Undo brings it back, or preview new exercises.')
      expect(button('Add to workout').disabled).toBe(true)
      expect(dialog().contains(document.activeElement)).toBe(true)
      await click(button('Preview exercises')); expect(list()).toEqual([])
      await click(button('Undo')); expect(list()).toEqual(was)
      await click(button('Remove 3')); wait(); await click(button('Preview exercises'))
      expect(list()).toHaveLength(3)
    })
    it('can start again after the last few are removed one by one', async () => {
      await preview([...make('Core', 9), ...make('Core', 3, 'prehab')], ['Core'], 2, true)
      const was = list(); await pick(was[0], was[1]); await click(button('Remove 2'))
      expect(button('Add all 2 prehab')).toBeTruthy()
      expect(count().value).toBe('0')
      await include(); expect(dialog().querySelector('section')).toBeNull()
      wait(); await click(button('Preview exercises')); expect(list()).toHaveLength(6)
    })
    it('never takes anything out when options change', async () => {
      await preview([...make('Core', 9), ...make('Back', 9), ...make('Core', 3, 'prehab')], ['Core'], 5)
      const was = list(); await pick(was[0]); await pickCount(3)
      expect(list()).toEqual(was)
      expect(tally()).toBe('1 of 5 selected')
      expect(heard()).toBe('Nothing was removed. You have 2 more than 3.')
      expect(dialog().textContent).toContain('All of them get added unless you select 2 and remove them.')
      await pick(was[1]); await click(button('Remove 2'))
      expect(count().value).toBe('3')
      const left = list()
      await include(); const both = list(); expect(both).toHaveLength(5)
      await pick(both[4]); await include(); expect(list()).toEqual(left); expect(tally()).toBe('0 of 3 selected')
      await include(); expect(list()).toEqual(both); expect(tally()).toBe('0 of 5 selected')
      await include(); await click(button('Core')); expect(list()).toEqual(left)
      expect(button('Re-roll all 3').disabled).toBe(true)
      await click(button('Back')); await pick(left[1]); await click(button('Re-roll 1'))
      expect(list().map(part)).toEqual(['Core', 'Back', 'Core'])
    })
    it('undoes to the original workout after re-rolled exercises are added', async () => {
      await preview(make('Core', 9), ['Core'], 3)
      await pick(list()[0]); await click(button('Re-roll 1')); await pick(list()[1])
      const added = list(); await click(button('Add all 3 to workout'))
      expect(page()).toContain('5 exercises')
      for (const name of added) expect(page()).toContain(name)
      await click(button('Undo'))
      expect(page()).toContain('2 exercises · 1 prehab')
      expect(page()).toContain('My own lift')
    })

    describe('balance', () => {
      const all = ['Arms', 'Back', 'Legs', 'Core', 'Shoulders']
      const everything = () => all.flatMap(g => make(g, 9))
      const slider = name => dialog().querySelector(`input[type=range][aria-label=${name}]`)
      const slide = (name, value) => act(async () => Simulate.change(slider(name), { target: { value: String(value) } }))
      const shown = () => Object.fromEntries([...dialog().querySelectorAll('.balance-row')].map(r => [r.querySelector('input').getAttribute('aria-label'), Number(r.querySelector('.balance-count').textContent.replace('None', '0'))]))
      const listed = () => Object.fromEntries(Object.keys(shown()).map(p => [p, list().filter(name => part(name) === p).length]))
      const total = () => Object.values(shown()).reduce((a, b) => a + b, 0)
      async function start(rows, parts, n = 6) {
        await preview(rows, parts, n); await click(button('Adjust balance'))
      }
      const lane = name => slider(name).parentElement
      const point = async (el, type, x, y = 0, pointerType = 'touch') => act(async () => {
        const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
        Object.assign(e, { pointerId: 1, pointerType }); el.dispatchEvent(e)
      })
      const width = name => { lane(name).getBoundingClientRect = () => ({ left: 0, width: 224 }) }

      it('covers every part without touching a slider, and shows the counts first', async () => {
        exerciseRows = everything(); await mount('/plan/workouts/new'); await choose('Generate')
        await click(button('Legs')); expect(button('Adjust balance')).toBeUndefined()
        await click(button('Full body'))
        const summary = [...dialog().querySelectorAll('.balance-summary li')].map(li => li.textContent)
        expect(dialog().querySelectorAll('input[type=range]')).toHaveLength(0)
        await click(button('Preview exercises'))
        for (const text of summary) expect(list().filter(name => part(name) === text.slice(0, -1))).toHaveLength(Number(text.at(-1)))
        expect(new Set(list().map(part)).size).toBe(5)
      })
      it('waits for Update list, then matches the counts shown, and undoes it', async () => {
        await start(everything(), ['Full body'], 8)
        const was = list()
        await slide('Legs', 100); await slide('Core', 0)
        expect(list()).toEqual(was)
        expect(total()).toBe(8)
        expect(slider('Core').getAttribute('aria-valuetext')).toBe('None')
        expect(slider('Legs').getAttribute('aria-valuetext')).toBe(shown().Legs + ' exercises, weight 100 of 100')
        expect(heard()).toBe('Your list is unchanged. Update it to use the new balance.')
        await click(button('Update list'))
        expect(listed()).toEqual(shown()); expect(listed().Core).toBe(0)
        expect(list().filter(name => was.includes(name)).length).toBe(8 - fresh().length)
        // The second tap of a double tap.
        const now = list(); await click(button('Undo')); expect(list()).toEqual(now)
        wait(); await click(button('Undo')); expect(list()).toEqual(was)
        expect(button('Update list')).toBeTruthy()
        await click(button('Reset to balanced'))
        expect(button('Update list')).toBeUndefined()
        expect(slider('Legs').value).toBe('50')
      })
      it('keeps the balance when re-rolling, and Re-roll all follows a new one', async () => {
        await start(everything(), ['Legs', 'Core'])
        await slide('Legs', 80); await click(button('Update list')); wait()
        const counts = shown(); expect(counts.Legs).toBeGreaterThan(3)
        await pick(list()[0]); await click(button('Re-roll 1')); wait()
        expect(listed()).toEqual(counts)
        await slide('Core', 100); await click(button('Re-roll all 6'))
        expect(listed()).toEqual(shown()); expect(button('Update list')).toBeUndefined()
      })
      it('does not put back what the coach removed until an option changes', async () => {
        await start(everything(), ['Legs', 'Core'], 4)
        await pick(...list().filter(name => part(name) === 'Core')); await click(button('Remove 2'))
        expect(shown()).toEqual({ Legs: 2, Core: 0 }); expect(button('Update list')).toBeUndefined()
        await slide('Core', 60); expect(list()).toHaveLength(2)
        expect(button('Undo')).toBeTruthy(); expect(button('Update list')).toBeTruthy()
        wait(); await click(button('Undo')); expect(list()).toHaveLength(4)
      })
      it('says when a part is short and shares the gap', async () => {
        await start([...make('Legs', 1), ...make('Core', 9)], ['Legs', 'Core'])
        // The library also has Glute Bridge, but it is already in the workout.
        expect(shown()).toEqual({ Legs: 1, Core: 5 })
        expect(dialog().querySelector('.balance').textContent).toContain('only 1 left')
        await slide('Core', 0)
        expect(dialog().querySelector('.balance-note').textContent).toBe('Only 1 of 6 can be picked. Raise a part that is set to None, or reduce the count.')
        await slide('Legs', 0); expect(slider('Legs').value).toBe('10')
      })
      it('leaves prehab out of the balance', async () => {
        await preview([...everything(), ...make('Core', 3, 'prehab')], ['Legs', 'Core'], 4, true)
        await click(button('Adjust balance')); await slide('Core', 0); await click(button('Update list'))
        expect(list().map(name => name.split(' ').slice(0, 2).join(' '))).toEqual([...Array(4).fill('Legs strength'), ...Array(2).fill('Core prehab')])
      })
      it('moves with the arrow keys in useful steps', async () => {
        await start(everything(), ['Legs', 'Core'])
        const press = key => act(async () => Simulate.keyDown(slider('Legs'), { key }))
        await press('ArrowRight'); expect(slider('Legs').value).toBe('60')
        await press('ArrowDown'); await press('ArrowLeft'); expect(slider('Legs').value).toBe('40')
      })
      it('ignores a finger that scrolls past, and follows one that moves sideways', async () => {
        await start(everything(), ['Legs', 'Core']); width('Legs')
        const el = lane('Legs')
        await point(el, 'pointerdown', 200); expect(slider('Legs').value).toBe('50')
        await point(el, 'pointermove', 203, 20); await point(el, 'pointermove', 60, 20); await point(el, 'pointerup', 60, 20); await point(el, 'click', 60, 20)
        expect(slider('Legs').value).toBe('50')
        await point(el, 'pointerdown', 112); await point(el, 'pointermove', 122); expect(slider('Legs').value).toBe('50')
        await point(el, 'pointermove', 162); expect(slider('Legs').value).toBe('70')
        await point(el, 'pointerup', 162)
        // A tap straight after a drag still counts.
        await point(el, 'pointerdown', 12); await point(el, 'pointerup', 12); await point(el, 'click', 12)
        expect(slider('Legs').value).toBe('0')
      })
    })
  })

  describe('with prehab', () => {
    const warmups = [1, 2, 3].map(n => ({ ...prehab, id: 'warm' + n, name: 'Warm ' + n, muscle_group: 'Core', default_sets: 2, default_rest_seconds: 15 }))
    const openWith = async rows => { exerciseRows = [strength, prehab, ...lib, ...rows]; existing = saved(); await mount('/plan/workouts/existing/edit') }
    const include = () => click([...document.querySelectorAll('dialog label')].find(l => l.textContent.startsWith('Include prehab')).querySelector('input'))
    const confirm = () => click(document.querySelector('dialog .ui-dialog-footer button:last-child'))
    const savedPrehab = async () => { await click(button('Save workout')); return api.rpc.mock.calls.at(-1)[1].p_prehab.map(p => p.exercise_id) }

    it('is off unless chosen', async () => {
      await openWith(warmups); await choose('Randomize')
      expect(document.querySelector('dialog input[type=checkbox]').checked).toBe(false)
      await confirm()
      expect(await savedPrehab()).toEqual(['cat'])
    })
    it('adds to existing prehab, swaps its own picks when repeated, and undoes both', async () => {
      await openWith(warmups)
      await choose('Randomize')
      expect(document.querySelector('dialog').textContent).toContain('Your 1 already there stays')
      await include(); await confirm()
      expect(page()).toContain('6 exercises · 3 prehab')
      await choose('Randomize')
      expect(document.querySelector('dialog').textContent).toContain('in place of the 2 from your last Randomize. Your other 1 stays.')
      await include(); await confirm()
      expect(page()).toContain('6 exercises · 3 prehab')
      await click(button('Undo'))
      expect(page()).toContain('2 exercises · 1 prehab')
      expect(await savedPrehab()).toEqual(['cat'])
    })
    it('saves random prehab only in the prehab list, and keeps it once saved', async () => {
      await openWith(warmups); await choose('Randomize'); await include(); await confirm()
      const first = await savedPrehab()
      expect(first).toHaveLength(3)
      expect(first[0]).toBe('cat')
      expect(api.rpc.mock.calls[0][1].p_exercises.some(e => /warm|cat/.test(e.exercise_id))).toBe(false)
      await choose('Randomize'); await include(); await confirm()
      const second = await savedPrehab()
      expect(second.slice(0, 3)).toEqual(first)
      expect(new Set(second).size).toBe(second.length)
    })
    it('previews prehab separately for the chosen body parts and lets it be removed', async () => {
      await openWith(warmups); await choose('Generate'); await click(button('Core')); await include()
      await click(button('Preview exercises'))
      const dialog = document.querySelector('dialog[open]')
      expect(dialog.textContent).toMatch(/Main workout.*Prehab first/)
      expect(dialog.textContent).not.toContain('Cat Cow')
      const picks = [...dialog.querySelectorAll('label')].filter(l => l.textContent.startsWith('Warm'))
      expect(picks).toHaveLength(2)
      await click(picks[0].querySelector('input'))
      await click(button('Remove 1'))
      await click(button('Add all 3 + 1 prehab'))

      expect(page()).toContain('5 exercises · 2 prehab')
      await click(button('Undo'))
      expect(page()).toContain('2 exercises · 1 prehab')
    })
    it('says so when prehab runs short, and still fills the main workout', async () => {
      await openWith([]); await choose('Randomize'); await include()
      expect(document.querySelector('dialog').textContent).toContain('No prehab exercises for these body parts are left to add')
      await confirm()
      expect(page()).toContain('6 exercises · 1 prehab')
    })
  })
})
