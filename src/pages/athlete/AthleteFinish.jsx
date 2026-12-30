import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAthletePortal } from '../../hooks/useAthletePortal'
import { useOpenWorkout } from '../../hooks/useOpenWorkout'
import { useRunDraft } from '../../hooks/useRunDraft'
import { useCoachUpdate } from '../../hooks/useCoachUpdate'
import { CoachMark, CoachUpdateNotice } from '../../components/CoachUpdateNotice'
import { runItems, runTotals } from '../../lib/runState'
import { completionSnapshot } from '../../lib/workoutCompletion'
import { shiftDateStr } from '../../lib/streaks'
import { fmtShort } from '../../lib/dates'
import { DraftStatus, useWorkoutDate, WorkoutLoadState } from '../../components/WorkoutSessionStatus'
import UnsavedChanges from '../../components/UnsavedChanges'
import { Button, Icon, Label } from '../../components/ui'
import './workout-session.css'

const FEELS = [['easy', 'Too easy', 'Could do more'], ['good', 'Good', 'Just right'], ['hard', 'Challenging', 'Had to work'], ['veryhard', 'Very hard', 'Near my limit']]
const SERVER_REJECTION = /^(P0|22|23|42|42501)/
const OUTDATED = /prescription changed/i
// Removed, expired or unscheduled: the server gives one reason for all of them.
const UNAVAILABLE = /no longer available to this athlete/i
const GONE = 'Not sent. This workout was removed or has expired, so it can’t be logged.'

function Stat({ value, label }) {
  return <div style={{ flex: 1, padding: '12px 6px', border: '1px solid var(--br)', borderRadius: 14, textAlign: 'center' }}><div style={{ fontFamily: 'var(--font-head)', fontSize: 26, fontWeight: 800 }}>{value}</div><Label>{label}</Label></div>
}

export default function AthleteFinish() {
  const { workoutId } = useParams()
  const p = useAthletePortal()
  const date = useWorkoutDate(p.today)
  return <WorkoutReview key={`${p.athlete.id}:${date}:${workoutId}`} workoutId={workoutId} date={date} p={p} />
}

function WorkoutReview({ workoutId, date, p }) {
  const navigate = useNavigate()
  const preview = useOpenWorkout(workoutId, p)
  const { workout, exercises, prehabExercises, ready, reload, problem } = preview
  const draft = useRunDraft(p.athlete.id, date, workoutId)
  const [status, setStatus] = useState('editing')
  const [error, setError] = useState('')
  const [outdated, setOutdated] = useState(false)
  const sending = status === 'submitting'
  const request = useRef(null)
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const confirmed = useRef(false)
  const successHeading = useRef(null)
  const pendingHeading = useRef(null)
  const items = useMemo(() => runItems(exercises, prehabExercises), [exercises, prehabExercises])
  const { setState, clear } = draft
  const { view: state, changed, signature } = useCoachUpdate(preview, draft, items)
  const { feel, rpe, note } = state.feedback
  const pending = state.pendingSubmission
  const t = runTotals(items, state.done)
  // Agreeing to finish early covers only the sets that were on screen then.
  const [agreedTo, setAgreedTo] = useState(null)
  const unfinished = `${signature}:${t.doneSets}`
  const confirmedEarly = agreedTo === unfinished
  const early = t.doneSets < t.totalSets
  const minutes = Math.max(1, Math.round((Date.now() - state.startedAt) / 60000))
  const first = (p.coachName || 'your coach').split(' ')[0]
  const logged = p.feedbackByDate.get(date)
  const ownReceipt = !!logged?.submission_id && logged.submission_id === state.submissionId
  const succeeded = status === 'succeeded' || ownReceipt
  const locked = sending || !!pending
  const next = useMemo(() => {
    for (let i = 1; i <= 21; i++) {
      const nextDate = shiftDateStr(p.today, i), plan = p.planFor(nextDate)
      if (plan.kind === 'due' && plan.workout) return { date: nextDate, ...plan }
    }
    return null
  }, [p.planFor, p.today])

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current?.abort() } }, [])
  useEffect(() => {
    if (ownReceipt && status !== 'succeeded') { confirmed.current = true; setStatus('succeeded'); clear(logged.submission_id) }
  }, [ownReceipt, status, clear])
  useEffect(() => { if (succeeded) successHeading.current?.focus() }, [succeeded])
  useEffect(() => { if (pending && !succeeded) pendingHeading.current?.focus() }, [!!pending, succeeded])

  function feedback(patch) { if (!locked) setState(s => s.pendingSubmission ? s : ({ ...s, feedback: { ...s.feedback, ...patch } })) }

  async function send() {
    if (inFlight.current || !p.ready || (!pending && (!ready || changed || !t.totalSets || (!feel && !rpe) || (early && !confirmedEarly)))) return
    inFlight.current = true
    const payload = pending?.payload || {
      p_workout_id: workoutId, p_submission_id: state.submissionId,
      p_completion: completionSnapshot(items, state.done), p_emoji_rating: feel,
      p_rpe: rpe, p_notes: note.trim() || null, p_completed_date: date,
    }
    const controller = new AbortController()
    request.current = controller
    let timeout
    try {
      const saved = setState(s => {
        if (s.submissionId !== payload.p_submission_id) return s
        if (!s.pendingSubmission && s.prescriptionSignature !== signature) return s
        if (!s.pendingSubmission && JSON.stringify(completionSnapshot(items, s.done)) !== JSON.stringify(payload.p_completion)) return s
        if (!s.pendingSubmission && (s.feedback.feel !== payload.p_emoji_rating || s.feedback.rpe !== payload.p_rpe || (s.feedback.note.trim() || null) !== payload.p_notes)) return s
        return { ...s, pendingSubmission: { payload }, rest: null, hold: null }
      })
      const retained = saved.state.pendingSubmission?.payload
      if (saved.blocked || !retained || !Object.keys(payload).every(key => JSON.stringify(retained[key]) === JSON.stringify(payload[key]))) {
        setError('This workout changed in another tab. Review the updated sets before sending.')
        return
      }
      setStatus('submitting'); setError(''); setOutdated(false)
      const expired = new Promise((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, 15000) })
      const result = await Promise.race([supabase.rpc('submit_athlete_workout_feedback_v2', payload).abortSignal(controller.signal), expired])
      if (result.error) {
        if (SERVER_REJECTION.test(result.error.code || '')) setState(s => s.submissionId === payload.p_submission_id ? { ...s, pendingSubmission: null } : s)
        throw result.error
      }
      if (!result.data) throw new Error('Missing confirmation')
      confirmed.current = true
      if (mounted.current) setStatus('succeeded')
      clear(payload.p_submission_id)
      // Confirmation is independent of a slower portal refresh.
      void Promise.resolve(p.refresh()).catch(() => {})
    } catch (e) {
      if (mounted.current && !confirmed.current) {
        const rejected = SERVER_REJECTION.test(e.code || '')
        // The coach saved after this page loaded. Loading it again carries the sets over.
        if (rejected && OUTDATED.test(e.message)) { setStatus('editing'); setOutdated(true); setError('Not sent, because your coach changed this workout. Check your sets, then send it again.'); void reload(); return }
        setStatus('failed')
        if (rejected && UNAVAILABLE.test(e.message)) { setError(GONE); return }
        // Only P0001 messages are written for people. The rest is database wording.
        const reason = e.code === 'P0001' && e.message ? e.message.replace(/[^.!?]$/, '$&.') : 'Your workout could not be sent.'
        setError(rejected ? `${reason} Your draft is saved. Review your workout and try again.` : 'We could not confirm delivery. Your saved submission is ready to retry safely; it will not create a duplicate.')
      }
    } finally {
      clearTimeout(timeout); inFlight.current = false
    }
  }

  if (succeeded) return <div className="workout-session">
    <main className="workout-review-body">
      <div style={{ textAlign: 'center', paddingTop: 24 }}><Icon name="check" size={48} /><h1 ref={successHeading} tabIndex={-1} style={{ fontFamily: 'var(--font-head)', fontSize: 40, margin: '16px 0 8px' }}>Workout sent</h1><p>Coach {first} can review your completed and unfinished sets.</p>{logged && !p.refreshing && !p.error && <p style={{ color: 'var(--ac)', marginTop: 12 }}>{p.streak} day streak</p>}</div>
      {next && <section className="workout-session-notice"><Label>Next up · {fmtShort(next.date)}</Label><h2 style={{ fontSize: 20, marginTop: 8 }}>{next.workout.name}</h2></section>}
    </main><footer className="workout-review-footer"><div className="workout-session-footer-inner" style={{ display: 'grid', gap: 8 }}><Button variant="primary" onClick={() => navigate('/athlete')} style={{ minHeight: 52 }}>Back to Today</Button><Button onClick={() => navigate('/athlete/coach')} style={{ minHeight: 48 }}>Open Coach inbox</Button></div></footer>
  </div>
  if (logged && status === 'editing' && !pending) return <Navigate to="/athlete" replace />
  if (pending) {
    const saved = pending.payload
    const total = saved.p_completion.items.reduce((n, it) => n + it.prescribed_sets, 0)
    const completed = saved.p_completion.items.reduce((n, it) => n + it.completed_sets, 0)
    return <div className="workout-session">
      <UnsavedChanges saving={sending} noun="workout feedback" />
      <main className="workout-review-body"><h1 ref={pendingHeading} tabIndex={-1} style={{ fontFamily: 'var(--font-head)', fontSize: 34 }}>Confirm saved submission</h1>{sending && <p role="status">Sending your workout…</p>}<p style={{ lineHeight: 1.6 }}>Your reviewed workout is saved with {completed} of {total} sets complete. Retry to confirm delivery before changing it. Retrying will not log a second workout.</p>{changed && items.length > 0 && <p style={{ lineHeight: 1.6 }}>Your coach has changed this workout since. If this submission did not arrive, you will keep your sets for the exercises that stayed the same.</p>}<DraftStatus draft={draft} problem={p.problem} />
        {saved.p_emoji_rating && <p>How it felt: {FEELS.find(([key]) => key === saved.p_emoji_rating)?.[1]}</p>}{saved.p_rpe && <p>Effort: {saved.p_rpe}/10</p>}{saved.p_notes && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{saved.p_notes}</p>}
        {error && <p role="alert" style={{ color: '#E2695A', lineHeight: 1.5 }}>{error}</p>}
      </main><footer className="workout-review-footer"><div className="workout-session-footer-inner" style={{ display: 'grid', gap: 8 }}><Button variant="primary" onClick={send} disabled={sending || !p.ready} style={{ minHeight: 52 }}>{sending ? 'Sending…' : p.problem === 'offline' ? 'Waiting for signal' : 'Retry saved submission'}</Button><Button disabled={sending} onClick={() => navigate('/athlete')} style={{ minHeight: 48 }}>Save and return to Today</Button></div></footer>
    </div>
  }
  const goneHelp = error === GONE && <>{draft.storageStatus === 'device' && ' Your sets are still saved on this device.'} Message your coach if you think this is a mistake.</>
  const openInbox = goneHelp && <Button onClick={() => navigate('/athlete/coach')} style={{ minHeight: 48 }}>Open Coach inbox</Button>
  if (goneHelp && !workout) return <div className="workout-load-state"><p role="alert">{error}{goneHelp}</p>{openInbox}<Link to="/athlete">Back to Today</Link></div>
  if (preview.loading || !workout || !items.length || (!preview.hasData && preview.error)) return <WorkoutLoadState {...preview} />

  return <div className="workout-session">
    <UnsavedChanges saving={sending} noun="workout feedback" />
    <main className="workout-review-body">
      <Button onClick={() => navigate(`/athlete/run/${workoutId}?date=${date}`)} disabled={sending} style={{ alignSelf: 'flex-start', minHeight: 44 }}><Icon name="back" size={18} />Return to workout</Button>
      <div><Label>{date === p.today ? 'Today' : date}</Label><h1 style={{ fontFamily: 'var(--font-head)', fontSize: 34, marginTop: 6 }}>{early ? 'Review unfinished workout' : 'Review workout'}</h1><p style={{ fontSize: 16, marginTop: 8 }}>{workout.name}</p><p style={{ fontSize: 14, color: 'var(--mu2)', lineHeight: 1.5, marginTop: 6 }}>{early ? `${t.totalSets - t.doneSets} sets remain. You can return to finish them, or send this as an early finish.` : 'All sets are complete. Review your feedback before sending.'}</p></div>
      <DraftStatus draft={draft} problem={problem} />
      {preview.failed && problem !== 'offline' && p.problem !== 'denied' && <div className="workout-session-notice" role="alert">Could not refresh the full workout. Retry before sending.<br /><Button onClick={reload}>Retry workout</Button></div>}
      {!changed && <CoachUpdateNotice update={state.coachUpdate} lead={outdated && 'Not sent.'} />}
      <div style={{ display: 'flex', gap: 8 }}><Stat value={`${t.doneSets}/${t.totalSets}`} label="Sets" /><Stat value={`${minutes}m`} label="Elapsed time" /><Stat value={t.prehabTotal ? `${t.prehabDone}/${t.prehabTotal}` : '–'} label="Prehab sets" /></div>
      <section aria-label="Set review"><h2 style={{ fontSize: 16, marginBottom: 10 }}>What your coach will see</h2><ul className="workout-review-summary">{items.map(it => <li key={it.key}><span>{it.name}<small style={{ display: 'block', color: 'var(--mu2)' }}>{it.group}{!(state.done[it.key] > 0) ? ' · skipped' : (state.done[it.key] || 0) < it.sets ? ' · unfinished' : ' · complete'}</small>{(state.done[it.key] || 0) < it.sets && <CoachMark mark={state.coachUpdate?.marks[it.key]} />}</span><span>{Math.min(state.done[it.key] || 0, it.sets)}/{it.sets} sets</span></li>)}</ul></section>
      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 18 }}>
        <section><h2 style={{ fontSize: 16, marginBottom: 10 }}>How did it feel?</h2><div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 8 }}>{FEELS.map(([key, label, sub]) => <button key={key} type="button" aria-pressed={feel === key} onClick={() => feedback({ feel: feel === key ? null : key })} style={{ minHeight: 64, borderRadius: 14, border: `1px solid ${feel === key ? 'var(--ac)' : 'var(--br2)'}`, background: feel === key ? 'var(--ac)' : 'transparent', color: feel === key ? 'var(--ac-ink)' : 'var(--tx)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontSize: 15, fontWeight: 700 }}>{label}<small style={{ fontSize: 12, fontWeight: 400 }}>{sub}</small></button>)}</div></section>
        <section><h2 style={{ fontSize: 16, marginBottom: 10 }}>Effort <span style={{ color: 'var(--mu2)', fontSize: 12, fontWeight: 400 }}>1 easy, 10 maximum</span></h2><div style={{ display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: 8 }}>{Array.from({ length: 10 }, (_, i) => i + 1).map(n => <button key={n} type="button" aria-label={`Effort ${n}`} aria-pressed={rpe === n} onClick={() => feedback({ rpe: rpe === n ? null : n })} style={{ minHeight: 48, borderRadius: 12, border: `1px solid ${rpe === n ? 'var(--ac)' : 'var(--br2)'}`, background: rpe === n ? 'var(--ac)' : 'transparent', color: rpe === n ? 'var(--ac-ink)' : 'var(--tx)', fontSize: 16, fontWeight: 700 }}>{n}</button>)}</div></section>
        <section><label htmlFor="workout-note" style={{ display: 'block', fontSize: 16, fontWeight: 700, marginBottom: 10 }}>Anything your coach should know? <small style={{ color: 'var(--mu2)', fontSize: 12, fontWeight: 400 }}>Optional</small></label><textarea id="workout-note" aria-label="Note for coach" aria-describedby="note-count" className="workout-review-note" maxLength={1000} value={note} onChange={e => feedback({ note: e.target.value })} rows={3} placeholder="How did the session go?" /><p id="note-count" style={{ fontSize: 12, color: 'var(--mu2)', textAlign: 'right', marginTop: 4 }}>{note.length}/1000 characters</p></section>
      </fieldset>
      {early && !pending && <label className="workout-review-confirm"><input type="checkbox" checked={confirmedEarly} onChange={e => setAgreedTo(e.target.checked ? unfinished : null)} disabled={sending} /><span>{t.doneSets === 0 ? 'I am ending this workout without completing any sets.' : `I am finishing early with ${t.doneSets} of ${t.totalSets} sets complete.`} My coach will see the unfinished work. This still counts toward my streak.</span></label>}
      {pending && !sending && <p className="workout-session-notice" role="status">A saved submission is awaiting confirmation. Retry to confirm delivery before changing this workout.</p>}
      {error && <p role="alert" style={{ color: '#E2695A', fontSize: 14, lineHeight: 1.5 }}>{error}{goneHelp}</p>}
      {openInbox}
    </main>
    <footer className="workout-review-footer"><div className="workout-session-footer-inner"><Button variant="primary" onClick={send} disabled={sending || !p.ready || (!pending && (!ready || changed || !t.totalSets || (!feel && !rpe) || (early && !confirmedEarly)))} style={{ width: '100%', minHeight: 52, fontSize: 15 }}>{sending ? 'Sending…' : problem === 'offline' ? 'Waiting for signal' : pending ? 'Retry saved submission' : `Send to Coach ${first}`}</Button><p className="workout-footer-help">{problem === 'offline' ? 'You can send as soon as signal is back.' : pending ? 'Retrying is safe and will not log a second workout.' : !feel && !rpe ? 'Pick how it felt or an effort number to send.' : 'Your sets and feedback are sent together.'}</p></div></footer>
  </div>
}
