import { useEffect, useCallback } from 'react'
import { computeSingleAthleteStreak } from '../lib/streakData'
import { useCollectionLoad } from './useCollectionLoad'

export function useAthleteStreak(athleteId) {
  const load = useCallback(async signal => {
    const result = await computeSingleAthleteStreak(athleteId, signal)
    if (!result) throw new Error('The athlete schedule is unavailable.')
    return result
  }, [athleteId])
  const result = useCollectionLoad(athleteId, load, null)
  const { reload } = result
  useEffect(() => {
    if (!athleteId) return
    window.addEventListener('focus', reload)
    window.addEventListener('online', reload)
    return () => {
      window.removeEventListener('focus', reload)
      window.removeEventListener('online', reload)
    }
  }, [athleteId, reload])
  return { ...result.data, hasData: result.hasData, error: result.error, refresh: reload }
}
