import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useIsMobile } from '../hooks/useIsMobile'
import Layout from '../components/Layout'
import PlanTabs from '../components/PlanTabs'
import ExerciseMedia from '../components/ExerciseMedia'
import { hydrateExerciseMedia } from '../lib/exerciseMedia'
import UnsavedChanges from '../components/UnsavedChanges'
import { CollectionSkeleton, CollectionStatus } from '../components/CollectionLoading'
import { useCollectionLoad } from '../hooks/useCollectionLoad'
import GenerateWorkoutDialog from '../components/GenerateWorkoutDialog'
import RandomizeDialog from '../components/RandomizeDialog'
import QuickFillButton from '../components/QuickFillButton'
import { useUndoToast } from '../hooks/useUndoToast'
import { useQuickFillUndo } from '../hooks/useQuickFillUndo'
import { useSaveWarning } from '../hooks/useSaveWarning'
import WorkoutReach, { useWorkoutReach } from '../components/WorkoutReach'
import { MUSCLE_COLORS } from '../lib/theme'
import { Button, Card, Chip, Dialog, EmptyState, Icon, Label, Pill, PillRow, SearchBox } from '../components/ui'

const GROUPS = ['All', 'Arms', 'Back', 'Legs', 'Core', 'Shoulders']
const EMPTY_EXERCISES = []

const isTimed = it => !it.reps && !!it.duration_seconds
const amount = it => (isTimed(it) ? it.duration_seconds : it.reps)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const doseOf = (it, suffix = true) => `${it.sets} × ${amount(it) || '–'}${isTimed(it) && suffix ? 's' : ''}`
const countOf = n => `${n} exercise${n === 1 ? '' : 's'}`
const catOf = e => e.category || 'strength'

function toItem(ex) {
  return { exercise: ex, sets: ex.default_sets, reps: ex.default_reps || '', duration_seconds: ex.default_duration_seconds || '', rest_seconds: ex.default_rest_seconds }
}

const toPrehabItem = ex => ({ ...toItem(ex), sets: ex.default_sets || 2, rest_seconds: ex.default_rest_seconds || 20 })

// Rows as save_workout takes them.
const toRows = list => list.map((s, i) => ({
  exercise_id: s.exercise.id, position: i, sets: Number(s.sets) || 3,
  reps: s.reps ? Number(s.reps) : null, duration_seconds: s.duration_seconds ? Number(s.duration_seconds) : null,
  rest_seconds: Number(s.rest_seconds) || 0,
}))

function GroupChip({ g }) {
  const c = MUSCLE_COLORS[g] || { bg: 'var(--s2)', color: 'var(--mu2)' }
  return <span style={{ padding: '2px 9px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, background: c.bg, color: c.color, whiteSpace: 'nowrap' }}>{g}</span>
}

function Stepper({ label, value, onDown, onUp, unit, suffix = '' }) {
  const isMobile = useIsMobile(1279)
  const btn = { width: isMobile ? 44 : 32, height: isMobile ? 44 : 32, border: '1px solid var(--br2)', borderRadius: 8, background: 'transparent', color: 'var(--tx)', fontSize: 18, cursor: 'pointer', lineHeight: 1 }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
      <Label>{unit || label}</Label>
      <span role="group" aria-label={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <button type="button" aria-label={`Less ${label.toLowerCase()}`} onClick={onDown} style={btn}>−</button>
        <span style={{ minWidth: 40, textAlign: 'center', fontFamily: 'var(--mono)', fontSize: 14, fontWeight: 600 }}>{value || '–'}{value ? suffix : ''}</span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} onClick={onUp} style={btn}>+</button>
      </span>
    </div>
  )
}

// A successful creation promotes the URL without remounting the editor, so
// edits made while the request was in flight stay in this same draft.
export function WorkoutBuilderRoute() {
  const { id } = useParams()
  const { user } = useAuth()
  const location = useLocation()
  const creationKey = id ? location.state?.workoutCreationKey : location.key
  return <WorkoutBuilder key={`${user?.id}:${creationKey ? 'creation:' + creationKey : 'edit:' + id}`} />
}

export default function WorkoutBuilder() {
  const { id } = useParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const isMobile = useIsMobile(1279)
  const [params] = useSearchParams()
  const isPhone = useIsMobile()
  const incomingId = params.get('exercise')
  const initialized = useRef(false)
  const appliedIncoming = useRef(false)
  const [incomingError, setIncomingError] = useState('')


  const [workoutId, setWorkoutId] = useState(id || null)
  const [sourceProgram, setSourceProgram] = useState(null)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState([])
  const [prehab, setPrehab] = useState([])
  const [isAi, setIsAi] = useState(false)
  const [tab, setTab] = useState('strength')
  const [group, setGroup] = useState('All')
  const [query, setQuery] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // What a pressed Save still needs: 'name' or 'exercises'.
  const [needs, setNeeds] = useState(null)
  // Which Save was pressed, so its message appears beside it.
  const [saveSpot, setSaveSpot] = useState('bar')
  const [showGenerator, setShowGenerator] = useState(false)
  const [showRandomize, setShowRandomize] = useState(false)
  // The prehab rows the last Randomize added, so the next one can swap them
  // instead of piling up more. Saving makes them the coach's own.
  const randomPrehab = useRef([])
  // The rows last known to be stored, and whether a save is on its way.
  const storedRows = useRef({ main: [], prehab: [] })
  const sending = useRef(false)
  const nameInput = useRef(null)
  const mainHeading = useRef(null)
  const saveBar = useRef(null)
  const [restores, setRestores] = useState(0)
  const [saveBarHeight, setSaveBarHeight] = useState(0)
  const [libOpen, setLibOpen] = useState(false)
  const [expanded, setExpanded] = useState(null)
  const { toast, say, offer } = useUndoToast({
    // Phones and tablets keep Save fixed at the bottom; sit just above it. On
    // desktop, clear the bottom Save's message.
    bottomOffset: isMobile ? `calc(${saveBarHeight + (isPhone ? 75 : 10)}px + ${isPhone ? 'env(safe-area-inset-bottom)' : '0px'})` : error && saveSpot === 'bar' ? 170 : undefined,
  })
  const fillUndo = useQuickFillUndo({ offer, say, apply: draft => {
    change(() => { setSelected(draft.selected); setPrehab(draft.prehab); setExpanded(null) })
    setRestores(n => n + 1)
  } })
  // Undo's own button has gone, so give keyboard users somewhere to continue from.
  useEffect(() => { if (restores) mainHeading.current?.focus({ preventScroll: true }) }, [restores])
  const revision = useRef(0)
  const promotedId = useRef(null)
  const loadId = id === promotedId.current ? null : id
  const allowPromotion = useCallback(({ nextLocation, historyAction }) => !id && promotedId.current &&
    historyAction === 'REPLACE' && nextLocation.pathname === `/plan/workouts/${promotedId.current}/edit` &&
    nextLocation.state?.workoutCreationKey === location.key, [id, location.key])

  const loadExercises = useCallback(async signal => {
    const { data, error } = await supabase.from('exercises').select('*')
      .or('coach_id.is.null,coach_id.eq.' + user.id)
      .order('muscle_group').order('name').abortSignal(signal)
    if (error) throw error
    return hydrateExerciseMedia(data || [])
  }, [user.id])
  const exerciseLoad = useCollectionLoad(user.id, loadExercises, EMPTY_EXERCISES)
  const allExercises = exerciseLoad.data
  const loadWorkout = useCallback(async signal => {
    if (!loadId) return null
    const { data, error } = await supabase.from('workouts')
      .select('*, workout_exercises(*, exercises(*)), workout_prehab(*, exercises(*))')
      .eq('id', loadId).single().abortSignal(signal)
    if (error) throw error
    if (!data) throw new Error('Workout unavailable')
    const hydrated = await hydrateExerciseMedia([...(data.workout_exercises || []), ...(data.workout_prehab || [])].map(r => r.exercises).filter(Boolean))
    const byId = new Map(hydrated.map(e => [e.id, e]))
    const conv = rows => [...(rows || [])].sort((a, b) => a.position - b.position)
      .filter(r => r.exercises)
      .map(r => ({ exercise: byId.get(r.exercises.id) || r.exercises, sets: r.sets, reps: r.reps || '', duration_seconds: r.duration_seconds || '', rest_seconds: r.rest_seconds }))
    return { ...data, main: conv(data.workout_exercises), prehab: conv(data.workout_prehab) }
  }, [loadId])
  const workoutLoad = useCollectionLoad(user.id + ':' + (loadId || 'new'), loadWorkout, null)
  useEffect(() => {
    if (!workoutLoad.hasData || initialized.current) return
    initialized.current = true
    const data = workoutLoad.data
    if (!data) return
    setName(data.name)
    setIsAi(!!data.is_ai_generated)
    setSourceProgram(data.source_program_id || null)
    setSelected(data.main)
    setPrehab(data.prehab)
    storedRows.current = { main: data.workout_exercises || [], prehab: data.workout_prehab || [] }
    setSaved(true)
  }, [workoutLoad.hasData, workoutLoad.data])
  useEffect(() => {
    if (!incomingId || appliedIncoming.current || !workoutLoad.hasData || !exerciseLoad.hasData) return
    appliedIncoming.current = true
    const exercise = allExercises.find(e => e.id === incomingId)
    if (!exercise) { setIncomingError('That exercise is no longer available. Choose another from the library.'); return }
    const list = catOf(exercise) === 'prehab' ? 'prehab' : 'main'
    const existing = list === 'prehab' ? workoutLoad.data?.prehab : workoutLoad.data?.main
    if (existing?.some(it => it.exercise.id === incomingId)) { say(exercise.name + ' is already in this workout.'); return }
    ;(list === 'prehab' ? setPrehab : setSelected)(items => items.some(it => it.exercise.id === incomingId) ? items : [...items, toItem(exercise)])
    setDirty(true); setSaved(false)
    say(exercise.name + ' added. Save the workout to keep it.')
  }, [incomingId, workoutLoad.hasData, workoutLoad.data, exerciseLoad.hasData, allExercises])

  const change = fn => { revision.current++; fn(); setDirty(true); setSaved(false) }
  // The coach's own change to the exercises, which Quick fill's Undo must not drop unasked.
  const touch = fn => { fillUndo.touch(); change(fn) }

  const inMain = useMemo(() => new Set(selected.map(s => s.exercise.id)), [selected])
  const inPrehab = useMemo(() => new Set(prehab.map(s => s.exercise.id)), [prehab])
  const inWorkout = useMemo(() => new Set([...inMain, ...inPrehab]), [inMain, inPrehab])
  const q = query.trim().toLowerCase()
  const library = allExercises.filter(e =>
    (tab === 'strength' ? catOf(e) === 'strength' : catOf(e) === 'prehab') &&
    (group === 'All' || e.muscle_group === group) && (!q || e.name.toLowerCase().includes(q)))

  const groups = [...new Set(selected.map(s => s.exercise.muscle_group))]
  const suggest = allExercises.filter(e => catOf(e) === 'prehab' && groups.includes(e.muscle_group) && !inPrehab.has(e.id)).slice(0, 4)
  const secs = selected.reduce((a, it) => a + it.sets * (40 + it.rest_seconds), 0) + prehab.reduce((a, it) => a + it.sets * (30 + it.rest_seconds), 0)
  const minutes = Math.round(secs / 60)
  const ready = !!name.trim() && selected.length > 0 && workoutLoad.hasData && (!incomingId || exerciseLoad.hasData)

  function addFromLibrary(e) {
    if (tab === 'strength') { if (!inMain.has(e.id)) touch(() => setSelected(s => [...s, toItem(e)])) }
    else if (!inPrehab.has(e.id)) touch(() => setPrehab(s => [...s, toPrehabItem(e)]))
  }
  const patch = (idx, p, list = 'main') => touch(() => (list === 'main' ? setSelected : setPrehab)(s => s.map((it, i) => (i === idx ? { ...it, ...p } : it))))
  const move = (idx, dir) => touch(() => setSelected(s => {
    const j = idx + dir
    if (j < 0 || j >= s.length) return s
    const a = [...s]; [a[idx], a[j]] = [a[j], a[idx]]; return a
  }))
  const remove = (idx, list = 'main') => touch(() => (list === 'main' ? setSelected : setPrehab)(s => s.filter((_, i) => i !== idx)))
  function stepAmount(idx, it, dir) {
    const step = isTimed(it) ? 5 : 1
    const key = isTimed(it) ? 'duration_seconds' : 'reps'
    patch(idx, { [key]: clamp((Number(it[key]) || 0) + dir * step, 1, 120) })
  }

  function randomize(picks, prehabPicks) {
    setShowRandomize(false)
    if (!picks.length) return
    fillUndo.begin({ selected, prehab }, { random: true })
    change(() => {
      setSelected(picks.map(toItem)); setExpanded(null)
      if (!prehabPicks.length) return
      const kept = prehab.filter(it => !randomPrehab.current.includes(it))
      randomPrehab.current = prehabPicks.map(toPrehabItem)
      setPrehab([...kept, ...randomPrehab.current])
    })
    const added = prehabPicks.length ? ` Added ${prehabPicks.length} prehab.` : ''
    fillUndo.offerUndo((selected.length
      ? `Replaced ${countOf(selected.length)} with ${picks.length} random ${picks.length === 1 ? 'one' : 'ones'}.`
      : `Added ${picks.length} random ${picks.length === 1 ? 'exercise' : 'exercises'}.`) + added)
  }
  function addGenerated(picks, prehabPicks) {
    const added = picks.filter(ex => !inWorkout.has(ex.id))
    setShowGenerator(false)
    const addedPrehab = prehabPicks.filter(ex => !inWorkout.has(ex.id))
    if (!added.length && !addedPrehab.length) return
    fillUndo.begin({ selected, prehab })
    change(() => {
      setSelected(items => [...items, ...added.map(toItem)])
      setPrehab(items => [...items, ...addedPrehab.map(toPrehabItem)])
    })
    fillUndo.offerUndo('Added ' + [added.length && countOf(added.length), addedPrehab.length && addedPrehab.length + ' prehab'].filter(Boolean).join(' and ') + '. Save the workout to keep your changes.')
  }

  // Says what is missing, if anything, and reports whether the draft can be saved.
  function canSave() {
    const missing = !name.trim() ? 'name' : !selected.length ? 'exercises' : null
    setNeeds(missing)
    if (missing === 'name') nameInput.current?.focus()
    return !missing && ready
  }
  function save(spot) {
    if (sending.current || warning.checking || warning.asking) return
    setSaveSpot(spot); setError('')
    if (!canSave()) return
    if (workoutId) warning.check()
    else send()
  }
  async function send() {
    if (sending.current || !canSave()) return
    sending.current = true
    setSaving(true)
    const savingRevision = revision.current
    const rows = { main: toRows(selected), prehab: toRows(prehab) }
    const failed = message => { setError(message); fillUndo.offerAgain('Not saved. Your changes are still here.') }
    try {
      const { data, error: rpcError } = await supabase.rpc('save_workout', {
        p_workout_id: workoutId, p_name: name.trim(), p_is_ai_generated: isAi, p_exercises: rows.main, p_prehab: rows.prehab,
      })
      if (rpcError || !data) { failed('Could not save the workout. Your changes are still here. Please try again.'); return }
      storedRows.current = rows
      setWorkoutId(data)
      if (workoutId) reach.reload()
      const unchanged = savingRevision === revision.current
      setSaved(unchanged); setDirty(!unchanged)
      // What was saved is the new starting point; Undo can't reverse a save.
      fillUndo.forget(); randomPrehab.current = []
      say(unchanged ? `Saved ${name.trim()} · ${selected.length} exercises` : 'Saved earlier changes. Save again to keep your latest edits.')
      if (!workoutId) {
        promotedId.current = data
        navigate(`/plan/workouts/${data}/edit`, { replace: true, state: { workoutCreationKey: location.key } })
      }
    } catch { failed('Could not save the workout. Please try again.') } finally { sending.current = false; setSaving(false) }
  }
  const reach = useWorkoutReach(workoutId, user.id)
  const warning = useSaveWarning({
    workoutId, coachId: user.id, onSave: send,
    draft: () => ({ main: toRows(selected), prehab: toRows(prehab) }),
    baseline: () => storedRows.current,
    // The question may have outlasted Quick fill's Undo.
    onKeep: () => fillUndo.offerAgain('Not saved. Your changes are still here.'),
    hold: libOpen || showGenerator || showRandomize || !!fillUndo.dialog,
  })
  const busy = saving || warning.checking

  const backTo = sourceProgram ? `/plan/programs/${sourceProgram}` : '/plan/workouts'
  const backLabel = sourceProgram ? 'Program' : 'Workouts'
  const status = saved ? 'Saved' : ready ? 'Unsaved' : 'Draft'
  const statusTone = saved ? 'teal' : 'amber'

  const needsName = needs === 'name' && !name.trim()
  const saveProblem = error || (needs === 'exercises' && !selected.length ? 'Add at least one exercise to save.' : '')
  useLayoutEffect(() => { setSaveBarHeight(saveBar.current?.offsetHeight || 0) }, [saveProblem, saveSpot, isMobile, isPhone, workoutLoad.hasData])
  const problemAt = spot => saveProblem && saveSpot === spot && (
    <p role="alert" style={{ flexBasis: '100%', margin: 0, fontSize: 13, fontWeight: 600, color: '#E2695A', textAlign: spot === 'top' ? 'right' : undefined }}>{saveProblem}</p>
  )
  const saveButton = (spot, style) => (
    <Button variant="primary" onClick={() => save(spot)} disabled={!!incomingId && !exerciseLoad.hasData}
      aria-disabled={busy || undefined} style={busy ? { ...style, opacity: 0.5, cursor: 'default' } : style}>{saving ? 'Saving…' : warning.checking ? 'Checking…' : 'Save workout'}</Button>
  )
  const quickFill = centered => (
    <QuickFillButton mainCount={selected.length} centered={centered} disabled={!exerciseLoad.hasData || busy}
      onGenerate={() => setShowGenerator(true)} onRandomize={() => setShowRandomize(true)} />
  )

  // ── pieces ──
  const libraryList = (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderBottom: '1px solid var(--br)' }}>
        <div role="group" aria-label="Library" style={{ display: 'flex', gap: 8 }}>
          {[['strength', 'Strength'], ['prehab', 'Prehab']].map(([k, l]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setTab(k); setGroup('All') }}
              style={{ flex: 1, minHeight: 44, borderRadius: 8, border: `1px solid ${tab === k ? 'var(--ac)' : 'var(--br2)'}`, background: tab === k ? 'rgba(199,228,92,.12)' : 'transparent', color: tab === k ? 'var(--ac)' : 'var(--mu2)', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>{l}</button>
          ))}
        </div>
        <SearchBox value={query} onChange={setQuery} placeholder="Search exercises" label="Search exercises" />
        <PillRow label="Muscle group">{GROUPS.map(g => <Pill key={g} on={group === g} onClick={() => setGroup(g)}>{g}</Pill>)}</PillRow>
      </div>
      <div style={{ overflowY: 'auto', flex: 1, minHeight: 0, maxHeight: isMobile ? '48vh' : 'calc(100vh - 360px)' }}>
        <CollectionStatus name="exercises" loading={exerciseLoad.loading} error={exerciseLoad.error} onRetry={exerciseLoad.reload} />
        {exerciseLoad.loading && <CollectionSkeleton kind="exercises" mobile />}
        {exerciseLoad.hasData && library.length === 0 && <EmptyState title="No exercises match"><p>Try another name or clear your filters.</p><Button onClick={() => { setQuery(''); setGroup('All') }} style={{ marginTop: 12 }}>Clear filters</Button></EmptyState>}
        {library.map(e => {
          const has = tab === 'strength' ? inMain.has(e.id) : inPrehab.has(e.id)
          return (
            <div key={e.id}>
            <button type="button" onClick={() => addFromLibrary(e)} aria-label={`${has ? 'Already added: ' : 'Add '}${e.name}`}
              style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, minHeight: 56, padding: '8px 14px', border: 'none', borderTop: '1px solid var(--br)', background: 'transparent', color: has ? 'var(--mu)' : 'var(--tx)', textAlign: 'left', cursor: has ? 'default' : 'pointer' }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{e.name}</span>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 3 }}><GroupChip g={e.muscle_group} /><span style={{ fontSize: 12, color: 'var(--mu)' }}>{e.default_sets} × {e.default_reps || (e.default_duration_seconds ? e.default_duration_seconds + 's' : '–')} · rest {e.default_rest_seconds}s</span></span>
              </span>
              <Icon name={has ? 'check' : 'plus'} size={18} style={{ color: has ? 'var(--ac)' : 'var(--mu2)' }} />
            </button>
            <ExerciseMedia exercise={e} compact />
            </div>
          )
        })}
      </div>
    </>
  )

  const mainCard = (
    <Card>
      <div style={{ display: 'flex', alignItems: isPhone ? 'center' : 'baseline', justifyContent: 'space-between', padding: '14px 16px' }}>
        <h2 ref={mainHeading} tabIndex={-1} style={{ fontSize: 16, fontWeight: 700, outline: 'none' }}>Main workout</h2>
        {/* Phones have no room for a labelled Quick fill beside the name, and show the count above. */}
        {isPhone && selected.length > 0 ? quickFill() : <Label>{selected.length} exercises</Label>}
      </div>
      {selected.length === 0 && <EmptyState title="Nothing here yet">
        <p>{isMobile ? 'Add exercises, or let Quick fill pick some.' : 'Pick exercises from the library, or let Quick fill pick some.'}</p>
        <div style={{ marginTop: 12 }}>{quickFill(true)}</div>
      </EmptyState>}
      {selected.map((it, i) => {
        const open = !isMobile || expanded === i
        return (
          <div key={it.exercise.id + i} style={{ borderTop: '1px solid var(--br)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px' }}>
              <span style={{ width: 24, height: 24, borderRadius: 7, background: 'var(--s2)', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700, color: 'var(--mu2)', flexShrink: 0 }}>{i + 1}</span>
              <button type="button" onClick={() => isMobile && setExpanded(expanded === i ? null : i)} aria-expanded={isMobile ? open : undefined}
                style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10, background: 'none', border: 'none', color: 'var(--tx)', textAlign: 'left', cursor: isMobile ? 'pointer' : 'default', padding: 0, minHeight: isMobile ? 44 : 0 }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 14.5, fontWeight: 600 }}>{it.exercise.name}</span>
                  {isMobile && <span style={{ display: 'block', fontSize: 12.5, color: 'var(--mu2)', marginTop: 2 }}>{doseOf(it)}</span>}
                </span>
                <GroupChip g={it.exercise.muscle_group} />
                {isMobile && <Icon name="down" size={16} style={{ color: 'var(--mu)', transform: open ? 'rotate(180deg)' : 'none' }} />}
              </button>
              {!isMobile && (
                <>
                  <button type="button" aria-label={`Move ${it.exercise.name} up`} onClick={() => move(i, -1)} style={iconBtn}><Icon name="down" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
                  <button type="button" aria-label={`Move ${it.exercise.name} down`} onClick={() => move(i, 1)} style={iconBtn}><Icon name="down" size={16} /></button>
                  <button type="button" aria-label={`Remove ${it.exercise.name}`} onClick={() => remove(i)} style={iconBtn}><Icon name="close" size={16} /></button>
                </>
              )}
            </div>
            {open && <ExerciseMedia exercise={it.exercise} compact />}
            {open && (
              <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', padding: '0 16px 14px 50px', alignItems: 'flex-end' }}>
                <Stepper label="Sets" value={it.sets} onDown={() => patch(i, { sets: clamp(it.sets - 1, 1, 10) })} onUp={() => patch(i, { sets: clamp(it.sets + 1, 1, 10) })} />
                <Stepper label={isTimed(it) ? 'Seconds' : 'Reps'} unit={isTimed(it) ? 'Secs' : 'Reps'} value={amount(it)} onDown={() => stepAmount(i, it, -1)} onUp={() => stepAmount(i, it, 1)} />
                <Stepper label="Rest seconds" unit="Rest" value={it.rest_seconds} suffix="s" onDown={() => patch(i, { rest_seconds: clamp(it.rest_seconds - 15, 0, 300) })} onUp={() => patch(i, { rest_seconds: clamp(it.rest_seconds + 15, 0, 300) })} />
                {isMobile && (
                  <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                    <Button onClick={() => move(i, -1)} aria-label="Move up">Up</Button><Button onClick={() => move(i, 1)} aria-label="Move down">Down</Button>
                    <Button variant="danger" onClick={() => remove(i)}>Remove</Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
      {isMobile && (
        <div style={{ padding: 12, borderTop: '1px solid var(--br)' }}>
          <Button icon="plus" onClick={() => { setTab('strength'); setLibOpen(true) }} style={{ width: '100%' }}>Add exercises</Button>
        </div>
      )}
    </Card>
  )

  const prehabCard = (
    <Card>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', padding: '14px 16px', gap: 10 }}>
        <div><h2 style={{ fontSize: 16, fontWeight: 700 }}>Prehab first</h2><p style={{ fontSize: 12.5, color: 'var(--mu2)', marginTop: 2 }}>Athletes do these before the main workout.</p></div>
        {!isMobile && <Label>{prehab.length} added</Label>}
        {isMobile && <Button size="sm" icon="plus" onClick={() => { setTab('prehab'); setLibOpen(true) }}>Add</Button>}
      </div>
      {prehab.map((it, i) => (
        <div key={it.exercise.id + i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px', borderTop: '1px solid var(--br)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{it.exercise.name}</span>
            <ExerciseMedia exercise={it.exercise} compact />
            <span style={{ display: 'block', fontSize: 12.5, color: 'var(--mu2)' }}>{doseOf(it)} · rest {it.rest_seconds}s</span>
          </div>
          <button type="button" aria-label={`Remove ${it.exercise.name}`} onClick={() => remove(i, 'prehab')} style={iconBtn}><Icon name="close" size={16} /></button>
        </div>
      ))}
      {suggest.length > 0 && (
        <div style={{ padding: '12px 16px', borderTop: '1px solid var(--br)' }}>
          <Label style={{ marginBottom: 8 }}>Suggested for {groups.join(' and ') || 'this workout'}</Label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {suggest.map(e => (
              <button key={e.id} type="button" onClick={() => touch(() => setPrehab(s => [...s, toPrehabItem(e)]))}
                style={{ minHeight: isMobile ? 44 : 32, padding: '0 12px', border: '1px solid var(--br2)', borderRadius: 16, background: 'transparent', color: 'var(--tx)', fontSize: 12.5, cursor: 'pointer' }}>+ {e.name}</button>
            ))}
          </div>
        </div>
      )}
    </Card>
  )

  const footerBar = (
    <Card style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      {problemAt('bar')}
      <div style={{ flex: 1, minWidth: 200 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600 }}>{selected.length} exercises · {prehab.length} prehab · about {minutes} min</div>
        <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>{groups.map(g => <GroupChip key={g} g={g} />)}</div>
      </div>
      <Link to={backTo} style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--mu2)', padding: '0 8px' }}>Cancel</Link>
      {saveButton('bar')}
    </Card>
  )

  if (!workoutLoad.hasData) return <Layout><PlanTabs /><div style={{ padding: 24 }}>
    <h1 style={{ fontFamily: 'var(--font-head)', fontSize: 36 }}>Workout</h1>
    <CollectionStatus name="workout" loading={workoutLoad.loading} error={workoutLoad.error} onRetry={workoutLoad.reload} />
    {workoutLoad.loading && <CollectionSkeleton kind="workouts" mobile />}
  </div></Layout>

  return (
    <Layout>
      <UnsavedChanges dirty={dirty} saving={busy} suspended={warning.asking} allowNavigation={allowPromotion} />
      <PlanTabs />
      <div style={{ padding: isMobile ? '14px 16px 120px' : '24px 36px 36px', display: 'flex', flexDirection: 'column', gap: isMobile ? 12 : 16 }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {!isMobile && <Link to={backTo} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12.5, color: 'var(--mu2)', marginBottom: 4 }}><Icon name="back" size={14} />{backLabel}</Link>}
            <input ref={nameInput} aria-label="Workout name" aria-invalid={needsName || undefined} aria-describedby={needsName ? 'workout-name-problem' : undefined}
              placeholder="Name this workout" value={name} onChange={e => change(() => setName(e.target.value))}
              style={{ width: '100%', background: 'transparent', border: 'none', borderBottom: `2px solid ${needsName ? '#E2695A' : 'transparent'}`, outline: 'none', color: 'var(--tx)', fontFamily: 'var(--font-head)', fontSize: isMobile ? 26 : 36, fontWeight: 800, letterSpacing: '-.01em' }} />
            {needsName && <p id="workout-name-problem" role="alert" style={{ fontSize: 13, fontWeight: 600, color: '#E2695A', marginTop: 4 }}>Name this workout to save it.</p>}
          </div>
          <Chip tone={statusTone}>{status}</Chip>
          {!isPhone && quickFill()}
          {!isMobile && saveButton('top')}
          {!isMobile && problemAt('top')}
        </header>

        {isMobile && <div style={{ fontSize: 12.5, color: 'var(--mu2)' }}>{selected.length} exercises · {prehab.length} prehab · about {minutes} min</div>}

        {workoutId && <WorkoutReach reach={reach} />}

        {saved && workoutId && dirty === false && (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 14px', borderRadius: 12, border: '1px solid rgba(79,184,138,.35)', background: 'rgba(79,184,138,.08)', fontSize: 13 }}>
            <span style={{ flex: 1 }}>{sourceProgram ? 'Saved. This workout belongs to its program.' : reach.data?.reached.length ? 'Saved to your workouts.' : 'Saved to your workouts. Assign it to athletes from the Workouts list or inside a program.'}</span>
            <Link to={backTo} style={{ color: 'var(--ac)', fontWeight: 600 }}>Back to {sourceProgram ? 'program' : 'Workouts'}</Link>
          </div>
        )}
        {incomingError && <p role="alert">{incomingError}</p>}
        {incomingId && !exerciseLoad.hasData && <CollectionStatus name="selected exercise" loading={exerciseLoad.loading} error={exerciseLoad.error} onRetry={exerciseLoad.reload} />}

        <div style={{ display: 'flex', gap: 18, alignItems: 'flex-start' }}>
          {!isMobile && <Card style={{ width: 380, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'sticky', top: 16 }}>{libraryList}</Card>}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {mainCard}
            {prehabCard}
            {!isMobile && footerBar}
          </div>
        </div>
      </div>

      {isMobile && (
        <div ref={saveBar} style={{ position: 'fixed', flexWrap: 'wrap', left: isPhone ? 0 : 220, right: 0, bottom: isPhone ? 'calc(65px + env(safe-area-inset-bottom))' : 0, zIndex: 90, display: 'flex', gap: 10, padding: '10px 16px', background: 'var(--s1)', borderTop: '1px solid var(--br)' }}>
          {problemAt('bar')}
          <Button onClick={() => navigate(backTo)} style={{ flex: 1 }}>Cancel</Button>
          {saveButton('bar', { flex: 2 })}
        </div>
      )}

      {isMobile && libOpen && (
        <Dialog title="Exercise library" onClose={() => setLibOpen(false)} footer={<Button variant="primary" onClick={() => setLibOpen(false)} style={{ width: '100%' }}>Done · {selected.length} in workout</Button>}>
          <div style={{ margin: '0 -16px', display: 'flex', flexDirection: 'column' }}>{libraryList}</div>
        </Dialog>
      )}

      {showGenerator && <GenerateWorkoutDialog pool={allExercises} existingIds={inWorkout} onClose={() => setShowGenerator(false)} onAdd={addGenerated} />}
      {showRandomize && <RandomizeDialog pool={allExercises} mainCount={selected.length} prehabIds={inPrehab}
        filledPrehab={new Set(prehab.filter(it => randomPrehab.current.includes(it)).map(it => it.exercise.id))} onClose={() => setShowRandomize(false)} onConfirm={randomize} />}
      {fillUndo.dialog}
      {warning.dialog}
      {toast}
    </Layout>
  )
}

const iconBtn = { width: 44, height: 44, display: 'grid', placeItems: 'center', border: '1px solid var(--br)', borderRadius: 8, background: 'transparent', color: 'var(--mu2)', cursor: 'pointer' }
