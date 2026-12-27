import { useRef, useState } from 'react'
import { useAuth } from './useAuth'
import { confirmSignOut } from '../lib/signOutGuard'

// Coach sign-out with the unsaved-edits warning, a pending state and an error
// to retry from. Once signed out, ProtectedRoute replaces the page with /login.
export function useSignOut() {
  const { signOut } = useAuth()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)

  async function run() {
    if (busy.current) return
    busy.current = true
    try {
      if (!(await confirmSignOut())) return
      setError('')
      setPending(true)
      const { error: failure } = await signOut()
      if (failure) throw failure
    } catch {
      setError('Couldn’t sign out, so you are still signed in. Check your connection and try again.')
    } finally {
      busy.current = false
      setPending(false)
    }
  }
  return { run, pending, error }
}
