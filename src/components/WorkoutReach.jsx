import { useCallback, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { useCollectionLoad } from '../hooks/useCollectionLoad'
import { countAthletes, loadWorkoutReach, nameSome } from '../lib/workoutReach'
import { Button } from './ui'

// Who a saved workout reaches. Refreshes when the coach comes back to the page.
export function useWorkoutReach(workoutId, coachId) {
  const load = useCallback(signal => loadWorkoutReach(supabase, { workoutId, coachId }, signal), [workoutId, coachId])
  const reach = useCollectionLoad(workoutId ? `${coachId}:${workoutId}` : null, load, null)
  const { reload } = reach
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  return reach
}

export default function WorkoutReach({ reach }) {
  const people = reach.data?.reached
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13, lineHeight: 1.45, color: 'var(--mu2)', overflowWrap: 'anywhere' }}>
      {reach.error ? <>
        <span role="status">Couldn’t check who has this workout.</span>
        <Button size="sm" onClick={reach.reload}>Retry</Button>
      </> : !people ? <span>Checking who has this workout…</span>
        : people.length === 0 ? <span>Not assigned to any athletes</span>
          : <span><strong style={{ color: 'var(--tx)' }}>Assigned to {countAthletes(people.length)}</strong>: {nameSome(people)}</span>}
    </div>
  )
}
