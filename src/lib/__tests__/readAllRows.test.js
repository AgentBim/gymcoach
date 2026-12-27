import { expect, it, vi } from 'vitest'
import { readAllRows } from '../readAllRows'

function queryPages(results) {
  const range = vi.fn()
  const abortSignal = vi.fn()
  const create = vi.fn(() => {
    const result = results.shift()
    const query = { range, abortSignal, then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) }
    range.mockReturnValue(query)
    abortSignal.mockReturnValue(query)
    return query
  })
  return { create, range, abortSignal }
}

it('fetches beyond the first page in stable ranges', async () => {
  const first = Array.from({ length: 250 }, (_, id) => ({ id }))
  const mock = queryPages([{ data: first }, { data: [{ id: 250 }] }])
  const signal = new AbortController().signal
  await expect(readAllRows(mock.create, signal)).resolves.toEqual([...first, { id: 250 }])
  expect(mock.range.mock.calls).toEqual([[0, 249], [250, 499]])
  expect(mock.abortSignal.mock.calls).toEqual([[signal], [signal]])
})

it('rejects a partial result if a later page fails', async () => {
  const mock = queryPages([{ data: Array(250).fill({ id: 'first-page' }) }, { error: { message: 'Offline' } }])
  await expect(readAllRows(mock.create)).rejects.toThrow('Offline')
})
