// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRunDraft } from '../useRunDraft'
import { useDeadlineTimer } from '../useDeadlineTimer'
import { createRunTimer, getRunDraft } from '../../lib/runState'

let host, root, draft
function Draft({ athlete, date }) {
  draft = useRunDraft(athlete, date, 'hook-workout')
  return <output>{draft.state.done.e1 || 0}</output>
}
function Timer({ timer }) {
  const value = useDeadlineTimer(timer)
  return <output>{value.left}</output>
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove(); vi.useRealTimers()
})

describe('workout draft hooks', () => {
  it('switches keys without writing the old athlete/date state into the new owner', async () => {
    await act(async () => root.render(<Draft athlete="first-owner" date="2026-11-29" />))
    await act(async () => draft.setState(s => ({ ...s, done: { e1: 2 } })))
    expect(host.textContent).toBe('2')
    await act(async () => root.render(<Draft athlete="second-owner" date="2026-11-30" />))
    expect(host.textContent).toBe('0')
    expect(draft.exists).toBe(false)
    await act(async () => draft.setState(s => ({ ...s, done: { e1: 1 } })))
    expect(getRunDraft('first-owner', '2026-11-29', 'hook-workout').state.done.e1).toBe(2)
    await act(async () => draft.clear())
    expect(draft.exists).toBe(false)
    expect(localStorage.getItem('chalkup:run:second-owner:2026-11-30:hook-workout')).toBeNull()
  })

  it('reconciles a background timer on visibility and removes a zero-rest display immediately', async () => {
    vi.useFakeTimers(); vi.setSystemTime(100000)
    const timer = createRunTimer(30, { rowKey: 'e1', set: 1 })
    await act(async () => root.render(<Timer timer={timer} />))
    expect(host.textContent).toBe('30')
    vi.setSystemTime(124000)
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(host.textContent).toBe('6')
    vi.setSystemTime(145000)
    await act(async () => window.dispatchEvent(new Event('pageshow')))
    expect(host.textContent).toBe('0')
    await act(async () => root.render(<Timer timer={null} />))
    expect(host.textContent).toBe('0')
    expect(vi.getTimerCount()).toBe(0)
  })
})
