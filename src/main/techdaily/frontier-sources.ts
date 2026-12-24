/**
 * Free official APIs for the 开源热点 / 论文前沿 quick lists. Ported from Argus `trending.py`.
 * Every failure returns an empty list: these sections never block the report.
 */

import { searchGithub, searchArxiv, type FrontierItem } from '../web-search/public-catalogs'
export { parseArxivAtom, type FrontierItem } from '../web-search/public-catalogs'

const NOISE = ['awesome', 'curated list', '学习路线', '教程', 'interview']

export async function fetchGithubTrending(
  fetchImpl: typeof fetch,
  today: string,
  options: { days?: number; minStars?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<FrontierItem[]> {
  const since = new Date(Date.parse(today + 'T00:00:00Z') - (options.days ?? 14) * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const merged = new Map<string, FrontierItem>()
  // REST search does not support OR groups: one simple query per topic (Argus 2026-09-21).
  for (const topic of ['llm', 'agents', 'robotics']) {
    try {
      const items = await searchGithub(fetchImpl, `topic:${topic} created:>${since}`, {
        stars: true,
        signal: options.signal,
      })
      for (const item of items) {
        if (NOISE.some((k) => (item.title + ' ' + item.raw).toLowerCase().includes(k))) continue
        if (!merged.has(item.url)) merged.set(item.url, item)
      }
    } catch {
      // Skip this topic; the others may still answer.
    }
  }
  return [...merged.values()]
    .filter((r) => r.stars >= (options.minStars ?? 80))
    .sort((a, b) => b.stars - a.stars)
    .slice(0, options.limit ?? 3)
}

export async function fetchArxivRecent(
  fetchImpl: typeof fetch,
  today: string,
  options: { days?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<FrontierItem[]> {
  // 5-day window: arXiv does not announce on weekends (Argus).
  const cutoff = new Date(Date.parse(today + 'T00:00:00Z') - (options.days ?? 5) * 86_400_000)
    .toISOString()
    .slice(0, 10)
  try {
    return await searchArxiv(fetchImpl, 'cat:cs.AI OR cat:cs.RO OR cat:q-bio.NC', {
      cutoff,
      limit: options.limit ?? 3,
      signal: options.signal,
    })
  } catch {
    return []
  }
}
