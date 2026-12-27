import { useState, useEffect, useCallback, useRef } from 'react'
import { computeSingleAthleteStreak } from '../lib/streakData'

export function useAthleteStreak(athleteId) {
  const [state, setState] = useState({ loading: true, streak: 0, todayDue: true, todayWorkoutId: null, todayLogged: false })

  const version = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++version.current
    if (!athleteId) return
    setState(s => ({ ...s, loading: true, error: null }))
    try {
      const result = await computeSingleAthleteStreak(athleteId)
      if (!result) throw new Error('The athlete schedule is unavailable.')
      if (request === version.current) setState({ loading: false, error: null, ...result })
    } catch (error) {
      if (request === version.current) setState(s => ({ ...s, loading: false, error }))
    }
  }, [athleteId])

  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      version.current++
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [refresh])

  return { ...state, refresh }
}
