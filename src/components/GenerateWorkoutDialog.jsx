import { useState } from 'react'
import { MUSCLE_GROUPS } from '../lib/programGenerator'
import { previewWorkoutExercises, WORKOUT_GENERATOR_COUNTS } from '../lib/workoutGenerator'
import { Button, Dialog } from './ui'

// Set the whole border: clearing borderColor alone would leave it black.
const choice = active => ({ minHeight: 44, ...(active && { color: 'var(--ac)', border: '1px solid var(--ac)', background: 'rgba(199,228,92,.12)' }) })

export default function GenerateWorkoutDialog({ pool, existingIds, onClose, onAdd }) {
  const [bodyParts, setBodyParts] = useState([])
  const [count, setCount] = useState(6)
  const [preview, setPreview] = useState(null)
  const [skipped, setSkipped] = useState(new Set())
  const fullBody = bodyParts.length === MUSCLE_GROUPS.length
  const picks = (preview?.picks || []).filter(ex => !existingIds.has(ex.id) && !skipped.has(ex.id))

  function toggleGroup(group) {
    setBodyParts(parts => parts.includes(group) ? parts.filter(part => part !== group) : [...parts, group])
    setPreview(null)
  }
  function generate() {
    setSkipped(new Set())
    setPreview(previewWorkoutExercises({ pool, bodyParts, count, existingIds }))
  }
  function togglePick(id) {
    setSkipped(previous => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  return (
    <Dialog title="Generate by body part" subtitle="Pick strength exercises from your library. Nothing is saved here." onClose={onClose}
      footer={<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%' }}>
        <Button onClick={generate} disabled={!bodyParts.length} style={{ flex: '1 0 120px' }}>{preview ? 'Generate again' : 'Preview exercises'}</Button>
        <Button variant="primary" disabled={!picks.length} onClick={() => onAdd(picks)} style={{ flex: '1 0 120px' }}>
          {picks.length ? 'Add ' + picks.length + ' to workout' : 'Add to workout'}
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
        {preview && (
          <section aria-label="Exercise preview">
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Preview</h3>
            <p role="status" style={{ fontSize: 13, color: 'var(--mu2)', margin: '0 0 8px' }}>
              {preview.missing
                ? 'Only ' + preview.picks.length + ' of ' + count + ' requested exercises match and are not already in the workout. ' + (fullBody ? 'Reduce the count, or add exercises to your library.' : 'Choose more body parts or reduce the count.')
                : 'Found ' + count + ' matching exercises. Uncheck any you want to leave out.'}
            </p>
            {preview.picks.map(ex => (
              <label key={ex.id} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '6px 0', borderTop: '1px solid var(--br)' }}>
                <input type="checkbox" checked={!skipped.has(ex.id) && !existingIds.has(ex.id)} disabled={existingIds.has(ex.id)} onChange={() => togglePick(ex.id)}
                  style={{ width: 18, height: 18, accentColor: 'var(--ac)', flexShrink: 0 }} />
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <strong style={{ display: 'block', fontSize: 13 }}>{ex.name}</strong>
                  <span style={{ color: 'var(--mu2)', fontSize: 12 }}>{ex.muscle_group}{existingIds.has(ex.id) ? ' · Already in workout' : ''}</span>
                </span>
              </label>
            ))}
          </section>
        )}
      </div>
    </Dialog>
  )
}
