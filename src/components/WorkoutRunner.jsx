import { useState, useEffect, useRef } from 'react'
import ExerciseMedia from './ExerciseMedia'
import { MUSCLE_COLORS, EMOJI_MAP } from '../lib/theme'
import { NOTE_MAX } from '../lib/sharedFeedback'

const EMOJIS = [
  { key: 'easy',      icon: EMOJI_MAP.easy.icon,     label: EMOJI_MAP.easy.label },
  { key: 'good',      icon: EMOJI_MAP.good.icon,     label: EMOJI_MAP.good.label },
  { key: 'hard',      icon: EMOJI_MAP.hard.icon,     label: EMOJI_MAP.hard.label },
  { key: 'veryhard',  icon: EMOJI_MAP.veryhard.icon, label: EMOJI_MAP.veryhard.label },
]

function formatWork(we) {
  const sets = `${we.sets} sets`
  const reps = we.reps
    ? `× ${we.reps} reps`
    : we.duration_seconds
    ? `× ${we.duration_seconds}s`
    : ''
  const rest = `· Rest ${we.rest_seconds}s`
  return [sets, reps, rest].filter(Boolean).join(' ')
}

function ExerciseTimer({ duration, onDone }) {
  const [timeLeft, setTimeLeft] = useState(duration)
  const [running, setRunning] = useState(false)
  const intervalRef = useRef(null)

  useEffect(() => {
    if (running) {
      intervalRef.current = setInterval(() => {
        setTimeLeft(t => {
          if (t <= 1) {
            clearInterval(intervalRef.current)
            setRunning(false)
            onDone && onDone()
            return 0
          }
          return t - 1
        })
      }, 1000)
    }
    return () => clearInterval(intervalRef.current)
  }, [running])

  const pct = ((duration - timeLeft) / duration) * 100
  const r = 36
  const circ = 2 * Math.PI * r
  const dash = circ - (pct / 100) * circ

  function toggle() { setRunning(r => !r) }
  function reset() { clearInterval(intervalRef.current); setRunning(false); setTimeLeft(duration) }

  const mins = Math.floor(timeLeft / 60)
  const secs = timeLeft % 60
  const display = mins > 0 ? `${mins}:${secs.toString().padStart(2, '0')}` : `${timeLeft}s`

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '12px 0 8px' }}>
      <svg width={90} height={90} style={{ marginBottom: 10 }}>
        <circle cx={45} cy={45} r={r} fill="none" stroke="var(--br)" strokeWidth={5} />
        <circle cx={45} cy={45} r={r} fill="none" stroke="var(--ac)" strokeWidth={5}
          strokeDasharray={circ} strokeDashoffset={dash}
          strokeLinecap="round" transform="rotate(-90 45 45)"
          style={{ transition: running ? 'stroke-dashoffset 1s linear' : 'none' }} />
        <text x={45} y={49} textAnchor="middle" fill="var(--ac)" fontSize={timeLeft === 0 ? 14 : 18} fontWeight={500} fontFamily="var(--font-sans)">
          {timeLeft === 0 ? 'Done!' : display}
        </text>
      </svg>
      <div style={{ display: 'flex', gap: 10 }}>
        <button onClick={toggle} style={{
          width: 44, height: 44, borderRadius: '50%', border: 'none', cursor: 'pointer',
          background: running ? 'var(--br)' : 'var(--ac)', color: running ? 'var(--mu)' : 'var(--ac-ink)',
          fontSize: 18, display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          {running ? '⏸' : timeLeft === 0 ? '↺' : '▶'}
        </button>
        {timeLeft !== duration && (
          <button onClick={reset} style={{
            width: 44, height: 44, borderRadius: '50%', background: 'var(--br)', border: 'none',
            color: 'var(--mu)', fontSize: 18, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>↺</button>
        )}
      </div>
    </div>
  )
}

function RestTimer({ seconds, onDone }) {
  const [timeLeft, setTimeLeft] = useState(seconds)
  const [running, setRunning] = useState(true)
  const intervalRef = useRef(null)

  useEffect(() => {
    if (running) {
      intervalRef.current = setInterval(() => {
        setTimeLeft(t => {
          if (t <= 1) {
            clearInterval(intervalRef.current)
            setRunning(false)
            onDone && onDone()
            return 0
          }
          return t - 1
        })
      }, 1000)
    }
    return () => clearInterval(intervalRef.current)
  }, [running])

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, padding: '8px 10px', background: 'rgba(199,228,92,.06)', border: '1px solid rgba(199,228,92,.15)', borderRadius: 8 }}>
      <span style={{ fontSize: 12, color: 'var(--mu)' }}>Rest — {timeLeft}s remaining</span>
      <div style={{ width: 80, height: 4, background: 'var(--br)', borderRadius: 4, overflow: 'hidden' }}>
        <div style={{ width: `${(timeLeft / seconds) * 100}%`, height: '100%', background: 'var(--ac)', borderRadius: 4, transition: 'width 1s linear' }} />
      </div>
      <button onClick={onDone} style={{ background: 'none', border: 'none', fontSize: 11, color: 'var(--ac)', cursor: 'pointer' }}>Skip</button>
    </div>
  )
}

// problem: { text, final } when a send didn't work; final means trying again can't help.
function FeedbackForm({ answers, onChange, onSend, sending, sent, problem, kept }) {
  const { emoji, rpe, notes } = answers
  const heading = useRef(null)
  const message = useRef(null)
  const change = patch => { if (!sending) onChange({ ...answers, ...patch }) }
  useEffect(() => { heading.current?.focus() }, [sent])
  // Send goes away with a final problem, so move on from it.
  useEffect(() => { if (problem?.final) message.current?.focus() }, [problem])

  if (sent) return (
    <div style={{ textAlign: 'center', padding: '30px 20px' }}>
      <div style={{ fontSize: 40, marginBottom: 12 }}>✅</div>
      <h2 ref={heading} tabIndex={-1} style={{ fontSize: 16, fontWeight: 500, color: 'var(--tx)', marginBottom: 6, outline: 'none' }}>Feedback sent!</h2>
      <div style={{ fontSize: 13, color: 'var(--mu)' }}>Your coach will see this.</div>
    </div>
  )

  const empty = !emoji && !rpe
  return (
    <div style={{ padding: '20px 0 0' }}>
      <div style={{ textAlign: 'center', marginBottom: 20 }}>
        <div style={{ fontSize: 36, marginBottom: 8 }}>🎉</div>
        <h2 ref={heading} tabIndex={-1} style={{ fontSize: 18, fontWeight: 500, color: 'var(--tx)', marginBottom: 4, outline: 'none' }}>Workout complete!</h2>
        <div style={{ fontSize: 13, color: 'var(--mu)' }}>Let your coach know how it went</div>
      </div>

      <div style={{ background: 'var(--s2)', border: '1px solid var(--br)', borderRadius: 12, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 12 }}>How did it feel?</div>
        <div role="group" aria-label="How did it feel?" style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          {EMOJIS.map(e => (
            <button key={e.key} type="button" aria-pressed={emoji === e.key} onClick={() => change({ emoji: e.key })} style={{ minWidth: 52, minHeight: 44, padding: 0, background: 'none', border: 'none', textAlign: 'center', cursor: 'pointer', opacity: emoji && emoji !== e.key ? 0.35 : 1, transition: 'opacity .15s' }}>
              <div style={{ fontSize: 28, marginBottom: 4, filter: emoji === e.key ? 'none' : 'grayscale(0.3)' }}>{e.icon}</div>
              <div style={{ fontSize: 10, color: emoji === e.key ? 'var(--ac)' : 'var(--mu)', fontWeight: emoji === e.key ? 600 : 400 }}>{e.label}</div>
            </button>
          ))}
        </div>
      </div>

      <div style={{ background: 'var(--s2)', border: '1px solid var(--br)', borderRadius: 12, padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 4 }}>Effort level (RPE)</div>
        <div style={{ fontSize: 11, color: 'var(--mu)', marginBottom: 12 }}>1 = very easy · 10 = maximum effort</div>
        <div role="group" aria-label="Effort level, 1 to 10" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(44px, 1fr))', gap: 6 }}>
          {[1,2,3,4,5,6,7,8,9,10].map(n => (
            <button key={n} type="button" aria-pressed={rpe === n} onClick={() => change({ rpe: n })} style={{
              minHeight: 44, borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 500,
              background: rpe === n ? 'var(--ac)' : 'var(--br)',
              color: rpe === n ? 'var(--ac-ink)' : 'var(--mu)',
              transition: 'all .1s',
            }}>{n}</button>
          ))}
        </div>
      </div>

      <div style={{ background: 'var(--s2)', border: '1px solid var(--br)', borderRadius: 12, padding: 16, marginBottom: 16 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 8 }}>Note for coach (optional)</div>
        <textarea
          aria-label="Note for coach"
          value={notes} maxLength={NOTE_MAX} readOnly={sending}
          onChange={e => change({ notes: e.target.value })}
          placeholder="Struggled with L-sit, wrists felt sore..."
          style={{ width: '100%', background: 'var(--br)', border: '1px solid rgba(255,255,255,.07)', borderRadius: 8, color: 'var(--tx)', padding: '10px 12px', fontSize: 13, outline: 'none', resize: 'none', height: 72, fontFamily: 'var(--font-sans)', lineHeight: 1.5, boxSizing: 'border-box' }}
        />
      </div>

      {!kept && <p style={{ fontSize: 13, color: 'var(--mu2)', lineHeight: 1.5, marginBottom: 12 }}>This browser can’t save your answers. Keep this page open until you send them.</p>}
      {problem && <p ref={message} role="alert" tabIndex={-1} style={{ color: '#E2695A', fontSize: 13, lineHeight: 1.5, marginBottom: 12, outline: 'none' }}>{problem.text}</p>}
      {!problem?.final && <button type="button" onClick={() => { if (!sending && !empty) onSend() }} disabled={empty} aria-disabled={sending || undefined}
        style={{ width: '100%', minHeight: 48, padding: 14, background: empty ? 'var(--br)' : 'var(--ac)', color: empty ? 'var(--mu)' : 'var(--ac-ink)', border: 'none', borderRadius: 12, fontSize: 14, fontWeight: 700, cursor: empty || sending ? 'default' : 'pointer', opacity: sending ? 0.7 : 1 }}>
        {sending ? 'Sending...' : problem ? 'Try again' : 'Send feedback to coach'}
      </button>}
    </div>
  )
}

/**
 * The exercise checklist, prehab block, timers and feedback form for the
 * anonymous /share/:token flow (AthleteView), which owns the answers and
 * sending: `feedback` is FeedbackForm's props. Remount it (key) to start a
 * changed workout again.
 */
export function WorkoutRunner({ workout, exercises, prehabExercises = [], feedback }) {
  const [checked, setChecked] = useState({})
  const [prehabChecked, setPrehabChecked] = useState({})
  const [activeTimer, setActiveTimer] = useState(null)
  const [restingAfter, setRestingAfter] = useState(null)
  const [showFeedback, setShowFeedback] = useState(false)

  const totalCount = exercises.length
  const checkedCount = Object.values(checked).filter(Boolean).length
  const prehabTotal = prehabExercises.length
  const prehabCheckedCount = Object.values(prehabChecked).filter(Boolean).length
  const prehabComplete = prehabTotal === 0 || prehabCheckedCount === prehabTotal
  const mainLocked = prehabTotal > 0 && !prehabComplete
  const allDone = totalCount > 0 && checkedCount === totalCount
  const progress = totalCount > 0 ? (checkedCount / totalCount) * 100 : 0

  function togglePrehabCheck(id) {
    setPrehabChecked(prev => ({ ...prev, [id]: !prev[id] }))
  }

  function toggleCheck(id) {
    if (mainLocked) return
    const nowChecked = !checked[id]
    setChecked(prev => ({ ...prev, [id]: nowChecked }))
    if (nowChecked && checkedCount + 1 === totalCount) {
      setTimeout(() => setShowFeedback(true), 600)
    }
  }

  const muscleGroups = [...new Set(exercises.map(e => e.exercises?.muscle_group).filter(Boolean))]

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.03em', marginBottom: 4 }}>{workout.name}</h1>
        <p style={{ fontSize: 13, color: 'var(--mu)', marginBottom: 12 }}>{exercises.length} exercises</p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
          {muscleGroups.map(g => {
            const c = MUSCLE_COLORS[g] || { bg: 'var(--br)', color: 'var(--mu)' }
            return <span key={g} style={{ padding: '3px 10px', borderRadius: 20, fontSize: 12, fontWeight: 500, background: c.bg, color: c.color }}>{g}</span>
          })}
        </div>

        <div style={{ height: 6, background: 'var(--br)', borderRadius: 6, overflow: 'hidden' }}>
          <div style={{ width: `${progress}%`, height: '100%', background: 'var(--ac)', borderRadius: 6, transition: 'width .4s ease' }} />
        </div>
        {checkedCount > 0 && (
          <div style={{ fontSize: 11, color: 'var(--mu)', marginTop: 5 }}>
            {checkedCount === totalCount ? '🎉 All done!' : `${checkedCount} of ${totalCount} completed`}
          </div>
        )}
      </div>

      {!showFeedback && prehabExercises.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ background: 'rgba(50,200,140,.08)', border: '1px solid rgba(50,200,140,.25)', borderRadius: 14, overflow: 'hidden' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid rgba(50,200,140,.2)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#4FB88A' }}>🛡 Prehab first</div>
                <div style={{ fontSize: 11, color: 'rgba(93,217,154,.7)', marginTop: 2 }}>Complete before your main workout</div>
              </div>
              <span style={{ fontSize: 11, color: '#4FB88A', background: 'rgba(50,200,140,.15)', padding: '3px 8px', borderRadius: 20, fontWeight: 600 }}>
                {prehabCheckedCount}/{prehabTotal}
              </span>
            </div>
            <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {prehabExercises.map((wp) => {
                const ex = wp.exercises
                const isDone = prehabChecked[wp.id]
                const sets = `${wp.sets} sets`
                const reps = wp.reps ? `× ${wp.reps} reps` : wp.duration_seconds ? `× ${wp.duration_seconds}s` : ''
                return (
                  <div key={wp.id} onClick={() => togglePrehabCheck(wp.id)} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0',
                    cursor: 'pointer', opacity: isDone ? 0.55 : 1, transition: 'opacity .2s',
                  }}>
                    {/* The whole row takes the tap; the button makes it work from a keyboard too. */}
                    <button type="button" aria-pressed={!!isDone} aria-label={`${ex?.name} done`} style={{ width: 44, height: 44, margin: -11, padding: 11, background: 'none', border: 'none', flexShrink: 0 }}><span style={{
                      width: 22, height: 22, borderRadius: 6,
                      background: isDone ? 'rgba(50,200,140,.3)' : 'rgba(50,200,140,.1)',
                      border: `1.5px solid ${isDone ? 'rgba(50,200,140,.6)' : 'rgba(50,200,140,.3)'}`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 12, color: '#4FB88A',
                    }}>{isDone ? '✓' : ''}</span></button>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx)', textDecoration: isDone ? 'line-through' : 'none' }}>{ex?.name}</div>
                      <div style={{ fontSize: 11, color: 'rgba(93,217,154,.8)', marginTop: 1 }}>{[sets, reps].filter(Boolean).join(' ')}</div>
                      <ExerciseMedia exercise={ex} compact />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {!showFeedback && prehabTotal > 0 && prehabComplete && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(50,200,140,.08)', border: '1px solid rgba(50,200,140,.3)', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 12.5, color: '#4FB88A', fontWeight: 600 }}>
          <span>✓ Prehab complete</span>
          <span style={{ fontFamily: 'var(--mono)', fontWeight: 400, color: 'var(--mu)' }}>{prehabCheckedCount}/{prehabTotal}</span>
        </div>
      )}

      {!showFeedback && mainLocked && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--mu)', padding: '2px 2px 15px' }}>
          🔒 Finish prehab above to unlock the rest of the workout
        </div>
      )}

      {!showFeedback && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {exercises.map((we, i) => {
            const ex = we.exercises
            const c = MUSCLE_COLORS[ex?.muscle_group] || { bg: 'var(--br)', color: 'var(--mu)' }
            const isDone = checked[we.id]
            const isTimed = !!we.duration_seconds
            const timerActive = activeTimer === we.id
            const restActive = restingAfter === we.id

            return (
              <div key={we.id} style={{
                background: isDone ? 'rgba(199,228,92,.04)' : 'var(--s2)',
                border: `1px solid ${isDone ? 'rgba(199,228,92,.2)' : 'var(--br)'}`,
                borderRadius: 14, padding: 16,
                transition: 'all .2s',
                opacity: mainLocked ? 0.42 : isDone ? 0.75 : 1,
              }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ width: 26, height: 26, background: isDone ? 'rgba(199,228,92,.15)' : 'rgba(199,228,92,.08)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: 'var(--ac)', flexShrink: 0, marginTop: 1 }}>
                    {isDone ? '✓' : i + 1}
                  </div>

                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                      <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--tx)', textDecoration: isDone ? 'line-through' : 'none', opacity: isDone ? 0.6 : 1 }}>{ex?.name}</span>
                      <span style={{ padding: '2px 8px', borderRadius: 20, fontSize: 11, fontWeight: 500, background: c.bg, color: c.color }}>{ex?.muscle_group}</span>
                    </div>

                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ac)', marginBottom: 6 }}>
                      {formatWork(we)}
                    </div>

                    <div style={{ fontSize: 13, color: 'var(--mu)', lineHeight: 1.6, marginBottom: isTimed && !isDone && !mainLocked ? 10 : 0 }}>
                      {ex?.description}
                    </div>
                    <ExerciseMedia exercise={ex} compact disabled={mainLocked} />

                    {isTimed && !isDone && !mainLocked && (
                      <>
                        {timerActive ? (
                          <ExerciseTimer
                            duration={we.duration_seconds}
                            onDone={() => {
                              setActiveTimer(null)
                              setRestingAfter(we.id)
                            }}
                          />
                        ) : (
                          <button onClick={() => setActiveTimer(we.id)} style={{
                            marginTop: 8, padding: '8px 16px', background: 'rgba(199,228,92,.1)', border: '1px solid rgba(199,228,92,.25)', borderRadius: 8, color: 'var(--ac)', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                          }}>
                            ▶ Start {we.duration_seconds}s timer
                          </button>
                        )}

                        {restActive && (
                          <RestTimer
                            seconds={we.rest_seconds}
                            onDone={() => setRestingAfter(null)}
                          />
                        )}
                      </>
                    )}
                  </div>

                  {mainLocked ? (
                    <div style={{ width: 22, height: 22, borderRadius: 6, background: 'var(--br)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: 11, color: 'var(--mu)' }}>🔒</div>
                  ) : (
                    <button type="button" aria-pressed={!!isDone} aria-label={`${ex?.name} done`} onClick={() => toggleCheck(we.id)} style={{ width: 44, height: 44, margin: -9, padding: 9, background: 'none', border: 'none', flexShrink: 0 }}><span style={{
                      width: 26, height: 26, borderRadius: 8,
                      background: isDone ? 'var(--ac)' : 'transparent',
                      border: `2px solid ${isDone ? 'var(--ac)' : 'var(--br2)'}`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 14, color: 'var(--ac-ink)', transition: 'all .15s',
                    }}>
                      {isDone ? '✓' : ''}
                    </span></button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {showFeedback && (
        <FeedbackForm {...feedback} />
      )}
    </>
  )
}

