import { describe, expect, it, vi } from 'vitest'
import { withoutRuns } from './support/liveDatabase'
import { liveDates, loadWorkoutReach, nameSome, resolveReach } from '../workoutReach'

// Local noon on Wed 2026-10-14. Mondays: Oct 5, Oct 12.
const now = new Date(2026, 9, 14, 12).getTime()
const TODAY = '2026-10-14'
const FAR = '2026-10-19'
const person = (id, over = {}) => ({ id, full_name: id, user_id: 'login-' + id, active_program_id: null, program_started_on: null, ...over })
const onProgram = (id, over = {}) => person(id, { active_program_id: 'p', program_started_on: '2026-10-05', ...over })
const day = (week_number, day_of_week, over = {}) => ({ program_id: 'p', week_number, day_of_week, day_type: 'training', workout_id: 'w', programs: { duration_weeks: 2 }, ...over })
const WED2 = day(2, 2) // today, for someone who started Oct 5
const reach = over => {
  const { reached, openNow } = resolveReach({ workoutId: 'w', athletes: [], assignments: [], programDays: [], overrides: [], feedback: [], now, ...over })
  return { reached: reached.map(a => a.id), openNow: openNow.map(a => a.id) }
}
const extra = id => ({ athlete_id: id })
const change = (id, date, over = {}) => ({ athlete_id: id, date, day_type: 'training', workout_id: 'w', ...over })
const none = { reached: [], openNow: [] }

describe('who a workout reaches', () => {
  it('counts an athlete once, however many routes they have', () => {
    expect(reach({ athletes: [onProgram('a'), person('b')], assignments: [extra('a')], programDays: [day(1, 0), WED2], overrides: [change('a', TODAY)] }))
      .toEqual({ reached: ['a'], openNow: ['a'] })
  })
  it('counts later program days as reached, but not open now', () => {
    expect(reach({ athletes: [onProgram('a')], programDays: [day(1, 0)] })).toEqual({ reached: ['a'], openNow: [] })
  })
  it('leaves out other programs, unstarted plans, rest days and weeks past the end', () => {
    expect(reach({ athletes: [onProgram('a', { active_program_id: 'other' })], programDays: [WED2] })).toEqual(none)
    expect(reach({ athletes: [onProgram('a', { program_started_on: null })], programDays: [WED2] })).toEqual(none)
    expect(reach({ athletes: [onProgram('a')], programDays: [day(2, 2, { day_type: 'rest' }), day(3, 2)] })).toEqual(none)
  })
  it('follows a personal change instead of the program for that day', () => {
    const programDays = [WED2]
    const swappedAway = liveDates(now).map(d => change('a', d, { workout_id: 'other' }))
    expect(reach({ athletes: [onProgram('a')], programDays, overrides: swappedAway })).toEqual({ reached: ['a'], openNow: [] })
    expect(reach({ athletes: [person('b')], overrides: [change('b', TODAY)] })).toEqual({ reached: ['b'], openNow: ['b'] })
    expect(reach({ athletes: [person('b')], overrides: [change('b', FAR)] })).toEqual({ reached: ['b'], openNow: [] })
    expect(reach({ athletes: [person('b')], overrides: [change('b', TODAY, { day_type: 'rest' })] })).toEqual(none)
  })
  it('does not list an athlete who has sent today’s workout as open now', () => {
    const feedback = [{ athlete_id: 'a', completed_date: TODAY }]
    expect(reach({ athletes: [person('a'), person('b')], assignments: [extra('a'), extra('b')], feedback })).toEqual({ reached: ['a', 'b'], openNow: ['b'] })
    expect(reach({ athletes: [onProgram('a')], programDays: [WED2], feedback })).toEqual({ reached: ['a'], openNow: [] })
  })
  it('needs a login for program days, but not for an extra workout’s share link', () => {
    expect(reach({ athletes: [onProgram('a', { user_id: null }), person('b', { user_id: null })], assignments: [extra('b')], programDays: [WED2] }))
      .toEqual({ reached: ['a', 'b'], openNow: ['b'] })
  })
  it('covers athletes whose date is already ahead of, or still behind, the coach’s', () => {
    expect(liveDates(Date.parse('2026-10-14T06:00:00Z'))).toEqual(['2026-10-13', '2026-10-14'])
    expect(liveDates(Date.parse('2026-10-14T15:00:00Z'))).toEqual(['2026-10-14', '2026-10-15'])
  })
  it('names a few athletes and counts the rest', () => {
    const list = n => nameSome(['Ana', 'Leo', 'Maya', 'Noor', 'Tess'].slice(0, n).map(full_name => ({ full_name })))
    expect([1, 2, 3, 5].map(list)).toEqual(['Ana', 'Ana and Leo', 'Ana, Leo and Maya', 'Ana, Leo, Maya and 2 more'])
  })
})

describe('loadWorkoutReach', () => {
  const client = failing => ({ from: table => {
    const calls = client.calls[table] = []
    const query = new Proxy({}, { get: (_, method) => method === 'then'
      ? (ok, no) => Promise.resolve(table === failing ? { error: { message: 'Offline' } } : { data: table === 'workouts' ? { workout_exercises: [], workout_prehab: [] } : [] }).then(ok, no)
      : (...args) => { calls.push([method, ...args]); return query } })
    return query
  } })
  const load = failing => { client.calls = {}; return loadWorkoutReach(withoutRuns(client(failing)), { workoutId: 'w', coachId: 'c' }) }

  it('asks only for assignments that are neither removed nor expired', async () => {
    vi.useFakeTimers({ now })
    await load()
    expect(client.calls.workout_assignments).toEqual(expect.arrayContaining([['eq', 'workout_id', 'w'], ['is', 'revoked_at', null], ['gt', 'expires_at', new Date(now).toISOString()]]))
    vi.useRealTimers()
  })
  it('fails as a whole rather than reporting nobody', async () => {
    for (const table of ['workouts', 'athletes', 'workout_assignments', 'program_days', 'athlete_day_overrides', 'workout_feedback']) {
      await expect(load(table)).rejects.toThrow()
    }
  })
})
