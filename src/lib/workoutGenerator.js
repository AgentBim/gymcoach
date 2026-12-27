// Standalone generation deliberately excludes unselected groups. Program
// generation keeps its existing soft weights and cross-day repeat penalty.
import { MUSCLE_GROUPS, splitPool, weightedPick } from './programGenerator'

export const WORKOUT_GENERATOR_COUNTS = Array.from({ length: 9 }, (_, i) => i + 2)
export const RANDOM_COUNT = 6

// Balanced random pick: round-robin across muscle groups. It stops short only
// when the library itself has fewer strength exercises than asked for.
export function randomPick(pool, count = RANDOM_COUNT) {
  const strength = [...new Map(splitPool(pool).strength.map(e => [e.id, e])).values()]
  const byGroup = Object.fromEntries(MUSCLE_GROUPS.map(g => [g, strength.filter(e => e.muscle_group === g).sort(() => Math.random() - 0.5)]))
  const order = ['Legs', 'Back', 'Shoulders', 'Arms', 'Core']
  const picks = []
  for (let i = 0; picks.length < count && order.some(g => byGroup[g].length); i++) {
    const exercise = byGroup[order[i % order.length]].pop()
    if (exercise) picks.push(exercise)
  }
  return picks
}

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

// The same number of warm-ups the program tools add to a generated workout.
export const PREHAB_COUNT = 2

// Prehab exercises carry the same body parts as strength ones, so stay strictly
// within the chosen parts, and spread across them before repeating one.
export function pickPrehab({ pool, bodyParts, existingIds = new Set(), count = PREHAB_COUNT }) {
  const free = splitPool(pool).prehab.filter(e => e.id && !existingIds.has(e.id) && bodyParts.includes(e.muscle_group))
  const shuffled = weightedPick([...new Map(free.map(e => [e.id, e])).values()], () => 1, free.length, new Set())
  const seen = {}
  const turn = new Map(shuffled.map(e => [e.id, seen[e.muscle_group] = (seen[e.muscle_group] || 0) + 1]))
  return shuffled.sort((a, b) => turn.get(a.id) - turn.get(b.id)).slice(0, count)
}

// Says plainly why there are fewer prehab picks than usual; '' when there aren't.
export function prehabShortfall(found, pool) {
  if (found >= PREHAB_COUNT) return ''
  if (!splitPool(pool).prehab.length) return 'Your library has no prehab exercises, so none will be added.'
  return found
    ? 'Only ' + found + ' more prehab exercise matches these body parts, so just that one is added.'
    : 'No prehab exercises for these body parts are left to add.'
}
