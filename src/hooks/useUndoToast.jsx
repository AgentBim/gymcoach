import { useRef, useState } from 'react'
import { UndoToast } from '../components/ui'

const UNDO_MS = 10000
const usingKeyboard = () => Boolean(document.activeElement?.matches(':focus-visible'))

/** Thrown by restore() when trying again can't help. */
export class CannotRestore extends Error {}

// The page's toast, plus Undo for a removal that has already happened.
// restore() puts it back and throws if it couldn't; the coach can then retry.
export function useUndoToast() {
  const [toast, setToast] = useState(null)
  const count = useRef(0)
  const show = next => setToast({ ...next, id: ++count.current })
  const say = message => show({ message })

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
    show({ message, onUndo: undo, ms: UNDO_MS, autoFocus: usingKeyboard() })
  }

  const { id, ...props } = toast || {}
  return { say, offerUndo, toast: toast && <UndoToast key={id} {...props} onClose={() => setToast(null)} /> }
}
