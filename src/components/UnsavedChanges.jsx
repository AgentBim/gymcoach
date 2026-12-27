import { useCallback, useEffect, useState } from 'react'
import { useBlocker } from 'react-router-dom'
import { addSignOutGuard } from '../lib/signOutGuard'
import { Button, Dialog } from './ui'

// Warns before unsaved edits are lost by moving to another page, reloading or
// signing out. signOutOnly keeps just the sign-out warning. suspended means the
// page is asking something else, so an attempt to leave is dropped: one dialog
// at a time.
export default function UnsavedChanges({ dirty, saving = false, noun = 'workout', allowNavigation, signOutOnly = false, suspended = false }) {
  const unsaved = Boolean(dirty || saving)
  const blocker = useBlocker(useCallback(transition => unsaved && !signOutOnly && !allowNavigation?.(transition), [unsaved, signOutOnly, allowNavigation]))
  const [signOut, setSignOut] = useState(null) // { answer } while sign-out waits for the coach
  useEffect(() => {
    if (!unsaved && blocker.state === 'blocked') blocker.proceed()
  }, [unsaved, blocker])
  useEffect(() => {
    if (!unsaved) return
    return addSignOutGuard(() => new Promise(answer => setSignOut({ answer })))
  }, [unsaved])
  useEffect(() => {
    if (!unsaved && signOut) { signOut.answer(true); setSignOut(null) }
  }, [unsaved, signOut])
  useEffect(() => {
    if (!suspended) return
    if (blocker.state === 'blocked') blocker.reset()
    if (signOut) { signOut.answer(false); setSignOut(null) }
  }, [suspended, blocker, signOut])
  useEffect(() => {
    if (!unsaved || signOutOnly) return
    const warn = e => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved, signOutOnly])

  if (suspended || (!signOut && blocker.state !== 'blocked')) return null
  const decide = leave => {
    if (signOut) { signOut.answer(leave); setSignOut(null) }
    else if (leave) blocker.proceed()
    else blocker.reset()
  }
  const leaving = signOut ? 'sign out' : 'leave'
  return <Dialog title={saving ? `Saving ${noun}` : signOut ? 'Sign out without saving?' : 'Leave without saving?'} onClose={() => decide(false)}
    footer={<><Button onClick={() => decide(false)}>Keep editing</Button>{!saving && <Button variant="danger" onClick={() => decide(true)}>{signOut ? 'Discard and sign out' : 'Discard changes'}</Button>}</>}>
    <p>{saving ? `Wait for saving to finish before ${signOut ? 'signing out' : 'leaving'}.` : `Your changes will be lost. Stay here to save your ${noun}, or discard them and ${leaving}.`}</p>
  </Dialog>
}
