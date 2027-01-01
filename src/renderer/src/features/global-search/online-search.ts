import type { DirectoryPage, OnlineQuery } from '@shared/mcp-directory'
import type { SearchProviderId } from '@shared/web-search/web-search-types'
import { directoryProviders, mergePage } from './online-directory'
import {
  isOnlineSource,
  isWebSource,
  type DirectorySource,
  type OnlineSource,
  type Source,
  type WebSource,
} from './search-model'
import {
  currentSceneKey,
  useSearchStore,
  getScene,
  nextRequestId,
  patchFilter,
  patchScene,
  type DirectoryProvider,
  type OnlineGroup,
  type SearchScene,
  type WebHit,
} from './search-store'

type Outcome = Partial<Pick<OnlineGroup, 'hits' | 'pages' | 'error' | 'needsSetup'>>
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** 已选中，但当前词还没有查询过的联网来源。 */
export function pendingSources(scene: SearchScene): OnlineSource[] {
  const query = scene.query.trim()
  if (!query) return []
  return scene.selected.filter(isOnlineSource).filter((id) => scene.online[id]?.query !== query)
}

export function submitSearch(): boolean {
  const scene = getScene()
  const pending = pendingSources(scene)
  if (!pending.length) return false
  patchScene({ submitted: scene.query.trim(), active: '' })
  for (const source of pending) void runSource(source)
  return true
}

function runIfSubmitted(source: OnlineSource) {
  const { query, submitted } = getScene()
  if (submitted && query.trim() === submitted) void runSource(source)
}

export function toggleSource(source: Source) {
  const adding = !getScene().selected.includes(source)
  patchScene((scene) => {
    const online = { ...scene.online }
    if (isOnlineSource(source)) delete online[source]
    return {
      site: undefined,
      online,
      selected: adding
        ? [...scene.selected, source]
        : scene.selected.filter((item) => item !== source),
    }
  })
  if (adding && isOnlineSource(source)) runIfSubmitted(source)
}

export function chooseProvider(provider?: SearchProviderId) {
  if (getScene().provider === provider) return
  // Changing the provider also invalidates a previous keyword's cached answer.
  patchScene(({ online }) => {
    const next = { ...online }
    delete next.web
    return { provider, online: next }
  })
  if (getScene().selected.includes('web')) runIfSubmitted('web')
}

/** 查询或重试一个来源。`more` 仅加载目录服务的下一页。 */
export async function runSource(source: OnlineSource, more?: DirectoryProvider): Promise<void> {
  const key = currentSceneKey()
  const scene = getScene(key)
  const query = scene.query.trim()
  if (!query) return
  const saved = scene.online[source]
  const previous = saved?.query === query ? saved : undefined
  if (more && (!previous || previous.loading)) return
  const id = nextRequestId()
  const pages = previous?.pages ?? {}
  const current = () => currentSceneKey() === key && getScene(key).online[source]?.id === id
  // 查询新词时回到自动视图，确保能看到新结果。同词重试和翻页保留手动选择。
  if (!isWebSource(source) && scene.filters[source]?.searched !== query)
    patchFilter(source, { view: undefined, searched: query }, key)
  patchScene(
    ({ online }) => ({
      online: { ...online, [source]: { id, query, loading: true, hits: [], pages } },
    }),
    key,
  )
  let outcome: Outcome
  try {
    outcome = isWebSource(source)
      ? await queryWeb(source, query, scene.provider, current, id)
      : { pages: await queryDirectory(source, query, pages, more) }
  } catch (cause) {
    outcome = { error: message(cause) || '搜索失败，请重试' }
  }
  if (!current()) return
  patchScene(
    ({ online }) => ({
      online: { ...online, [source]: { id, query, loading: false, hits: [], pages, ...outcome } },
    }),
    key,
  )
}

async function queryWeb(
  source: WebSource,
  query: string,
  provider: SearchProviderId | undefined,
  current: () => boolean,
  requestId: number,
): Promise<Outcome> {
  const api = window.cclinkStudio.webSearch
  if (source === 'web') {
    const status = await api.getStatus().catch(() => undefined)
    // 读取状态期间可能已经改词或取消，此时不再消耗搜索次数。
    if (!current()) return {}
    if (status?.success && ['disabled', 'missing-key'].includes(status.data.state))
      return { error: status.data.reason || '尚未配置联网搜索服务', needsSetup: true }
  }
  // Invalidating the scene must also stop queued sends and provider fallback.
  const unsubscribe =
    source === 'web'
      ? useSearchStore.subscribe(() => {
          if (current()) return
          unsubscribe?.()
          void api.cancelQuery(requestId).catch(() => undefined)
        })
      : undefined
  try {
    const result = await api.query(
      source === 'web' ? { source, query, provider, requestId } : { source, query },
    )
    return result.success
      ? { hits: webHits(result.data) }
      : { error: result.error || '搜索失败，请重试' }
  } finally {
    unsubscribe?.()
  }
}

/** 外部返回的地址只接受网页，并按地址去重。 */
export function webHits(items: WebHit[]): WebHit[] {
  const hits = new Map<string, WebHit>()
  for (const item of items)
    if (/^https?:\/\//i.test(item.url) && URL.canParse(item.url) && !hits.has(item.url))
      hits.set(item.url, item)
  return [...hits.values()]
}

async function queryDirectory(
  source: DirectorySource,
  query: string,
  pages: OnlineGroup['pages'],
  more?: DirectoryProvider,
): Promise<OnlineGroup['pages']> {
  // 重试只请求失败的目录。翻页失败时从原位置继续，保留已经加载的各页。
  const kinds = more
    ? [more]
    : directoryProviders[source].filter((kind) => !pages[kind] || pages[kind]?.failure)
  const results = await Promise.all(
    kinds.map(async (kind) => {
      const cursor = pages[kind]?.cursor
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
  return { ...pages, ...Object.fromEntries(results) }
}
