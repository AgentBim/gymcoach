// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ supabase: api }))
vi.mock('../../components/ExerciseMedia', () => ({ default: () => null }))
import AthleteView from '../AthleteView'

const TOKEN = 'ab'.repeat(32)
const row = (id, name, over = {}) => ({ id, position: 0, sets: 3, reps: 10, duration_seconds: null, rest_seconds: 30, exercises: { id: 'x-' + name, name }, ...over })
const refuse = message => ({ data: null, error: { code: 'P0001', message } })
let host, root, server, checks, sends
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const text = () => host.textContent
const named = name => [...host.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === name || el.textContent.trim() === name)
async function tap(name) { expect(named(name), name).toBeTruthy(); await act(async () => named(name).click()); await settle() }
async function open(token = TOKEN) {
  root = createRoot(host)
  await act(async () => root.render(<MemoryRouter key={token} initialEntries={['/share/' + token]}><Routes><Route path="/share/:token" element={<AthleteView />} /></Routes></MemoryRouter>))
  // The draft's key is hashed off the main thread.
  for (let i = 0; i < 20 && !named('Start workout →') && !named('Try again') && !text().includes('not found'); i++) {
    await new Promise(resolve => setImmediate(resolve)); await settle()
  }
}
const refresh = async token => { await act(async () => root.unmount()); await open(token) }
async function finish() {
  for (const item of [...server.prehab, ...server.exercises].map(r => r.exercises.name)) if (named(item + ' done')) await tap(item + ' done')
  await act(async () => { await vi.advanceTimersByTimeAsync(600) })
}
const note = () => host.querySelector('textarea')
async function answer() {
  await tap('Start workout →'); await finish()
  await tap('7'); await act(async () => [...host.querySelectorAll('[aria-pressed]')].find(el => el.textContent.includes('Challenging') || el.textContent.includes('Hard')).click())
  await act(async () => Simulate.change(note(), { target: { value: 'Felt steady' } }))
}
const alert = () => host.querySelector('[role=alert]')
const SEND = 'Send feedback to coach'
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  server = { workout: { id: 'w', name: 'Leg day', athlete_name: 'Ana Perez' }, exercises: [row('m1', 'Squat'), row('m2', 'Lunge', { position: 1 })], prehab: [row('p1', 'Cat Cow')] }
  checks = async () => ({ data: structuredClone(server), error: null })
  sends = async () => ({ data: 'feedback', error: null })
  api.rpc.mockImplementation((method, args) => method === 'get_shared_workout' ? checks(args) : sends(args))
  host = document.createElement('div'); document.body.append(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); sessionStorage.clear(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals() })
const sent = () => api.rpc.mock.calls.filter(([method]) => method === 'submit_workout_feedback').map(([, args]) => args)

describe('sending feedback from a share link', () => {
  it.each([
    ['nothing changed', () => {}],
    ['only the name changed', () => { server.workout.name = 'New name' }],
  ])('sends once when %s, then forgets the answers', async (_, edit) => {
    await open(); await answer(); edit(); await tap(SEND)
    expect(sent()).toEqual([{ p_share_token: TOKEN, p_emoji_rating: 'hard', p_rpe: 7, p_notes: 'Felt steady', p_exercises_completed: 2 }])
    expect(text()).toContain('Feedback sent!')
    expect(document.activeElement.textContent).toBe('Feedback sent!')
    expect(sessionStorage).toHaveLength(0)
  })
  it.each([
    ['a swap', () => { server.exercises[1] = row('n2', 'Hinge', { position: 1 }) }],
    ['a reorder', () => { server.exercises = [row('n1', 'Lunge'), row('n2', 'Squat', { position: 1 })] }],
    ['sets', () => { server.exercises[0].sets = 4 }],
    ['reps', () => { server.exercises[0].reps = 8 }],
    ['time', () => { Object.assign(server.exercises[0], { reps: null, duration_seconds: 30 }) }],
    ['rest', () => { server.exercises[0].rest_seconds = 60 }],
    ['prehab', () => { server.prehab[0].reps = 5 }],
    ['removed prehab', () => { server.prehab = [] }],
    ['an addition', () => { server.exercises.push(row('m3', 'Hinge', { position: 2 })) }],
    ['a removal', () => { server.exercises.pop() }],
  ])('does not send old answers after %s, and lets the athlete send for the new version', async (_, edit) => {
    await open(); await answer(); edit(); await tap(SEND)
    expect(sent()).toHaveLength(0)
    expect(alert().textContent).toContain('Your coach updated this workout. Review the updated workout before sending.')
    expect(document.activeElement).toBe(alert())
    expect(note()).toBeNull()
    expect(host.querySelectorAll('[aria-label$=" done"][aria-pressed=true]')).toHaveLength(0)
    await finish()
    expect(sent()).toHaveLength(0)
    expect(note().value).toBe('Felt steady')
    expect(named('7').getAttribute('aria-pressed')).toBe('true')
    await tap(SEND)
    expect(sent()).toEqual([expect.objectContaining({ p_emoji_rating: 'hard', p_rpe: 7, p_notes: 'Felt steady', p_exercises_completed: server.exercises.length })])
  })
  it('does not send when the check fails or never answers, then can try again', async () => {
    await open(); await answer()
    const working = checks
    checks = async () => ({ data: null, error: { code: '', message: 'Failed to fetch' } })
    await tap(SEND)
    expect(alert().textContent).toContain('couldn’t check whether your coach changed this workout')
    checks = () => new Promise(() => {})
    await tap('Try again'); await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(sent()).toHaveLength(0)
    expect(note().value).toBe('Felt steady')
    checks = working; await tap('Try again')
    expect(sent()).toHaveLength(1)
    expect(text()).toContain('Feedback sent!')
  })
  it('treats a refused count as a changed workout', async () => {
    await open(); await answer()
    sends = async () => { server.exercises.pop(); return refuse('Invalid completed exercise count') }
    await tap(SEND)
    expect(alert().textContent).toContain('Your coach updated this workout')
    expect(sent()).toHaveLength(1)
  })
  it('ignores a second tap while checking and while sending', async () => {
    await open(); await answer()
    let checked, done; const data = structuredClone(server), calls = api.rpc.mock.calls.length
    checks = () => new Promise(resolve => { checked = () => resolve({ data }) })
    sends = () => new Promise(resolve => { done = () => resolve({ data: 'id', error: null }) })
    await act(async () => { named(SEND).click(); named(SEND).click() }); await tap('Sending...')
    await act(async () => checked()); await tap('Sending...')
    expect(api.rpc.mock.calls.length - calls).toBe(2)
    await act(async () => done())
    expect(text()).toContain('Feedback sent!')
  })
  it('never resends by itself after a lost response, and hedges about what arrived', async () => {
    await open(); await answer()
    sends = async () => ({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } })
    await tap(SEND)
    expect(alert().textContent).toContain('couldn’t confirm that your feedback was sent. It may have gone through')
    await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
    expect(sent()).toHaveLength(1)
    // Still known after a refresh.
    await refresh(); await tap('Start workout →'); await finish()
    sends = async () => refuse('Feedback has already been submitted for this assignment')
    await tap(SEND)
    expect(alert().textContent).toContain('Feedback for this workout has already been sent. Your earlier send probably went through.')
    expect(document.activeElement).toBe(alert())
    expect(named('Try again')).toBeUndefined()
    expect(note().value).toBe('Felt steady')
    expect(sessionStorage).toHaveLength(1)
  })
  it('does not claim an earlier send when the link was used elsewhere', async () => {
    await open(); await answer()
    sends = async () => refuse('Feedback has already been submitted for this assignment')
    await tap(SEND)
    expect(alert().textContent).toContain('Feedback for this workout has already been sent.')
    expect(alert().textContent).not.toContain('Your earlier send')
  })
  it.each([
    ['before sending', () => { checks = async () => ({ data: null, error: null }) }, 0],
    ['between the check and the send', () => { sends = async () => refuse('Assignment not found or expired') }, 1],
  ])('says so when the link stops working %s', async (_, stop, tries) => {
    await open(); await answer(); stop(); await tap(SEND)
    expect(alert().textContent).toContain('This link has expired or been turned off')
    expect(note().value).toBe('Felt steady')
    expect(sent()).toHaveLength(tries)
  })
})

describe('keeping the answers', () => {
  it('survives a refresh without storing the link, and only for that link', async () => {
    await open(); await answer(); await refresh()
    expect(text()).toContain('Your rating and note are saved, but not confirmed as sent')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN)
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN)
    await tap('Start workout →'); await finish()
    expect([note().value, named('7').getAttribute('aria-pressed')]).toEqual(['Felt steady', 'true'])
    await refresh('cd'.repeat(32)); await tap('Start workout →'); await finish()
    expect(note().value).toBe('')
  })
  it('says the workout changed when that happened before the refresh', async () => {
    await open(); await answer(); server.exercises[0].sets = 5
    await refresh(); await tap('Start workout →')
    expect(alert().textContent).toContain('Your coach updated this workout')
    expect(document.activeElement).toBe(alert())
  })
  it('keeps working in memory when storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    await open(); await answer()
    expect(text()).toContain('This browser can’t save your answers')
    server.exercises.pop(); await tap(SEND); await finish()
    expect(note().value).toBe('Felt steady')
    await tap(SEND)
    expect(text()).toContain('Feedback sent!')
  })
  it('ignores a damaged draft', async () => {
    await open(); await answer()
    sessionStorage.setItem(sessionStorage.key(0), JSON.stringify({ answers: { emoji: 'bad', rpe: 99, notes: 4 } }))
    await refresh(); await tap('Start workout →'); await finish()
    expect(note().value).toBe('')
    expect(named(SEND).disabled).toBe(true)
  })
  it('does not call a link invalid when it only failed to load', async () => {
    const working = checks
    checks = async () => ({ data: null, error: { code: '', message: 'Failed to fetch' } })
    await open()
    expect(text()).toContain('Couldn’t load this workout')
    checks = working; await tap('Try again')
    for (let i = 0; i < 20 && !named('Start workout →'); i++) { await new Promise(resolve => setImmediate(resolve)); await settle() }
    expect(named('Start workout →')).toBeTruthy()
  })
})
