import { describe, it, expect } from 'vitest'
import { buildWeek, athleteStats, weeklyTrend, programProgress, programWeekOf, weekRange } from '../athleteWeek'

// Fri 2026-10-16, week 2 of a 4-week program started Mon Oct 5.
const TODAY = '2026-10-16'
const program = { id: 'p', duration_weeks: 4 }
const athlete = { program_started_on: '2026-10-05' }
const cells = new Map()
for (let w = 1; w <= 4; w++) {
  ;[0, 1, 3, 4].forEach(d => cells.set(`${w}:${d}`, { workout_id: 'wk', day_type: 'training' }))
  cells.set(`${w}:5`, { workout_id: 'walk', day_type: 'recovery' })
}
const fb = (date, rpe = 7, workout_id = 'wk') => ({ completed_date: date, rpe, workout_id })
const byDate = rows => new Map(rows.map(r => [r.completed_date, r]))

describe('buildWeek', () => {
  const week = overrides => buildWeek({
    monday: '2026-10-12', athlete, program, cells, overrides, today: TODAY,
    feedbackByDate: byDate([fb('2026-10-12'), fb('2026-10-13'), fb('2026-10-15')]),
  })

  it('labels done, rest, due today, optional and rest days', () => {
    expect(week().map(d => d.status)).toEqual(['done', 'done', 'rest', 'done', 'due', 'optional', 'rest'])
  })

  it('marks overridden days as adjusted and honours them', () => {
    const w = week(new Map([['2026-10-16', { day_type: 'rest', workout_id: null }]]))
    expect(w[4]).toMatchObject({ adjusted: true, kind: 'rest', status: 'rest' })
    expect(w[3].adjusted).toBe(false)
  })

  it('can ignore an override to show the program day again', () => {
    const w = buildWeek({
      monday: '2026-10-12', athlete, program, cells, today: TODAY, feedbackByDate: new Map(),
      overrides: new Map([['2026-10-16', { day_type: 'rest', workout_id: null }]]), ignoreOverrideDates: new Set(['2026-10-16']),
    })
    expect(w[4]).toMatchObject({ adjusted: false, status: 'due' })
  })

  it('a past due day with nothing logged is missed', () => {
    const w = buildWeek({ monday: '2026-10-12', athlete, program, cells, today: TODAY, feedbackByDate: new Map() })
    expect(w[0].status).toBe('missed')
    expect(w[4].status).toBe('due')
  })
})

describe('week labels', () => {
  it('finds the program week and the date range', () => {
    expect(programWeekOf(athlete, program, '2026-10-12')).toBe(2)
    expect(programWeekOf(athlete, program, '2026-09-28')).toBeNull()
    expect(weekRange('2026-10-12')).toBe('Oct 12 – 18')
    expect(weekRange('2026-10-26')).toBe('Oct 26 – Nov 1')
  })
})

describe('athleteStats', () => {
  const feedback = [fb('2026-10-12', 7), fb('2026-10-13', 8), fb('2026-10-15', 7), fb('2026-10-06', 6)]
  it('counts the month, averages RPE and measures follow-through', () => {
    const s = athleteStats({ feedback, athlete, program, cells, today: TODAY })
    expect(s.doneThisMonth).toBe(4)
    expect(s.avgRpe).toBe(7)
    // due days since start (Oct 5 .. Oct 15): 5, 6, 8, 9, 12, 13, 15 = 7; logged: 6, 12, 13, 15 = 4
    expect(s.followThrough).toBe(Math.round((4 / 7) * 100))
  })
})

describe('weeklyTrend and programProgress', () => {
  it('sums sessions per week, current week last', () => {
    const t = weeklyTrend({ feedback: [fb('2026-10-12', 8), fb('2026-10-13', 6), fb('2026-10-05', 7)], today: TODAY, n: 3 })
    expect(t.map(x => x.sessions)).toEqual([0, 1, 2])
    expect(t[2]).toMatchObject({ rpe: '7.0', current: true })
  })

  it('reports sessions done of total in this pass', () => {
    const p = programProgress({ athlete, program, cells, feedbackByDate: byDate([fb('2026-10-06'), fb('2026-10-12')]), today: TODAY })
    expect(p).toEqual({ done: 2, total: 16, week: 2 })
  })
})


describe('schedule adherence is distinct from workout activity', () => {
  it('keeps both standby and rest-day logs in activity but not scheduled adherence', () => {
    const smallProgram = { duration_weeks: 1 }
    const smallCells = new Map([['1:0', { workout_id: 'wk' }]])
    const feedback = [fb('2026-10-12', 6, 'standalone'), fb('2026-10-13', 8, 'standalone')]
    const context = { athlete: { program_started_on: '2026-10-12' }, program: smallProgram, cells: smallCells, today: '2026-10-14' }
    const feedbackByDate = byDate(feedback)
    const week = buildWeek({ ...context, monday: '2026-10-12', feedbackByDate })
    expect(week[0]).toMatchObject({ status: 'different', workoutId: 'wk', log: feedback[0] })
    expect(week[1]).toMatchObject({ status: 'logged', log: feedback[1] })
    expect(athleteStats({ ...context, feedback })).toEqual({ doneThisMonth: 2, avgRpe: 7, followThrough: 0 })
    expect(programProgress({ ...context, feedbackByDate })).toEqual({ done: 0, total: 1, week: 1 })
  })

  it('starts a partial cycle on the actual start date and recognizes a replacement plus a rest override', () => {
    const smallProgram = { duration_weeks: 1 }
    const smallCells = new Map([['1:0', { workout_id: 'wk' }], ['1:3', { workout_id: 'thu' }], ['1:4', { workout_id: 'fri' }]])
    const overrides = new Map([
      ['2026-10-15', { day_type: 'training', workout_id: 'approved' }],
      ['2026-10-16', { day_type: 'rest' }],
    ])
    const feedback = [fb('2026-10-12'), fb('2026-10-15', 6, 'approved'), fb('2026-10-16', 7, 'fri')]
    const context = { athlete: { program_started_on: '2026-10-15' }, program: smallProgram, cells: smallCells, overrides }
    const feedbackByDate = byDate(feedback)
    expect(programProgress({ ...context, today: '2026-10-15', feedbackByDate: byDate([feedback[0]]) })).toEqual({ done: 0, total: 1, week: 1 })
    expect(programProgress({ ...context, today: '2026-10-16', feedbackByDate })).toEqual({ done: 1, total: 1, week: 1 })
    expect(programProgress({ ...context, today: '2026-10-19', feedbackByDate })).toEqual({ done: 0, total: 3, week: 1 })
    const week = buildWeek({ ...context, monday: '2026-10-12', today: '2026-10-17', feedbackByDate })
    expect([week[0].status, week[3].status, week[4].status]).toEqual(['logged', 'done', 'logged'])
    expect(athleteStats({ ...context, today: '2026-10-17', feedback }).followThrough).toBe(100)
  })

  it('does not treat a free-training day as scheduled adherence', () => {
    expect(athleteStats({ feedback: [fb('2026-10-15')], athlete: {}, cells: new Map(), today: TODAY }))
      .toEqual({ doneThisMonth: 1, avgRpe: 7, followThrough: null })
  })
})
