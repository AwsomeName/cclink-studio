/** An ambiguous document ID or schedule link must never pick a winner by scan order. */
export function markConflicts<T extends { error?: string | null }>(
  items: T[],
  key: (row: T) => string | null,
  message = '任务编号重复，请移走副本后刷新',
) {
  const seen = new Map<string, T>()
  for (const row of items) {
    const id = key(row)?.toLowerCase()
    if (!id) continue
    const previous = seen.get(id)
    if (previous) row.error = previous.error = message
    seen.set(id, row)
  }
}
