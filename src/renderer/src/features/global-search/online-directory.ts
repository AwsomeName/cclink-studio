import { useLayoutEffect, useRef, useState } from 'react'
import type { DirectoryPage, OnlineQuery, McpListing } from '@shared/mcp-directory'
import type { Source } from './search-model'

type Provider = OnlineQuery['kind']
type Pages = Partial<Record<Provider, DirectoryPage>>
const emptyPages: Pages = {}
export const providerNames = { github: 'GitHub MCP', registry: 'MCP Registry', skills: 'skills.sh' }
const errors = { limited: '请求受限', invalid: '数据格式异常', unavailable: '连接失败' }
const providers: Partial<Record<Source, Provider[]>> = {
  mcp: ['github', 'registry'],
  skills: ['skills'],
}

export function uniqueServers(...groups: McpListing[][]) {
  const entries = new Map<string, McpListing>()
  for (const group of groups) {
    for (const item of group) if (!entries.has(item.id)) entries.set(item.id, item)
  }
  return [...entries.values()]
}

export function mergePage(
  previous: DirectoryPage | undefined,
  page: DirectoryPage,
  append: boolean,
) {
  if (!previous) return page
  if (page.failure) return { ...previous, failure: page.failure }
  if (!append) return page
  const items = uniqueServers(previous.items, page.items)
  return {
    ...page,
    items,
    total: items.length,
    cursor: previous.cursor === page.cursor ? undefined : page.cursor,
  }
}

// A query belongs to one open dialog and one source. Typing only invalidates it.
export function useOnlineDirectory(source: Source, query: string) {
  const targets = providers[source] ?? []
  const [pages, setPages] = useState<Pages>(emptyPages)
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  useLayoutEffect(() => {
    setPages(emptyPages)
    setLoading(false)
    return () => {
      generation.current++
    }
  }, [source, query])

  async function search(more?: Provider) {
    if (!targets.length || !query || loading) return
    const n = ++generation.current
    setLoading(true)
    const results = await Promise.all(
      (more ? [more] : targets).map(async (kind) => {
        const cursor = more ? pages[kind]?.cursor : undefined
        const input: OnlineQuery = kind === 'skills' ? { kind, query } : { kind, query, cursor }
        let page: DirectoryPage
        try {
          page = await window.cclinkStudio.agent.mcpDirectory(input)
        } catch {
          page = { items: [], total: 0, failure: 'unavailable' }
        }
        return [kind, mergePage(pages[kind], page, !!cursor)] as const
      }),
    )
    if (n !== generation.current) return
    setPages({ ...pages, ...Object.fromEntries(results) })
    setLoading(false)
  }

  const servers = uniqueServers(pages.github?.items ?? [], pages.registry?.items ?? [])
  const skills = pages.skills?.skills ?? []
  const destination = targets.map((p) => providerNames[p]).join('、')
  const failed = targets.some((p) => pages[p]?.failure)
  const searched = targets.some((p) => pages[p])
  const status = loading
    ? '正在搜索 ' + destination + '…'
    : !searched
      ? '确认后发送关键词至 ' + destination
      : targets
          .map((kind) => {
            const page = pages[kind]
            const count =
              kind === 'skills' ? skills.length : servers.filter((i) => i.source === kind).length
            return (
              providerNames[kind] + ' ' + (page?.failure ? errors[page.failure] : count + ' 项')
            )
          })
          .join(' · ') + (failed ? ' · 已保留可用结果' : '')
  return {
    servers,
    skills,
    loading,
    failed,
    searched,
    status,
    search,
    destination,
    more: targets.filter((kind) => pages[kind]?.cursor),
  }
}
