import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { ChalkUpLogo } from '../components/ChalkUpLogo'
import { WorkoutRunner } from '../components/WorkoutRunner'
import { NO_ANSWERS, clearDraft, draftKey, hasAnswers, loadShared, readDraft, sendSharedFeedback, sharedSignature, writeDraft } from '../lib/sharedFeedback'

// ── Main page ────────────────────────────────────────────────────
// Anonymous, no-account flow: the URL token is a per-assignment
// workout_assignments.assignment_token, resolved through the
// get_shared_workout/submit_workout_feedback RPCs (RLS has no anon table
// access at all here — those RPCs are the only sanctioned way in). This
// path doesn't count toward streaks, which require an authenticated
// athlete account (see the /athlete portal).
export default function AthleteView() {
  const { token } = useParams()
  return <SharedWorkout key={token} token={token} />
}

// What to say when a send didn't work. unconfirmed: an earlier try from this
// tab never got an answer, so it may have been recorded.
function problemFor(status, unconfirmed) {
  const maybe = unconfirmed ? ' Your earlier send may have gone through.' : ''
  switch (status) {
    case 'unchecked': return { text: `We couldn’t check whether your coach changed this workout, so we didn’t send your feedback.${maybe} Your answers are still here. Check your connection and try again.` }
    case 'gone': return { text: `This link has expired or been turned off, so we didn’t send your feedback.${maybe} Your answers are still here. Ask your coach for a new link.` }
    case 'used': return { final: true, text: `Feedback for this workout has already been sent.${unconfirmed ? ' Your earlier send probably went through.' : ''} Your answers are still here if you want to copy them.` }
    case 'lost': return { text: 'We couldn’t confirm that your feedback was sent. It may have gone through. Your answers are still here. Check your connection and try again.' }
    default: return { text: 'Couldn’t send feedback. Your answers are still here, so please try again. If it keeps failing, ask your coach for a new link.' }
  }
}

function SharedWorkout({ token }) {
  const [shared, setShared] = useState(null) // get_shared_workout's { workout, exercises, prehab }
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const [version, setVersion] = useState(0)
  const [updated, setUpdated] = useState(false)
  const [answers, setAnswers] = useState(NO_ANSWERS)
  const [kept, setKept] = useState(true)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [problem, setProblem] = useState(null)
  const key = useRef(null)
  const unconfirmed = useRef(false)
  const inFlight = useRef(false)
  const notice = useRef(null)
  const signature = shared && sharedSignature(shared)

  const load = useCallback(async () => {
    setLoading(true); setLoadFailed(false)
    try {
      const [data, draftAt] = await Promise.all([loadShared(supabase, token), draftKey(token)])
      key.current = draftAt
      const draft = data && readDraft(draftAt)
      if (draft) {
        unconfirmed.current = draft.unconfirmed
        setAnswers(draft.answers)
        setUpdated(draft.signature !== sharedSignature(data))
      }
      setShared(data)
    } catch { setLoadFailed(true) }
    setLoading(false)
  }, [token])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (ready && updated) notice.current?.focus() }, [ready, updated, version])

  const keep = (next, at = signature) => setKept(writeDraft(key.current, { answers: next, signature: at, unconfirmed: unconfirmed.current }))
  function change(next) {
    setAnswers(next)
    keep(next)
  }

  async function send() {
    if (inFlight.current) return
    inFlight.current = true
    setSending(true); setProblem(null)
    const before = unconfirmed.current
    const { status, data } = await sendSharedFeedback(supabase, {
      token, signature, count: shared.exercises.length, answers,
      // Kept first, so a refresh halfway still knows this may have arrived.
      onSending: () => { unconfirmed.current = true; keep(answers) },
    })
    inFlight.current = false
    setSending(false)
    if (status === 'sent') { clearDraft(key.current); setSent(true); return }
    if (status !== 'lost') unconfirmed.current = before
    if (status === 'changed') {
      setShared(data); setUpdated(true); setVersion(n => n + 1)
      keep(answers, sharedSignature(data))
      return
    }
    keep(answers)
    setProblem(problemFor(status, before))
  }

  if (loading) return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', color: 'var(--mu)' }}>
      Loading workout...
    </div>
  )

  if (loadFailed) return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', color: 'var(--mu)', textAlign: 'center', padding: 20 }}>
      <p role="alert" style={{ fontSize: 16, fontWeight: 500, color: 'var(--tx)', marginBottom: 14 }}>Couldn’t load this workout. Check your connection and try again.</p>
      <button type="button" onClick={load} style={{ minHeight: 44, padding: '0 20px', background: 'var(--ac)', color: 'var(--ac-ink)', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>Try again</button>
    </div>
  )

  if (!shared) return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', color: 'var(--mu)', textAlign: 'center', padding: 20 }}>
      <div style={{ fontSize: 40, marginBottom: 12 }}>🔍</div>
      <p style={{ fontSize: 16, fontWeight: 500, color: 'var(--tx)', marginBottom: 6 }}>Workout not found</p>
      <p style={{ fontSize: 13 }}>This link may be invalid, expired, or revoked.</p>
    </div>
  )

  const { workout, exercises = [], prehab = [] } = shared
  const athleteName = workout.athlete_name || ''

  // Welcome screen — the assignment link already identifies the athlete,
  // no name prompt needed.
  if (!ready) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div style={{ width: '100%', maxWidth: 360 }}>
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <div style={{ width: 52, height: 52, background: 'var(--ac)', borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, margin: '0 auto 12px' }}>🏆</div>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--ac)', letterSpacing: '.07em', textTransform: 'uppercase', marginBottom: 8 }}>chalkup</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--tx)', marginBottom: 6 }}>{workout?.name}</div>
            <div style={{ fontSize: 13, color: 'var(--mu)' }}>
              {workout?.coaches?.full_name ? `From Coach ${workout.coaches.full_name.split(' ')[0]}` : 'Shared workout'}
            </div>
          </div>
          <div style={{ background: 'var(--s2)', border: '1px solid var(--br)', borderRadius: 14, padding: 20, textAlign: 'center' }}>
            {athleteName && (
              <div style={{ fontSize: 13, color: 'var(--tx)', marginBottom: 14 }}>Hey {athleteName.split(' ')[0]}, ready to go?</div>
            )}
            {hasAnswers(answers) && (
              <p style={{ fontSize: 13, color: 'var(--mu2)', lineHeight: 1.5, marginBottom: 14 }}>Your rating and note are saved, but not confirmed as sent. Finish the workout to send them.</p>
            )}
            <button onClick={() => setReady(true)}
              style={{ width: '100%', padding: 13, background: 'var(--ac)', color: 'var(--ac-ink)', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
              Start workout →
            </button>
          </div>
        </div>
      </div>
    )
  }

  const totalCount = exercises.length

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', paddingBottom: 'calc(env(safe-area-inset-bottom) + 40px)' }}>
      {/* Header */}
      <div style={{ background: 'var(--s1)', borderBottom: '1px solid var(--br)', padding: '13px 20px', paddingTop: 'max(13px, calc(var(--sat) + 6px))', display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'sticky', top: 0, zIndex: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ChalkUpLogo size={24} />
          <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--ac)', fontFamily: 'var(--font-head)' }}>chalkup</span>
        </div>
        {sent
          ? <span style={{ fontSize: 11, color: 'var(--ac)', background: 'rgba(199,228,92,.12)', padding: '3px 10px', borderRadius: 20, fontWeight: 600 }}>✓ Complete</span>
          : <span style={{ fontSize: 11, color: 'var(--mu)' }}>{totalCount} exercises</span>
        }
      </div>

      <div style={{ maxWidth: 600, margin: '0 auto', padding: '20px 16px' }}>
        <div style={{ marginBottom: 0 }}>
          <p style={{ fontSize: 13, color: 'var(--mu)', marginBottom: 12 }}>
            {workout.coaches?.full_name ? `Coach ${workout.coaches.full_name.split(' ')[0]}` : 'Your coach'}
          </p>
        </div>

        {updated && !sent && (
          <div ref={notice} role="alert" tabIndex={-1} style={{ scrollMarginTop: 80, marginBottom: 16, padding: '12px 14px', borderRadius: 12, border: '1px solid rgba(231,162,62,.4)', background: 'rgba(231,162,62,.08)', fontSize: 14, lineHeight: 1.5, color: 'var(--tx)' }}>
            <strong>Your coach updated this workout.</strong> Review the updated workout before sending.
            {unconfirmed.current ? ' Your earlier send may have gone through.' : ' Your feedback has not been sent.'}
            {' '}Your rating, effort and note are kept. If you already finished the earlier version, ask your coach what to do.
          </div>
        )}

        <WorkoutRunner
          key={version}
          workout={workout}
          exercises={exercises}
          prehabExercises={prehab}
          feedback={{ answers, onChange: change, onSend: send, sending, sent, problem, kept }}
        />

        <div style={{ marginTop: 40, textAlign: 'center' }}>
          <p style={{ fontSize: 12, color: 'var(--mu)' }}>Made with chalkup</p>
        </div>
      </div>
    </div>
  )
}
