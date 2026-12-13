import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { useAthletePortal } from '../../hooks/useAthletePortal'
import { useWorkoutPreview } from '../../lib/useWorkoutPreview'
import { useRunDraft } from '../../hooks/useRunDraft'
import { useDeadlineTimer } from '../../hooks/useDeadlineTimer'
import ExerciseMedia from '../../components/ExerciseMedia'
import { DraftStatus, useWorkoutDate, WorkoutLoadState } from '../../components/WorkoutSessionStatus'
import { cancelRunTimersForSet, createRunTimer, extendRunTimer, runItems, runPrescriptionSignature, runTotals } from '../../lib/runState'
import { Button, Dialog, Icon, Label } from '../../components/ui'
import './workout-session.css'

const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

export default function AthleteRun() {
  const { workoutId } = useParams()
  const p = useAthletePortal()
  const date = useWorkoutDate(p.today)
  return <WorkoutRunner key={`${p.athlete.id}:${date}:${workoutId}`} workoutId={workoutId} date={date} p={p} />
}

function WorkoutRunner({ workoutId, date, p }) {
  const navigate = useNavigate()
  const preview = useWorkoutPreview(workoutId)
  const { workout, exercises, prehabExercises, ready } = preview
  const items = useMemo(() => runItems(exercises, prehabExercises), [exercises, prehabExercises])
  const draft = useRunDraft(p.athlete.id, date, workoutId)
  const { state, setState } = draft
  const [focus, setFocus] = useState(null)
  const [resetting, setResetting] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const focusTarget = useRef(null)
  const headings = useRef({})
  const finishButton = useRef(null)
  const lastQuickTap = useRef(-Infinity)
  const restControls = useRef(null)
  const restHadFocus = useRef(false)
  const rest = useDeadlineTimer(state.rest)
  const hold = useDeadlineTimer(state.hold)
  const signature = runPrescriptionSignature(items)
  const prescriptionChanged = !!state.prescriptionSignature && state.prescriptionSignature !== signature
  const count = it => Math.min(state.done[it.key] || 0, it.sets)
  const current = items.find(it => count(it) < it.sets)
  const openKey = focus || current?.key
  const openIncomplete = items.find(it => it.key === openKey && count(it) < it.sets)
  const quickSet = openIncomplete || current
  const quickSetNumber = quickSet ? count(quickSet) + 1 : null
  const t = runTotals(items, state.done)
  const allDone = t.totalSets > 0 && t.doneSets === t.totalSets
  const blocked = !ready || !!p.error || prescriptionChanged || !!state.pendingSubmission

  useEffect(() => {
    if (ready && items.length && !state.prescriptionSignature) setState(s => ({ ...s, prescriptionSignature: signature }))
  }, [ready, items.length, state.prescriptionSignature, signature, setState])
  useEffect(() => {
    if (!focusTarget.current) return
    const target = focusTarget.current === 'finish' ? finishButton.current : headings.current[focusTarget.current]
    if (target) { target.focus(); focusTarget.current = null }
  }, [openKey, state.done])
  useEffect(() => {
    if (state.rest && !rest.active) {
      if (restHadFocus.current) { (headings.current[openKey] || finishButton.current)?.focus(); restHadFocus.current = false }
      setState(s => ({ ...s, rest: null }))
      setAnnouncement('Rest finished. Complete your next set when ready.')
    }
  }, [state.rest, rest.active, setState, openKey])
  useEffect(() => {
    if (state.hold && !hold.active) {
      setState(s => ({ ...s, hold: null }))
      setAnnouncement('Hold timer finished. Mark the set when you have completed it.')
    }
  }, [state.hold, hold.active, setState])

  if (p.feedbackByDate.has(date)) return <Navigate to="/athlete" replace />
  if (preview.loading || !workout || (!preview.hasData && preview.error)) return <WorkoutLoadState {...preview} />

  function tapSet(it, n) {
    if (blocked) return
    const c = count(it)
    if (n === c && c > 0) {
      setState(s => s.pendingSubmission || (s.done[it.key] || 0) !== c ? s : ({ ...cancelRunTimersForSet(s, it.key, c), hold: s.hold?.rowKey === it.key ? null : s.hold, done: { ...s.done, [it.key]: c - 1 } }))
      setAnnouncement(`${it.name}, set ${c} undone.`)
      return
    }
    if (n !== c + 1) return
    const done = { ...state.done, [it.key]: n }
    let applied = false
    setState(s => {
      if (s.pendingSubmission || (s.done[it.key] || 0) !== c) return s
      applied = true
      return { ...s, done: { ...s.done, [it.key]: n }, hold: null, rest: n < it.sets ? createRunTimer(it.rest, { rowKey: it.key, set: n }) : null, prescriptionSignature: signature }
    })
    if (!applied) return
    if (n < it.sets) setFocus(it.key)
    else {
      const next = items.find(item => Math.min(done[item.key] || 0, item.sets) < item.sets)
      setFocus(null)
      focusTarget.current = next?.key || 'finish'
    }
    setAnnouncement(`${it.name}, set ${n} of ${it.sets} complete.${n === it.sets ? ' Exercise complete.' : it.rest ? ' Rest started.' : ''}`)
  }

  function markQuickSet() {
    // The label changes in place. A second accidental tap must not log the next set.
    const now = performance.now()
    if (blocked || !quickSet || now - lastQuickTap.current < 400) return
    lastQuickTap.current = now
    tapSet(quickSet, quickSetNumber)
  }

  function startOver() {
    if (draft.startOver().blocked) { setResetting(false); setAnnouncement('A submission is awaiting confirmation. Review it before restarting.'); return }
    setState(s => ({ ...s, prescriptionSignature: signature }))
    setFocus(null); setResetting(false)
    focusTarget.current = items[0]?.key
    setAnnouncement('Workout restarted. Previous sets and feedback cleared.')
  }

  return <div className="workout-session">
    <header className="workout-session-header">
      <div className="workout-session-header-line">
        <Link to="/athlete" aria-label="Save and leave workout" className="workout-session-leave"><Icon name="back" size={22} /></Link>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 17, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{workout.name}</h1>
          <div style={{ fontSize: 12, color: 'var(--mu2)' }}>{date === p.today ? 'Today' : date}{p.program ? ` · ${p.program.name}` : ''}</div>
        </div>
        <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5, color: 'var(--mu2)' }}>{t.doneSets} / {t.totalSets} sets</span>
      </div>
      <div className="workout-progress" role="progressbar" aria-label="Workout sets completed" aria-valuemin={0} aria-valuemax={t.totalSets || 1} aria-valuenow={t.doneSets} aria-valuetext={`${t.doneSets} of ${t.totalSets} sets completed`}><div style={{ width: `${t.totalSets ? 100 * t.doneSets / t.totalSets : 0}%` }} /></div>
    </header>
    <div className="workout-sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
    <main className="workout-session-body workout-run-body" data-rest-active={rest.active || undefined}>
      <DraftStatus draft={draft} />
      {state.pendingSubmission && <div className="workout-session-notice" role="status">Your saved submission is awaiting confirmation. Confirm delivery before changing or restarting this workout.<br /><Button onClick={() => navigate(`/athlete/finish/${workoutId}?date=${date}`)}>Review saved submission</Button></div>}
      {preview.error && <div className="workout-session-notice" role="alert">Could not refresh the full workout. Your last loaded workout is shown. Retry before marking sets or sending.<br /><Button onClick={preview.reload}>Retry workout</Button></div>}
      {prescriptionChanged && <div className="workout-session-notice" role="alert">Your coach changed this workout after you started. Your progress is saved. Review the updated exercises, then start over to track this version. Ask your coach if you need to keep the earlier record.<br /><Button disabled={!!state.pendingSubmission} onClick={() => setResetting(true)}>Review restart</Button></div>}
      {!items.length && <WorkoutLoadState />}
      {items.map((it, i) => {
        const c = count(it), done = c >= it.sets, open = openKey === it.key
        return <div key={it.key}>
          {(i === 0 || items[i - 1].group !== it.group) && <Label style={{ display: 'block', margin: '12px 0 8px', color: it.group === 'Prehab' ? '#4FB88A' : 'var(--ac)' }}>{it.group === 'Prehab' ? 'Prehab first' : 'Main workout'}</Label>}
          {open ? <section className="workout-exercise" aria-labelledby={`heading-${it.key}`}>
            <h2 id={`heading-${it.key}`} tabIndex={-1} ref={node => { headings.current[it.key] = node }}>{it.name}</h2>
            <div className="workout-exercise-dose">{it.dose}{it.rest ? ` · rest ${it.rest}s` : ''}</div>
            <ExerciseMedia exercise={it.exercise} compact />
            {it.cue && <p className="workout-exercise-cue">{it.cue}</p>}
            {it.duration > 0 && c < it.sets && <div className="workout-hold">
              <div className="workout-timer-line">
                <span>{hold.active && state.hold.rowKey === it.key ? <><span className="workout-sr-only">Hold time remaining </span><span className="workout-timer-clock" role="timer" aria-live="off">{mmss(hold.left)}</span></> : `${it.duration}s hold timer`}</span>
                <Button size="sm" disabled={blocked} onClick={() => setState(s => ({ ...s, rest: null, hold: hold.active && s.hold?.rowKey === it.key ? null : createRunTimer(it.duration, { rowKey: it.key, set: c + 1 }) }))}>{hold.active && state.hold.rowKey === it.key ? 'Cancel hold' : 'Start hold'}</Button>
              </div><p className="workout-set-help">The timer does not mark your set. Tap the set when finished.</p>
            </div>}
            <div className="workout-set-list" role="group" aria-label={`${it.name} sets`}>
              {Array.from({ length: it.sets }, (_, k) => k + 1).map(n => {
                const isDone = n <= c, next = n === c + 1, undo = n === c && c > 0
                return <button key={n} type="button" className={`workout-set${next ? ' is-next' : ''}`} aria-pressed={isDone} disabled={blocked || (!next && !undo)} aria-label={`${it.name}, set ${n}${undo ? ', done, undo last set' : isDone ? ', done' : next ? ', mark complete' : ', complete earlier sets first'}`} onClick={() => tapSet(it, n)}>{isDone ? <Icon name="check" size={22} strokeWidth={3} /> : n}</button>
              })}
            </div><p className="workout-set-help">Tap the next set when you finish it. Tap the last completed set to undo it and cancel its timer.</p>
          </section> : <button type="button" className={`workout-exercise-collapsed${done ? ' is-done' : ''}`} onClick={() => { focusTarget.current = it.key; setFocus(it.key) }} aria-label={`Open ${it.name}, ${c} of ${it.sets} sets complete`}>
            <Icon name={done ? 'check' : 'forward'} size={20} /><span style={{ flex: 1 }}><span style={{ display: 'block', fontSize: 15, fontWeight: 600 }}>{it.name}</span><span style={{ display: 'block', fontSize: 12.5, color: 'var(--mu2)' }}>{it.dose}</span></span><span style={{ fontSize: 13 }}>{c}/{it.sets}</span>
          </button>}
        </div>
      })}
      {items.length > 0 && <Button disabled={!!state.pendingSubmission} onClick={() => setResetting(true)} style={{ marginTop: 16 }}>Start over</Button>}
    </main>
    <footer className="workout-session-footer"><div className="workout-session-footer-inner">
      {rest.active && <div className="workout-rest" ref={restControls} onFocusCapture={() => { restHadFocus.current = true }} onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) restHadFocus.current = false }}><div className="workout-timer-line"><Label>Rest</Label><span className="workout-timer-clock" role="timer" aria-label="Rest time remaining" aria-live="off">{mmss(rest.left)}</span><Button size="sm" onClick={() => setState(s => ({ ...s, rest: extendRunTimer(s.rest, 15) }))}>+15s</Button><Button size="sm" onClick={() => { if (restControls.current?.contains(document.activeElement)) (headings.current[openKey] || finishButton.current)?.focus(); setState(s => ({ ...s, rest: null })); setAnnouncement('Rest skipped.') }}>Skip rest</Button></div></div>}
      {quickSet && <div className="workout-quick-set">
        <span className="workout-quick-context">{quickSet.name} · {quickSetNumber} of {quickSet.sets}</span>
        <button type="button" className="workout-finish-button workout-quick-button" disabled={blocked} onClick={markQuickSet}>
          <Icon name="check" size={20} /> Mark set {quickSetNumber} done
        </button>
      </div>}
      <button ref={finishButton} type="button" className={allDone ? 'workout-finish-button' : 'workout-finish-early'} disabled={blocked || !t.totalSets} onClick={() => navigate(`/athlete/finish/${workoutId}?date=${date}`)}>{allDone ? 'Finish workout' : 'Review and finish early'}</button>
      {allDone && <p className="workout-footer-help">All sets done. Review and send to your coach.</p>}
    </div></footer>
    {resetting && <Dialog title="Start this workout over?" subtitle="This clears the saved sets, timers and feedback for this workout on this device." onClose={() => setResetting(false)} footer={<><Button onClick={() => setResetting(false)}>Keep progress</Button><Button variant="danger" onClick={startOver}>Clear and start over</Button></>} />}
  </div>
}
