import { useState } from 'react'
import { randomPick, RANDOM_COUNT } from '../lib/workoutGenerator'
import { Button, Dialog } from './ui'

const exercises = n => n + ' exercise' + (n === 1 ? '' : 's')

// The one step before Randomize: says what it will replace, and asks.
export default function RandomizeDialog({ pool, mainCount, prehabCount, onClose, onConfirm }) {
  // Picked once, so the numbers shown here are the ones that get used.
  const [picks] = useState(() => randomPick(pool))
  const short = picks.length < RANDOM_COUNT

  return (
    <Dialog title="Randomize workout" onClose={onClose}
      footer={<>
        <Button onClick={onClose} style={{ flex: '1 0 100px', minHeight: 44 }}>Cancel</Button>
        <Button variant="primary" disabled={!picks.length} onClick={() => onConfirm(picks)} style={{ flex: '2 0 150px', minHeight: 44 }}>
          {mainCount ? 'Replace ' + exercises(mainCount) : 'Add ' + exercises(picks.length)}
        </Button>
      </>}>
      <div style={{ display: 'grid', gap: 12, fontSize: 14, lineHeight: 1.45 }}>
        {!picks.length ? <p role="alert">Your library has no strength exercises to pick from, so your workout will stay as it is.</p> : <>
          <p>{mainCount
            ? <><strong>This replaces your {exercises(mainCount)}</strong>, including their sets, reps and rest, with {picks.length} random {picks.length === 1 ? 'one' : 'ones'}.</>
            : <>Adds {picks.length} random strength {picks.length === 1 ? 'exercise' : 'exercises'}.</>}
          {' '}{short ? 'Your library has only ' + picks.length + ' to pick from.' : 'They are balanced across muscle groups.'}</p>
          {prehabCount > 0 && <p style={{ color: 'var(--mu2)' }}>Your {prehabCount} prehab {prehabCount === 1 ? 'exercise stays' : 'exercises stay'}.</p>}
        </>}
      </div>
    </Dialog>
  )
}
