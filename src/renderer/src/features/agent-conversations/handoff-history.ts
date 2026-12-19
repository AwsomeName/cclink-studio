// Select only visible speech. The caller bounds this to one workspace and excludes
// the current request. Short transcripts stay intact, long ones retain their order.
export function historyExcerpt(lines: string[], prompt: string, budget: number) {
  if (!lines.length || budget < 64) return ''
  const clip = (text: string, limit: number) => {
    if (text.length <= limit) return text
    const head = Math.floor(limit * 0.7)
    return text.slice(0, head) + ' … ' + text.slice(-(limit - head - 3))
  }
  if (lines.reduce((n, t) => n + t.length + 2, -2) <= budget) return lines.join('\n\n')
  const selected = new Map<number, string>()
  let left = budget
  function add(index: number, limit: number) {
    if (index < 0 || selected.has(index) || left < 64) return
    const text = clip(lines[index], Math.min(limit, left - 2))
    selected.set(index, text)
    left -= text.length + 2
  }
  const cap = Math.max(64, Math.floor(budget / 12))
  add(
    Math.max(
      0,
      lines.findIndex((t) => t.startsWith('用户 · ')),
    ),
    cap,
  )
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) add(i, cap)
  // Give earlier turns matching the question priority over unrelated chatter.
  const terms = new Set<string>()
  for (const [term, pair] of prompt
    .toLowerCase()
    .matchAll(/[a-z0-9_-]{3,}|(?=([\u3400-\u9fff]{2}))/g)) {
    terms.add(term || pair)
    if (terms.size === 32) break
  }
  const keywords = [...terms]
  const ranked = lines
    .map((line, index) => {
      const text = line.toLowerCase()
      return { index, score: keywords.filter((t) => text.includes(t)).length }
    })
    .filter((r) => r.score)
    .sort((a, b) => b.score - a.score || b.index - a.index)
  for (const { index } of ranked) {
    if (left < budget / 5) break
    add(index, cap)
    add(index + 1 < lines.length ? index + 1 : -1, Math.floor(cap / 2))
  }
  // Cover intervening periods as well as the tail, even with no keyword match.
  for (let step = 1; step <= 12; step++)
    add(Math.floor((lines.length * step) / 13), Math.max(32, Math.floor(budget / 60)))
  for (let i = lines.length - 1; i >= 0 && left >= 64; i--) add(i, cap)
  return [...selected]
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text)
    .join('\n\n')
}
