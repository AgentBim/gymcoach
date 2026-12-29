// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), update: vi.fn() }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api) }))
vi.mock('../../hooks/useAuth', () => {
  const auth = { user: { id: 'coach' }, coach: { full_name: 'Test Coach' } }
  return { useAuth: () => auth }
})
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))
vi.mock('../../components/Layout', () => ({ default: ({ children }) => <main>{children}</main> }))

import { todayLocal, shiftDateStr } from '../../lib/streaks'
import { useRoster } from '../../lib/useRoster'
import AthleteHub from '../AthleteHub'
import Athletes from '../Athletes'
import AthleteView from '../AthleteView'
import Today from '../Today'

let host, root, router, failing, tables
const button = name => [...host.querySelectorAll('button')].find(el => el.textContent.trim() === name)
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const text = () => host.textContent
async function click(el) { expect(el).toBeTruthy(); await act(async () => el.click()); await settle() }
async function mount(path, pattern, element) {
  router = createMemoryRouter([{ path: pattern, element }], { initialEntries: [path] })
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
}

// Any chain of query calls resolves to the table's rows, or an error while it
// is failing. single() gives the first row.
function query(table) {
  let one = false
  const chain = new Proxy({}, {
    get: (_, method) => {
      if (method === 'then') return (resolve, reject) => {
        const rows = tables[table] || []
        const result = failing.has(table) ? { data: null, error: { code: '', message: 'Offline' } } : { data: one ? rows[0] ?? null : rows, error: null }
        return Promise.resolve(result).then(resolve, reject)
      }
      return (...args) => {
        if (method === 'single') one = true
        if (method === 'update') api.update(...args)
        return chain
      }
    },
  })
  return chain
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const today = todayLocal(), yesterday = shiftDateStr(today, -1)
  failing = new Set()
  // Trained yesterday, so a failed read must never turn into a missed session.
  tables = {
    athletes: [{ id: 'athlete', full_name: 'Test Athlete', user_id: 'login', active_program_id: 'program', program_started_on: yesterday, current_streak: 4, streak_last_computed_date: shiftDateStr(today, -2) }],
    programs: [{ id: 'program', name: 'Base Block', duration_weeks: 1 }],
    athlete_day_overrides: [{ athlete_id: 'athlete', date: yesterday, day_type: 'training', workout_id: 'workout' }],
    workout_feedback: [{ id: 'log', athlete_id: 'athlete', completed_date: yesterday, submitted_at: `${yesterday}T12:00:00Z`, workouts: { id: 'workout', name: 'Leg day' } }],
  }
  api.from.mockImplementation(query)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  router?.dispose()
  host.remove()
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

const ROSTER_TABLES = ['athletes', 'programs', 'program_days', 'athlete_day_overrides', 'messages', 'workout_feedback']

describe('coach roster', () => {
  function Roster() {
    const { error, rows, reload } = useRoster('coach')
    return <><p>{error ? 'Load failed' : rows[0]?.streak}</p><button onClick={reload}>Retry roster</button></>
  }
  it.each(ROSTER_TABLES)('does not save a streak after a failed %s read and recomputes on retry', async table => {
    failing.add(table)
    await mount('/', '/', <Roster />)
    expect(text()).toContain('Load failed')
    expect(api.update).not.toHaveBeenCalled()

    failing.clear()
    await click(button('Retry roster'))
    expect(host.querySelector('p').textContent).not.toBe('Load failed')
    expect(Number(host.querySelector('p').textContent)).toBeGreaterThan(0)
  })

  it.each(ROSTER_TABLES)('Today shows an error with Retry after a failed %s read', async table => {
    failing.add(table)
    await mount('/today', '/today', <Today />)
    expect(text()).toContain('Couldn’t load athlete roster')
    for (const wrong of ['All clear', 'all handled', 'Needs you', 'Missed', 'no program', 'Nothing logged']) expect(text()).not.toContain(wrong)

    failing.clear()
    await click(button('Retry'))
    expect(text()).not.toContain('Couldn’t load')
    expect(text()).toContain('Needs you')
  })

  it.each(ROSTER_TABLES)('Athletes shows an error with Retry after a failed %s read', async table => {
    failing.add(table)
    await mount('/athletes', '/athletes', <Athletes />)
    expect(text()).toContain('Couldn’t load athlete roster')
    for (const wrong of ['No athletes', '0 athletes', 'All 0', 'Test Athlete']) expect(text()).not.toContain(wrong)

    failing.clear()
    await click(button('Retry'))
    expect(text()).toContain('Test Athlete')
    expect(text()).toContain('1 athlete')
  })

  it('still says when a coach really has no athletes', async () => {
    tables.athletes = []
    await mount('/athletes', '/athletes', <Athletes />)
    expect(text()).toContain('No athletes yet')
    await mount('/today', '/today', <Today />)
    expect(text()).toContain('All clear for today')
  })
})

describe('athlete page', () => {
  it.each(['athletes', 'program_days', 'athlete_day_overrides', 'workout_feedback'])('shows an error with Retry after a failed %s read', async table => {
    failing.add(table)
    await mount('/athletes/athlete', '/athletes/:id', <AthleteHub />)
    expect(text()).toContain('Couldn’t load athlete')
    expect(text()).not.toContain('Athlete not found')
    expect(text()).not.toContain('Nothing logged yet')

    failing.clear()
    await click(button('Retry'))
    expect(text()).toContain('Test Athlete')
    expect(text()).not.toContain('Couldn’t load athlete')
    expect(text()).toMatch(/Streak[1-9]/) // the streak reloads too
  })
  it('still says when the athlete does not exist', async () => {
    tables.athletes = []
    await mount('/athletes/gone', '/athletes/:id', <AthleteHub />)
    expect(text()).toContain('Athlete not found')
  })
})

it('keeps the answers after a failed shared workout submission and sends them again', async () => {
  let submit
  api.rpc.mockImplementation(async method => method === 'get_shared_workout'
    ? { data: { workout: { name: 'Shared workout' }, exercises: [{ id: 'item', sets: 1, reps: 5, exercises: { name: 'Squat' } }] } }
    : new Promise(resolve => { submit = resolve }))
  const submissions = () => api.rpc.mock.calls.filter(([method]) => method === 'submit_workout_feedback')
  await mount('/share/assignment', '/share/:token', <AthleteView />)
  vi.useFakeTimers()
  const tap = el => act(async () => el.click())
  await tap(button('Start workout →'))
  await tap(host.querySelector('[aria-label="Squat done"]'))
  await act(async () => vi.advanceTimersByTimeAsync(600))
  await tap(button('7'))
  const note = host.querySelector('textarea')
  await act(async () => Simulate.change(note, { target: { value: 'Felt steady' } }))

  await tap(button('Send feedback to coach'))
  await tap(button('Sending...')) // a second tap while sending does nothing
  expect(submissions()).toHaveLength(1)
  await act(async () => submit({ error: new Error('Offline') }))
  expect(host.querySelector('[role="alert"]').textContent).toContain('We couldn’t confirm that your feedback was sent')
  expect(note.value).toBe('Felt steady')
  expect(text()).not.toContain('Feedback sent!')

  await tap(button('Try again'))
  expect(host.querySelector('[role="alert"]')).toBeNull()
  await act(async () => submit({ data: null, error: null }))
  expect(submissions()).toHaveLength(2)
  expect(submissions()[1]).toEqual(submissions()[0])
  expect(submissions()[1][1]).toMatchObject({ p_rpe: 7, p_notes: 'Felt steady' })
  expect(text()).toContain('Feedback sent!')
})
