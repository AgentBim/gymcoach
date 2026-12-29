import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, Link, Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { AuthShell, AuthField, AuthSubmit, AuthMessage, AuthLinkButton, AuthGoogleButton, AuthDivider } from '../components/AuthShell'
import { useAthleteAuth } from '../hooks/useAthleteAuth'
import { PENDING_INVITE_KEY, claimOutcome, isBadInviteToken } from '../lib/athleteInvite'
import { signInWithGoogle, googleErrorMessage } from '../lib/oauth'

// Gym signal can leave a request hanging forever; give up and offer Retry.
const REQUEST_LIMIT = 12000
async function withLimit(run) {
  const controller = new AbortController()
  let timer
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('Timed out')) }, REQUEST_LIMIT)
  })
  try { return await Promise.race([run(controller.signal), expired]) }
  catch (error) { return { data: null, athlete: null, error } }
  finally { clearTimeout(timer) }
}

function forgetPendingInvite(token) {
  try { if (localStorage.getItem(PENDING_INVITE_KEY) === token) localStorage.removeItem(PENDING_INVITE_KEY) } catch { /* Storage may be unavailable. */ }
}

export default function AthleteInviteAccept() {
  const { token } = useParams()
  const navigate = useNavigate()
  const { athlete: portalAthlete, refreshAthlete } = useAthleteAuth()
  const [invite, setInvite] = useState(null)
  // loading | form | confirm | linked (claimed, opening the portal) |
  // linkedRetry (claimed, portal not reachable) | retry (outcome unknown) |
  // coach | notFound
  const [phase, setPhase] = useState('loading')

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [googling, setGoogling] = useState(false)

  // Only the newest run may change the screen, and a press while one is
  // already running does nothing.
  const run = useRef(0)
  const busy = useRef(false)

  useEffect(() => {
    init()
    // Back from Google's page can restore this one exactly as it was left,
    // mid-press. Start over, which also picks up a session made meanwhile.
    const restored = event => {
      if (!event.persisted) return
      busy.current = false
      setGoogling(false)
      init()
    }
    window.addEventListener('pageshow', restored)
    return () => { run.current++; window.removeEventListener('pageshow', restored) }
  }, [token])

  async function init() {
    const id = ++run.current
    setPhase('loading')
    // If this load already has a live session, we most likely arrived via
    // the signUp() email-confirmation redirect (set to land back on this
    // same URL) or back from Google, rather than a cold anonymous visit.
    // Finish the claim right here instead of showing the form again — this
    // doesn't depend on localStorage surviving the redirect, which breaks
    // whenever the confirmation link opens in a different browser/app than
    // where signup started (very common with mobile mail clients), the actual
    // cause of a real athlete ending up with a working login but no link
    // to their roster row.
    const { data: { session } } = await supabase.auth.getSession()
    if (id !== run.current) return
    if (session) await link(session.user.email, id)
    else await fetchInvite(id)
  }

  async function link(accountEmail, id) {
    const { error: claimError } = await withLimit(signal => supabase.rpc('claim_athlete_invite', { p_invite_token: token, p_email: accountEmail }).abortSignal(signal))
    const outcome = claimOutcome(claimError)
    if (outcome === 'linked') forgetPendingInvite(token)
    if (id !== run.current) return
    if (outcome === 'coach') { setPhase('coach'); return }
    if (outcome === 'linked') { await openPortal(id); return }
    // Rejected, or no answer came back. Either way this person may already be
    // linked (their own used invite, or a claim whose reply was lost), and
    // only their profile can tell.
    const { athlete, error } = await withLimit(refreshAthlete)
    if (id !== run.current || athlete) return
    setPhase(outcome === 'rejected' && !error ? 'notFound' : 'retry')
  }

  // The account is linked. The portal guard still holds the "no athlete"
  // answer from before the claim, so replace it before going there; the
  // redirect below happens once the provider has the profile.
  async function openPortal(id = ++run.current) {
    setPhase('linked')
    const { athlete } = await withLimit(refreshAthlete)
    if (id === run.current && !athlete) setPhase('linkedRetry')
  }

  async function fetchInvite(id) {
    // A raw table select here would silently return nothing: RLS on
    // `athletes` only allows authenticated reads, and this page is
    // necessarily hit by an anonymous, not-yet-signed-up visitor. Route
    // through the same anon-safe RPC pattern as the rest of the app's
    // pre-signup flows instead.
    const { data, error: lookupError } = await withLimit(signal => supabase.rpc('get_athlete_invite', { p_invite_token: token }).abortSignal(signal))
    if (id !== run.current) return
    if (lookupError && !isBadInviteToken(lookupError)) { setPhase('retry'); return }
    if (!data?.[0]) { setPhase('notFound'); return }
    setInvite(data[0])
    setPhase('form')
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (busy.current) return
    busy.current = true
    setError('')
    setSubmitting(true)
    try { await createLogin() }
    finally { busy.current = false; setSubmitting(false) }
  }

  async function createLogin() {
    const { data, error: signUpError } = await supabase.auth.signUp({
      email, password,
      options: {
        data: { role: 'athlete' },
        // Land back on this same invite URL after confirming — the `init`
        // effect above finishes the claim from there. Without this, the
        // confirmation link falls back to Supabase's default Site URL,
        // which may not even be this app's domain.
        emailRedirectTo: `${window.location.origin}/athlete/invite/${token}`,
      },
    })

    // If a previous attempt got as far as creating the auth user but failed
    // before claim_athlete_invite ran (dropped connection, closed tab), this
    // email is now "already registered" and a plain signUp can't get them
    // back in — without this fallback they'd be stuck unable to re-run the
    // invite at all. Supabase signals this either as an explicit error, or
    // (with email-confirmation anti-enumeration behavior) as a successful-
    // looking response whose user has no identities attached. Either way,
    // retry as a sign-in with the password they just entered: if that's the
    // same password they picked the first time, it recovers cleanly.
    const alreadyRegistered = /already registered/i.test(signUpError?.message || '')
      || (data?.user && data.user.identities?.length === 0)

    if (signUpError && !alreadyRegistered) {
      setError(signUpError.message)
      return
    }

    let session = data?.session

    if (alreadyRegistered) {
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({ email, password })
      if (signInError) {
        setError('An account already exists for this email — likely from an earlier attempt. If this is yours, double-check the password, or ask your coach for a new invite link.')
        return
      }
      session = signInData.session
    }

    if (session) {
      await link(session.user.email, ++run.current)
    } else {
      // Email confirmation required before a session exists — finish the
      // claim once they come back and log in.
      try { localStorage.setItem(PENDING_INVITE_KEY, token) } catch { /* The emailed link finishes the claim too. */ }
      setPhase('confirm')
    }
  }

  // Back from Google, init() sees the session and claims the invite itself.
  async function handleGoogle() {
    if (busy.current) return
    busy.current = true
    setError(''); setGoogling(true)
    const { error } = await signInWithGoogle(`/athlete/invite/${token}`)
    if (error) { setError(googleErrorMessage(error)); setGoogling(false); busy.current = false }
  }

  async function signOutAndReopen() {
    if (busy.current) return
    busy.current = true
    await supabase.auth.signOut()
    busy.current = false
    init()
  }

  // Signed in with a linked profile: the invite has done its job. Replace it
  // in the history so Back never returns to a used invite. The screen stays up
  // until the portal takes over, so there is no blank moment.
  if (portalAthlete || phase === 'linked') return (
    <AuthShell side="athlete" eyebrow="Invite" title="You’re in" subtitle="Your account is linked to your coach.">
      <AuthMessage tone="info">Opening your training…</AuthMessage>
      {portalAthlete && <Navigate to="/athlete" replace />}
    </AuthShell>
  )

  if (phase === 'loading') return (
    <AuthShell side="athlete" eyebrow="Invite" title="One moment">
      <AuthMessage tone="info">Loading your invite…</AuthMessage>
    </AuthShell>
  )

  if (phase === 'linkedRetry') return (
    <AuthShell side="athlete" eyebrow="Invite" title="You’re in" subtitle="Your account is linked to your coach."
      footer={<>Still not loading? <Link to="/athlete/login" style={{ color: 'var(--ac)', fontWeight: 600 }}>Log in →</Link></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <AuthMessage tone="info">Your training hasn’t loaded yet. Check your signal, then retry. You don’t need to sign up again.</AuthMessage>
        <AuthLinkButton onClick={() => openPortal()}>Retry</AuthLinkButton>
      </div>
    </AuthShell>
  )

  if (phase === 'retry') return (
    <AuthShell side="athlete" eyebrow="Invite" title="Couldn’t check your invite">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <AuthMessage tone="info">This is usually a weak signal. Retry to pick up where you left off.</AuthMessage>
        <AuthLinkButton onClick={init}>Retry</AuthLinkButton>
      </div>
    </AuthShell>
  )

  if (phase === 'coach') return (
    <AuthShell side="athlete" eyebrow="Invite" title="You’re signed in as a coach">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <AuthMessage>Your coach profile hasn’t changed. Sign out and reopen this invite using your athlete account.</AuthMessage>
        <AuthLinkButton onClick={signOutAndReopen}>Sign out and reopen invite</AuthLinkButton>
      </div>
    </AuthShell>
  )

  if (phase === 'notFound') return (
    <AuthShell side="athlete" eyebrow="Invite" title="Invite not found" subtitle="This link is invalid or has already been used. Ask your coach for a new one."
      footer={<Link to="/athlete/login" style={{ color: 'var(--ac)', fontWeight: 600 }}>Already have a login? Log in →</Link>}>
      <span />
    </AuthShell>
  )

  return (
    <AuthShell side="athlete" eyebrow="Invite" title={`Welcome, ${invite.full_name.split(' ')[0]}`} subtitle="Set up your portal login to see your workouts and keep your streak."
      footer={phase !== 'confirm' && <>Already set up? <Link to="/athlete/login" style={{ color: 'var(--ac)', fontWeight: 600 }}>Log in →</Link></>}>
      {phase === 'confirm' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <AuthMessage tone="ok">Check your email to confirm your account, then come back and log in to finish setup.</AuthMessage>
          <AuthLinkButton onClick={() => navigate('/athlete/login')}>Go to log in</AuthLinkButton>
        </div>
      ) : (
        <>
        <AuthGoogleButton onClick={handleGoogle} busy={googling}>Continue with Google</AuthGoogleButton>
        <AuthDivider>or create a password</AuthDivider>
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <AuthField label="Email" type="email" value={email} onChange={setEmail} placeholder="you@example.com" autoComplete="email" inputMode="email" required />
          <AuthField label="Choose a password" type="password" value={password} onChange={setPassword} placeholder="At least 6 characters" autoComplete="new-password" required minLength={6} />
          {error && <AuthMessage>{error}</AuthMessage>}
          <AuthSubmit loading={submitting}>{submitting ? 'Setting up…' : 'Create my login'}</AuthSubmit>
        </form>
        </>
      )}
    </AuthShell>
  )
}

