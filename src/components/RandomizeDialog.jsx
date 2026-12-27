import { useState } from 'react'
import { pickPrehab, prehabShortfall, PREHAB_COUNT, randomPick, RANDOM_COUNT } from '../lib/workoutGenerator'
import IncludePrehab from './IncludePrehab'
import { Button, Dialog } from './ui'

const exercises = n => n + ' exercise' + (n === 1 ? '' : 's')

// The one step before Randomize: says what it will replace, offers prehab, and
// asks. filledPrehab holds ids the last Randomize added, which this one swaps.
export default function RandomizeDialog({ pool, mainCount, prehabIds, filledPrehab, onClose, onConfirm }) {
  // Picked once, so the numbers shown here are the ones that get used.
  const [picks] = useState(() => randomPick(pool))
  const [prehabPicks] = useState(() => {
    const bodyParts = [...new Set(picks.map(e => e.muscle_group))]
    const fresh = pickPrehab({ pool, bodyParts, existingIds: prehabIds })
    // A small library may only have the ones being swapped out.
    const own = new Set([...prehabIds].filter(id => !filledPrehab.has(id)).concat(fresh.map(e => e.id)))
    return [...fresh, ...pickPrehab({ pool, bodyParts, existingIds: own })].slice(0, PREHAB_COUNT)
  })
  const [includePrehab, setIncludePrehab] = useState(false)
  const short = picks.length < RANDOM_COUNT
  const swapped = [...prehabIds].filter(id => filledPrehab.has(id)).length
  const kept = prehabIds.size - swapped
  const shortfall = prehabShortfall(prehabPicks.length, pool)
  const adding = 'Adds ' + prehabPicks.length + ' to Prehab first'

  return (
    <Dialog title="Randomize workout" onClose={onClose}
      footer={<>
        <Button onClick={onClose} style={{ flex: '1 0 100px', minHeight: 44 }}>Cancel</Button>
        <Button variant="primary" disabled={!picks.length} onClick={() => onConfirm(picks, includePrehab ? prehabPicks : [])} style={{ flex: '2 0 150px', minHeight: 44 }}>
          {!picks.length ? 'Randomize' : mainCount ? 'Replace ' + exercises(mainCount) : 'Add ' + exercises(picks.length)}
        </Button>
      </>}>
      <div style={{ display: 'grid', gap: 12, fontSize: 14, lineHeight: 1.45 }}>
        {!picks.length ? <p role="alert">Your library has no strength exercises to pick from, so your workout will stay as it is.</p> : <>
          <p>{mainCount
            ? <><strong>This replaces your {exercises(mainCount)}</strong>, including their sets, reps and rest, with {picks.length} random {picks.length === 1 ? 'one' : 'ones'}.</>
            : <>Adds {picks.length} random strength {picks.length === 1 ? 'exercise' : 'exercises'}.</>}
          {' '}{short ? 'Your library has only ' + picks.length + ' to pick from.' : 'They are balanced across muscle groups.'}</p>
          <IncludePrehab checked={includePrehab} onChange={setIncludePrehab}>
            {shortfall || (swapped
              ? adding + ' in place of the ' + swapped + ' from your last Randomize.' + (kept ? ' Your other ' + kept + (kept === 1 ? ' stays.' : ' stay.') : '')
              : kept ? adding + '. Your ' + kept + ' already there ' + (kept === 1 ? 'stays.' : 'stay.') : adding + ', before the main workout.')}
          </IncludePrehab>
          {shortfall && prehabIds.size > 0 && <p style={{ color: 'var(--mu2)' }}>Your {prehabIds.size} prehab {prehabIds.size === 1 ? 'exercise stays' : 'exercises stay'}.</p>}
        </>}
      </div>
    </Dialog>
  )
}
