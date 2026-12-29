import { useEffect } from 'react'
import { useWorkoutPreview } from '../lib/useWorkoutPreview'
import { loadProblem, RETRY_MS } from '../lib/athleteDataLoad'

// Worst first.
const ORDER = ['denied', 'offline', 'other']

// The workout an athlete is doing. Losing signal must not take it away, so the
// last full copy stays usable, also when moving between the runner and the
// review. It is kept in memory only: a reload needs signal.
//
// problem   why the latest version can't be confirmed, or null
// ready     the latest version is confirmed, which sending needs
export function useOpenWorkout(workoutId, p) {
  const preview = useWorkoutPreview(workoutId)
  const { hasData, workout, exercises, prehabExercises, loadedAt, failed, loading, refreshing, reload } = preview
  const key = `${p.athlete.id}:${workoutId}`

  useEffect(() => {
    if (!hasData) return
    if (workout) p.openWorkouts.set(key, { workout, exercises, prehabExercises, loadedAt })
    else p.openWorkouts.delete(key)
  }, [hasData, workout, exercises, prehabExercises, loadedAt, key, p.openWorkouts])

  // Catch up as soon as the portal gets through, or by itself if only this failed.
  const waiting = !!failed && !loading && !refreshing
  useEffect(() => { if (p.ready && waiting) reload() }, [p.ready]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => { if (!document.hidden) reload() }, RETRY_MS)
    return () => clearInterval(timer)
  }, [waiting, reload])

  const kept = !hasData && !failed?.denied && p.openWorkouts.get(key)
  const problems = [p.problem, loadProblem(failed)]
  const problem = ORDER.find(x => problems.includes(x)) || null
  // Never loaded: keep saying so while it tries again.
  if (!kept) return { ...preview, problem, loading: loading && !failed, error: hasData ? preview.error : failed }
  return { ...preview, ...kept, problem, hasData: true, loading: false, refreshing: loading, unavailable: false, ready: false }
}
