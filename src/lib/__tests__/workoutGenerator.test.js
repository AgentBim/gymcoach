import { describe, expect, it } from 'vitest'
import { previewWorkoutExercises } from '../workoutGenerator'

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
