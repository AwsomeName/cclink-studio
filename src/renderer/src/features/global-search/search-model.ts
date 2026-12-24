import type { McpListing } from '@shared/mcp-directory'
import { buildBrowserSearchUrl } from '../browser/browser-address'

export const sources = {
  local: '本地文件',
  settings: 'Studio 设置',
  mcp: 'MCP',
  skills: 'Skills',
  web: '联网搜索',
  github: 'GitHub',
  arxiv: 'arXiv',
  kicad: 'KiCad 符号库',
}
export type Source = keyof typeof sources
export type WebSource = 'web' | 'github' | 'arxiv'
export type DirectorySource = 'mcp' | 'skills'
export type OnlineSource = WebSource | DirectorySource
export const sourceIds = Object.keys(sources) as Source[]
/** 菜单按用途分类，结果按这里的顺序分组展示。 */
export const resultOrder: Source[] = [
  'web',
  'github',
  'arxiv',
  'local',
  'settings',
  'kicad',
  'mcp',
  'skills',
]
export const sourceCategories: Array<{ label: string; items: Source[] }> = [
  { label: '本地与设置', items: ['local', 'settings'] },
  { label: 'Agent 工具', items: ['mcp', 'skills'] },
  { label: '网页与论文', items: ['web', 'github', 'arxiv'] },
  { label: '电子工程', items: ['kicad'] },
]
export function isWebSource(source: Source): source is WebSource {
  return source === 'web' || source === 'github' || source === 'arxiv'
}
export function isOnlineSource(source: Source): source is OnlineSource {
  return isWebSource(source) || source === 'mcp' || source === 'skills'
}

export const sites = {
  google: 'Google',
  oshw: '立创开源硬件',
  snapeda: 'SnapMagic',
  chiphub: 'ChipHub',
}
export type SiteId = keyof typeof sites
export const siteIds = Object.keys(sites) as SiteId[]

/** 目标网址只包含当前词，不附带项目信息。 */
export function siteUrl(site: SiteId, value: string): string | undefined {
  const query = value.trim()
  if (!query) return
  const term = encodeURIComponent(query)
  switch (site) {
    case 'google':
      return buildBrowserSearchUrl(query, 'google')
    case 'oshw':
      return 'https://oshwhub.com/search?wd=' + term
    case 'snapeda':
      return 'https://www.snapeda.com/search/?q=' + term + '&search-type=parts'
    case 'chiphub':
      return 'https://openic.tech/chiphub?file=' + term
  }
}

export type SearchPrefix =
  | { source: Source; site?: undefined; query: string }
  | { site: SiteId; source?: undefined; query: string }
const aliases: Record<string, string> = { files: 'local', skill: 'skills', snapmagic: 'snapeda' }

/** `@来源 ` 和 `@网站 ` 在输入空格后生效。 */
export function parsePrefix(input: string): SearchPrefix | undefined {
  const match = /^@(\w+)\s+([\s\S]*)$/.exec(input)
  if (!match) return
  const typed = match[1].toLowerCase()
  const name = aliases[typed] ?? typed
  const query = match[2]
  const site = siteIds.find((id) => id === name)
  if (site) return { site, query }
  const source = sourceIds.find((id) => id === name)
  if (source) return { source, query }
}

/** 仅输入了部分前缀时给出候选。没有候选的 @ 文本仍是普通关键词。 */
export function prefixCandidates(value: string): { sites: SiteId[]; sources: Source[] } {
  const query = value.trim().toLowerCase()
  if (!/^@\w*$/.test(query)) return { sites: [], sources: [] }
  const name = query.slice(1)
  const starts = (id: string) =>
    id.startsWith(name) ||
    Object.entries(aliases).some(([alias, target]) => target === id && alias.startsWith(name))
  return { sites: siteIds.filter(starts), sources: sourceIds.filter(starts) }
}

export interface SearchRow {
  mcp?: McpListing
  provider?: string
  id: string
  title: string
  description: string
  kind: string
  badge?: string
  /** 执行后保留浮层，用于查看详情或切换来源。 */
  stay?: boolean
  action: () => void | Promise<void>
}
export function matches(value: string, ...fields: string[]) {
  const text = fields.join(' ').toLowerCase()
  return value
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => text.includes(word))
}
