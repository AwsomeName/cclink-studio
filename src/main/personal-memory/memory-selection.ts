import type { Note } from '../../shared/personal-memory'

export function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}
function pairs(text: string) {
  const chars = Array.from(text)
  return chars.slice(1).map((ch, i) => chars[i] + ch)
}
export function similarity(left: string, right: string) {
  if (left === right) return 1
  if (Math.min(left.length, right.length) < 4) return 0
  const a = new Set(pairs(left)),
    b = new Set(pairs(right))
  const dice = (2 * [...a].filter((v) => b.has(v)).length) / (a.size + b.size)
  if (left.includes(right) || right.includes(left)) return Math.max(0.75, dice)
  return dice >= (/\p{Script=Han}/u.test(right) ? 0.68 : 0.75) ? dice : 0
}

/** Rank only the caller's authorized snapshot. */
export function searchMemory(entries: Note[], query: string) {
  const q = normalize(query)
  const terms = new Set(q.split(' '))
  const grams = new Set((q.match(/\p{Script=Han}+/gu) ?? []).flatMap(pairs))
  const score = (entry: Note) => {
    if (terms.has(entry.id.toLowerCase())) return Infinity
    const title = normalize(entry.title),
      text = normalize(entry.text)
    let value = title.includes(q) ? 1000 : text.includes(q) ? 500 : 0
    for (const term of terms) value += title.includes(term) ? 12 : text.includes(term) ? 5 : 0
    for (const gram of grams) value += title.includes(gram) ? 3 : text.includes(gram) ? 1 : 0
    return value
  }
  return entries
    .map((entry) => ({ entry, score: score(entry) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt)
    .slice(0, 20)
    .map((row) => row.entry)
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
