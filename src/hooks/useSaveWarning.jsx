import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { createCollectionLoad } from '../lib/collectionLoad'
import { countAthletes, loadWorkoutReach, nameSome } from '../lib/workoutReach'
import { prescriptionWillChange } from '../lib/runState'
import { progressCost } from '../lib/coachUpdate'
import { Button, Dialog, Label } from '../components/ui'

const CHECK_MS = 8000

const exercises = n => `${n} exercise${n === 1 ? '' : 's'}`

function WhatHappens({ cost: { kept, restart, removed } }) {
  const lost = restart || removed
  return <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
    {!lost ? <li>Signed in: they keep every set they have ticked.</li>
      : !kept ? <li>Signed in: no exercise stays the same, so they start again from the first set.</li>
        : <li>Signed in: they keep their ticked sets for the {exercises(kept)} you left the same.{restart > 0 && ` They start ${exercises(restart)} again.`}{removed > 0 && ` Sets ticked for the ${exercises(removed)} you removed are dropped.`}</li>}
    <li>On a share link, or a page opened before ChalkUP’s latest update: they start the whole workout over.</li>
  </ul>
}

// Asks before a save that would cost an athlete sets they have ticked. Signed-in
// athletes keep them for every exercise the save leaves alone (coachUpdate.js),
// so moving or adding exercises costs them nothing. An athlete with no login
// can only be on a share link, which starts over after any change.
//
// draft()     the rows that would be saved, read when they are needed, because
//             the coach can go on editing during the check
// baseline()  the rows last known to be stored, for when the check fails
// onSave()    saves the current draft
// onKeep()    the coach went back to editing
// hold        another dialog is open; the question waits for it to close
export function useSaveWarning({ workoutId, coachId, draft, baseline, onSave, onKeep, hold }) {
  const [checking, setChecking] = useState(false)
  const [question, setQuestion] = useState(null) // { cost } plus { athletes } or { unknown: true }, plus saving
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
    const stored = reach ? reach.rows : now.baseline()
    const cost = progressCost(stored, now.draft())
    const athletes = reach?.openNow.filter(a => cost.restart || cost.removed || !a.user_id)
    if (!prescriptionWillChange(stored, now.draft()) || athletes?.length === 0) {
      setQuestion(null)
      now.onSave()
    } else setQuestion(athletes ? { athletes, cost } : { unknown: true, cost })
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
          ? <><p>If an athlete is partway through this workout:</p><WhatHappens cost={question.cost} /></>
          : <>
            <div><Label style={{ marginBottom: 3 }}>Who could be doing it now</Label><p style={{ overflowWrap: 'anywhere' }}>{nameSome(question.athletes)}</p></div>
            <div><Label style={{ marginBottom: 3 }}>What happens if they are partway through</Label><WhatHappens cost={question.cost} /></div>
            <p style={{ color: 'var(--mu2)' }}>ChalkUP can’t see who has started until they send their workout.</p>
          </>}
      </div>
    </Dialog>
  )
  return { check, checking, asking: !!question, dialog }
}
