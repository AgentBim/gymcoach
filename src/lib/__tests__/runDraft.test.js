// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const owner = ['athlete', '2026-11-29', 'workout']
const key = 'chalkup:run:athlete:2026-11-29:workout'
let run
beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear()
  vi.resetModules()
  run = await import('../runState')
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('durable workout drafts', () => {
  it('reading Today does not create a saved workout; saves survive a new module session', async () => {
    expect(run.getRunDraft(...owner).exists).toBe(false)
    expect(localStorage.length).toBe(0)
    const rest = run.createRunTimer(30, { rowKey: 'emain', set: 1 })
    run.writeRun(...owner, s => ({ ...s, done: { emain: 1 }, rest,
      feedback: { feel: 'good', rpe: 5, note: 'Keep for coach' }, prescriptionSignature: 'version-a' }))
    const submissionId = run.readRun(...owner).submissionId
    vi.resetModules()
    const reopened = await import('../runState')
    const result = reopened.getRunDraft(...owner)
    expect(result).toMatchObject({ exists: true, storageStatus: 'device', storageError: null,
      state: { done: { emain: 1 }, rest, feedback: { feel: 'good', rpe: 5, note: 'Keep for coach' },
        submissionId, prescriptionSignature: 'version-a' } })
  })

  it('starts elapsed time on the first meaningful save, not an earlier Today preview', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const preview = run.getRunDraft(...owner)
    const submissionId = preview.state.submissionId
    expect(preview).toMatchObject({ exists: false, state: { startedAt: 1000 } })
    clock.mockReturnValue(3601000)
    expect(run.writeRun(...owner, s => s).exists).toBe(false)
    const started = run.writeRun(...owner, s => ({ ...s, prescriptionSignature: 'runner-started' }))
    expect(started.state).toMatchObject({ startedAt: 3601000, submissionId })
    clock.mockReturnValue(7201000)
    expect(run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } })).state.startedAt).toBe(3601000)
  })

  it('migrates a legacy session draft to device storage without resetting progress', () => {
    sessionStorage.setItem(key, JSON.stringify({ done: { emain: 2 }, startedAt: 12345 }))
    expect(run.getRunDraft(...owner)).toMatchObject({ exists: true, storageStatus: 'device', state: { done: { emain: 2 }, startedAt: 12345 } })
    expect(JSON.parse(localStorage.getItem(key))).toMatchObject({ version: 2, owner: { athleteId: owner[0], date: owner[1], workoutId: owner[2] } })
    expect(sessionStorage.getItem(key)).toBeNull()
  })

  it('keeps progress in memory and reports when both stores reject writes', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota exceeded') })
    const result = run.writeRun(...owner, s => ({ ...s, done: { emain: 2 }, feedback: { ...s.feedback, note: 'Still here' } }))
    expect(result).toMatchObject({ storageStatus: 'memory', exists: true })
    expect(result.storageError).toContain('Keep this tab open')
    expect(run.readRun(...owner)).toMatchObject({ done: { emain: 2 }, feedback: { note: 'Still here' } })
  })

  it('reopens the newer session fallback when device storage contains an older copy', async () => {
    run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } }))
    const device = localStorage
    const blocked = { getItem: device.getItem.bind(device), setItem: () => { throw new Error('Quota') }, removeItem: device.removeItem.bind(device) }
    vi.stubGlobal('localStorage', blocked)
    expect(run.writeRun(...owner, s => ({ ...s, done: { emain: 2 } })).storageStatus).toBe('session')
    vi.resetModules()
    const reopened = await import('../runState')
    expect(reopened.getRunDraft(...owner)).toMatchObject({ storageStatus: 'session', state: { done: { emain: 2 } } })
  })

  it('isolates owner/date/workout keys and rejects corrupted or foreign drafts', () => {
    run.writeRun(...owner, s => ({ ...s, done: { emain: 2 } }))
    expect(run.readRun('another-athlete', owner[1], owner[2]).done).toEqual({})
    expect(run.readRun(owner[0], '2026-11-30', owner[2]).done).toEqual({})
    expect(run.readRun(owner[0], owner[1], 'another-workout').done).toEqual({})
    const corruptedKey = 'chalkup:run:athlete:2026-11-29:corrupted'
    localStorage.setItem(corruptedKey, '{broken')
    expect(run.getRunDraft(owner[0], owner[1], 'corrupted')).toMatchObject({ exists: false, state: { done: {} } })
    expect(run.getRunDraft(owner[0], owner[1], 'corrupted').storageError).toContain('could not be read')
    const repaired = run.writeRun(owner[0], owner[1], 'corrupted', s => ({ ...s, prescriptionSignature: 'current-prescription' }))
    expect(repaired.storageError).toContain('could not be read')
    expect(run.startRunOver(owner[0], owner[1], 'corrupted').storageError).toBeNull()
    localStorage.setItem('chalkup:run:athlete:2026-11-29:foreign', localStorage.getItem(key))
    expect(run.getRunDraft(owner[0], owner[1], 'foreign').exists).toBe(false)
  })

  it('clears without re-saving and resets all feedback, deadlines and submission identity on start over', () => {
    const original = run.writeRun(...owner, s => ({ ...s, done: { emain: 1 },
      feedback: { feel: 'hard', rpe: 8, note: 'Draft' }, rest: run.createRunTimer(30, { rowKey: 'emain', set: 1 }) }))
    const listener = vi.fn()
    const unsubscribe = run.subscribeRun(...owner, listener)
    expect(run.clearRun(...owner).exists).toBe(false)
    expect(localStorage.getItem(key)).toBeNull()
    expect(run.getRunDraft(...owner).exists).toBe(false)
    expect(localStorage.getItem(key)).toBeNull()
    const restarted = run.startRunOver(...owner)
    expect(restarted).toMatchObject({ exists: true, state: { done: {}, rest: null, feedback: { feel: null, rpe: null, note: '' } } })
    expect(restarted.state.submissionId).not.toBe(original.state.submissionId)
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('adopts newer cross-tab undo and ignores stale or unrelated storage events', () => {
    const initial = run.writeRun(...owner, s => ({ ...s, done: { emain: 2 } }))
    const envelope = JSON.parse(localStorage.getItem(key))
    envelope.state = { ...envelope.state, updatedAt: initial.state.updatedAt + 100, done: { emain: 1 } }
    const event = { key, newValue: JSON.stringify(envelope), storageArea: localStorage }
    run.receiveRunStorage(...owner, event)
    expect(run.getRunDraft(...owner)).toMatchObject({ externalUpdate: true, state: { done: { emain: 1 } } })
    run.receiveRunStorage(...owner, { ...event, key: 'another-key', newValue: null })
    envelope.state.updatedAt -= 200
    envelope.state.done.emain = 3
    run.receiveRunStorage(...owner, { ...event, newValue: JSON.stringify(envelope) })
    expect(run.readRun(...owner).done.emain).toBe(1)
  })

  it('retains the exact pending feedback payload after an uncertain submission and rejects another owner', async () => {
    const state = run.readRun(...owner)
    const payload = { p_workout_id: owner[2], p_submission_id: state.submissionId,
      p_completed_date: owner[1], p_emoji_rating: 'good', p_rpe: 6, p_notes: 'Retry unchanged',
      p_completion: { version: 1, items: [{ group: 'main', row_id: 'row', exercise_id: 'exercise',
        prescribed_sets: 3, completed_sets: 2, reps: 10, duration_seconds: null, rest_seconds: 30 }] } }
    run.writeRun(...owner, s => ({ ...s, pendingSubmission: { payload } }))
    vi.resetModules()
    const reopened = await import('../runState')
    expect(reopened.readRun(...owner).pendingSubmission).toEqual({ payload })
    expect(reopened.writeRun(...owner, s => ({ ...s,
      pendingSubmission: { payload: { ...payload, p_workout_id: 'different-workout' } } })).blocked).toBe(true)
    expect(reopened.writeRun(...owner, s => ({ ...s,
      pendingSubmission: { payload: { ...payload, p_submission_id: 'different-id' } } })).blocked).toBe(true)
    expect(reopened.readRun(...owner).pendingSubmission).toEqual({ payload })
  })

  it('reconciles changes made in another tab while this workout hook was unmounted', () => {
    const initial = run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } }))
    const envelope = JSON.parse(localStorage.getItem(key))
    envelope.state = { ...envelope.state, updatedAt: initial.state.updatedAt + 100, done: { emain: 3 } }
    localStorage.setItem(key, JSON.stringify(envelope))
    expect(run.refreshRunDraft(...owner)).toMatchObject({ externalUpdate: true, state: { done: { emain: 3 } } })
    localStorage.removeItem(key)
    expect(run.refreshRunDraft(...owner).exists).toBe(false)
  })

  it('does not let an earlier successful request clear a remotely restarted draft', () => {
    const first = run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } }))
    const envelope = JSON.parse(localStorage.getItem(key))
    envelope.state = { ...run.newRunState(), updatedAt: first.state.updatedAt + 100, done: { emain: 2 } }
    localStorage.setItem(key, JSON.stringify(envelope))
    expect(run.clearRun(...owner, first.state.submissionId)).toMatchObject({ cleared: false, exists: true, state: { done: { emain: 2 } } })
    expect(localStorage.getItem(key)).not.toBeNull()
    expect(run.clearRun(...owner, envelope.state.submissionId)).toMatchObject({ cleared: true, exists: false })
  })

  it('reports the usable session store before a first save if device reads are blocked', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('Blocked') } })
    expect(run.getRunDraft(...owner)).toMatchObject({ exists: false, storageStatus: 'session' })
  })

  it('does not overwrite or restart a pending request received from another tab', () => {
    const first = run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } }))
    const envelope = JSON.parse(localStorage.getItem(key))
    const payload = { p_workout_id: owner[2], p_submission_id: first.state.submissionId,
      p_completed_date: owner[1], p_emoji_rating: 'good', p_rpe: null, p_notes: null,
      p_completion: { version: 1, items: [{ group: 'main', row_id: 'row', exercise_id: 'exercise',
        prescribed_sets: 3, completed_sets: 1, reps: 10, duration_seconds: null, rest_seconds: 30 }] } }
    envelope.state = { ...envelope.state, updatedAt: first.state.updatedAt + 100, pendingSubmission: { payload } }
    localStorage.setItem(key, JSON.stringify(envelope))
    expect(run.startRunOver(...owner)).toMatchObject({ blocked: true, state: { pendingSubmission: { payload } } })
    expect(run.writeRun(...owner, s => ({ ...s, done: { emain: 2 } }))).toMatchObject({ blocked: true, state: { done: { emain: 1 } } })
    expect(run.writeRun(...owner, s => ({ ...s, feedback: { ...s.feedback, note: 'Changed after sending' } })).blocked).toBe(true)
    expect(run.writeRun(...owner, s => ({ ...s, pendingSubmission: null })).state.pendingSubmission).toBeNull()
    expect(run.startRunOver(...owner).blocked).not.toBe(true)
  })

  it('a functional no-op neither writes storage nor advances a draft revision', () => {
    const first = run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } }))
    const spy = vi.spyOn(Storage.prototype, 'setItem')
    expect(run.writeRun(...owner, s => s)).toBe(first)
    expect(spy).not.toHaveBeenCalled()
  })

  it('converges on shared storage when concurrent tabs have equal revision timestamps', () => {
    const initial = run.writeRun(...owner, s => ({ ...s, done: { emain: 1 } }))
    const eventValue = localStorage.getItem(key)
    const winner = JSON.parse(eventValue)
    winner.state.done = { emain: 2 }
    localStorage.setItem(key, JSON.stringify(winner))
    run.receiveRunStorage(...owner, { key, newValue: eventValue, storageArea: localStorage })
    expect(run.getRunDraft(...owner)).toMatchObject({ externalUpdate: true, state: { updatedAt: initial.state.updatedAt, done: { emain: 2 } } })
  })
})

describe('deadline-based workout timers', () => {
  it('derives the correct remaining time after suspension and zero rest clears the previous timer', () => {
    const timer = run.createRunTimer(30, { rowKey: 'emain', set: 1 }, 1000)
    expect(run.remainingRunSeconds(timer, 24000)).toBe(7)
    expect(run.remainingRunSeconds(timer, 31000)).toBe(0)
    expect(run.remainingRunSeconds(timer, 80000)).toBe(0)
    expect(run.createRunTimer(0, { rowKey: 'ezero', set: 1 }, 1000)).toBeNull()
  })
  it('extends the deadline and cancels only timers belonging to the undone set', () => {
    const rest = run.createRunTimer(30, { rowKey: 'emain', set: 1 }, 1000)
    const hold = run.createRunTimer(20, { rowKey: 'ehold', set: 1 }, 1000)
    expect(run.extendRunTimer(rest, 15, 5000)).toMatchObject({ deadline: 46000, total: 45 })
    expect(run.cancelRunTimersForSet({ rest, hold }, 'emain', 1)).toEqual({ rest: null, hold })
    expect(run.cancelRunTimersForSet({ rest, hold }, 'emain', 2)).toEqual({ rest, hold })
  })
})
