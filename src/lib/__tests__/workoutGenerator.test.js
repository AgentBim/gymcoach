import { describe, expect, it } from 'vitest'
import { pickPrehab, prehabShortfall, previewWorkoutExercises, randomPick } from '../workoutGenerator'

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
