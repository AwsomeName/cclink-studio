/** Filter the authorized active set before ranking. No access to a backing store here. */
export function searchMemory<T extends { id: string; updatedAt: number }>(
  entries: T[],
  query: string,
  body: (item: T) => string,
) {
  const terms = query.trim().toLowerCase().split(/\s+/)
  return entries
    .filter((e) => terms.some((t) => body(e).toLowerCase().includes(t) || e.id.toLowerCase() === t))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20)
}
export function withinBudget<T>(entries: T[], limit: number, body: (e: T) => string, skip = false) {
  const selected: T[] = []
  for (const e of entries) {
    const count = body(e).length
    if (count > limit) {
      if (skip) continue
      break
    }
    limit -= count
    selected.push(e)
  }
  return selected
}
