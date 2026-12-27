// Build a fresh ordered query for each PostgREST range.
export async function readAllRows(buildQuery, signal) {
  const rows = []
  const pageSize = 250
  for (let offset = 0; ; ) {
    let query = buildQuery().range(offset, offset + pageSize - 1)
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (error) throw new Error(error.message || 'Could not load records.', { cause: error })
    if (!Array.isArray(data)) throw new Error('Could not load records.')
    rows.push(...data)
    if (data.length < pageSize) return rows
    offset += data.length
  }
}
