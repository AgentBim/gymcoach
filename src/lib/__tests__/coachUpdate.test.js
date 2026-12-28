// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { carryOver, coachUpdateText, progressCost } from '../coachUpdate'
import { getRunDraft, newRunState, runItems, runPrescriptionSignature, writeRun } from '../runState'

let serial = 0
// 'a' is 3 × 10, rest 30. As save_workout does, each version has new row ids.
const row = (exercise_id, over = {}) => ({ id: `r${++serial}`, exercise_id, exercises: { id: exercise_id, name: exercise_id }, sets: 3, reps: 10, duration_seconds: null, rest_seconds: 30, ...over })
const workout = (main, prehab = []) => runItems(main, prehab)
const draft = (items, sets, over = {}) => ({ ...newRunState(), prescriptionSignature: runPrescriptionSignature(items),
  done: Object.fromEntries(items.map((it, i) => [it.key, sets[i]]).filter(([, n]) => n != null)), ...over })
const sets = (state, items) => items.map(it => state.done[it.key] || 0)
const marks = (state, items) => items.map(it => state.coachUpdate.marks[it.key] || null)
function change(from, done, to, over) {
  const { state, keys } = carryOver(draft(from, done, over), to, 5)
  expect(state.prescriptionSignature).toBe(runPrescriptionSignature(to))
  // Nothing may be left for a row that isn't in the workout, or above its sets.
  Object.entries(state.done).forEach(([key, n]) => expect(n).toBeLessThanOrEqual(to.find(it => it.key === key).sets))
  return { state, keys, sets: sets(state, to), marks: state.coachUpdate && marks(state, to), text: state.coachUpdate && coachUpdateText(state.coachUpdate) }
}

describe('carrying sets over to a changed workout', () => {
  it.each([['sets', { sets: 4 }], ['reps', { reps: 12 }], ['time', { reps: null, duration_seconds: 30 }], ['rest', { rest_seconds: 60 }]])('restarts only the row whose %s changed', (_, over) => {
    const result = change(workout([row('a'), row('b')], [row('p')]), [3, 2, 1], workout([row('a', over), row('b')], [row('p')]))
    expect(result.sets).toEqual([3, 0, 1])
    expect(result.marks).toEqual([null, 'restart', null])
    expect(result.text).toBe('Your coach updated this workout. We kept your sets for 2 exercises. 1 changed, so start that one again.')
  })
  it('follows rows that moved', () => {
    const result = change(workout([row('a'), row('b'), row('c')]), [3, 1, 0], workout([row('c'), row('b'), row('a')]))
    expect(result.sets).toEqual([0, 1, 3])
    expect(result.text).toBe('Your coach updated this workout. The exercises are the same, in a different order. We kept your sets for 2 exercises.')
  })
  it('drops removed rows, starts added ones empty, and treats a swap as both', () => {
    const result = change(workout([row('a'), row('b')]), [2, 3], workout([row('a'), row('c')]))
    expect(result.sets).toEqual([2, 0])
    expect(result.marks).toEqual([null, 'new'])
    expect(result.text).toBe('Your coach updated this workout. We kept your sets for 1 exercise. 1 is new. 1 was removed.')
  })
  it('does not credit main sets to the same exercise in prehab', () => {
    expect(change(workout([row('a')]), [3], workout([row('b')], [row('a')])).sets).toEqual([0, 0])
  })
  it('tells a repeated exercise apart by its dose', () => {
    const result = change(workout([row('a'), row('a', { reps: 5 }), row('b')]), [3, 1, 2], workout([row('a', { reps: 5 }), row('b'), row('a')]))
    expect(result.sets).toEqual([1, 2, 3])
  })
  it('restarts identical rows it cannot tell apart, whichever way they are arranged', () => {
    const twin = change(workout([row('a'), row('a'), row('b')]), [3, 1, 2], workout([row('a'), row('a')]))
    expect(twin.sets).toEqual([0, 0])
    expect(twin.marks).toEqual(['repeat', 'repeat'])
    expect(twin.text).toContain('2 are in the workout more than once and we couldn’t tell which sets were which')
    expect(change(workout([row('a'), row('a')]), [3, 0], workout([row('a')])).sets).toEqual([0])
    expect(change(workout([row('a')]), [2], workout([row('a'), row('a')])).sets).toEqual([0, 0])
  })
  it('keeps identical rows when every pairing gives the same answer', () => {
    expect(change(workout([row('a'), row('a'), row('b')]), [3, 3, 1], workout([row('a'), row('a')])).sets).toEqual([3, 3])
    expect(change(workout([row('a'), row('a')]), [3, 3], workout([row('a'), row('c')])).sets).toEqual([3, 0])
  })
  it('says nothing when the rows kept their ids', () => {
    const items = workout([row('a'), row('b')])
    const result = change(items, [2, 1], [items[1], items[0]])
    expect(result.sets).toEqual([1, 2])
    expect(result.state.coachUpdate).toBeNull()
  })
  it('stays truthful across two edits in a row', () => {
    const b = workout([row('a', { reps: 12 }), row('b'), row('c')])
    const first = carryOver(draft(workout([row('a'), row('b')]), [3, 2]), b)
    const next = workout([row('a', { reps: 12 }), row('b', { sets: 5 }), row('c')])
    const { state } = carryOver(first.state, next)
    expect(sets(state, next)).toEqual([0, 0, 0])
    expect(marks(state, next)).toEqual(['restart', 'restart', 'new'])
    // Started again since: kept, and no longer something to start again.
    const { state: resumed } = carryOver({ ...first.state, done: { ...first.state.done, [b[0].key]: 1 } }, next)
    expect(sets(resumed, next)).toEqual([1, 0, 0])
    expect(coachUpdateText(resumed.coachUpdate)).toBe('Your coach updated this workout. We kept your sets for 1 exercise. 1 changed, so start that one again. 1 is new.')
  })
  it('keeps feedback and moves a timer with its row, or stops it', () => {
    const from = workout([row('a'), row('b')])
    const rest = { deadline: 9e12, total: 30, rowKey: from[1].key, set: 1 }
    const feedback = { feel: 'hard', rpe: 8, note: 'Sore' }
    const to = workout([row('b'), row('a')])
    const moved = change(from, [3, 1], to, { rest, feedback, startedAt: 7 })
    expect(moved.state).toMatchObject({ rest: { ...rest, rowKey: to[0].key }, feedback, startedAt: 7, prescriptionAt: 5 })
    expect(moved.keys[from[1].key]).toBe(to[0].key)
    expect(change(from, [3, 1], workout([row('a'), row('b', { sets: 2 })]), { rest, hold: rest }).state).toMatchObject({ rest: null, hold: null })
  })
  it('matches a draft from before versions were recorded by row id only', () => {
    const items = workout([row('a'), row('b')])
    const old = { ...draft(items, [2, 1]), prescriptionSignature: null }
    expect(carryOver(old, items).state).toMatchObject({ done: old.done, coachUpdate: null })
    const { state } = carryOver({ ...old, done: { ...old.done, eGone: 3 } }, items)
    expect(state.done).toEqual(old.done)
    expect(coachUpdateText(state.coachUpdate)).toContain('We couldn’t match the rest of your saved sets')
  })
  it.each(['nonsense', '{}', '[1]', '[["r","a","Other",3,10,null,30]]', '[["r","a","Main","3",10,null,30]]'])('starts clean when the saved version is %s', prescriptionSignature => {
    const items = workout([row('a')])
    const { state } = carryOver({ ...draft(items, [2]), prescriptionSignature }, items)
    expect(state.done).toEqual({})
    expect(state.coachUpdate.lost).toBe('all')
  })
  it('survives being stored, and drops only the message when that part is damaged', () => {
    const { state } = change(workout([row('a'), row('b')]), [2, 1], workout([row('a'), row('b', { sets: 5 })]))
    expect(writeRun('athlete', '2026-12-27', 'stored', state).state.coachUpdate).toEqual(state.coachUpdate)
    const damaged = writeRun('athlete', '2026-12-27', 'damaged', { ...state, coachUpdate: { marks: 4 }, prescriptionAt: 'x' }).state
    expect(damaged).toMatchObject({ done: state.done, coachUpdate: null, prescriptionAt: null })
    localStorage.setItem('chalkup:run:athlete:2026-12-27:torn', '{"version":2,"own')
    expect(getRunDraft('athlete', '2026-12-27', 'torn').storageError).toContain('this workout starts from the beginning')
  })
})

describe('what a save would cost', () => {
  const rows = (...list) => ({ main: list.map((r, position) => ({ ...r, position })), prehab: [] })
  it.each([
    ['nothing', [row('a'), row('a')], [row('a'), row('a')], { kept: 2, restart: 0, removed: 0 }],
    ['a move and an addition', [row('a'), row('b')], [row('c'), row('b'), row('a')], { kept: 2, restart: 0, removed: 0 }],
    ['a dose', [row('a'), row('b')], [row('a', { reps: 5 }), row('b')], { kept: 1, restart: 1, removed: 0 }],
    ['a swap', [row('a'), row('b')], [row('a'), row('c')], { kept: 1, restart: 0, removed: 1 }],
    ['identical rows moved past others', [row('a'), row('b'), row('a')], [row('a'), row('a'), row('b')], { kept: 1, restart: 2, removed: 0 }],
    ['a second identical row', [row('a')], [row('a'), row('a')], { kept: 0, restart: 1, removed: 0 }],
  ])('counts %s', (_, stored, next, cost) => expect(progressCost(rows(...stored), rows(...next))).toEqual(cost))
})
