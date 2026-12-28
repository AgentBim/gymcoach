import { afterEach, describe, expect, it, vi } from 'vitest'
import { explainShares, keepWeights, setLevel, shareExercises } from '../bodyPartBalance'
import { MUSCLE_GROUPS } from '../programGenerator'
import { fillPreview, matchTarget, previewWorkoutExercises, rerollRows, toPreviewRow } from '../workoutGenerator'

const plenty = Object.fromEntries(MUSCLE_GROUPS.map(part => [part, 20]))
const sum = counts => Object.values(counts).reduce((a, b) => a + b, 0)
const share = options => shareExercises({ parts: MUSCLE_GROUPS, available: plenty, ...options }).counts
const library = (sizes, category = 'strength') => Object.entries(sizes).flatMap(([part, n]) => Array.from({ length: n }, (_, i) => ({ id: part + category + i, muscle_group: part, category })))
const countParts = items => items.reduce((all, part) => ({ ...all, [part]: (all[part] || 0) + 1 }), {})
// mulberry32, so repeated runs see the same draws every time.
function seed(n) {
  vi.spyOn(Math, 'random').mockImplementation(() => {
    n = n + 0x6D2B79F5 | 0
    let t = Math.imul(n ^ n >>> 15, 1 | n)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  })
}
afterEach(() => vi.restoreAllMocks())

describe('sharing exercises between body parts', () => {
  it('adds up to the count and stays within one of even when nothing is adjusted', () => {
    for (let count = 1; count <= 10; count++) {
      const counts = Object.values(share({ count }))
      expect(counts.reduce((a, b) => a + b)).toBe(count)
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
    }
  })
  it('raising one part never lowers it or raises another, whatever the rest are set to', () => {
    seed(7)
    for (let run = 0; run < 300; run++) {
      const weights = Object.fromEntries(MUSCLE_GROUPS.map(part => [part, Math.floor(Math.random() * 101)]))
      const available = Object.fromEntries(MUSCLE_GROUPS.map(part => [part, Math.floor(Math.random() * 7)]))
      const count = 2 + run % 9, part = MUSCLE_GROUPS[run % 5]
      let last = null
      for (let level = 0; level <= 100; level += 5) {
        const now = share({ weights: { ...weights, [part]: level }, count, available })
        if (last) for (const p of MUSCLE_GROUPS) p === part ? expect(now[p]).toBeGreaterThanOrEqual(last[p]) : expect(now[p]).toBeLessThanOrEqual(last[p])
        last = now
      }
    }
  })
  it('a higher count only adds', () => {
    const weights = { Legs: 90, Core: 20, Arms: 65 }
    for (let count = 1; count < 10; count++) {
      const [now, next] = [share({ weights, count }), share({ weights, count: count + 1 })]
      for (const part of MUSCLE_GROUPS) expect(next[part]).toBeGreaterThanOrEqual(now[part])
    }
  })
  it('gives a part set to None nothing, even when the library is short', () => {
    expect(share({ weights: { Legs: 0 }, count: 10 }).Legs).toBe(0)
    expect(share({ weights: { Legs: 0 }, count: 10, available: { Legs: 9, Core: 2 } })).toMatchObject({ Legs: 0, Core: 2 })
  })
  it('makes a real difference at the usual count', () => {
    expect(share({ weights: { Legs: 100 }, count: 6 }).Legs).toBe(5)
    expect(share({ weights: { Legs: 90 }, count: 6 }).Legs).toBe(3)
  })
  it('shares what a small part can’t give among the others, in proportion', () => {
    expect(share({ count: 9, available: { ...plenty, Core: 1 } })).toEqual({ Arms: 2, Back: 2, Legs: 2, Core: 1, Shoulders: 2 })
  })
  it('keeps at least one part in, and forgets parts that are no longer chosen', () => {
    expect(setLevel({ Core: 0 }, 'Legs', 0, ['Legs', 'Core'])).toEqual({ Core: 0, Legs: 10 })
    expect(setLevel({}, 'Legs', 0, ['Legs', 'Core'])).toEqual({ Legs: 0 })
    expect(keepWeights({ Legs: 80, Core: 20 }, ['Core', 'Back'])).toEqual({ Core: 20 })
    expect(keepWeights({ Legs: 0, Core: 20 }, ['Legs'])).toEqual({})
  })
  it('explains a short library, a shared gap and parts that sit out', () => {
    const explain = (count, available, weights = {}) => {
      const parts = ['Legs', 'Core', 'Back']
      return explainShares({ parts, weights, count, available, counts: shareExercises({ parts, weights, count, available }).counts })
    }
    expect(explain(6, { Legs: 1, Core: 1, Back: 1 }).note).toBe('Only 3 of 6 can be picked. Choose more body parts or reduce the count.')
    expect(explain(6, { Legs: 9, Core: 1, Back: 1 }, { Legs: 0 }).note).toContain('Raise a part that is set to None')
    expect(explain(6, { Legs: 9, Core: 1, Back: 9 })).toMatchObject({ short: ['Core'], note: 'Not enough Core exercises left to add, so the other parts share the rest.' })
    expect(explain(2, { Legs: 9, Core: 9, Back: 9 }).note).toContain('2 exercises can’t cover 3 body parts')
  })
})

describe('the generated list', () => {
  const pool = library(Object.fromEntries(MUSCLE_GROUPS.map(part => [part, 8])))
  const parts = rows => rows.map(row => row.ex.muscle_group)

  it('covers every body part in every Full body run', () => {
    seed(1)
    for (let run = 0; run < 2000; run++) {
      const { picks } = previewWorkoutExercises({ pool, bodyParts: MUSCLE_GROUPS, count: 6 })
      expect(new Set(picks.map(ex => ex.id)).size).toBe(6)
      expect(new Set(picks.map(ex => ex.muscle_group)).size).toBe(5)
    }
  })
  it('gives every part the same chance when there are fewer exercises than parts', () => {
    seed(2)
    const seen = {}
    for (let run = 0; run < 5000; run++) {
      const got = previewWorkoutExercises({ pool, bodyParts: MUSCLE_GROUPS, count: 3 }).picks.map(ex => ex.muscle_group)
      expect(new Set(got).size).toBe(3)
      for (const part of got) seen[part] = (seen[part] || 0) + 1
    }
    for (const part of MUSCLE_GROUPS) expect(Math.abs(seen[part] / 5000 - 0.6)).toBeLessThan(0.03)
  })
  it('matches the counts shown, with weights and a lopsided library', () => {
    seed(3)
    const lopsided = library({ Legs: 2, Core: 9, Back: 3, Arms: 1 }), available = { Legs: 2, Core: 9, Back: 3, Arms: 1, Shoulders: 0 }
    for (let count = 2; count <= 10; count++) {
      const weights = { Legs: 95, Back: 30 }
      const { picks } = previewWorkoutExercises({ pool: lopsided, bodyParts: MUSCLE_GROUPS, count, weights, order: MUSCLE_GROUPS })
      const shown = share({ weights, count, available })
      expect({ ...Object.fromEntries(MUSCLE_GROUPS.map(p => [p, 0])), ...countParts(picks.map(ex => ex.muscle_group)) }).toEqual(shown)
      expect(sum(shown)).toBe(picks.length)
    }
  })
  it('fills the parts that are furthest behind', () => {
    const rows = pool.filter(ex => ex.muscle_group === 'Legs').slice(0, 3).map(ex => toPreviewRow(ex))
    const next = fillPreview({ rows, pool, bodyParts: ['Legs', 'Core', 'Back'], count: 6 })
    expect(countParts(parts(next.rows))).toMatchObject({ Legs: 3 })
    expect(new Set(parts(next.rows)).size).toBe(3)
  })
  it('updates a list with the fewest swaps, selected rows first, and leaves prehab alone', () => {
    const legs = pool.filter(ex => ex.muscle_group === 'Legs'), warm = library({ Legs: 1 }, 'prehab')
    const rows = [...legs.slice(0, 4), ...warm].map(ex => toPreviewRow(ex))
    rows[1].selected = true
    const next = matchTarget({ rows, target: { Legs: 2, Core: 2 }, pool })
    expect(next).toMatchObject({ added: 2, removed: 2 })
    expect(parts(next.rows)).toEqual(['Legs', 'Core', 'Legs', 'Core', 'Legs'])
    expect(next.rows.map(row => row.key)).toEqual(rows.map(row => row.key))
    expect(next.rows[4].ex).toBe(warm[0])
    expect(matchTarget({ rows, target: { Legs: 1 }, pool }).rows.map(row => row.ex.id)).toEqual(['Legsstrength0', 'Legsprehab0'])
  })
  it('re-rolls toward a changed balance, and keeps rows it can’t swap', () => {
    const small = library({ Legs: 2, Core: 9 })
    const rows = small.slice(0, 5).map(ex => toPreviewRow(ex))
    const next = rerollRows({ rows, keys: new Set(rows.map(row => row.key)), pool: small, bodyParts: ['Core', 'Legs'], balance: { weights: { Legs: 0 } } })
    expect(countParts(parts(next.rows))).toEqual({ Core: 5 })
    expect(new Set(next.rows.map(row => row.ex.id)).size).toBe(5)
  })
})
