import { useEffect, useRef, useState } from 'react'
import { MUSCLE_GROUPS } from '../lib/programGenerator'
import { fillPreview, pickPrehab, prehabShortfall, previewWorkoutExercises, rerollRows, toPreviewRow, WORKOUT_GENERATOR_COUNTS } from '../lib/workoutGenerator'
import IncludePrehab from './IncludePrehab'
import { Button, Dialog } from './ui'

// Set the whole border: clearing borderColor alone would leave it black.
const choice = active => ({ minHeight: 44, ...(active && { color: 'var(--ac)', border: '1px solid var(--ac)', background: 'rgba(199,228,92,.12)' }) })

const partHeading = { fontSize: 13, fontWeight: 700, margin: '12px 0 6px' }
const hint = { fontSize: 13, color: 'var(--mu2)', margin: '0 0 8px' }
const footerButton = { flex: '1 0 120px', minHeight: 44, padding: '0 8px' }

const exercises = n => n + ' exercise' + (n === 1 ? '' : 's')
const isPrehab = row => row.kind === 'prehab'
const sameParts = (a, b) => a.length === b.length && a.every(part => b.includes(part))
// Holding Enter would otherwise press the button again and again.
const pressOnce = e => { if (e.repeat && e.key === 'Enter') e.preventDefault() }

// Once there is a preview, nothing in it goes away unless the coach asks:
// changing the options only adds what is missing, or drops unticked extras.
export default function GenerateWorkoutDialog({ pool, existingIds, onClose, onAdd }) {
  const [bodyParts, setBodyParts] = useState([])
  const [count, setCount] = useState(6)
  const [includePrehab, setIncludePrehab] = useState(false)
  // Null until the first preview. Prehab rows stay here while prehab is off.
  const [rows, setRows] = useState(null)
  // The body parts the list was last picked from.
  const [rolledParts, setRolledParts] = useState([])
  const [news, setNews] = useState({ text: '', turn: 0 })
  // Exercises swapped away, by id, in the order they went.
  const dropped = useRef(new Map())
  const keptAt = useRef(-Infinity)
  const previewArea = useRef(null)

  const fullBody = bodyParts.length === MUSCLE_GROUPS.length
  const main = (rows || []).filter(row => !isPrehab(row))
  const prehab = includePrehab ? (rows || []).filter(isPrehab) : []
  const shown = [...main, ...prehab]
  const ticked = row => row.on && !existingIds.has(row.ex.id)
  const picks = main.filter(ticked).map(row => row.ex)
  const prehabPicks = prehab.filter(ticked).map(row => row.ex)
  const unticked = shown.filter(row => !ticked(row))
  const targets = unticked.length ? unticked : shown
  const partsChanged = !sameParts(bodyParts, rolledParts)

  const say = text => setNews(previous => ({ text, turn: previous.turn + 1 }))
  const hasPreview = !!rows
  // The list starts below the choices, out of sight on a phone.
  useEffect(() => { if (hasPreview) previewArea.current?.scrollIntoView?.({ block: 'start' }) }, [hasPreview])

  function generate() {
    const { picks: found } = previewWorkoutExercises({ pool, bodyParts, count, existingIds })
    const warmups = includePrehab ? pickPrehab({ pool, bodyParts, existingIds }) : []
    setRows([...found, ...warmups].map(toPreviewRow))
    setRolledParts(bodyParts)
    say(found.length || warmups.length ? 'Found ' + exercises(found.length) + (warmups.length ? ' and ' + warmups.length + ' prehab.' : '.') : 'No matching exercises found.')
  }

  // Applies changed options to the list, then says what happened to it.
  function update(options, unchanged) {
    if (!rows) return
    const next = fillPreview({ rows, pool, bodyParts, count, includePrehab, existingIds, dropped: dropped.current, ...options })
    setRows(next.rows)
    const added = [next.main && exercises(next.main), next.prehab && next.prehab + ' prehab'].filter(Boolean).join(' and ')
    say(added ? 'Added ' + added + '. The rest of your list is unchanged.' : next.removed ? 'Removed ' + next.removed + ' unticked.' : unchanged)
  }
  function changeParts(parts) {
    setBodyParts(parts)
    update({ bodyParts: parts }, parts.length ? 'Your list is unchanged. Re-roll to use the new body parts.' : 'Your list is unchanged. Choose a body part to re-roll.')
  }
  function changeCount(n) {
    setCount(n)
    update({ count: n }, main.length > n ? 'Ticked exercises stay. Untick any you don’t want.' : main.length === n ? 'Your list is unchanged.'
      : bodyParts.length ? 'No more matching exercises to add.' : 'Choose a body part to add more.')

  }
  function changePrehab(on) {
    setIncludePrehab(on)
    if (on) update({ includePrehab: on }, rows?.some(isPrehab) ? 'Your prehab picks are back.' : 'No prehab to add.')
    else if (rows?.some(isPrehab)) say('Prehab left out. Include it again to get the same picks back.')
  }

  function toggle(key) {
    setRows(rows.map(row => row.key === key ? { ...row, on: !row.on } : row))
  }
  function reroll(chosen, matchPart) {
    const next = rerollRows({ rows, keys: new Set(chosen.map(row => row.key)), pool, bodyParts, matchPart, existingIds, dropped: dropped.current })
    setRows(next.rows)
    return next
  }
  function rerollOne(row) {
    const { rows: next, swapped } = reroll([row], true)
    const now = next.find(other => other.key === row.key)
    say(swapped ? 'Swapped ' + row.ex.name + ' for ' + now.ex.name + '.' : row.ex.name + ' stays. ' + now.note)
  }
  function rerollMany() {
    // Re-rolling the unticked ones ticks everything, so this same button now
    // re-rolls all. A double tap must not throw away what was just kept.
    if (!unticked.length && performance.now() - keptAt.current < 800) return
    if (unticked.length) keptAt.current = performance.now()
    // New body parts would never appear if each swap matched the old ones.
    const { swapped } = reroll(targets, !partsChanged)
    const stuck = targets.length - swapped
    setRolledParts(bodyParts)
    say(!swapped ? 'No other matching exercises are left, so your list is unchanged.'
      : stuck ? 'Re-rolled ' + swapped + ' of ' + targets.length + '. Nothing else matches for the other ' + (stuck === 1 ? 'one, so it stays.' : stuck + ', so they stay.')
        : 'Re-rolled ' + exercises(swapped) + '.' + (shown.length > swapped ? ' The other ' + (shown.length - swapped) + ' stayed.' : ''))
  }

  const pickRow = row => {
    const { key, ex, note } = row
    const inWorkout = existingIds.has(ex.id)
    return (
      <div key={key} style={{ borderTop: '1px solid var(--br)', padding: '4px 0' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, flex: 1, minWidth: 0 }}>
            <input type="checkbox" checked={ticked(row)} disabled={inWorkout} onChange={() => toggle(key)}
              style={{ width: 18, height: 18, accentColor: 'var(--ac)', flexShrink: 0 }} />
            <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <strong style={{ display: 'block', fontSize: 13 }}>{ex.name}</strong>
              <span style={{ color: 'var(--mu2)', fontSize: 12 }}>
                {ex.muscle_group}{inWorkout ? ' · Already in workout' : bodyParts.length && !bodyParts.includes(ex.muscle_group) ? ' · No longer a chosen body part' : ''}
              </span>
            </span>
          </label>
          <Button aria-label={'Re-roll ' + ex.name} aria-describedby={note ? key + '-note' : undefined} disabled={!bodyParts.length}
            onKeyDown={pressOnce} onClick={() => rerollOne(row)} style={{ minWidth: 44, minHeight: 44, padding: '0 12px', flexShrink: 0 }}>Re-roll</Button>
        </div>
        {note && <p id={key + '-note'} style={{ fontSize: 12, color: '#E7A23E', margin: '0 0 6px 28px' }}>{note}</p>}
      </div>
    )
  }

  const summary = !bodyParts.length ? 'Choose a body part to re-roll. Your list stays as it is.'
    : main.length < count ? 'Only ' + main.length + ' of ' + count + ' requested exercises match and are not already in the workout. ' + (fullBody ? 'Reduce the count, or add exercises to your library.' : 'Choose more body parts or reduce the count.')
      : main.length > count ? 'You have ' + main.length + ' here, more than the ' + count + ' you chose. Untick any you don’t want.'
        : 'Ticked exercises get added. Re-roll one, or untick several and re-roll them together.'

  return (
    <Dialog title="Generate by body part" subtitle="Pick exercises from your library. Nothing is saved here." onClose={onClose} pinFooter
      footer={<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%' }}>
        {/* The space makes a repeated message count as new, so it is read out again. */}
        <p role="status" style={{ flexBasis: '100%', margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>{news.text}{news.text && news.turn % 2 ? '\u00a0' : ''}</p>
        <Button onKeyDown={pressOnce} onClick={shown.length ? rerollMany : generate} disabled={!bodyParts.length} style={footerButton}>
          {!shown.length ? 'Preview exercises' : unticked.length ? 'Re-roll ' + unticked.length + ' unticked' : 'Re-roll all ' + shown.length}
        </Button>
        <Button variant="primary" disabled={!picks.length && !prehabPicks.length} onClick={() => onAdd(picks, prehabPicks)} style={footerButton}>
          {prehabPicks.length ? 'Add ' + (picks.length ? picks.length + ' + ' : '') + prehabPicks.length + ' prehab' : picks.length ? 'Add ' + picks.length + ' to workout' : 'Add to workout'}
        </Button>
      </div>}>
      <div style={{ display: 'grid', gap: 16 }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <legend style={{ fontWeight: 700, marginBottom: 8 }}>Body parts</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Button aria-pressed={fullBody} style={choice(fullBody)} onClick={() => changeParts(fullBody ? [] : [...MUSCLE_GROUPS])}>
              Full body
            </Button>
            {MUSCLE_GROUPS.map(group => {
              const active = bodyParts.includes(group)
              return <Button key={group} aria-pressed={active} style={choice(active)}
                onClick={() => changeParts(active ? bodyParts.filter(part => part !== group) : [...bodyParts, group])}>{group}</Button>
            })}
          </div>
        </fieldset>
        <label style={{ display: 'grid', gap: 8, fontWeight: 700 }}>
          Exercises to add
          <select value={count} onChange={e => changeCount(Number(e.target.value))}
            style={{ width: '100%', minHeight: 44, background: 'var(--s2)', color: 'var(--tx)', border: '1px solid var(--br2)', borderRadius: 8, padding: '0 10px', font: 'inherit' }}>
            {WORKOUT_GENERATOR_COUNTS.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <IncludePrehab checked={includePrehab} onChange={changePrehab}>
          Up to 2 warm-ups for these body parts, added to Prehab first. Any already there stay.
        </IncludePrehab>
        {rows && (
          <section ref={previewArea} aria-label="Exercise preview" style={{ scrollMarginTop: 14 }}>
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Preview</h3>
            <p style={hint}>{summary}</p>
            {includePrehab && <h4 style={partHeading}>Main workout</h4>}
            {main.map(pickRow)}
            {includePrehab && <>
              <h4 style={partHeading}>Prehab first</h4>
              <p style={hint}>{prehabShortfall(prehab.length, pool) || 'Added to the Prehab first section. Any prehab already there stays.'}</p>
              {prehab.map(pickRow)}
            </>}
          </section>
        )}
      </div>
    </Dialog>
  )
}
