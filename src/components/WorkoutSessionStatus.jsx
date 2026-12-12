import { Link, useSearchParams } from 'react-router-dom'
import { useEffect } from 'react'
import { Button } from './ui'

export function useWorkoutDate(today) {
  const [params, setParams] = useSearchParams()
  const candidate = params.get('date')
  const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(candidate || '') ? Date.parse(`${candidate}T12:00:00Z`) : NaN
  const date = Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === candidate ? candidate : today
  useEffect(() => {
    if (candidate !== date) setParams(previous => { const next = new URLSearchParams(previous); next.set('date', date); return next }, { replace: true })
  }, [candidate, date, setParams])
  return date
}

export function WorkoutLoadState({ loading, error, unavailable, reload }) {
  return <div className="workout-load-state">
    <p role={error ? 'alert' : 'status'}>{loading ? 'Loading your full workout…' : error ? 'Your full workout could not be loaded. Your saved progress is safe. Try again before continuing.' : unavailable ? 'This workout is unavailable or you no longer have access to it.' : 'This workout has no exercises yet. Ask your coach to update it.'}</p>
    {error && <Button onClick={reload}>Retry workout</Button>}
    <Link to="/athlete">Back to Today</Link>
  </div>
}

export function DraftStatus({ draft }) {
  return <div className="workout-draft-status"><p role="status">
    {draft.storageStatus === 'device' ? 'Progress saved on this device. Sent to your coach when you finish.' : draft.storageStatus === 'session' ? 'Device storage is unavailable. Progress is saved for this tab only; keep it open until you send.' : 'Progress cannot be saved on this device. Keep this tab open until you send.'}
    {draft.externalUpdate && ' Progress was updated in another tab.'}
  </p>{draft.storageError && <p role="alert">{draft.storageError}</p>}</div>
}
