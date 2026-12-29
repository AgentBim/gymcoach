import { useEffect, useMemo, useRef } from 'react'
import { runPrescriptionSignature } from '../lib/runState'
import { carryOver } from '../lib/coachUpdate'

// Keeps a saved draft on the coach's current version of the workout, carrying
// over the sets that still count (coachUpdate.js).
//
// view      the draft as it fits the workout on screen; its sets are safe to
//           show even in the moment before the draft itself is moved over
// changed   the draft is not on this version yet, so nothing may be ticked or sent
// edit(fn)  setState for anything tied to a row. It does nothing if the draft
//           has moved to another version or is waiting to be confirmed
// start     put a draft that doesn't exist yet on this version
// onMoved   called with old row key -> new row key when sets were carried over
export function useCoachUpdate(preview, draft, items, { start = false, onMoved } = {}) {
  const { state, setState } = draft
  const { ready, loadedAt, reload } = preview
  const signature = useMemo(() => runPrescriptionSignature(items), [items])
  const version = state.prescriptionSignature
  const changed = version !== signature && (draft.exists || start)
  const pending = !!state.pendingSubmission
  // A workout not started yet, or started over, has nothing to lose by using a
  // copy that couldn't be refreshed. Sets already ticked wait for a good load.
  const fresh = version == null && !Object.values(state.done).some(Boolean)
  const moved = useRef(onMoved)
  moved.current = onMoved

  useEffect(() => {
    if ((!ready && !(fresh && loadedAt)) || !items.length || !changed || pending) return
    // Another tab has already moved the draft to a version read after this
    // one, so this tab is the one that is out of date.
    if (version && state.prescriptionAt >= loadedAt) { reload(); return }
    let keys = null
    setState(s => {
      // The draft may have changed since this tab last looked.
      if (s.pendingSubmission || s.prescriptionSignature !== version || s.prescriptionAt !== state.prescriptionAt) return s
      const next = carryOver(s, items, loadedAt)
      keys = next.keys
      return next.state
    })
    if (keys) moved.current?.(keys)
  }, [ready, fresh, items, changed, pending, version, state.prescriptionAt, loadedAt, reload, setState])

  const view = useMemo(() => changed && items.length ? carryOver(state, items).state : state, [changed, state, items])
  const edit = fn => setState(s => s.pendingSubmission || s.prescriptionSignature !== signature ? s : fn(s))
  return { view, changed, signature, edit }
}
