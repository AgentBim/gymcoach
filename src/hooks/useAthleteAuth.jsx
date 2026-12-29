import { useState, useEffect, createContext, useContext, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { ATHLETE_PORTAL_PROFILE } from '../lib/athleteProfile'
import { finishPendingAthleteInvite, PENDING_INVITE_KEY } from '../lib/athleteInvite'

const AthleteAuthContext = createContext(null)

// Parallel to useAuth (coaches), but resolves the session to an `athletes`
// row via user_id instead of a `coaches` row. Shares the same Supabase auth
// session as the coach app — a coach and an athlete can't be signed in at
// once in the same browser tab, which is fine since each normally uses
// their own device.
export function AthleteAuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [athlete, setAthlete] = useState(null)
  const [loading, setLoading] = useState(true)

  const activeUser = useRef(null)
  const requestVersion = useRef(0)
  const appliedVersion = useRef(0)

  // Answers are applied in the order they were asked, so a "no athlete" answer
  // from before an invite was claimed can never replace the linked profile.
  // A found profile counts even when a newer request is still running or fails.
  async function fetchAthlete(userId, signal) {
    const request = ++requestVersion.current
    let query = supabase.from('athletes').select(ATHLETE_PORTAL_PROFILE).eq('user_id', userId).maybeSingle()
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (activeUser.current === userId && request > appliedVersion.current) {
      const latest = request === requestVersion.current
      if (!error && (data || latest)) {
        appliedVersion.current = request
        setAthlete(data)
      }
      if (latest || data) setLoading(false)
    }
    return { athlete: activeUser.current === userId ? data ?? null : null, error }
  }

  function adoptUser(nextUser) {
    const nextId = nextUser?.id ?? null
    if (activeUser.current !== nextId) {
      activeUser.current = nextId
      appliedVersion.current = requestVersion.current
      setAthlete(null)
      setLoading(Boolean(nextId))
    }
    setUser(nextUser)
    return nextId
  }

  useEffect(() => {
    let disposed = false
    let sawAuthEvent = false
    function applySession(session) {
      if (disposed) return
      const nextId = adoptUser(session?.user ?? null)
      if (nextId) fetchAthlete(nextId)
      else { requestVersion.current++; setLoading(false) }
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      sawAuthEvent = true
      applySession(session)
    })
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!sawAuthEvent) applySession(session)
    })
    return () => { disposed = true; activeUser.current = null; requestVersion.current++; subscription.unsubscribe() }
  }, [])

  async function signIn(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) return { error }

    // Mirror useAuth's coach check: verify role at login itself, not just
    // via route guards, so a coach account's session never lingers here.
    const { data: athleteRow } = await supabase.from('athletes').select('id').eq('user_id', data.user.id).single()
    if (athleteRow) return { error: null }

    // No linked athletes row — figure out why before blaming it on being a
    // coach account. A signed-up-but-never-linked athlete (the
    // email-confirmation redirect never completing the claim) looks
    // identical from here unless we actually check, and wrongly telling
    // someone "you're a coach" sends them chasing the wrong problem.
    const { data: coachRow } = await supabase.from('coaches').select('id').eq('id', data.user.id).single()
    if (coachRow) {
      await supabase.auth.signOut()
      return { error: { message: 'This is a coach account. Log in at the coach dashboard instead.' } }
    }

    let token = null
    try { token = localStorage.getItem(PENDING_INVITE_KEY) } catch { /* Storage may be unavailable. */ }
    let claimed = false
    const linked = await finishPendingAthleteInvite({
      token,
      email: data.user.email,
      claim: async (inviteToken, accountEmail) => {
        const result = await supabase.rpc('claim_athlete_invite', { p_invite_token: inviteToken, p_email: accountEmail })
        claimed = !result.error
        return result
      },
      findAthlete: () => supabase.from('athletes').select(ATHLETE_PORTAL_PROFILE).eq('user_id', data.user.id).single(),
      clear: () => { try { localStorage.removeItem(PENDING_INVITE_KEY) } catch { /* Linking already succeeded. */ } },
    })
    if (linked.athlete) {
      if (activeUser.current === data.user.id) {
        appliedVersion.current = ++requestVersion.current
        setAthlete(linked.athlete)
        setLoading(false)
      }
      return { error: null }
    }
    await supabase.auth.signOut()
    if (claimed) return { error: { message: 'Your account is linked to your coach, but your training couldn’t load. Check your signal, then log in again.' } }
    if (linked.error) return { error: linked.error }
    return { error: { message: "Your invite hasn't finished linking to your coach's roster. Ask your coach to resend your invite link, or try the original invite link again." } }
  }

  async function signOut() {
    await supabase.auth.signOut()
  }

  // Ask again who the signed-in athlete is, e.g. right after claiming an
  // invite. Reads the session itself because the auth event for it may not
  // have reached this provider yet. Resolves to { athlete, error }.
  const refreshAthlete = useCallback(async signal => {
    const { data: { session }, error } = await supabase.auth.getSession()
    if (!session?.user) return { athlete: null, error: error || new Error('Signed out') }
    return fetchAthlete(adoptUser(session.user), signal)
  }, [])

  return (
    <AthleteAuthContext.Provider value={{ user, athlete, loading, signIn, signOut, refreshAthlete }}>
      {children}
    </AthleteAuthContext.Provider>
  )
}

export function useAthleteAuth() {
  return useContext(AthleteAuthContext)
}
