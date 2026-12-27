import { describe, expect, it } from 'vitest'
import { fillPreview, pickPrehab, prehabShortfall, previewWorkoutExercises, randomPick, removeRows, rerollRows,
 toPreviewRow } from '../workoutGenerator'

const row = (id, muscle_group, category = 'strength') => ({ id, muscle_group, category })
const pool = [
  row('bridge', 'Legs'), row('step', 'Legs'), row('bridge', 'Legs'),
  row('warm-up', 'Legs', 'prehab'), row('row', 'Back'), row('plank', 'Core'),
  { id: 'squat', muscle_group: 'Legs' },
]

describe('standalone workout generator', () => {
  it('picks exactly the requested number of unique strength exercises strictly from selected parts', () => {
    const result = previewWorkoutExercises({ pool, bodyParts: ['Legs'], count: 3 })
    expect(result).toMatchObject({ available: 3, missing: 0 })
    expect(result.picks.map(x => x.id).sort()).toEqual(['bridge', 'squat', 'step'])
  })

  it('never fills a shortfall with other body parts, prehab, duplicate rows or an existing exercise', () => {
    const result = previewWorkoutExercises({ pool, bodyParts: ['Legs', 'Core'], count: 6, existingIds: new Set(['bridge', 'squat']) })
    expect(result).toMatchObject({ available: 2, missing: 4 })
    expect(result.picks.map(x => x.id).sort()).toEqual(['plank', 'step'])
  })

  it('distinguishes a valid selection with no matches from an invalid configuration', () => {
    expect(previewWorkoutExercises({ pool, bodyParts: ['Shoulders'], count: 6 })).toEqual({ picks: [], available: 0, missing: 6 })
    expect(previewWorkoutExercises({ pool, bodyParts: [], count: 6 })).toEqual({ picks: [], available: 0, missing: 0 })
    expect(previewWorkoutExercises({ pool, bodyParts: ['Legs'], count: 11 }).picks).toEqual([])
  })
})

describe('re-rolling a preview', () => {
  const many = (group, n, category) => Array.from({ length: n }, (_, i) => row(group + (category || '') + i, group, category))
  const ids = rows => rows.map(r => r.ex.id)

  it('goes through every alternative before one comes back', () => {
    const legs = many('Legs', 5), dropped = new Map()
    let rows = [toPreviewRow(legs[0])]
    const seen = [legs[0].id]
    for (let i = 0; i < 9; i++) {
      rows = rerollRows({ rows, keys: new Set([rows[0].key]), pool: legs, bodyParts: ['Legs'], dropped }).rows
      seen.push(rows[0].ex.id)
    }
    expect(new Set(seen.slice(0, 5)).size).toBe(5)
    expect(seen.slice(5)).toEqual(seen.slice(0, 5))
  })
  it('never repeats a preview or workout exercise, leaves the body part, or changes the length', () => {
    const [legs, core, warm] = [many('Legs', 5), many('Core', 4), many('Legs', 4, 'prehab')]
    const pool = [...legs, legs[4], ...core, ...many('Back', 9), ...warm]
    const existingIds = new Set(['Legs0', 'Legs1', 'Core0'])
    for (let i = 0; i < 100; i++) {
      const rows = [legs[2], legs[3], core[1], warm[0]].map(ex => toPreviewRow(ex))
      const next = rerollRows({ rows, keys: new Set(rows.map(r => r.key)), pool, bodyParts: ['Legs', 'Core'], existingIds })
      expect(next.rows.map(r => r.key)).toEqual(rows.map(r => r.key))
      expect(next.rows.map(r => [r.kind, r.ex.muscle_group])).toEqual(rows.map(r => [r.kind, r.ex.muscle_group]))
      expect(new Set(ids(next.rows)).size).toBe(4)
      expect(ids(next.rows).some(id => existingIds.has(id))).toBe(false)
      // Only one spare Legs exercise for two rows.
      expect(next.swapped).toBe(3)
      expect(next.rows.filter(r => r.note)).toHaveLength(1)
    }
  })
  it('gives rows with one possible body part first choice', () => {
    const pool = [...many('Legs', 1), ...many('Core', 2), ...many('Back', 1)]
    for (let i = 0; i < 30; i++) {
      const rows = [pool[0], pool[1]].map(ex => toPreviewRow(ex))
      expect(ids(rerollRows({ rows, keys: new Set(rows.map(r => r.key)), pool, bodyParts: ['Core', 'Back'] }).rows)).toEqual(['Back0', 'Core1'])
    }
  })
  it('fills only the gap, and never takes a row out or changes the selection', () => {
    const legs = many('Legs', 8), rows = legs.slice(0, 5).map(ex => toPreviewRow(ex))
    rows[1].selected = true
    const base = { rows, pool: legs, bodyParts: ['Legs'], includePrehab: false }
    for (const count of [2, 5]) expect(fillPreview({ ...base, count }).rows).toEqual(rows)
    const more = fillPreview({ ...base, count: 10 })
    expect(more.rows.slice(0, 5)).toEqual(rows)
    expect(more.rows.map(r => r.fresh)).toEqual([false, false, false, false, false, true, true, true])
    expect(more).toMatchObject({ main: 3, prehab: 0 })
  })
  it('brings a removed exercise back only when nothing else is left', () => {
    const legs = many('Legs', 4), rows = legs.slice(0, 2).map(ex => toPreviewRow(ex)), dropped = new Map()
    const left = removeRows({ rows, keys: new Set([rows[0].key]), dropped })
    expect(ids(left)).toEqual(['Legs1'])
    const next = fillPreview({ rows: left, pool: legs, bodyParts: ['Legs'], count: 4, dropped })
    expect(ids(next.rows).slice(1, 3).sort()).toEqual(['Legs2', 'Legs3'])
    expect(ids(next.rows)[3]).toBe('Legs0')
  })
})

describe('randomPick', () => {

  it('covers every body part, and uses all of a small library without repeats', () => {
    const full = ['Arms', 'Back', 'Legs', 'Core', 'Shoulders'].flatMap(g => [1, 2, 3].map(n => row(g + n, g)))
    expect(new Set(randomPick(full).map(x => x.muscle_group)).size).toBe(5)
    expect(randomPick(full)).toHaveLength(6)
    expect(randomPick([1, 2, 3, 4, 5].map(n => row('a' + n, 'Arms')))).toHaveLength(5)
    expect(randomPick(pool).map(x => x.id).sort()).toEqual(['bridge', 'plank', 'row', 'squat', 'step'])
    expect(randomPick([row('warm-up', 'Legs', 'prehab')])).toEqual([])
  })
})

describe('pickPrehab', () => {
  const warm = [row('l1', 'Legs', 'prehab'), row('l1', 'Legs', 'prehab'), row('l2', 'Legs', 'prehab'), row('l3', 'Legs', 'prehab'), row('c1', 'Core', 'prehab'), row('m', 'Legs', 'mobility'), row('s', 'Legs')]
  const ids = options => pickPrehab({ pool: warm, ...options }).map(x => x.id).sort()
  it('takes two unique prehab exercises from the chosen parts, one from each before repeating', () => {
    for (let i = 0; i < 20; i++) expect(pickPrehab({ pool: warm, bodyParts: ['Legs', 'Core'] }).map(x => x.muscle_group).sort()).toEqual(['Core', 'Legs'])
    expect(ids({ bodyParts: ['Legs'], existingIds: new Set(['l1']) })).toEqual(['l2', 'l3'])
    expect(ids({ bodyParts: ['Core'] })).toEqual(['c1'])
    expect(ids({ bodyParts: ['Back'] })).toEqual([])
  })
  it('explains a shortfall', () => {
    expect(prehabShortfall(2, warm)).toBe('')
    expect(prehabShortfall(1, warm)).toContain('Only 1')
    expect(prehabShortfall(0, warm)).toContain('left to add')
    expect(prehabShortfall(0, [])).toContain('library has no prehab')
  })
})
