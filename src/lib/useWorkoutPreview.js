import { useCallback } from 'react'
import { supabase } from './supabase'
import { hydrateWorkoutMedia } from './exerciseMedia'
import { loadWorkoutPreview, requireSession } from './athleteDataLoad'
import { useCollectionLoad } from '../hooks/useCollectionLoad'
import { useAuth } from '../hooks/useAuth'

const EMPTY = { workout: null, exercises: [], prehabExercises: [], loadedAt: null }

// The prescription queries succeed together. Failed refreshes keep the last
// complete snapshot for reading, while ready prevents completion on error.
export function useWorkoutPreview(workoutId, draftWorkout = null) {
  const ownerId = useAuth()?.user?.id || 'anonymous'
  const fetchId = draftWorkout ? null : workoutId
  // The time before reading, so the workout is at least this recent.
  const load = useCallback(async signal => {
    await requireSession(supabase)
    const loadedAt = Date.now()
    return { ...await loadWorkoutPreview(supabase, fetchId, hydrateWorkoutMedia, signal), loadedAt }
  }, [fetchId])
  const result = useCollectionLoad(fetchId ? `workout:${ownerId}:${fetchId}` : null, load, EMPTY)
  if (draftWorkout) return {
    workout: draftWorkout, exercises: draftWorkout.exercises || [], prehabExercises: draftWorkout.prehab || [],
    loading: false, refreshing: false, error: null, failed: null, hasData: true, unavailable: false, ready: true, reload: result.reload,
  }
  return {
    ...result.data,
    loading: !!fetchId && result.loading,
    refreshing: result.refreshing, error: result.error, failed: result.failed, hasData: result.hasData,
    unavailable: !fetchId || (result.hasData && !result.data.workout),
    ready: result.hasData && !!result.data.workout && !result.error && !result.refreshing,
    reload: result.reload,
  }
}
