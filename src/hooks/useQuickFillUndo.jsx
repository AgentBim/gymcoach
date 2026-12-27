import { useRef, useState } from 'react'
import { Button, Dialog } from '../components/ui'

// Undo for Quick fill. A draft is { selected, prehab }.
//
// original  what Undo goes back to: the draft before the first Randomize, or,
//           until there has been one, before the latest Generate.
// edited    the newest draft holding the coach's own later changes, when a
//           further fill has since replaced it.
// touched   the coach has changed something since the latest fill.
export function useQuickFillUndo({ offer, say, apply }) {
  const state = useRef(null)
  const [asking, setAsking] = useState(false)

  function begin(draft, { random = false } = {}) {
    const s = state.current
    if (!s?.random) state.current = { original: draft, edited: null, touched: false, random }
    else state.current = { ...s, edited: s.touched ? draft : s.edited, touched: false }
  }
  const touch = () => { if (state.current) state.current.touched = true }
  const forget = () => { state.current = null; setAsking(false) }
  const offerUndo = message => offer({ message, onUndo: undo })

  function undo() {
    const s = state.current
    if (!s) return
    if (s.touched || s.edited) { say(null); setAsking(true) }
    else restoreOriginal()
  }
  function restoreOriginal() {
    apply(state.current.original)
    forget()
    say('Your original workout is back.')
  }
  function restoreEdited() {
    const s = state.current
    apply(s.edited)
    state.current = { ...s, edited: null, touched: true }
    setAsking(false)
    offerUndo('Your edited version is back.')
  }
  function keep() {
    setAsking(false)
    offerUndo('Nothing was changed.')
  }

  const wide = { width: '100%', minHeight: 44 }
  const dialog = asking && (
    <Dialog title="Go back to your original workout?" onClose={keep}
      footer={<>
        <Button variant="primary" onClick={keep} style={wide}>Keep current workout</Button>
        {state.current?.edited && <Button onClick={restoreEdited} style={wide}>Go back to my edited version</Button>}
        <Button variant="danger" onClick={restoreOriginal} style={wide}>Go back to original</Button>
      </>}>
      <p style={{ fontSize: 14, lineHeight: 1.45 }}>You made changes after using Quick fill. Going back to the original removes them.
        {state.current?.edited && ' Your edited version is how the workout was just before the last Quick fill that followed your changes.'}</p>
    </Dialog>
  )
  return { begin, touch, forget, offerUndo, dialog }
}
