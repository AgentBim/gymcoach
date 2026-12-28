// Drafts are private to an athlete, local date and workout. Device storage is
// primary; session storage and memory keep the current tab usable when blocked.
const VERSION = 2
const records = new Map()
const listeners = new Map()
const feels = new Set(['easy', 'good', 'hard', 'veryhard'])
const keyFor = (athleteId, date, workoutId) => athleteId && date && workoutId
  ? `chalkup:run:${athleteId}:${date}:${workoutId}` : null
const ownerFor = (athleteId, date, workoutId) => ({ athleteId, date, workoutId })
const sameOwner = (a, b) => a?.athleteId === b.athleteId && a?.date === b.date && a?.workoutId === b.workoutId

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.floor(Math.random() * 16)
    return (c === 'x' ? r : (r & 3) | 8).toString(16)
  })
}

export function newRunState(now = Date.now()) {
  return { version: VERSION, done: {}, startedAt: now, updatedAt: now,
    feedback: { feel: null, rpe: null, note: '' }, rest: null, hold: null,
    submissionId: uuid(), prescriptionSignature: null, prescriptionAt: null, coachUpdate: null, pendingSubmission: null }
}

const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200
const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

function cleanTimer(timer) {
  if (!object(timer) || !Number.isFinite(timer.deadline) || timer.deadline <= 0 ||
      !integer(timer.total, 1, 86400) || !validId(timer.rowKey) || !integer(timer.set, 1, 1000)) return null
  return { deadline: timer.deadline, total: timer.total, rowKey: timer.rowKey, set: timer.set }
}

function cleanPending(value, submissionId) {
  if (!object(value) || !object(value.payload)) return null
  const p = value.payload
  if (!validId(p.p_workout_id) || p.p_submission_id !== submissionId ||
      typeof p.p_completed_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.p_completed_date) ||
      (p.p_emoji_rating !== null && !feels.has(p.p_emoji_rating)) ||
      (p.p_rpe !== null && !integer(p.p_rpe, 1, 10)) ||
      (p.p_notes !== null && (typeof p.p_notes !== 'string' || p.p_notes.length > 1000)) ||
      !object(p.p_completion) || p.p_completion.version !== 1 ||
      !Array.isArray(p.p_completion.items) || p.p_completion.items.length > 500) return null
  const validItem = it => object(it) && (it.group === 'main' || it.group === 'prehab') &&
    validId(it.row_id) && validId(it.exercise_id) && integer(it.prescribed_sets, 1, 1000) &&
    integer(it.completed_sets, 0, it.prescribed_sets) &&
    (it.reps === null || integer(it.reps, 1, 10000)) &&
    (it.duration_seconds === null || integer(it.duration_seconds, 1, 86400)) &&
    integer(it.rest_seconds, 0, 86400)
  if (!p.p_completion.items.every(validItem)) return null
  return { payload: {
    p_workout_id: p.p_workout_id, p_submission_id: p.p_submission_id,
    p_completed_date: p.p_completed_date, p_emoji_rating: p.p_emoji_rating,
    p_rpe: p.p_rpe, p_notes: p.p_notes,
    p_completion: { version: 1, items: p.p_completion.items.map(it => ({
      group: it.group, row_id: it.row_id, exercise_id: it.exercise_id,
      prescribed_sets: it.prescribed_sets, completed_sets: it.completed_sets,
      reps: it.reps, duration_seconds: it.duration_seconds, rest_seconds: it.rest_seconds,
    })) },
  } }
}

// Only a message and labels, so a damaged one is dropped rather than the draft.
const MARKS = ['restart', 'repeat', 'changed', 'new']
function cleanCoachUpdate(value) {
  if (!object(value) || !object(value.marks) || !integer(value.kept, 0, 500) || !integer(value.removed, 0, 10000)) return null
  return {
    kept: value.kept, removed: value.removed, finished: value.finished === true, seen: value.seen === true,
    lost: ['some', 'all'].includes(value.lost) ? value.lost : null,
    marks: Object.fromEntries(Object.entries(value.marks).filter(([, mark]) => MARKS.includes(mark))),
  }
}

function cleanState(value, legacy = false) {
  if (!object(value) || (!legacy && value.version !== VERSION) || !object(value.done) ||
      (legacy && value.version !== undefined && value.version !== VERSION) ||
      !Number.isFinite(value.startedAt) || value.startedAt < 0) return null
  const entries = Object.entries(value.done)
  if (entries.length > 500 || entries.some(([k, n]) => !validId(k) || !integer(n, 0, 1000))) return null
  const state = newRunState(value.startedAt)
  state.done = Object.fromEntries(entries)
  state.updatedAt = Number.isFinite(value.updatedAt) && value.updatedAt >= 0 ? value.updatedAt : value.startedAt
  if (validUuid(value.submissionId)) state.submissionId = value.submissionId
  if (value.pendingSubmission != null) {
    state.pendingSubmission = cleanPending(value.pendingSubmission, state.submissionId)
    if (!state.pendingSubmission) return null
  }
  if (object(value.feedback)) {
    state.feedback = {
      feel: feels.has(value.feedback.feel) ? value.feedback.feel : null,
      rpe: integer(value.feedback.rpe, 1, 10) ? value.feedback.rpe : null,
      note: typeof value.feedback.note === 'string' ? value.feedback.note.slice(0, 1000) : '',
    }
  }
  state.rest = cleanTimer(value.rest)
  state.hold = cleanTimer(value.hold)
  if (typeof value.prescriptionSignature === 'string' && value.prescriptionSignature.length <= 100000) {
    state.prescriptionSignature = value.prescriptionSignature
  }
  // When that version was read from the server. A time still to come means the
  // device's clock was put back, so it can't be compared.
  if (Number.isFinite(value.prescriptionAt) && value.prescriptionAt > 0 && value.prescriptionAt <= Date.now()) state.prescriptionAt = value.prescriptionAt
  state.coachUpdate = cleanCoachUpdate(value.coachUpdate)
  return state
}

function storage(kind) {
  try { return { store: globalThis[kind], available: !!globalThis[kind] } } catch { return { available: false } }
}

function decode(raw, owner, legacy = false) {
  if (!raw) return { state: null, invalid: false }
  try {
    if (raw.length > 1000000) return { state: null, invalid: true }
    const parsed = JSON.parse(raw)
    if (!legacy && (parsed.version !== VERSION || !sameOwner(parsed.owner, owner))) return { state: null, invalid: true }
    const state = cleanState(legacy ? parsed : parsed.state, legacy)
    const pending = state?.pendingSubmission?.payload
    if (pending && (pending.p_workout_id !== owner.workoutId || pending.p_completed_date !== owner.date)) return { state: null, invalid: true }
    return { state, invalid: !state }
  } catch { return { state: null, invalid: true } }
}

function readStored(key, owner) {
  let failed = false
  let invalid = false
  let latest = null
  let readable = null
  for (const [kind, status] of [['localStorage', 'device'], ['sessionStorage', 'session']]) {
    const access = storage(kind)
    if (!access.available) { failed = true; continue }
    try {
      const raw = access.store.getItem(key)
      readable ||= status
      if (!raw) continue
      const decoded = decode(raw, owner, kind === 'sessionStorage')
      invalid ||= decoded.invalid
      if (decoded.state && (!latest || decoded.state.updatedAt > latest.state.updatedAt)) {
        latest = { state: decoded.state, storageStatus: status }
      }
    } catch { failed = true }
  }
  return { state: latest?.state || null, storageStatus: latest?.storageStatus || readable || 'memory', invalid, failed }
}

function storageMessage(status) {
  return status === 'device' ? null : status === 'session'
    ? 'Device storage is unavailable. Progress is saved only for this browser session.'
    : 'Storage is unavailable. Keep this tab open to retain your progress.'
}

function persist(key, owner, state) {
  const envelope = JSON.stringify({ version: VERSION, owner, state })
  const local = storage('localStorage')
  if (local.available) {
    try {
      local.store.setItem(key, envelope)
      try { storage('sessionStorage').store?.removeItem(key) } catch { /* the device copy is authoritative */ }
      return { storageStatus: 'device', storageError: null }
    } catch { /* quota or browser privacy setting; try the tab session */ }
  }
  const session = storage('sessionStorage')
  if (session.available) {
    try {
      // Keep the fallback shape compatible with legacy session drafts.
      session.store.setItem(key, JSON.stringify(state))
      return { storageStatus: 'session', storageError: storageMessage('session') }
    } catch { /* the in-memory record still survives route changes */ }
  }
  return { storageStatus: 'memory', storageError: storageMessage('memory') }
}

function emit(key) { listeners.get(key)?.forEach(listener => listener()) }
const sameState = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const unreadable = older => older
  ? 'A saved draft could not be read. Check your sets before continuing.'
  : 'Your saved draft could not be read, so this workout starts from the beginning. Tick your finished sets again.'

export function getRunDraft(athleteId, date, workoutId) {
  const key = keyFor(athleteId, date, workoutId)
  if (!records.has(key)) {
    const owner = ownerFor(athleteId, date, workoutId)
    const stored = key ? readStored(key, owner) : { state: null, storageStatus: 'memory' }
    let result = { state: stored.state || newRunState(), exists: !!stored.state,
      storageStatus: stored.storageStatus, storageError: storageMessage(stored.storageStatus), externalUpdate: false,
      recoveryError: stored.invalid ? unreadable(!!stored.state) : null }
    if (stored.state && stored.storageStatus === 'session') result = { ...result, ...persist(key, owner, stored.state) }
    if (stored.invalid) result.storageError = result.recoveryError
    records.set(key, result)
  }
  return records.get(key)
}

export function subscribeRun(athleteId, date, workoutId, listener) {
  const key = keyFor(athleteId, date, workoutId)
  if (!listeners.has(key)) listeners.set(key, new Set())
  listeners.get(key).add(listener)
  return () => {
    listeners.get(key)?.delete(listener)
    if (!listeners.get(key)?.size) listeners.delete(key)
  }
}

export function refreshRunDraft(athleteId, date, workoutId) {
  const key = keyFor(athleteId, date, workoutId)
  const record = getRunDraft(athleteId, date, workoutId)
  if (!key) return record
  const stored = readStored(key, ownerFor(athleteId, date, workoutId))
  if (stored.state && (!record.exists || stored.state.updatedAt > record.state.updatedAt ||
      (stored.state.updatedAt === record.state.updatedAt && !sameState(stored.state, record.state)))) {
    const result = { state: stored.state, exists: true, storageStatus: stored.storageStatus,
      storageError: storageMessage(stored.storageStatus), externalUpdate: true }
    records.set(key, result); emit(key)
    return result
  }
  if (!stored.state && !stored.failed && !stored.invalid && record.exists && record.storageStatus === 'device') {
    const result = { ...record, state: newRunState(), exists: false, externalUpdate: true }
    records.set(key, result); emit(key)
    return result
  }
  return record
}

export function readRun(athleteId, date, workoutId) {
  return getRunDraft(athleteId, date, workoutId).state
}

export function writeRun(athleteId, date, workoutId, next) {
  const key = keyFor(athleteId, date, workoutId)
  const record = getRunDraft(athleteId, date, workoutId)
  if (!key) return record
  const owner = ownerFor(athleteId, date, workoutId)
  const stored = readStored(key, owner)
  // Last writer wins between tabs. Read the latest durable value before a
  // functional update so a mounted runner cannot write an older snapshot back.
  const base = stored.state && (stored.state.updatedAt > record.state.updatedAt ||
    (stored.state.updatedAt === record.state.updatedAt && !sameState(stored.state, record.state))) ? stored.state : record.state
  const value = typeof next === 'function' ? next(base) : next
  const baseRecord = base === record.state ? record : { state: base, exists: true,
    storageStatus: stored.storageStatus, storageError: storageMessage(stored.storageStatus), externalUpdate: true }
  const adoptLatest = () => {
    if (baseRecord !== record) { records.set(key, baseRecord); emit(key) }
    return baseRecord
  }
  if (value === base) return adoptLatest()
  // An unresolved request owns its exact sets, feedback and id. A stale tab may
  // not restart or edit that request while another tab is confirming delivery.
  if (base.pendingSubmission && (value?.submissionId !== base.submissionId ||
      JSON.stringify(value?.done) !== JSON.stringify(base.done) ||
      JSON.stringify(value?.feedback) !== JSON.stringify(base.feedback) ||
      (value?.pendingSubmission && JSON.stringify(value.pendingSubmission) !== JSON.stringify(base.pendingSubmission)))) {
    return { ...adoptLatest(), blocked: true }
  }
  const now = Date.now()
  // Today reads a draft to offer Resume without starting one. Start elapsed
  // time only when the runner/feedback first saves that otherwise fresh draft.
  const state = cleanState({ ...value, version: VERSION,
    startedAt: !baseRecord.exists ? now : value.startedAt,
    updatedAt: Math.max(now, base.updatedAt + 1) })
  if (!state) throw new Error('Invalid workout draft')
  const pending = state.pendingSubmission?.payload
  if (pending && (pending.p_workout_id !== workoutId || pending.p_completed_date !== date)) throw new Error('Workout draft ownership changed')
  const result = { state, exists: true, ...persist(key, owner, state), externalUpdate: false }
  if (baseRecord.recoveryError && state.submissionId === base.submissionId) {
    result.recoveryError = baseRecord.recoveryError
    result.storageError = [baseRecord.recoveryError, result.storageError].filter(Boolean).join(' ')
  }
  records.set(key, result)
  emit(key)
  return result
}

export function clearRun(athleteId, date, workoutId, expectedSubmissionId = null) {
  const key = keyFor(athleteId, date, workoutId)
  const current = refreshRunDraft(athleteId, date, workoutId)
  if (expectedSubmissionId && current.state.submissionId !== expectedSubmissionId) return { ...current, cleared: false }
  let failed = false
  for (const kind of ['localStorage', 'sessionStorage']) {
    const access = storage(kind)
    if (!access.available) { failed = true; continue }
    try { access.store.removeItem(key) } catch { failed = true }
  }
  const result = { state: newRunState(), exists: false, storageStatus: failed ? 'memory' : 'device',
    storageError: failed ? 'The saved copy could not be removed. Start over before reusing this workout.' : null, externalUpdate: false, cleared: true }
  records.set(key, result)
  emit(key)
  return result
}

export function startRunOver(athleteId, date, workoutId) {
  return writeRun(athleteId, date, workoutId, newRunState())
}

// Called by mounted draft hooks for browser storage events. Newer changes from
// another tab are adopted as a whole, including undo, rather than merging counts.
export function receiveRunStorage(athleteId, date, workoutId, event) {
  const key = keyFor(athleteId, date, workoutId)
  if (!key || (event.key !== key && event.key !== null)) return
  const local = storage('localStorage')
  if (event.storageArea && local.store && event.storageArea !== local.store) return
  if (event.key === null) { refreshRunDraft(athleteId, date, workoutId); return }
  const record = getRunDraft(athleteId, date, workoutId)
  if (event.newValue == null) {
    const previous = decode(event.oldValue, ownerFor(athleteId, date, workoutId)).state
    if (previous && record.state.updatedAt > previous.updatedAt) return
    records.set(key, { ...record, state: newRunState(), exists: false, externalUpdate: true })
  } else {
    const decoded = decode(event.newValue, ownerFor(athleteId, date, workoutId))
    // Concurrent tabs may assign the same millisecond revision. In a tie the
    // value currently in shared storage wins, so both tabs converge.
    const stored = readStored(key, ownerFor(athleteId, date, workoutId))
    const next = stored.state && (!decoded.state || stored.state.updatedAt >= decoded.state.updatedAt) ? stored.state : decoded.state
    if (!next || (record.exists && (next.updatedAt < record.state.updatedAt ||
        (next.updatedAt === record.state.updatedAt && sameState(next, record.state))))) return
    records.set(key, { state: next, exists: true, storageStatus: stored.state === next ? stored.storageStatus : 'device', storageError: null, externalUpdate: true })
  }
  emit(key)
}

/** The runner's rows: prehab first, then the main workout. */
export function runItems(exercises, prehabExercises) {
  const row = (group, x, prefix) => ({
    key: prefix + x.id, rowId: x.id, exerciseId: x.exercise_id || x.exercises?.id || null,
    group, exercise: x.exercises || null, name: x.exercises?.name || 'Exercise', sets: x.sets,
    reps: x.reps || null, duration: x.duration_seconds || null,
    dose: `${x.sets} × ${x.reps || (x.duration_seconds ? x.duration_seconds + 's' : '–')}`,
    rest: x.rest_seconds || 0, cue: x.exercises?.description || '',
  })
  return [...prehabExercises.map(x => row('Prehab', x, 'p')), ...exercises.map(x => row('Main', x, 'e'))]
}

export function runPrescriptionSignature(items) {
  return JSON.stringify(items.map(({ rowId, exerciseId, group, sets, reps, duration, rest }) =>
    [rowId, exerciseId, group, sets, reps, duration, rest]))
}

/**
 * Would saving `next` over `stored` give athletes a changed workout? Both are
 * { main, prehab } rows as save_workout takes them.
 *
 * save_workout gives every row a new id unless all of them match on exactly
 * these values. What a signed-in athlete then keeps is in coachUpdate.js; one
 * on a share link starts over whatever changed.
 */
export function prescriptionWillChange(stored, next) {
  const key = ({ main, prehab }) => [['main', main], ['prehab', prehab]].flatMap(([lane, rows]) => rows.map(r =>
    JSON.stringify([lane, r.exercise_id, r.position, r.sets, r.reps ?? null, r.duration_seconds ?? null, r.rest_seconds]))).sort().join()
  return key(stored) !== key(next)
}

export function runTotals(items, done) {
  const count = it => Math.max(0, Math.min(Number.isInteger(done[it.key]) ? done[it.key] : 0, it.sets))
  const sum = list => list.reduce((a, it) => a + count(it), 0)
  const main = items.filter(i => i.group === 'Main')
  const pre = items.filter(i => i.group === 'Prehab')
  return {
    totalSets: items.reduce((a, it) => a + it.sets, 0),
    doneSets: sum(items),
    mainTotal: main.reduce((a, it) => a + it.sets, 0), mainDone: sum(main),
    prehabTotal: pre.reduce((a, it) => a + it.sets, 0), prehabDone: sum(pre),
    exercisesDone: main.filter(it => count(it) >= it.sets).length,
  }
}

export function createRunTimer(seconds, identity, now = Date.now()) {
  if (!integer(seconds, 1, 86400) || !validId(identity?.rowKey) || !integer(identity?.set, 1, 1000)) return null
  return { deadline: now + seconds * 1000, total: seconds, rowKey: identity.rowKey, set: identity.set }
}

export function remainingRunSeconds(timer, now = Date.now()) {
  return timer ? Math.max(0, Math.ceil((timer.deadline - now) / 1000)) : 0
}

export function extendRunTimer(timer, seconds, now = Date.now()) {
  if (!timer || !integer(seconds, 1, 86400) || timer.total + seconds > 86400) return timer
  return { ...timer, deadline: Math.max(now, timer.deadline) + seconds * 1000, total: timer.total + seconds }
}

export function cancelRunTimersForSet(state, rowKey, set) {
  const ownsSet = timer => timer?.rowKey === rowKey && timer?.set === set
  return { ...state, rest: ownsSet(state.rest) ? null : state.rest, hold: ownsSet(state.hold) ? null : state.hold }
}
