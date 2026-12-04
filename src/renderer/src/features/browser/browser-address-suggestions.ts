import type { BrowserSearchEngine } from '@shared/settings-constants'
import {
  BROWSER_SEARCH_ENGINE_LABELS,
  isBrowserSearchInput,
  normalizeBrowserAddress,
} from './browser-address'

/**
 * 地址栏联想：只在 renderer 内存中由历史与收藏计算，不新增持久化状态。
 * 第一项永远是“按回车会发生的事”（打开网址或用当前搜索引擎搜索），与 Chrome 一致。
 */

export interface BrowserAddressSuggestionSource {
  url: string
  title: string | null
  /** 最近访问或收藏时间；用于同分时排序。 */
  at: number
}

export interface BrowserAddressSuggestion {
  id: string
  kind: 'search' | 'open' | 'bookmark' | 'history'
  url: string
  title: string
  detail: string
}

export const MAX_BROWSER_ADDRESS_SUGGESTIONS = 8

export function buildBrowserAddressSuggestions(input: {
  query: string
  engine: BrowserSearchEngine
  bookmarks: BrowserAddressSuggestionSource[]
  history: BrowserAddressSuggestionSource[]
  /** 当前页面网址；不建议跳回自己。 */
  currentUrl?: string | null
}): BrowserAddressSuggestion[] {
  const query = input.query.trim()
  if (!query) return []
  const primaryUrl = normalizeBrowserAddress(query, input.engine)
  if (!primaryUrl) return []

  const searching = isBrowserSearchInput(query)
  const primary: BrowserAddressSuggestion = searching
    ? {
        id: `search:${primaryUrl}`,
        kind: 'search',
        url: primaryUrl,
        title: query.replace(/^\?\s*/, ''),
        detail: `${BROWSER_SEARCH_ENGINE_LABELS[input.engine]} 搜索`,
      }
    : {
        id: `open:${primaryUrl}`,
        kind: 'open',
        url: primaryUrl,
        title: displayBrowserUrl(primaryUrl),
        detail: '打开网址',
      }

  const tokens = query
    .toLowerCase()
    .replace(/^\?\s*/, '')
    .split(/\s+/)
    .filter(Boolean)
  const seen = new Set<string>([urlKey(primaryUrl)])
  if (input.currentUrl) seen.add(urlKey(input.currentUrl))

  type Scored = BrowserAddressSuggestion & { score: number; at: number }
  const scored: Scored[] = []
  const consider = (source: BrowserAddressSuggestionSource, kind: 'bookmark' | 'history'): void => {
    if (!/^https?:\/\//i.test(source.url)) return
    const key = urlKey(source.url)
    const score = scoreSource(source, tokens)
    if (score <= 0) return
    const existing = scored.find((entry) => urlKey(entry.url) === key)
    if (existing) {
      // 同一网址既在收藏又在历史时只出现一次，保留收藏身份与较高分。
      existing.score = Math.max(existing.score, score + (kind === 'bookmark' ? 2 : 0))
      existing.at = Math.max(existing.at, source.at)
      if (!existing.title && source.title) existing.title = source.title
      return
    }
    if (seen.has(key)) return
    scored.push({
      id: `${kind}:${source.url}`,
      kind,
      url: source.url,
      title: source.title?.trim() || displayBrowserUrl(source.url),
      detail: displayBrowserUrl(source.url),
      score: score + (kind === 'bookmark' ? 2 : 0),
      at: source.at,
    })
  }
  for (const bookmark of input.bookmarks) consider(bookmark, 'bookmark')
  for (const entry of input.history) consider(entry, 'history')

  scored.sort((a, b) => b.score - a.score || b.at - a.at)
  return [
    primary,
    ...scored
      .slice(0, MAX_BROWSER_ADDRESS_SUGGESTIONS - 1)
      .map(({ score: _score, at: _at, ...item }) => item),
  ]
}

function scoreSource(source: BrowserAddressSuggestionSource, tokens: string[]): number {
  if (tokens.length === 0) return 0
  const address = displayBrowserUrl(source.url).toLowerCase()
  const title = (source.title ?? '').toLowerCase()
  let score = 0
  for (const token of tokens) {
    const inAddress = address.indexOf(token)
    const inTitle = title.indexOf(token)
    if (inAddress < 0 && inTitle < 0) return 0
    if (inAddress === 0) score += 4
    else if (inAddress > 0) score += 2
    if (inTitle >= 0) score += 1
  }
  return score
}

/** 去掉协议与 www，方便匹配与展示。 */
export function displayBrowserUrl(url: string): string {
  return url
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/$/, '')
}

function urlKey(url: string): string {
  return displayBrowserUrl(url).toLowerCase()
}
