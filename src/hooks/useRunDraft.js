import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { clearRun, getRunDraft, receiveRunStorage, refreshRunDraft, startRunOver, subscribeRun, writeRun } from '../lib/runState'

export function useRunDraft(athleteId, date, workoutId) {
  const subscribe = useCallback(listener => subscribeRun(athleteId, date, workoutId, listener), [athleteId, date, workoutId])
  const getSnapshot = useCallback(() => getRunDraft(athleteId, date, workoutId), [athleteId, date, workoutId])
  const record = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    const receive = event => receiveRunStorage(athleteId, date, workoutId, event)
    const refresh = () => refreshRunDraft(athleteId, date, workoutId)
    refresh()
    window.addEventListener('storage', receive)
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.removeEventListener('storage', receive)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [athleteId, date, workoutId])
  const setState = useCallback(next => writeRun(athleteId, date, workoutId, next), [athleteId, date, workoutId])
  const clear = useCallback(expectedSubmissionId => clearRun(athleteId, date, workoutId, expectedSubmissionId), [athleteId, date, workoutId])
  const startOver = useCallback(() => startRunOver(athleteId, date, workoutId), [athleteId, date, workoutId])
  return { ...record, setState, clear, startOver }
}
