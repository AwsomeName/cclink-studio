import type { DirectoryPage, McpListing } from '@shared/mcp-directory'
import type { DirectorySource } from './search-model'
import { useScene, type DirectoryProvider } from './search-store'

export const providerNames = { github: 'GitHub MCP', registry: 'MCP Registry', skills: 'skills.sh' }
const errors = { limited: '请求受限', invalid: '数据格式异常', unavailable: '连接失败' }
export const directoryProviders: Record<DirectorySource, DirectoryProvider[]> = {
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

/** 读取当前词对应的目录结果。请求由 online-search 发起。 */
export function useOnlineDirectory(source: DirectorySource, query: string) {
  const targets = directoryProviders[source]
  const saved = useScene().online[source]
  const group = saved?.query === query ? saved : undefined
  const pages = group?.pages ?? {}
  const loading = !!group?.loading
  const servers = uniqueServers(pages.github?.items ?? [], pages.registry?.items ?? [])
  const skills = pages.skills?.skills ?? []
  const destination = targets.map((p) => providerNames[p]).join('、')
  const failed = !loading && (!!group?.error || targets.some((p) => pages[p]?.failure))
  const searched = targets.some((p) => pages[p])
  const status = loading
    ? '正在搜索 ' + destination + '…'
    : group?.error
      ? group.error
      : !searched
        ? '按回车发送关键词至 ' + destination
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
    requestId: group?.id,
    servers,
    skills,
    loading,
    failed,
    searched,
    status,
    more: targets.filter((kind) => pages[kind]?.cursor),
  }
}
