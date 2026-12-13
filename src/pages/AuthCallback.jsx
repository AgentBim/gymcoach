import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { coachReturnTo } from '../lib/returnTo'
import { AuthShell, AuthMessage, AuthLinkButton } from '../components/AuthShell'

// Where Google sends people back to. The two portals share one auth pool, so
// signing in with Google can land an athlete on the coach login or the other
// way round. Check which kind of account this is and route (or bounce) it.
const COACH_ON_ATHLETE = 'This Google account isn’t linked to an athlete profile. Use the email your coach invited, or ask them for a new invite link.'
const ATHLETE_ON_COACH = 'This is an athlete account. Log in at the athlete portal instead.'
const GOOGLE_CANCELLED = 'Google sign-in was cancelled.'
const GOOGLE_FAILED = 'Google sign-in didn’t finish. Try again.'

export default function AuthCallback() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const role = params.get('role') === 'athlete' ? 'athlete' : 'coach'
  const [failed, setFailed] = useState('')
  const [canActivate, setCanActivate] = useState(false)
  const [activating, setActivating] = useState(false)
  const next = coachReturnTo(params.get('next'))

  async function activate() {
    if (activating) return
    setActivating(true)
    setFailed('')
    try {
      const { data, error } = await supabase.rpc('activate_google_coach')
      if (error || !data) throw new Error()
      // Restart the auth provider so the protected coach route sees the new profile.
      window.location.replace(next)
    } catch {
      setFailed('Couldn’t set up your coach profile. Try again.')
      setActivating(false)
    }
  }

  useEffect(() => {
    let done = false
    let routeTimer
    const home = role === 'athlete' ? '/athlete/login' : `/login?next=${encodeURIComponent(coachReturnTo(params.get('next')))}`
    const bounce = message => { done = true; navigate(home, { replace: true, state: { error: message } }) }

    // Google/Supabase report problems (access_denied, cancelled consent) in the
    // query string or the hash depending on the flow.
    const hash = new URLSearchParams(window.location.hash.slice(1))
    // Never show that text itself: anyone can craft a link to this page, so only fixed messages go on screen.
    const err = params.get('error_description') || params.get('error') || hash.get('error_description') || hash.get('error')
    if (err) { bounce(/access_denied/i.test(err) ? GOOGLE_CANCELLED : GOOGLE_FAILED); return }

    async function route(session) {
      if (done) return
      done = true
      const uid = session.user.id
      const { data: coachRow, error: coachError } = await supabase.from('coaches').select('id').eq('id', uid).maybeSingle()
      const { data: athleteRow, error: athleteError } = await supabase.from('athletes').select('id').eq('user_id', uid).maybeSingle()
      if (coachError || athleteError) { bounce(GOOGLE_FAILED); return }
      if (role === 'athlete') {
        if (athleteRow) { navigate('/athlete', { replace: true }); return }
        await supabase.auth.signOut()
        navigate(home, { replace: true, state: { error: COACH_ON_ATHLETE } })
      } else {
        // An account that is both (shouldn't happen) is treated as the coach it was asked to be.
        if (coachRow) { navigate(coachReturnTo(params.get('next')), { replace: true }); return }
        if (!athleteRow) { setCanActivate(true); return }
        await supabase.auth.signOut()
        navigate(home, { replace: true, state: { error: athleteRow ? ATHLETE_ON_COACH : 'We couldn’t find an account for that Google login. Try again.' } })
      }
    }

    supabase.auth.getSession().then(({ data: { session } }) => { if (session) route(session) })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, session) => { if (session) routeTimer = setTimeout(() => route(session), 0) })
    const timer = setTimeout(() => { if (!done) { done = true; setFailed('Google sign-in didn’t finish. Go back and try again.') } }, 10000)
    return () => { done = true; subscription.unsubscribe(); clearTimeout(timer); clearTimeout(routeTimer) }
  }, [])

  return (
    <AuthShell side={role} eyebrow="Google" title={canActivate ? 'Set up a coach profile' : failed ? 'Something went wrong' : 'Signing you in'}>
      {canActivate ? <>
        <AuthMessage tone="info">Create a profile only if you’re joining as a coach. Athletes should open their coach’s invite instead.</AuthMessage>
        {failed && <AuthMessage>{failed}</AuthMessage>}
        <AuthLinkButton disabled={activating} onClick={activate}>{activating ? 'Setting up…' : 'Create coach profile'}</AuthLinkButton>
        <AuthLinkButton onClick={async () => { await supabase.auth.signOut(); navigate('/login', { replace: true }) }}>Back to login</AuthLinkButton>
      </> : failed ? <AuthMessage>{failed}</AuthMessage> : <AuthMessage tone="info">Finishing up with Google…</AuthMessage>}
    </AuthShell>
  )
}

