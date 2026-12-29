import { describe, expect, it } from 'vitest'
import { completionSnapshot, completionSummary, loggedWorkoutName } from '../workoutCompletion'
import { runItems } from '../runState'
import { buildThreads } from '../inbox'

describe('workout completion records', () => {
  it('retains partial main work and prehab without treating either as full exercises', () => {
    const row = (id, sets, exerciseId) => ({ id, sets, exercise_id: exerciseId, reps: 10, rest_seconds: 30, exercises: { id: exerciseId, name: 'Bridge' } })
    const items = runItems([row('main', 3, 'bridge'), { ...row('hold', 2, 'squat'), reps: null, duration_seconds: 20, rest_seconds: 0 }], [row('warmup', 1, 'cat')])
    const snapshot = completionSnapshot(items, { pwarmup: 1, emain: 2, ehold: 1 })
    expect(snapshot).toEqual({ version: 1, items: [
      { group: 'prehab', row_id: 'warmup', exercise_id: 'cat', prescribed_sets: 1, completed_sets: 1, reps: 10, duration_seconds: null, rest_seconds: 30 },
      { group: 'main', row_id: 'main', exercise_id: 'bridge', prescribed_sets: 3, completed_sets: 2, reps: 10, duration_seconds: null, rest_seconds: 30 },
      { group: 'main', row_id: 'hold', exercise_id: 'squat', prescribed_sets: 2, completed_sets: 1, reps: null, duration_seconds: 20, rest_seconds: 0 },
    ] })
    expect(completionSummary(snapshot)).toMatchObject({ total: 6, completed: 4, remaining: 2, prehabTotal: 1, prehabCompleted: 1 })
  })

  it('names a log by what was saved with it, then the current workout, then a plain label', () => {
    const workouts = { name: 'New name' }
    expect(loggedWorkoutName({ completion_snapshot: { workout_name: 'Old name' }, workouts })).toBe('Old name')
    expect(loggedWorkoutName({ completion_snapshot: { workout_name: 'Old name' }, workouts: null })).toBe('Old name')
    for (const completion_snapshot of [null, undefined, 'text', 7, [], {}, { workout_name: null }, { workout_name: '  ' }, { workout_name: {} }]) {
      expect(loggedWorkoutName({ completion_snapshot, workouts })).toBe('New name')
      expect(loggedWorkoutName({ completion_snapshot, workouts: null })).toBe('Workout')
    }
    expect(loggedWorkoutName(null, 'a workout')).toBe('a workout')
  })

  it('uses only valid v1 records for the detailed review, preserving legacy fallback', () => {
    expect(completionSummary(null)).toBeNull()
    expect(completionSummary({ version: 2, items: [] })).toBeNull()
    expect(completionSummary({ version: 1, items: [{ group: 'main', prescribed_sets: 3, completed_sets: 4 }] })).toBeNull()
    expect(completionSummary({ version: 1, items: [{ group: 'main', prescribed_sets: 3, completed_sets: -1 }] })).toBeNull()
    expect(completionSummary({ version: 1, items: [null] })).toBeNull()
  })

  it('carries the stored historical snapshot into coach inbox feedback', () => {
    const snapshot = { version: 1, items: [{ group: 'main', row_id: 'row', name: 'Original name', prescribed_sets: 3, completed_sets: 1 }] }
    const threads = buildThreads({ athletes: [{ id: 'athlete' }], messages: [], states: [], requests: [], now: Date.parse('2026-11-29T12:00:00Z'), feedback: [{ id: 'fb', athlete_id: 'athlete', submitted_at: '2026-11-29T10:00:00Z', completion_snapshot: snapshot }] })
    expect(threads[0].items[0].completionSnapshot).toBe(snapshot)
  })
})
