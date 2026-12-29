// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), auth: {} }))
const view = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../lib/supabase', async () => ({ supabase: (await import('../../lib/__tests__/support/liveDatabase')).withoutRuns(api) }))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => view.mobile }))
vi.mock('../../hooks/useInboxCount', () => ({ useInboxCount: () => 0, notifyInboxChanged() {} }))
vi.mock('../../lib/exerciseMedia', () => ({ hydrateExerciseMedia: async rows => rows }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))

import { AuthProvider } from '../../hooks/useAuth'
import ProtectedRoute from '../../components/ProtectedRoute'
import { shiftDateStr, todayLocal } from '../../lib/streaks'
import AthleteForm from '../AthleteForm'
import AthleteHub from '../AthleteHub'
import AthleteView from '../AthleteView'
import ProgramBuilder from '../ProgramBuilder'
import Programs from '../Programs'
import Today from '../Today'

let root, host, router, tables, failWrites, onAuth, writes
const session = { user: { id: 'coach', email: 'coach@example.com' } }
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const text = () => document.body.textContent
const all = (selector = 'button') => [...document.querySelectorAll(selector)]
const find = name => all('button, a').find(el => el.textContent.trim() === name || el.getAttribute('aria-label') === name)
const dialog = name => all('dialog').find(el => el.getAttribute('aria-label').includes(name))
const alertText = (inside = document) => inside.querySelector('[role="alert"]')?.textContent
async function click(name) {
  const el = typeof name === 'string' ? find(name) : name
  expect(el, String(name)).toBeTruthy()
  await act(async () => el.click())
  await settle()
}

// A tiny in-memory table store: filters on updates really decide which rows
// change, so a wrong or missing guard shows up in the data.
function query(table) {
  const filters = []
  let patch = null, one = false
  const add = test => { filters.push(test); return chain }
  const chain = new Proxy({
    eq: (col, value) => add(row => !(col in row) || row[col] === value),
    is: (col, value) => add(row => (row[col] ?? null) === value),
    or: text => add(row => !patch || text.split(',').some(part => {
      const [col, op, value] = part.split('.')
      return op === 'is' ? row[col] == null : String(row[col]) === value
    })),
    update: value => { patch = value; return chain },
    single: () => { one = true; return chain },
    then: (resolve, reject) => {
      const run = () => {
        if (patch && failWrites) return { data: null, error: { message: 'Offline' } }
        const rows = (tables[table] || []).filter(row => filters.every(test => test(row)))
        if (patch) { writes.push({ table, patch, rows: rows.length }); rows.forEach(row => Object.assign(row, patch)) }
        if (one && !rows.length) return { data: null, error: { code: 'PGRST116', message: 'No rows' } }
        const copy = structuredClone(rows)
        return { data: one ? copy[0] : copy, error: null }
      }
      return Promise.resolve().then(run).then(resolve, reject)
    },
  }, { get: (target, method) => target[method] || (() => chain) })
  return chain
}

const guard = el => <ProtectedRoute>{el}</ProtectedRoute>
async function mount(path) {
  router = createMemoryRouter([
    { path: '/today', element: guard(<Today />) },
    { path: '/athletes/:id', element: guard(<AthleteHub />) },
    { path: '/athletes/:id/edit', element: guard(<AthleteForm />) },
    { path: '/plan/programs', element: guard(<Programs />) },
    { path: '/plan/programs/:id', element: guard(<ProgramBuilder />) },
    { path: '/share/:token', element: <AthleteView /> },
    { path: '/login', element: <p>Login page</p> },
  ], { initialEntries: [path] })
  await act(async () => root.render(<AuthProvider><RouterProvider router={router} /></AuthProvider>))
  await settle(); await settle()
}
const where = () => router.state.location.pathname + router.state.location.search

const START = '2026-01-07' // a Wednesday, which adding someone again would never give
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const Request = globalThis.Request
  vi.stubGlobal('Request', class extends Request { constructor(input, init) { super(input, { ...init, signal: undefined }) } })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  Element.prototype.scrollIntoView = () => {}
  view.mobile = false; failWrites = false; writes = []
  const today = todayLocal()
  tables = {
    coaches: [{ id: 'coach', full_name: 'Test Coach' }],
    athletes: [
      { id: 'a1', full_name: 'First Athlete', user_id: 'login', active_program_id: 'p1', program_started_on: START, current_streak: 0 },
      { id: 'a2', full_name: 'Second Athlete', user_id: 'login2', active_program_id: null, program_started_on: null, current_streak: 0 },
    ],
    programs: [{ id: 'p1', name: 'Base Block', duration_weeks: 12, program_days: [], athletes: [] }],
    workout_assignments: [{ id: 'as1', athlete_id: 'a1', assignment_token: 'token', assigned_at: `${today}T10:00:00Z`, expires_at: '2999-01-01T00:00:00Z', revoked_at: null, workouts: { id: 'w1', name: 'Extra core' } }],
  }
  api.from.mockImplementation(query)
  api.rpc.mockResolvedValue({ data: null, error: null })
  api.auth = {
    getSession: async () => ({ data: { session } }),
    onAuthStateChange: fn => { onAuth = fn; return { data: { subscription: { unsubscribe() {} } } } },
    signOut: vi.fn(async () => { onAuth('SIGNED_OUT', null); return { error: null } }),
  }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  router.dispose(); host.remove(); vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllGlobals()
})

describe('removing an athlete from a program', () => {
  const athlete = () => tables.athletes[0]

  it('puts back the original program and start date on Undo', async () => {
    await mount('/plan/programs/p1')
    await click('Remove First Athlete')
    expect(athlete()).toMatchObject({ active_program_id: null, program_started_on: null })
    await click('Undo')
    expect(athlete()).toMatchObject({ active_program_id: 'p1', program_started_on: START })
    expect(text()).toContain('back on the program, with the same start date')
    expect(find('Remove First Athlete')).toBeTruthy()
  })

  it('says when Undo failed and lets the coach try again', async () => {
    await mount('/plan/programs/p1')
    await click('Remove First Athlete')
    failWrites = true
    await click('Undo')
    expect(alertText()).toContain('Couldn’t undo. First Athlete is still off this program.')
    failWrites = false
    await click('Try again')
    expect(athlete()).toMatchObject({ active_program_id: 'p1', program_started_on: START })
    expect(alertText()).toBeUndefined()
  })

  it('keeps a failed Undo on screen until it is dismissed', async () => {
    await mount('/plan/programs/p1')
    await click('Remove First Athlete')
    failWrites = true
    vi.useFakeTimers()
    await act(async () => find('Undo').click())
    await act(async () => vi.advanceTimersByTimeAsync(60000))
    expect(find('Try again')).toBeTruthy()
    vi.useRealTimers()
    await click('Dismiss')
    expect(find('Try again')).toBeUndefined()
  })

  it('does not take the athlete off a program they were given meanwhile', async () => {
    await mount('/plan/programs/p1')
    await click('Remove First Athlete')
    Object.assign(athlete(), { active_program_id: 'p2', program_started_on: '2026-02-02' })
    await click('Undo')
    expect(athlete()).toMatchObject({ active_program_id: 'p2', program_started_on: '2026-02-02' })
    expect(alertText()).toContain('another program')
    expect(find('Try again')).toBeUndefined()
  })

  it('removes nothing when the start date shown is out of date', async () => {
    await mount('/plan/programs/p1')
    athlete().program_started_on = '2026-02-02'
    await click('Remove First Athlete')
    expect(athlete()).toMatchObject({ active_program_id: 'p1', program_started_on: '2026-02-02' })
    expect(text()).toContain('nothing was removed')
    expect(find('Undo')).toBeUndefined()
  })

  it('has a full-size remove button', async () => {
    await mount('/plan/programs/p1')
    expect(find('Remove First Athlete').style).toMatchObject({ width: '44px', height: '44px' })
  })
})

describe('removing an extra workout', () => {
  const assignment = () => tables.workout_assignments[0]

  it('brings back the same assignment on Undo, after a failed try', async () => {
    const before = { ...assignment() }
    await mount('/athletes/a1')
    await click('Remove Extra core')
    expect(assignment().revoked_at).toBeTruthy()
    expect(find('Remove Extra core')).toBeUndefined()
    failWrites = true
    await click('Undo')
    expect(alertText()).toContain('Couldn’t undo. Extra core is still removed.')
    failWrites = false
    await click('Try again')
    expect(assignment()).toEqual(before)
    expect(find('Remove Extra core')).toBeTruthy()
  })

  it('does not revive an old link when the workout was assigned again meanwhile', async () => {
    await mount('/athletes/a1')
    await click('Remove Extra core')
    Object.assign(assignment(), { assignment_token: 'new token', revoked_at: null })
    const latest = { ...assignment() }
    await click('Undo')
    expect(assignment()).toEqual(latest)
    expect(alertText()).toContain('nothing was changed')
  })

  it('has full-size, separate buttons', async () => {
    await mount('/athletes/a1')
    for (const name of ['Copy link for Extra core', 'Remove Extra core']) expect(find(name).style).toMatchObject({ width: '44px', height: '44px' })
  })
})

describe('errors inside dialogs', () => {
  const row = name => all('[role="checkbox"]').find(el => el.textContent.includes(name))

  it('keeps the program dialog and its choices open when assigning fails', async () => {
    await mount('/plan/programs')
    await click('Assign')
    await click(row('Second Athlete'))
    api.rpc.mockResolvedValueOnce({ error: { message: 'Offline' } })
    await click('Save')
    expect(alertText(dialog('Assign Base Block'))).toContain('Offline')
    expect(row('Second Athlete').getAttribute('aria-checked')).toBe('true')

    await click('Save')
    const [first, second] = api.rpc.mock.calls.filter(([name]) => name === 'assign_program_roster')
    expect(second).toEqual(first)
    expect(second[1].p_changes).toEqual([{ id: 'a2', previous_program: null, previous_start: null, assigned: true }])
    expect(dialog('Assign Base Block')).toBeUndefined()
    expect(text()).toContain('Assigned to 2 athletes')
  })

  it('loads the latest list when someone’s program changed, without undoing that change', async () => {
    await mount('/plan/programs')
    await click('Assign')
    await click(row('Second Athlete'))
    tables.athletes[0].active_program_id = null; tables.athletes[0].program_started_on = null
    api.rpc.mockResolvedValueOnce({ error: { message: 'An athlete assignment changed. Reload and try again.' } })
    await click('Save')
    expect(alertText(dialog('Assign Base Block'))).toContain('Your choices are kept')
    expect(row('First Athlete').getAttribute('aria-checked')).toBe('false')
    expect(row('Second Athlete').getAttribute('aria-checked')).toBe('true')
    await click('Save')
    expect(api.rpc.mock.calls.at(-1)[1].p_changes.map(c => c.id)).toEqual(['a2'])
  })

  it('shows a failed portal reset inside its dialog', async () => {
    await mount('/athletes/a1')
    await click('Reset portal access')
    api.rpc.mockResolvedValueOnce({ error: { message: 'Offline' } })
    await click([...dialog('Reset portal access').querySelectorAll('button')].at(-1))
    expect(alertText(dialog('Reset portal access'))).toContain('Offline')
  })

  it('shows a failed week reset inside its dialog', async () => {
    tables.athlete_day_overrides = [{ athlete_id: 'a1', date: shiftDateStr(todayLocal(), 1), day_type: 'rest', workout_id: null }]
    await mount('/athletes/a1')
    await click('Reset to program')
    api.rpc.mockResolvedValueOnce({ error: { message: 'Offline' } })
    await click([...dialog('week?').querySelectorAll('button')].at(-1))
    expect(alertText(dialog('week?'))).toContain('Offline')
  })
})

describe('phone layout', () => {
  it('scrolls the week strip and keeps the selected week in view', async () => {
    view.mobile = true
    await mount('/plan/programs/p1')
    const strip = document.querySelector('[role="group"][aria-label="Week"]')
    expect(strip.className).toBe('week-strip')
    expect(strip.children).toHaveLength(12)
    Object.defineProperty(strip, 'clientWidth', { value: 390 })
    ;[...strip.children].forEach((el, i) => {
      Object.defineProperty(el, 'offsetLeft', { value: 16 + i * 52 })
      Object.defineProperty(el, 'offsetWidth', { value: 44 })
    })
    await click(strip.children[11])
    expect(strip.scrollLeft).toBe(16 + 11 * 52 - (390 - 44) / 2)
  })

  it('gives Today’s actions their own row under the name and reason', async () => {
    view.mobile = true
    tables.athletes[0].program_started_on = shiftDateStr(todayLocal(), -30)
    tables.workout_feedback = [{ id: 'f1', athlete_id: 'a1', completed_date: todayLocal(), submitted_at: new Date().toISOString(), notes: 'Wrist hurts', rpe: 9, workouts: { id: 'w1', name: 'Leg day' } }]
    await mount('/today')
    const reply = find('Reply')
    expect(reply).toBeTruthy()
    expect(reply.parentElement.textContent).not.toContain('First Athlete')
    expect(reply.parentElement.parentElement.style.flexDirection).toBe('column')
  })

  it('fits all ten effort buttons in two rows of full-size buttons', async () => {
    view.mobile = true
    api.rpc.mockResolvedValue({ data: { workout: { name: 'Shared workout' }, exercises: [{ id: 'item', sets: 1, reps: 5, exercises: { name: 'Squat' } }] } })
    await mount('/share/token')
    await click('Start workout →')
    await click(all('span').find(el => el.textContent === 'Squat').parentElement.parentElement.nextElementSibling)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
    const ten = find('10')
    expect(ten.parentElement.style.gridTemplateColumns).toBe('repeat(5, minmax(44px, 1fr))')
    expect(ten.style.minHeight).toBe('44px')
    expect(ten.style.width).toBe('')
    await click(ten)
    expect(ten.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('coach sign-out', () => {
  it('shows the account on a phone and signs out to a plain login page', async () => {
    view.mobile = true
    await mount('/today')
    await click('Account: Test Coach')
    expect(dialog('Coach account').textContent).toContain('Test Coach')
    expect(dialog('Coach account').textContent).toContain('coach@example.com')
    await click('Sign out')
    expect(where()).toBe('/login')
    await act(async () => router.navigate('/today')); await settle()
    expect(where()).toBe('/login')
  })

  it('keeps the coach signed in when it fails, ignores repeats and can be retried', async () => {
    view.mobile = true
    let finish
    api.auth.signOut.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mount('/today')
    await click('Account: Test Coach')
    await click('Sign out')
    expect(find('Signing out…').disabled).toBe(true)
    await act(async () => find('Signing out…').click())
    expect(api.auth.signOut).toHaveBeenCalledTimes(1)
    await act(async () => finish({ error: new Error('Offline') })); await settle()
    expect(where()).toBe('/today')
    expect(alertText(dialog('Coach account'))).toContain('you are still signed in')
    await click('Try signing out again')
    expect(where()).toBe('/login')
  })

  it('still sends someone whose session ended back to their page after login', async () => {
    await mount('/today')
    await act(async () => onAuth('SIGNED_OUT', null)); await settle()
    expect(where()).toBe('/login?next=%2Ftoday')
  })

  it.each([
    ['a program', '/plan/programs/p1', '[aria-label="Program name"]'],
    ['an athlete profile', '/athletes/a1/edit', 'input'],
  ])('warns before signing out with unsaved edits to %s', async (_, path, field) => {
    await mount(path)
    await act(async () => Simulate.change(document.querySelector(field), { target: { value: 'Renamed' } }))
    await click('Sign out')
    expect(text()).toContain('Sign out without saving?')
    expect(api.auth.signOut).not.toHaveBeenCalled()
    await click('Keep editing')
    expect(where()).toBe(path)
    expect(document.querySelector(field).value).toBe('Renamed')

    // A failed sign-out keeps the edits too.
    api.auth.signOut.mockResolvedValueOnce({ error: new Error('Offline') })
    await click('Sign out')
    await click('Discard and sign out')
    expect(where()).toBe(path)
    expect(document.querySelector(field).value).toBe('Renamed')

    await click('Try signing out again')
    await click('Discard and sign out')
    expect(where()).toBe('/login')
  })
})
