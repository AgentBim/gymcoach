// Standalone generation deliberately excludes unselected groups. Program
// generation keeps its existing soft weights and cross-day repeat penalty.
import { MUSCLE_GROUPS, splitPool, weightedPick } from './programGenerator'

export const WORKOUT_GENERATOR_COUNTS = Array.from({ length: 9 }, (_, i) => i + 2)

export function previewWorkoutExercises({ pool, bodyParts, count, existingIds = new Set() }) {
  const groups = new Set(bodyParts.filter(group => MUSCLE_GROUPS.includes(group)))
  if (!groups.size || !WORKOUT_GENERATOR_COUNTS.includes(count)) return { picks: [], available: 0, missing: 0 }

  const byId = new Map()
  for (const exercise of splitPool(pool).strength) {
    if (exercise.id && groups.has(exercise.muscle_group) && !existingIds.has(exercise.id) && !byId.has(exercise.id)) {
      byId.set(exercise.id, exercise)
    }
  }
  const picks = weightedPick([...byId.values()], () => 1, count, new Set())
  return { picks, available: byId.size, missing: count - picks.length }
}
