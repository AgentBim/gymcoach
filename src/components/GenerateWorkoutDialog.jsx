import { useEffect, useRef, useState } from 'react'
import { MUSCLE_GROUPS } from '../lib/programGenerator'
import { fillPreview, pickPrehab, PREHAB_COUNT, prehabShortfall, previewWorkoutExercises, removeRows, rerollRows, toPreviewRow, WORKOUT_GENERATOR_COUNTS } from '../lib/workoutGenerator'
import IncludePrehab from './IncludePrehab'
import { Button, Chip, Dialog } from './ui'

// Set the whole border: clearing borderColor alone would leave it black.
const choice = active => ({ minHeight: 44, ...(active && { color: 'var(--ac)', border: '1px solid var(--ac)', background: 'rgba(199,228,92,.12)' }) })

const partHeading = { fontSize: 13, fontWeight: 700, margin: '12px 0 6px' }
const hint = { fontSize: 13, color: 'var(--mu2)', margin: '0 0 8px' }
const footerRow = { display: 'flex', alignItems: 'center', gap: 8 }

const exercises = n => n + ' exercise' + (n === 1 ? '' : 's')
const isPrehab = row => row.kind === 'prehab'
const sameParts = (a, b) => a.length === b.length && a.every(part => b.includes(part))
// Holding Enter would otherwise press the button again and again.
const pressOnce = e => { if (e.repeat && e.key === 'Enter') e.preventDefault() }

function addLabel(main, prehab) {
  const all = main + prehab > 1 ? 'Add all ' : 'Add '
  if (!main && !prehab) return 'Add to workout'
  return all + (prehab ? (main ? main + ' + ' : '') + prehab + ' prehab' : main + ' to workout')
}

// Everything in the preview gets added. Ticking rows only selects them, to
// re-roll or remove. Changing the options never takes anything out of the list.
export default function GenerateWorkoutDialog({ pool, onClose, onAdd, existingIds }) {
  const [bodyParts, setBodyParts] = useState([])
  const [count, setCount] = useState(6)
  const [includePrehab, setIncludePrehab] = useState(false)
  // Null until the first preview. Prehab rows stay here while prehab is off.
  const [rows, setRows] = useState(null)
  // How many prehab exercises to aim for: fewer once the coach removes some.
  const [prehabCount, setPrehabCount] = useState(PREHAB_COUNT)
  // The body parts the list was last picked from.
  const [rolledParts, setRolledParts] = useState([])
  const [news, setNews] = useState({ text: '', turn: 0 })
  // What the last re-roll or remove changed, for its Undo.
  const [before, setBefore] = useState(null)
  // Exercises swapped away or removed, by id, in the order they went.
  const dropped = useRef(new Map())
  const changedAt = useRef(-Infinity)
  const previewArea = useRef(null)

  const fullBody = bodyParts.length === MUSCLE_GROUPS.length
  const main = (rows || []).filter(row => !isPrehab(row))
  const prehab = includePrehab ? (rows || []).filter(isPrehab) : []
  const shown = [...main, ...prehab]
  const selected = shown.filter(row => row.selected)
  const over = main.length - count
  // Removing can leave a count too small to start a new preview from.
  const usualCount = WORKOUT_GENERATOR_COUNTS.includes(count) ? count : 6

  const say = text => setNews(previous => ({ text, turn: previous.turn + 1 }))
  const hasPreview = !!rows
  // The list starts below the choices, out of sight on a phone.
  useEffect(() => { if (hasPreview) previewArea.current?.scrollIntoView?.({ block: 'start' }) }, [hasPreview])

  // Pressing Re-roll 2 or Remove 2 clears the selection, so the next press would
  // mean the whole list. Ignore quick extra presses, each one restarting the wait.
  function tooSoon() {
    const now = performance.now(), soon = now - changedAt.current < 800
    changedAt.current = now
    return soon
  }

  function generate() {
    if (tooSoon()) return
    const { picks } = previewWorkoutExercises({ pool, bodyParts, count, existingIds })
    const warmups = includePrehab ? pickPrehab({ pool, bodyParts, existingIds }) : []
    setRows([...picks, ...warmups].map(ex => toPreviewRow(ex)))
    setPrehabCount(PREHAB_COUNT); setRolledParts(bodyParts); setBefore(null)
    say(picks.length || warmups.length ? 'Found ' + exercises(picks.length) + (warmups.length ? ' and ' + warmups.length + ' prehab.' : '.') : 'No matching exercises found.')
  }

  // Applies changed options to the list, then says what happened to it.
  function update(options, unchanged) {
    setBefore(null)
    if (!rows) return
    // With nothing listed there is nothing to keep, so start afresh.
    if (!shown.length) { setRows(null); say(''); return }
    const next = fillPreview({ rows, pool, bodyParts, count, includePrehab, prehabCount, existingIds, dropped: dropped.current, ...options })
    setRows(next.rows)
    const added = [next.main && exercises(next.main), next.prehab && next.prehab + ' prehab'].filter(Boolean).join(' and ')
    say(added ? 'Added ' + added + '. The rest of your list is unchanged.' : unchanged)
  }
  function changeParts(parts) {
    setBodyParts(parts)
    update({ bodyParts: parts }, parts.length ? 'Your list is unchanged. Re-roll to use the new body parts.' : 'Your list is unchanged. Choose a body part to re-roll.')
  }
  function changeCount(n) {
    setCount(n)
    update({ count: n }, main.length > n ? 'Nothing was removed. You have ' + (main.length - n) + ' more than ' + n + '.' : main.length === n ? 'Your list is unchanged.'
      : bodyParts.length ? 'No more matching exercises to add.' : 'Choose a body part to add more.')
  }
  function changePrehab(on) {
    setIncludePrehab(on)
    if (on) return update({ includePrehab: on }, rows?.some(isPrehab) ? 'Your prehab picks are back.' : 'No prehab to add.')
    setBefore(null)
    if (!rows?.some(isPrehab)) return
    if (!main.length) { setRows(null); setCount(usualCount); say(''); return }
    setRows(rows.map(row => isPrehab(row) ? { ...row, selected: false, fresh: false } : row))
    say('Prehab left out. Include it again to get the same picks back.')
  }

  function toggle(key) {
    setRows(rows.map(row => row.key === key ? { ...row, selected: !row.selected } : row))
  }
  function reroll() {
    if (tooSoon() && !selected.length) return
    const targets = selected.length ? selected : shown
    // New body parts would never appear if each swap matched the old ones.
    const { rows: next, swapped } = rerollRows({ rows, keys: new Set(targets.map(row => row.key)), pool, bodyParts, matchPart: sameParts(bodyParts, rolledParts), existingIds, dropped: dropped.current })
    const stuck = targets.length - swapped, stayed = shown.length - targets.length
    setBefore(swapped ? { rows, count, prehabCount, includePrehab, rolledParts } : null)
    setRows(next); setRolledParts(bodyParts)
    say(!swapped ? 'Nothing else matches, so your list is unchanged.'
      : stuck ? 'Re-rolled ' + swapped + ' of ' + targets.length + '. Nothing else matches for the other ' + (stuck === 1 ? 'one, so it stays.' : stuck + ', so they stay.')
        : 'Re-rolled ' + exercises(swapped) + '.' + (stayed ? ' The other ' + stayed + ' stayed.' : ''))
  }
  function remove() {
    if (!selected.length) return
    tooSoon()
    const gone = selected.filter(row => !isPrehab(row)).length, prehabLeft = prehab.length - (selected.length - gone)
    const empty = selected.length === shown.length
    setBefore({ rows, count, prehabCount, includePrehab, rolledParts })
    setRows(removeRows({ rows, keys: new Set(selected.map(row => row.key)), dropped: dropped.current }))
    if (empty) { setCount(usualCount); say('Removed everything.') }
    else {
      // The count follows, so what was removed isn't filled in again later.
      if (gone) setCount(Math.min(count, main.length - gone))
      if (gone < selected.length) {
        setPrehabCount(prehabLeft || PREHAB_COUNT)
        if (!prehabLeft) setIncludePrehab(false)
      }
      say('Removed ' + exercises(selected.length) + '.')
    }
    // Remove and its row of buttons go away with the last exercise.
    if (empty) previewArea.current?.focus({ preventScroll: true })
  }
  function undo() {
    setRows(before.rows); setCount(before.count); setPrehabCount(before.prehabCount)
    setIncludePrehab(before.includePrehab); setRolledParts(before.rolledParts); setBefore(null)
    tooSoon()
    say('Your list is back as it was.')
    // Undo's own button goes away.
    previewArea.current?.focus({ preventScroll: true })
  }

  const pickRow = ({ key, ex, note, fresh, selected: on }) => (
    <label key={key} className="pick-row" data-selected={on || undefined}>
      <input type="checkbox" checked={on} onChange={() => toggle(key)} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        <strong style={{ display: 'block', fontSize: 13 }}>{ex.name}</strong>
        <span style={{ display: 'block', color: 'var(--mu2)', fontSize: 12 }}>
          {ex.muscle_group}{bodyParts.length && !bodyParts.includes(ex.muscle_group) ? ' · No longer a chosen body part' : ''}
        </span>
        {note && <span style={{ display: 'block', fontSize: 12, color: '#E7A23E' }}>{note}</span>}
      </span>
      {fresh && <Chip tone="accent">New</Chip>}
    </label>
  )

  const summary = !shown.length && before ? 'Your list is empty. Undo brings it back, or preview new exercises.'
    : !bodyParts.length ? 'Choose a body part to re-roll. Your list stays as it is.'
      : over < 0 ? 'Only ' + main.length + ' of ' + count + ' requested exercises match and are not already in the workout. ' + (fullBody ? 'Reduce the count, or add exercises to your library.' : 'Choose more body parts or reduce the count.')
        : over > 0 ? 'You have ' + main.length + ' here, more than the ' + count + ' you chose. All of them get added unless you select ' + over + ' and remove ' + (over === 1 ? 'it.' : 'them.')
          : 'Everything here gets added. Select any you want to re-roll or remove.'
  const counts = WORKOUT_GENERATOR_COUNTS.includes(count) ? WORKOUT_GENERATOR_COUNTS : [count, ...WORKOUT_GENERATOR_COUNTS]

  return (
    <Dialog title="Generate by body part" subtitle="Pick exercises from your library. Nothing is saved here." onClose={onClose} pinFooter
      footer={<div style={{ display: 'grid', gap: 8, width: '100%' }}>
        <div style={{ ...footerRow, minHeight: before ? 44 : 0 }}>
          {/* The space makes a repeated message count as new, so it is read out again. */}
          <p role="status" style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>{news.text}{news.text && news.turn % 2 ? '\u00a0' : ''}</p>
          {before && <Button onKeyDown={pressOnce} onClick={undo} style={{ minHeight: 44, minWidth: 44, border: 'none', color: 'var(--ac)' }}>Undo</Button>}
        </div>
        {/* These keep their places when the selection changes, so nothing moves under a finger. */}
        <div style={footerRow}>
          {shown.length > 0 && <p role="status" style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 13, fontWeight: 700, lineHeight: 1.3 }}>{selected.length} of {shown.length} selected</p>}
          {shown.length > 0 && <Button aria-disabled={!selected.length || undefined} onKeyDown={pressOnce} onClick={remove}
            style={{ minHeight: 44, minWidth: 84, padding: '0 8px', ...(!selected.length && { opacity: 0.5, cursor: 'default' }) }}>
            {selected.length ? 'Remove ' + selected.length : 'Remove'}
          </Button>}
          <Button key="roll" onKeyDown={pressOnce} onClick={shown.length ? reroll : generate} disabled={!bodyParts.length}
            style={{ minHeight: 44, minWidth: 108, padding: '0 8px', ...(!shown.length && { flex: 1 }) }}>
            {!shown.length ? 'Preview exercises' : selected.length ? 'Re-roll ' + selected.length : 'Re-roll all ' + shown.length}
          </Button>
        </div>
        <Button variant="primary" disabled={!shown.length} onClick={() => onAdd(main.map(row => row.ex), prehab.map(row => row.ex))} style={{ minHeight: 44 }}>
          {addLabel(main.length, prehab.length)}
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
            {counts.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <IncludePrehab checked={includePrehab} onChange={changePrehab}>
          Up to 2 warm-ups for these body parts, added to Prehab first. Any already there stay.
        </IncludePrehab>
        {rows && (
          <section ref={previewArea} tabIndex={-1} aria-label="Exercise preview" style={{ scrollMarginTop: 14, outline: 'none' }}>
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Preview</h3>
            <p style={hint}>{summary}</p>
            {includePrehab && main.length > 0 && <h4 style={partHeading}>Main workout</h4>}
            {main.map(pickRow)}
            {includePrehab && (shown.length > 0 || !before) && <>
              <h4 style={partHeading}>Prehab first</h4>
              <p style={hint}>{(prehab.length < prehabCount && prehabShortfall(prehab.length, pool)) || 'Added to the Prehab first section. Any prehab already there stays.'}</p>
              {prehab.map(pickRow)}
            </>}
          </section>
        )}
      </div>
    </Dialog>
  )
}
