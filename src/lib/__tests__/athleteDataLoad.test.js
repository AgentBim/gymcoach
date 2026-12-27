import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadAthleteMessages, loadAthletePortal, loadWorkoutPreview } from '../athleteDataLoad'
import { createCollectionLoad } from '../collectionLoad'

const prescription = { id: 'row', sets: 3, reps: 10, exercises: { id: 'exercise', name: 'Bridge' } }
const workoutResults = () => ({ workouts: { data: { id: 'workout', name: 'Session' } }, workout_exercises: { data: [prescription] }, workout_prehab: { data: [] } })
const portalResults = () => ({
  athletes: { data: { id: 'athlete', active_program_id: 'program' } },
  programs: { data: { id: 'program', name: 'Plan' } }, program_days: { data: [] }, athlete_day_overrides: { data: [] },
  workout_feedback: { data: [] }, workout_assignments: { data: [] }, messages: { data: [] }, thread_state: { data: null }, schedule_requests: { data: [] }, athlete_coach_name: { data: 'Coach' },
})
function clientFor(results) {
  const requests = []
  const request = name => {
    const info = { name }
    requests.push(info)
    const query = {
      select() { return query }, eq(field, value) { info.equal = [field, value]; return query }, range() { return query }, order() { return query }, is() { return query }, gt(field, value) { info.gt = [field, value]; return query }, maybeSingle() { return query },
      abortSignal(signal) { info.signal = signal; return query },
      then(resolve, reject) { return Promise.resolve(results[name]).then(resolve, reject) },
    }
    return query
  }
  return { from: request, rpc: request, requests }
}
const hydrate = async (exercises, prehab) => ({ exercises, prehab })
afterEach(() => vi.useRealTimers())

describe('atomic workout prescriptions', () => {
  it('returns only a fully loaded main/prehab prescription and passes cancellation to every query', async () => {
    const client = clientFor(workoutResults()), signal = new AbortController().signal
    expect(await loadWorkoutPreview(client, 'workout', hydrate, signal)).toMatchObject({ workout: { id: 'workout' }, exercises: [prescription], prehabExercises: [] })
    expect(client.requests).toHaveLength(3)
    expect(client.requests.every(q => q.signal === signal)).toBe(true)
  })
  it.each(['workouts', 'workout_exercises', 'workout_prehab'])('rejects failed %s reads instead of publishing an empty/partial workout', async table => {
    const results = workoutResults()
    results[table] = { data: null, error: { message: 'Network failure' } }
    const media = vi.fn(hydrate)
    await expect(loadWorkoutPreview(clientFor(results), 'workout', media)).rejects.toThrow('Couldn’t load')
    expect(media).not.toHaveBeenCalled()
  })
  it('distinguishes an unavailable parent from an empty but valid prescription', async () => {
    const results = workoutResults()
    results.workouts.data = null
    expect(await loadWorkoutPreview(clientFor(results), 'missing', hydrate)).toEqual({ workout: null, exercises: [], prehabExercises: [] })
    results.workouts.data = { id: 'empty' }; results.workout_exercises.data = []
    expect(await loadWorkoutPreview(clientFor(results), 'empty', hydrate)).toEqual({ workout: { id: 'empty' }, exercises: [], prehabExercises: [] })
  })
  it.each([{ ...prescription, exercises: null }, { ...prescription, sets: 0 }, { ...prescription, sets: '3' }])('rejects incomplete exercise rows: %j', async row => {
    const results = workoutResults(); results.workout_exercises.data = [row]
    await expect(loadWorkoutPreview(clientFor(results), 'workout', hydrate)).rejects.toThrow('unavailable or incomplete')
  })
  it('retains the previous complete prescription after a relation failure, then recovers on retry', async () => {
    let snapshot
    const runner = createCollectionLoad(s => { snapshot = s })
    const results = workoutResults(), client = clientFor(results)
    await runner.run('workout', signal => loadWorkoutPreview(client, 'workout', hydrate, signal))
    results.workout_prehab = { data: null, error: { message: 'Offline' } }
    expect(await runner.run('workout', signal => loadWorkoutPreview(client, 'workout', hydrate, signal))).toBe(false)
    expect(snapshot).toMatchObject({ hasData: true, pending: false, error: expect.any(Error), data: { exercises: [prescription] } })
    results.workout_prehab = { data: [] }
    expect(await runner.run('workout', signal => loadWorkoutPreview(client, 'workout', hydrate, signal))).toBe(true)
    expect(snapshot.error).toBeNull()
  })
  it('times out a stuck prescription request and ignores its late result', async () => {
    vi.useFakeTimers()
    let snapshot, resolve, signal
    const pending = new Promise(done => { resolve = done })
    const results = workoutResults(); results.workout_prehab = pending
    const runner = createCollectionLoad(s => { snapshot = s }, 100)
    const request = runner.run('workout', s => { signal = s; return loadWorkoutPreview(clientFor(results), 'workout', hydrate, s) })
    await vi.advanceTimersByTimeAsync(100)
    expect(await request).toBe(false)
    expect(signal.aborted).toBe(true)
    expect(snapshot).toMatchObject({ hasData: false, pending: false, error: expect.any(Error) })
    resolve({ data: [] }); await Promise.resolve(); await Promise.resolve()
    expect(snapshot.hasData).toBe(false)
  })
})

describe('atomic athlete portal snapshots', () => {
  it('refreshes the program and start date from the athlete row while messaging can fail independently', async () => {
    const results = portalResults()
    results.athletes.data = { id: 'athlete', active_program_id: 'replacement', program_started_on: '2026-12-28' }
    results.programs.data = { id: 'replacement' }
    results.messages = { error: { message: 'Offline' } }
    const client = clientFor(results)
    await expect(loadAthleteMessages(client, 'athlete')).rejects.toThrow('Offline')
    await expect(loadAthletePortal(client, 'athlete')).resolves.toMatchObject({
      athlete: { program_started_on: '2026-12-28' }, program: { id: 'replacement' },
    })
    expect(client.requests.find(q => q.name === 'programs').equal).toEqual(['id', 'replacement'])
  })

  const athlete = 'athlete'
  it.each(['athletes', 'programs', 'program_days', 'athlete_day_overrides', 'workout_feedback', 'workout_assignments'])('checks %s errors rather than treating them as an empty schedule or completion history', async table => {
    const results = portalResults(); results[table] = { data: null, error: { message: 'Offline' } }
    await expect(loadAthletePortal(clientFor(results), athlete)).rejects.toThrow(/Couldn.t load|Offline/)
  })
  it('accepts genuine empty lists and nullable message-read state, with cancellation in both loads', async () => {
    const client = clientFor(portalResults()), signal = new AbortController().signal
    expect(await loadAthletePortal(client, athlete, signal)).toMatchObject({ program: { id: 'program' }, days: [], feedback: [] })
    expect(await loadAthleteMessages(client, athlete, signal)).toMatchObject({ messages: [], thread: null })
    expect(client.requests).toHaveLength(10)
    expect(client.requests.every(q => q.signal === signal)).toBe(true)
  })
  it('requests only assignments that have not expired', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))
    const client = clientFor(portalResults())
    await loadAthletePortal(client, athlete)
    expect(client.requests.find(request => request.name === 'workout_assignments').gt).toEqual(['expires_at', '2026-11-29T12:00:00.000Z'])
  })
  it('does not invent an unassigned state when an active program is inaccessible', async () => {
    const results = portalResults(); results.programs.data = null
    await expect(loadAthletePortal(clientFor(results), athlete)).rejects.toThrow('assigned program is unavailable')
  })
  it('skips program queries for an athlete with no active program', async () => {
    const results = portalResults(); results.athletes.data.active_program_id = null
    const client = clientFor(results)
    expect(await loadAthletePortal(client, athlete)).toMatchObject({ program: null, days: [] })
    expect(client.requests.map(q => q.name)).not.toContain('programs')
    expect(client.requests).toHaveLength(4)
  })
})
