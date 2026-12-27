import { useSyncExternalStore } from 'react'
export const date = '2026-12-13'
const athlete = { id: 'floor-qa-athlete', full_name: 'Casey Demo', active_program_id: null }
const workout = { id: 'floor-qa-workout', name: 'Floor strength', exercises: 2, prehab: 0 }
const requests = []
const receipts = new Map()
let failAfterCommit = true
const row = (id, name, sets, cue, useMedia = false) => ({
  id, exercise_id: id, sets, reps: 8, rest_seconds: 30,
  exercises: { id, name, description: cue, category: 'strength', muscle_group: 'Legs',
    ...(useMedia ? { media: { video_path: 'library/animations/' + 'a'.repeat(64) + '.mp4',
      poster_path: 'library/posters/' + 'b'.repeat(64) + '.webp', storage_bucket: 'exercise-library',
      version_id: 'fixture-v1', media_asset_id: 'fixture-media', width: 576, height: 768, duration_ms: 2000 } } : {}) },
})
const listeners = new Set()
const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
const snapshot = () => failed
let failed = false
const publish = () => listeners.forEach(fn => fn())
window.floorQa = { requests, receipts, setPreviewFailure(value) { failed = value; publish() } }
export const useAthleteAuth = () => ({ athlete })
export function useAthletePortal() {
  return { athlete, today: date, program: null, coachName: 'Sam Coach', streak: 0,
    ready: true, error: null, loading: false, refreshing: false, hasData: true,
    feedbackByDate: new Map(), feedback: [], messages: [], requests: [], assigned: [workout], cells: new Map(), overrides: new Map(), meta: { [workout.id]: workout },
    planFor: day => day === date ? { kind: 'due', workout, workoutId: workout.id } : { kind: 'rest' },
    refresh: async () => true }
}
export const AthletePortalProvider = ({ children }) => children
const exercises = [
  row('bridge', 'Glute Bridge', 2, 'Keep your hips level. Press through your feet, pause briefly, then lower under control.', true),
  row('squat', 'Box Squat', 1, 'Sit back to the box, then stand tall.'),
]
export function useWorkoutPreview() {
  const error = useSyncExternalStore(subscribe, snapshot) ? new Error('Fixture network unavailable') : null
  return { workout, exercises, prehabExercises: [], loading: false, hasData: true, ready: !error, error, reload: () => window.floorQa.setPreviewFailure(false) }
}
export const supabase = {
  storage: { from: () => ({ getPublicUrl: path => ({ data: { publicUrl: path.endsWith('.mp4') ? '/scripts/floor-qa/demo.mp4' : '/scripts/floor-qa/poster.svg' } }) }) },
  rpc(name, value) {
    if (name !== 'submit_athlete_workout_feedback_v2') throw Error('Unexpected fixture RPC: ' + name)
    return { abortSignal: async () => {
      requests.push(value)
      const id = value.p_submission_id
      if (!receipts.has(id)) receipts.set(id, value)
      if (failAfterCommit) { failAfterCommit = false; return { error: { message: 'Failed to fetch' } } }
      return { data: 'fixture-receipt' }
    } }
  },
}
