import type { McpListing } from '@shared/mcp-directory'
import { buildBrowserSearchUrl } from '../browser/browser-address'

export const sources = {
  local: '本地',
  settings: 'Studio 设置',
  mcp: 'MCP 广场',
  skills: '开源 Skills 广场',
  google: 'Google',
  github: 'GitHub',
  arxiv: 'arXiv',
}
export type Source = keyof typeof sources
export const sourceIds = Object.keys(sources) as Source[]
export function parseSource(input: string) {
  const match = /^@(\w+)\s+([\s\S]*)$/.exec(input)
  if (!match) return
  const name = match[1].toLowerCase()
  const source = sourceIds.find((key) => key === (name === 'skill' ? 'skills' : name))
  if (source) return { source, query: match[2] }
}

export function externalUrl(source: Source, value: string) {
  const query = value.trim()
  if (!query) return
  const term = encodeURIComponent(query)
  switch (source) {
    case 'google':
      return buildBrowserSearchUrl(query, 'google')
    case 'github':
      return 'https://github.com/search?type=repositories&q=' + term
    case 'arxiv':
      return 'https://arxiv.org/search/?searchtype=all&query=' + term
  }
}

export interface SearchRow {
  mcp?: McpListing
  provider?: string
  id: string
  title: string
  description: string
  kind: string
  badge?: string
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
