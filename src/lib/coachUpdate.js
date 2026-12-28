// What an athlete keeps when a coach changes a workout they are partway
// through. A saved draft names the exact rows it was tracked against
// (prescriptionSignature), so those rows can be matched to the current ones.
import { prescriptionWillChange, runPrescriptionSignature } from './runState'

/**
 * Pairs each row of the changed workout with the row it was before.
 * Rows are { id, exercise, dose, done }; exercise includes main or prehab.
 *
 * A row is the same if its exercise and dose are, wherever it moved to. When
 * identical rows can't be told apart they are paired only if every way of
 * pairing them gives each row the same sets; otherwise they are unclear.
 *
 * @returns { from: Map(after row -> before row), unclear: Set(after rows), gone: Set(before rows) }
 */
function matchRows(before, after) {
  const from = new Map()
  const unclear = new Set()
  const gone = new Set(before)
  const pair = (now, was) => { from.set(now, was); gone.delete(was) }
  const same = (a, b) => a.exercise === b.exercise && a.dose === b.dose
  after.forEach(now => {
    const was = [...gone].find(b => b.id === now.id && same(b, now))
    if (was) pair(now, was)
  })
  after.forEach(now => {
    if (from.has(now) || unclear.has(now)) return
    const were = [...gone].filter(b => same(b, now))
    const nows = after.filter(a => !from.has(a) && same(a, now))
    const even = were.every(b => b.done === were[0].done)
    if (!were.length) return
    if (even && (nows.length <= were.length || !were[0].done)) nows.slice(0, were.length).forEach((a, i) => pair(a, were[i]))
    else { nows.forEach(a => unclear.add(a)); were.forEach(b => gone.delete(b)) }
  })
  return { from, unclear, gone }
}

const toRow = (id, exerciseId, group, sets, reps, duration, rest) =>
  ({ id, exercise: `${group}:${exerciseId}`, dose: JSON.stringify([sets, reps, duration, rest]), sets })

/** The rows a draft was tracked against, or null if they can't be read. */
function trackedRows({ prescriptionSignature, done }) {
  let rows
  try { rows = JSON.parse(prescriptionSignature) } catch { return null }
  if (!Array.isArray(rows) || !rows.every(r => Array.isArray(r) && r.length === 7 && typeof r[0] === 'string' &&
    typeof r[1] === 'string' && ['Main', 'Prehab'].includes(r[2]) && Number.isInteger(r[3]) && r[3] > 0)) return null
  return rows.map(r => {
    const key = (r[2] === 'Prehab' ? 'p' : 'e') + r[0]
    return { ...toRow(...r), key, done: Math.min(done[key] || 0, r[3]) }
  })
}

/**
 * Moves a draft onto the current workout: unchanged rows keep their sets,
 * changed and added rows start empty, removed rows go. The rating, effort,
 * note, start time and submission id stay.
 *
 * state.coachUpdate records what to tell the athlete:
 *   kept      exercises that kept ticked sets
 *   removed   exercises no longer in the workout
 *   marks     row key -> 'restart' (had sets, now changed), 'repeat' (identical
 *             rows that couldn't be told apart), 'changed' or 'new'
 *   finished  every set was done before the change, but not sent
 *   lost      'some' or 'all' saved sets couldn't be matched to any row
 *
 * @returns { state, keys } where keys maps each old row key that was kept to its new one
 */
export function carryOver(state, items, loadedAt = null) {
  const after = items.map(it => ({ ...toRow(it.rowId, it.exerciseId, it.group, it.sets, it.reps, it.duration, it.rest), key: it.key }))
  const bind = (done, keys, coachUpdate) => {
    const move = timer => timer && keys[timer.rowKey] ? { ...timer, rowKey: keys[timer.rowKey] } : null
    return { keys, state: { ...state, done, rest: move(state.rest), hold: move(state.hold), coachUpdate,
      prescriptionSignature: runPrescriptionSignature(items), prescriptionAt: loadedAt } }
  }
  const ticked = Object.keys(state.done).filter(key => state.done[key] > 0)
  const told = { kept: 0, removed: 0, marks: {}, finished: false, lost: null, seen: false }

  // Drafts from before versions were recorded. A coach's edit gives every row
  // a new id, so a row that still has its id has not changed.
  if (state.prescriptionSignature == null) {
    const kept = after.filter(row => state.done[row.key] > 0 && state.done[row.key] <= row.sets)
    return bind(Object.fromEntries(kept.map(row => [row.key, state.done[row.key]])),
      Object.fromEntries(after.map(row => [row.key, row.key])),
      kept.length === ticked.length ? state.coachUpdate : { ...told, kept: kept.length, lost: 'some' })
  }

  const before = trackedRows(state)
  if (!before) return bind({}, {}, ticked.length ? { ...told, lost: 'all' } : null)

  const { from, unclear, gone } = matchRows(before, after)
  const previous = state.coachUpdate
  const done = {}
  const keys = {}
  const marks = {}
  let kept = 0
  let moved = false
  after.forEach(row => {
    const was = from.get(row)
    if (was) {
      keys[was.key] = row.key
      if (was.id !== row.id) moved = true
      if (was.done) { done[row.key] = was.done; kept++ }
      // Still waiting to be started again after an earlier change.
      else if (previous?.marks[was.key]) marks[row.key] = previous.marks[was.key]
      return
    }
    if (unclear.has(row)) { marks[row.key] = 'repeat'; return }
    const changed = [...gone].find(b => b.exercise === row.exercise)
    if (!changed) { marks[row.key] = 'new'; return }
    gone.delete(changed)
    marks[row.key] = changed.done ? 'restart' : previous?.marks[changed.key] || 'changed'
  })
  // Every row kept its id: the coach has not changed anything.
  if (!moved && from.size === after.length && !gone.size) return bind(done, keys, previous)
  const complete = rows => rows.every(row => row.done >= row.sets)
  return bind(done, keys, {
    ...told, kept, marks,
    removed: gone.size + (previous && !previous.seen ? previous.removed : 0),
    finished: complete(before) && !complete(after.map(row => ({ ...row, done: done[row.key] || 0 }))),
  })
}

/** What the athlete is told, as sentences. */
export function coachUpdateText({ kept, removed, marks, finished, lost }) {
  const moved = !lost && !removed && !Object.keys(marks).length
  const count = type => Object.values(marks).filter(mark => mark === type).length
  const some = (n, one, many) => n ? `${n} ${n === 1 ? one : many}` : ''
  if (lost === 'all') return 'We couldn’t match your saved sets to this workout, so it starts from the beginning. Your rating, effort and note are kept.'
  const restart = count('restart'), repeat = count('repeat'), changed = count('changed'), added = count('new')
  return [
    'Your coach updated this workout.',
    moved && 'The exercises are the same, in a different order.',
    kept > 0 && `We kept your sets for ${kept} exercise${kept === 1 ? '' : 's'}.`,
    lost && 'We couldn’t match the rest of your saved sets, so start the unticked exercises again.',
    some(restart, 'changed, so start that one again.', 'changed, so start those again.'),
    some(repeat, 'is in the workout more than once and we couldn’t tell which sets were which, so start that one again.',
      'are in the workout more than once and we couldn’t tell which sets were which, so start those again.'),
    some(changed, `${restart ? 'more ' : ''}changed before you started it.`, `${restart ? 'more ' : ''}changed before you started them.`),
    some(added, 'is new.', 'are new.'),
    some(removed, 'was removed.', 'were removed.'),
    finished && 'Your workout has not been sent yet. Do the sets that are left, or send it as it is.',
  ].filter(Boolean).join(' ')
}

/**
 * What a save would cost an athlete partway through, whichever sets they have
 * done. Both arguments are { main, prehab } rows as save_workout takes them.
 *
 * @returns { restart, removed, kept } counts of the stored exercises
 */
export function progressCost(stored, next) {
  // Such a save leaves every row as it is.
  if (!prescriptionWillChange(stored, next)) return { kept: stored.main.length + stored.prehab.length, removed: 0, restart: 0 }
  const rows = ({ main, prehab }) => [['Main', main], ['Prehab', prehab]].flatMap(([group, list]) => list.map(r =>
    toRow(null, r.exercise_id, group, r.sets, r.reps ?? null, r.duration_seconds ?? null, r.rest_seconds)))
  // A different number for every row: the coach can't see progress, so
  // identical rows have to be assumed to be at different points.
  const before = rows(stored).map((row, i) => ({ ...row, id: `stored ${i}`, done: i + 1 }))
  const after = rows(next)
  const { from } = matchRows(before, after)
  const staying = [...after]
  let removed = 0
  before.forEach(row => {
    const at = staying.findIndex(a => a.exercise === row.exercise)
    if (at < 0) removed++
    else staying.splice(at, 1)
  })
  return { kept: from.size, removed, restart: before.length - from.size - removed }
}
