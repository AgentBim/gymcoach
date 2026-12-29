/** The v1 wire record deliberately omits labels; the server supplies them. */
export function completionSnapshot(items, done) {
  return { version: 1, items: items.map(item => ({
    group: item.group === 'Prehab' ? 'prehab' : 'main',
    row_id: item.rowId,
    exercise_id: item.exerciseId,
    prescribed_sets: item.sets,
    completed_sets: Math.min(item.sets, Math.max(0, Math.floor(Number(done[item.key]) || 0))),
    reps: item.reps ?? null,
    duration_seconds: item.duration ?? null,
    rest_seconds: item.rest,
  })) }
}

/**
 * What a logged workout was called when it was logged. A log outlives its
 * workout: the coach may rename or remove it, and `workouts` is then null.
 * Older logs saved no name, so they use the current one while it's readable.
 */
export function loggedWorkoutName(log, fallback = 'Workout') {
  const names = [log?.completion_snapshot?.workout_name, log?.workouts?.name]
  return names.find(name => typeof name === 'string' && name.trim()) || fallback
}

export function completionSummary(snapshot) {
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.items) || !snapshot.items.length) return null
  if (!snapshot.items.every(item => ['main', 'prehab'].includes(item?.group)
    && Number.isInteger(item.prescribed_sets) && item.prescribed_sets > 0
    && Number.isInteger(item.completed_sets) && item.completed_sets >= 0
    && item.completed_sets <= item.prescribed_sets)) return null
  const sum = (items, field) => items.reduce((total, item) => total + item[field], 0)
  const prehab = snapshot.items.filter(item => item.group === 'prehab')
  const total = sum(snapshot.items, 'prescribed_sets')
  const completed = sum(snapshot.items, 'completed_sets')
  return { items: snapshot.items, total, completed, remaining: total - completed,
    prehabTotal: sum(prehab, 'prescribed_sets'), prehabCompleted: sum(prehab, 'completed_sets') }
}
