import { useRef, useState } from 'react'
import { UndoToast } from '../components/ui'

const UNDO_MS = 10000
const usingKeyboard = () => Boolean(document.activeElement?.matches(':focus-visible'))

/** Thrown by restore() when trying again can't help. */
export class CannotRestore extends Error {}

// The page's toast, plus Undo for a removal that has already happened.
// restore() puts it back and throws if it couldn't; the coach can then retry.
export function useUndoToast({ bottomOffset } = {}) {
  const [toast, setToast] = useState(null)
  const count = useRef(0)
  const show = next => setToast({ ...next, id: ++count.current })
  const say = message => (message ? show({ message }) : setToast(null))
  // For an undo that happens at once on this page, with nothing to wait for.
  const offer = ({ message, onUndo }) => show({ message, onUndo, ms: UNDO_MS, autoFocus: usingKeyboard() })

  function offerUndo({ message, restore, restored, failed }) {
    let running = false
    async function undo() {
      if (running) return
      running = true
      const autoFocus = usingKeyboard()
      show({ message: 'Undoing…' })
      try {
        await restore()
        say(restored)
      } catch (error) {
        show(error instanceof CannotRestore
          ? { message: error.message, error: true }
          : { message: failed, error: true, actionLabel: 'Try again', onUndo: undo, autoFocus })
      }
      running = false
    }
    offer({ message, onUndo: undo })
  }

  const { id, ...props } = toast || {}
  return { say, offer, offerUndo, toast: toast && <UndoToast key={id} bottomOffset={bottomOffset} {...props} onClose={() => setToast(null)} /> }
}
