// Standalone generation deliberately excludes unselected groups. Program
// generation keeps its existing soft weights and cross-day repeat penalty.
import { MUSCLE_GROUPS, splitPool, weightedPick } from './programGenerator'
import { shareExercises, shuffled, tally } from './bodyPartBalance'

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

// The strength exercises each chosen part can still offer.
function strengthByPart({ pool, bodyParts, existingIds = new Set() }) {
  const byPart = Object.fromEntries(MUSCLE_GROUPS.filter(part => bodyParts.includes(part)).map(part => [part, new Map()]))
  for (const ex of splitPool(pool).strength) {
    if (ex.id && !existingIds.has(ex.id)) byPart[ex.muscle_group]?.set(ex.id, ex)
  }
  return Object.fromEntries(Object.entries(byPart).map(([part, found]) => [part, [...found.values()]]))
}
export function availableByPart(options) {
  return Object.fromEntries(Object.entries(strengthByPart(options)).map(([part, found]) => [part, found.length]))
}

// Picks exactly what shareExercises hands out, in that order. With no weights
// the parts share evenly.
export function previewWorkoutExercises({ pool, bodyParts, count, existingIds, weights, order = shuffled(MUSCLE_GROUPS) }) {
  const byPart = strengthByPart({ pool, bodyParts, existingIds }), parts = Object.keys(byPart)
  if (!parts.length || !WORKOUT_GENERATOR_COUNTS.includes(count)) return { picks: [], available: 0, missing: 0 }
  const available = Object.fromEntries(parts.map(part => [part, byPart[part].length]))
  const deck = Object.fromEntries(parts.map(part => [part, shuffled(byPart[part])]))
  const picks = shareExercises({ parts, weights, count, available, order }).sequence.map(part => deck[part].pop())
  return { picks, available: parts.reduce((sum, part) => sum + available[part], 0), missing: count - picks.length }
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

export const isPrehab = row => row.kind === 'prehab'
export const partOf = row => row.ex.muscle_group

// Swaps the rows in `keys` in place, leaves the rest alone and clears the
// selection. A swap keeps the row's body part while that is still chosen, or
// uses any chosen part when matchPart is off. With `balance` ({ weights, order }),
// for a balance that changed since the list was picked, the main rows instead
// take whichever parts the rest of the list is short of. A row with no
// alternative keeps its exercise and says why.
export function rerollRows({ rows, keys, pool, bodyParts, matchPart = true, balance, existingIds = new Set(), dropped = new Map() }) {
  const taken = takenBy(rows, existingIds)
  const changed = new Map()
  const targets = rows.filter(row => keys.has(row.key))
  const assigned = balance ? assignParts({ rows, targets, keys, pool, bodyParts, balance, existingIds }) : new Map()
  const partsFor = row => assigned.get(row.key) || (matchPart && bodyParts.includes(partOf(row)) ? [partOf(row)] : bodyParts)
  // Rows moving to another part choose first: a row that stays in its part can
  // fall back on its own exercise. Then rows tied to one body part, so a freer
  // row can't take their only option.
  const rank = row => assigned.has(row.key) && !partsFor(row).includes(partOf(row)) ? 0 : partsFor(row).length
  let swapped = 0
  targets.sort((a, b) => rank(a) - rank(b))
  for (const row of targets) {
    const parts = partsFor(row)
    const ex = pickOne({ pool, kind: row.kind, parts, taken, dropped })
    if (ex) { taken.add(ex.id); swapped++; changed.set(row.key, { ...row, ex, selected: false, fresh: true, note: '' }) }
    else changed.set(row.key, { ...row, selected: false, fresh: false, note: 'No other ' + (parts.length === 1 ? parts[0] + ' ' : '') + (isPrehab(row) ? 'prehab ' : '') + 'exercise ' + (parts.length === 1 ? '' : 'for these body parts ') + 'to swap in.' })
  }
  for (const row of targets) if (changed.get(row.key).ex !== row.ex) drop(dropped, row.ex.id)
  return { rows: rows.map(row => changed.get(row.key) || settled(row)), swapped }
}

// The body part each re-rolled main row should take so the whole list lands on
// the balance. Rows whose own part is still wanted keep it.
function assignParts({ rows, targets, keys, pool, bodyParts, balance, existingIds }) {
  const main = targets.filter(row => !isPrehab(row))
  const start = tally(bodyParts, rows.filter(row => !isPrehab(row) && !keys.has(row.key)).map(partOf))
  const { counts } = shareExercises({ parts: bodyParts, count: main.length, available: availableByPart({ pool, bodyParts, existingIds }), start, ...balance })
  const assigned = new Map(), moving = []
  for (const row of main) {
    if (counts[partOf(row)] > 0) { counts[partOf(row)]--; assigned.set(row.key, [partOf(row)]) }
    else moving.push(row)
  }
  const wanted = bodyParts.flatMap(part => Array(counts[part]).fill(part))
  moving.forEach((row, i) => assigned.set(row.key, wanted.slice(i, i + 1)))
  return assigned
}

// Makes the main rows match `target` (exercises per part) with as few changes
// as possible. Where a part has too many, selected rows go first, then the
// lowest in the list. New exercises take the places of the ones that go.
export function matchTarget({ rows, target, pool, existingIds = new Set(), dropped = new Map() }) {
  const main = rows.filter(row => !isPrehab(row)), taken = takenBy(rows, existingIds)
  const left = { ...target }, keep = new Set()
  for (const row of [...main].sort((a, b) => a.selected - b.selected)) {
    if (left[partOf(row)] > 0) { left[partOf(row)]--; keep.add(row.key) }
  }
  const incoming = []
  for (const part of Object.keys(left)) for (let i = 0; i < left[part]; i++) {
    const ex = pickOne({ pool, kind: 'strength', parts: [part], taken, dropped })
    if (ex) { taken.add(ex.id); incoming.push(ex) }
  }
  const calm = row => ({ ...settled(row), selected: false })
  const added = incoming.length, next = []
  for (const row of main) {
    if (keep.has(row.key)) { next.push(calm(row)); continue }
    drop(dropped, row.ex.id)
    if (incoming.length) next.push({ ...row, ex: incoming.shift(), selected: false, fresh: true, note: '' })
  }
  next.push(...incoming.map(ex => toPreviewRow(ex, true)))
  return { rows: [...next, ...rows.filter(isPrehab).map(calm)], added, removed: main.length - keep.size }
}

// Takes the rows in `keys` out. They count as swapped away, so they don't come
// straight back.
export function removeRows({ rows, keys, dropped = new Map() }) {
  for (const row of rows) if (keys.has(row.key)) drop(dropped, row.ex.id)
  return rows.filter(row => !keys.has(row.key)).map(settled)
}

// Fits an existing preview to changed options by adding what is missing, to the
// parts furthest behind their share. It never takes a row out, even above the count.
export function fillPreview({ rows, pool, bodyParts, count, weights, order, includePrehab, prehabCount = PREHAB_COUNT, existingIds = new Set(), dropped = new Map() }) {
  const main = rows.filter(row => !isPrehab(row))
  const prehab = rows.filter(isPrehab)
  const taken = takenBy(rows, existingIds)
  const more = (kind, choices) => {
    const added = []
    for (const parts of choices) {
      const ex = pickOne({ pool, kind, parts, taken, dropped })
      if (!ex) break
      taken.add(ex.id); added.push(toPreviewRow(ex, true))
    }
    return added
  }
  const { sequence } = shareExercises({ parts: bodyParts, weights, order, count: count - main.length,
    available: availableByPart({ pool, bodyParts, existingIds }), start: tally(bodyParts, main.map(partOf)) })
  const newMain = more('strength', sequence.map(part => [part]))
  const newPrehab = !includePrehab ? [] : prehab.length ? more('prehab', Array(Math.max(0, prehabCount - prehab.length)).fill(bodyParts))
    : pickPrehab({ pool, bodyParts, existingIds: taken }).map(ex => toPreviewRow(ex, true))
  return { rows: [...main.map(settled), ...newMain, ...prehab.map(settled), ...newPrehab], main: newMain.length, prehab: newPrehab.length }
}
