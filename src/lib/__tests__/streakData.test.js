import { expect, it, vi } from 'vitest'

const from = vi.hoisted(() => vi.fn())
vi.mock('../supabase', () => ({ supabase: { from } }))
import { computeStreaks } from '../streakData'
import { shiftDateStr, todayLocal } from '../streaks'

it('recomputes late completions against current schedule data without writing a stale cache', () => {
  const yesterday = shiftDateStr(todayLocal(), -1)
  const athlete = { id: 'athlete', current_streak: 20, streak_last_computed_date: yesterday }
  const compute = dates => computeStreaks([athlete], new Map(), new Map(), new Map([['athlete', new Set(dates)]])).get('athlete')
  expect(compute([]).streak).toBe(0)
  expect(compute([yesterday]).streak).toBe(1)
  expect(from).not.toHaveBeenCalled()
})
