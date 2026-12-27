import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { createCollectionLoad } from '../lib/collectionLoad'
import { countAthletes, loadWorkoutReach, nameSome } from '../lib/workoutReach'
import { prescriptionWillChange } from '../lib/runState'
import { Button, Dialog, Label } from '../components/ui'

const CHECK_MS = 8000

// Asks before a save that would make an athlete start the workout over.
//
// draft()     the rows that would be saved, read when they are needed, because
//             the coach can go on editing during the check
// baseline()  the rows last known to be stored, for when the check fails
// onSave()    saves the current draft
// onKeep()    the coach went back to editing
// hold        another dialog is open; the question waits for it to close
export function useSaveWarning({ workoutId, coachId, draft, baseline, onSave, onKeep, hold }) {
  const [checking, setChecking] = useState(false)
  const [question, setQuestion] = useState(null) // { athletes } or { unknown: true }, plus saving
  const latest = useRef()
  latest.current = { draft, baseline, onSave }
  const run = useRef(0)
  const pending = useRef(false)
  const agreed = useRef(false)
  const result = useRef(null)
  const [runner] = useState(() => createCollectionLoad(state => { result.current = state }, CHECK_MS))
  const stop = () => { run.current++; pending.current = false; runner.cancel() }
  useEffect(() => stop, [])

  async function check() {
    if (pending.current) return
    pending.current = true
    const mine = ++run.current
    setChecking(true)
    // Read again on every save: assignments, and the workout itself, may have
    // changed since the builder opened.
    const ok = await runner.run(workoutId, signal => loadWorkoutReach(supabase, { workoutId, coachId }, signal))
    if (mine !== run.current) return
    pending.current = false
    setChecking(false)
    const reach = ok ? result.current.data : null
    const now = latest.current
    if (!prescriptionWillChange(reach ? reach.rows : now.baseline(), now.draft()) || reach?.openNow.length === 0) {
      setQuestion(null)
      now.onSave()
    } else setQuestion(reach ? { athletes: reach.openNow } : { unknown: true })
  }
  function keep() {
    if (agreed.current) return
    stop()
    setChecking(false); setQuestion(null)
    onKeep()
  }
  // Stays open until the save ends, so on phones the second tap of a double tap
  // doesn't land on the navigation bar underneath.
  async function saveAnyway() {
    if (agreed.current) return
    agreed.current = true
    stop()
    setChecking(false); setQuestion({ ...question, saving: true })
    await onSave()
    agreed.current = false
    setQuestion(null)
  }

  const wide = { flex: '1 0 120px', minHeight: 44 }
  const unknown = question?.unknown
  const waiting = question?.saving
  const one = question?.athletes?.length === 1
  const dialog = question && !hold && (
    <Dialog key={unknown ? 'unknown' : 'known'} onClose={keep} busy={waiting}
      title={unknown ? 'Couldn’t check who has this workout' : `Save changes for ${countAthletes(question.athletes.length)}?`}
      footer={<>
        <Button aria-disabled={waiting} onClick={keep} style={wide}>Keep editing</Button>
        {unknown && !waiting && <Button aria-disabled={checking} onClick={check} style={wide}>{checking ? 'Checking…' : 'Check again'}</Button>}
        <Button variant="primary" aria-disabled={waiting} onClick={saveAnyway} style={wide}>{waiting ? 'Saving…' : 'Save anyway'}</Button>
      </>}>
      <div style={{ display: 'grid', gap: 12, fontSize: 14, lineHeight: 1.45 }}>
        {unknown
          ? <p>You changed the exercises. If an athlete is partway through this workout, saving means they will have to start over.</p>
          : <>
            <div><Label style={{ marginBottom: 3 }}>Who could be doing it now</Label><p style={{ overflowWrap: 'anywhere' }}>{nameSome(question.athletes)}</p></div>
            <div><Label style={{ marginBottom: 3 }}>What happens</Label>
              <p>{one ? 'If they are' : 'Anyone'} partway through{one ? ', they' : ''} will have to start over, and the sets they have ticked off will be cleared.</p></div>
            <p style={{ color: 'var(--mu2)' }}>ChalkUP can’t see who has started until they send their workout.</p>
          </>}
      </div>
    </Dialog>
  )
  return { check, checking, asking: !!question, dialog }
}
