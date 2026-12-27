// Standalone generation deliberately excludes unselected groups. Program
// generation keeps its existing soft weights and cross-day repeat penalty.
import { MUSCLE_GROUPS, splitPool, weightedPick } from './programGenerator'

export const WORKOUT_GENERATOR_COUNTS = Array.from({ length: 9 }, (_, i) => i + 2)
export const RANDOM_COUNT = 6

// Balanced random pick: round-robin across muscle groups. It stops short only
// when the library itself has fewer strength exercises than asked for.
export function randomPick(pool, count = RANDOM_COUNT) {
  const strength = [...new Map(splitPool(pool).strength.map(e => [e.id, e])).values()]
  const byGroup = Object.fromEntries(MUSCLE_GROUPS.map(g => [g, strength.filter(e => e.muscle_group === g).sort(() => Math.random() - 0.5)]))
  const order = ['Legs', 'Back', 'Shoulders', 'Arms', 'Core']
  const picks = []
  for (let i = 0; picks.length < count && order.some(g => byGroup[g].length); i++) {
    const exercise = byGroup[order[i % order.length]].pop()
    if (exercise) picks.push(exercise)
  }
  return picks
}

export function previewWorkoutExercises({ pool, bodyParts, count, existingIds = new Set() }) {
  const groups = new Set(bodyParts.filter(group => MUSCLE_GROUPS.includes(group)))
  if (!groups.size || !WORKOUT_GENERATOR_COUNTS.includes(count)) return { picks: [], available: 0, missing: 0 }

  const byId = new Map()
  for (const exercise of splitPool(pool).strength) {
    if (exercise.id && groups.has(exercise.muscle_group) && !existingIds.has(exercise.id) && !byId.has(exercise.id)) {
      byId.set(exercise.id, exercise)
    }
  }
  const picks = weightedPick([...byId.values()], () => 1, count, new Set())
  return { picks, available: byId.size, missing: count - picks.length }
}

// The same number of warm-ups the program tools add to a generated workout.
export const PREHAB_COUNT = 2

// Prehab exercises carry the same body parts as strength ones, so stay strictly
// within the chosen parts, and spread across them before repeating one.
export function pickPrehab({ pool, bodyParts, existingIds = new Set(), count = PREHAB_COUNT }) {
  const free = splitPool(pool).prehab.filter(e => e.id && !existingIds.has(e.id) && bodyParts.includes(e.muscle_group))
  const shuffled = weightedPick([...new Map(free.map(e => [e.id, e])).values()], () => 1, free.length, new Set())
  const seen = {}
  const turn = new Map(shuffled.map(e => [e.id, seen[e.muscle_group] = (seen[e.muscle_group] || 0) + 1]))
  return shuffled.sort((a, b) => turn.get(a.id) - turn.get(b.id)).slice(0, count)
}

// Says plainly why there are fewer prehab picks than usual; '' when there aren't.
export function prehabShortfall(found, pool) {
  if (found >= PREHAB_COUNT) return ''
  if (!splitPool(pool).prehab.length) return 'Your library has no prehab exercises, so none will be added.'
  return found
    ? 'Only ' + found + ' more prehab exercise matches these body parts, so just that one is added.'
    : 'No prehab exercises for these body parts are left to add.'
}

// A preview row keeps its key when its exercise is swapped, so the row, and
// keyboard focus on it, stay put. fresh = new since the last change, note = why
// it could not be swapped.
let rowSerial = 0
export function toPreviewRow(ex, fresh = false) {
  return { key: 'pick-' + ++rowSerial, kind: ex.category === 'prehab' ? 'prehab' : 'strength', ex, selected: false, fresh, note: '' }
}
const settled = row => ({ ...row, fresh: false, note: '' })

// One random exercise that isn't taken, or null. Exercises already swapped away
// come back only when nothing else is left, longest gone first.
function pickOne({ pool, kind, parts, taken, dropped }) {
  const free = splitPool(pool)[kind].filter(e => e.id && parts.includes(e.muscle_group) && !taken.has(e.id))
  const fresh = [...new Map(free.filter(e => !dropped.has(e.id)).map(e => [e.id, e])).values()]
  if (fresh.length) return fresh[Math.floor(Math.random() * fresh.length)]
  return free.sort((a, b) => dropped.get(a.id) - dropped.get(b.id))[0] || null
}

const takenBy = (rows, existingIds) => new Set([...existingIds, ...rows.map(row => row.ex.id)])
function drop(dropped, id) { dropped.delete(id); dropped.set(id, Math.max(0, ...dropped.values()) + 1) }

// Swaps the rows in `keys` in place, leaves the rest alone and clears the
// selection. A swap keeps the
// row's body part while that is still chosen, or uses any chosen part when
// matchPart is off. A row with no alternative keeps its exercise and says why.
export function rerollRows({ rows, keys, pool, bodyParts, matchPart = true, existingIds = new Set(), dropped = new Map() }) {
  const taken = takenBy(rows, existingIds)
  const changed = new Map()
  const partsFor = row => matchPart && bodyParts.includes(row.ex.muscle_group) ? [row.ex.muscle_group] : bodyParts
  // Rows tied to one body part choose first, so a freer row can't take their only option.
  const order = rows.filter(row => keys.has(row.key)).sort((a, b) => partsFor(a).length - partsFor(b).length)
  let swapped = 0
  for (const row of order) {
    const parts = partsFor(row)
    const ex = pickOne({ pool, kind: row.kind, parts, taken, dropped })
    if (ex) { taken.add(ex.id); swapped++; changed.set(row.key, { ...row, ex, selected: false, fresh: true, note: '' }) }
    else changed.set(row.key, { ...row, selected: false, fresh: false, note: 'No other ' + (parts.length === 1 ? parts[0] + ' ' : '') + (row.kind === 'prehab' ? 'prehab ' : '') + 'exercise ' + (parts.length === 1 ? '' : 'for these body parts ') + 'to swap in.' })
  }
  for (const row of order) if (changed.get(row.key).ex !== row.ex) drop(dropped, row.ex.id)
  return { rows: rows.map(row => changed.get(row.key) || settled(row)), swapped }
}

// Takes the rows in `keys` out. They count as swapped away, so they don't come
// straight back.
export function removeRows({ rows, keys, dropped = new Map() }) {
  for (const row of rows) if (keys.has(row.key)) drop(dropped, row.ex.id)
  return rows.filter(row => !keys.has(row.key)).map(settled)
}

// Fits an existing preview to changed options by adding what is missing. It
// never takes a row out, even above the count.
export function fillPreview({ rows, pool, bodyParts, count, includePrehab, prehabCount = PREHAB_COUNT, existingIds = new Set(), dropped = new Map() }) {
  const main = rows.filter(row => row.kind !== 'prehab')
  const prehab = rows.filter(row => row.kind === 'prehab')
  const taken = takenBy(rows, existingIds)
  const more = (kind, n) => {
    const added = []
    while (added.length < n) {
      const ex = pickOne({ pool, kind, parts: bodyParts, taken, dropped })
      if (!ex) break
      taken.add(ex.id); added.push(toPreviewRow(ex, true))
    }
    return added
  }
  const newMain = more('strength', count - main.length)
  const newPrehab = !includePrehab ? [] : prehab.length ? more('prehab', prehabCount - prehab.length)
    : pickPrehab({ pool, bodyParts, existingIds: taken }).map(ex => toPreviewRow(ex, true))
  return { rows: [...main.map(settled), ...newMain, ...prehab.map(settled), ...newPrehab], main: newMain.length, prehab: newPrehab.length }
}
