import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ from: vi.fn(), update: vi.fn(), eq: vi.fn() }))
vi.mock('../supabase', () => ({ supabase: { from: mocks.from } }))
import { computeStreaks } from '../streakData'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.from.mockReturnValue({ update: mocks.update })
  mocks.update.mockReturnValue({ eq: mocks.eq })
  mocks.eq.mockResolvedValue({ error: null })
})

describe('streak cache ownership', () => {
  const athlete = { id: 'athlete', current_streak: 0, streak_last_computed_date: null }
  const compute = options => computeStreaks([athlete], new Map(), new Map(), new Map(), new Map(), options)
  it('computes the same streak in athlete view without attempting a forbidden profile write', () => {
    const readOnly = compute({ persist: false })
    expect(mocks.from).not.toHaveBeenCalled()
    const coach = compute()
    expect(readOnly).toEqual(coach)
    expect(mocks.update).toHaveBeenCalledWith({ current_streak: expect.any(Number), streak_last_computed_date: expect.any(String) })
    expect(mocks.eq).toHaveBeenCalledWith('id', 'athlete')
  })
  it('does not persist an already-current cache', () => {
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1)
    const date = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
    computeStreaks([{ ...athlete, streak_last_computed_date: date }], new Map(), new Map(), new Map())
    expect(mocks.from).not.toHaveBeenCalled()
  })
})
