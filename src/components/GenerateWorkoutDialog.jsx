import { useState } from 'react'
import { MUSCLE_GROUPS } from '../lib/programGenerator'
import { pickPrehab, prehabShortfall, previewWorkoutExercises, WORKOUT_GENERATOR_COUNTS } from '../lib/workoutGenerator'
import IncludePrehab from './IncludePrehab'
import { Button, Dialog } from './ui'

// Set the whole border: clearing borderColor alone would leave it black.
const choice = active => ({ minHeight: 44, ...(active && { color: 'var(--ac)', border: '1px solid var(--ac)', background: 'rgba(199,228,92,.12)' }) })

const partHeading = { fontSize: 13, fontWeight: 700, margin: '12px 0 6px' }

export default function GenerateWorkoutDialog({ pool, existingIds, onClose, onAdd }) {
  const [bodyParts, setBodyParts] = useState([])
  const [count, setCount] = useState(6)
  const [includePrehab, setIncludePrehab] = useState(false)
  const [preview, setPreview] = useState(null)
  const [skipped, setSkipped] = useState(new Set())
  const fullBody = bodyParts.length === MUSCLE_GROUPS.length
  const wanted = list => (list || []).filter(ex => !existingIds.has(ex.id) && !skipped.has(ex.id))
  const picks = wanted(preview?.picks)
  const prehab = wanted(preview?.prehab)

  function toggleGroup(group) {
    setBodyParts(parts => parts.includes(group) ? parts.filter(part => part !== group) : [...parts, group])
    setPreview(null)
  }
  function generate() {
    setSkipped(new Set())
    setPreview({
      ...previewWorkoutExercises({ pool, bodyParts, count, existingIds }),
      withPrehab: includePrehab, prehab: includePrehab ? pickPrehab({ pool, bodyParts, existingIds }) : [],
    })
  }
  function togglePick(id) {
    setSkipped(previous => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const pickRow = ex => (
    <label key={ex.id} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '6px 0', borderTop: '1px solid var(--br)' }}>
      <input type="checkbox" checked={!skipped.has(ex.id) && !existingIds.has(ex.id)} disabled={existingIds.has(ex.id)} onChange={() => togglePick(ex.id)}
        style={{ width: 18, height: 18, accentColor: 'var(--ac)', flexShrink: 0 }} />
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <strong style={{ display: 'block', fontSize: 13 }}>{ex.name}</strong>
        <span style={{ color: 'var(--mu2)', fontSize: 12 }}>{ex.muscle_group}{existingIds.has(ex.id) ? ' · Already in workout' : ''}</span>
      </span>
    </label>
  )

  return (
    <Dialog title="Generate by body part" subtitle="Pick exercises from your library. Nothing is saved here." onClose={onClose}
      footer={<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%' }}>
        <Button onClick={generate} disabled={!bodyParts.length} style={{ flex: '1 0 120px' }}>{preview ? 'Generate again' : 'Preview exercises'}</Button>
        <Button variant="primary" disabled={!picks.length && !prehab.length} onClick={() => onAdd(picks, prehab)} style={{ flex: '1 0 120px' }}>
          {prehab.length ? 'Add ' + (picks.length ? picks.length + ' + ' : '') + prehab.length + ' prehab' : picks.length ? 'Add ' + picks.length + ' to workout' : 'Add to workout'}
        </Button>
      </div>}>
      <div style={{ padding: '14px 16px', display: 'grid', gap: 16 }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <legend style={{ fontWeight: 700, marginBottom: 8 }}>Body parts</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Button aria-pressed={fullBody} style={choice(fullBody)}
              onClick={() => { setBodyParts(fullBody ? [] : [...MUSCLE_GROUPS]); setPreview(null) }}>
              Full body
            </Button>
            {MUSCLE_GROUPS.map(group => {
              const active = bodyParts.includes(group)
              return <Button key={group} aria-pressed={active} onClick={() => toggleGroup(group)} style={choice(active)}>{group}</Button>
            })}
          </div>
        </fieldset>
        <label style={{ display: 'grid', gap: 8, fontWeight: 700 }}>
          Exercises to add
          <select value={count} onChange={e => { setCount(Number(e.target.value)); setPreview(null) }}
            style={{ width: '100%', minHeight: 44, background: 'var(--s2)', color: 'var(--tx)', border: '1px solid var(--br2)', borderRadius: 8, padding: '0 10px', font: 'inherit' }}>
            {WORKOUT_GENERATOR_COUNTS.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <IncludePrehab checked={includePrehab} onChange={on => { setIncludePrehab(on); setPreview(null) }}>
          Up to 2 warm-ups for these body parts, added to Prehab first. Any already there stay.
        </IncludePrehab>
        {preview && (
          <section aria-label="Exercise preview">
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Preview</h3>
            <p role="status" style={{ fontSize: 13, color: 'var(--mu2)', margin: '0 0 8px' }}>
              {preview.missing
                ? 'Only ' + preview.picks.length + ' of ' + count + ' requested exercises match and are not already in the workout. ' + (fullBody ? 'Reduce the count, or add exercises to your library.' : 'Choose more body parts or reduce the count.')
                : 'Found ' + count + ' matching exercises. Uncheck any you want to leave out.'}
            </p>
            {preview.withPrehab && <h4 style={partHeading}>Main workout</h4>}
            {preview.picks.map(pickRow)}
            {preview.withPrehab && <>
              <h4 style={partHeading}>Prehab first</h4>
              <p role="status" style={{ fontSize: 13, color: 'var(--mu2)', margin: '0 0 8px' }}>
                {prehabShortfall(preview.prehab.length, pool) || 'Added to the Prehab first section. Any prehab already there stays.'}
              </p>
              {preview.prehab.map(pickRow)}
            </>}
          </section>
        )}
      </div>
    </Dialog>
  )
}
