import { create } from 'zustand'
import type { DirectoryPage, McpCategory, OnlineQuery } from '@shared/mcp-directory'
import type { SearchProviderId } from '@shared/web-search/web-search-types'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { DirectorySource, OnlineSource, SiteId, Source } from './search-model'

export type DirectoryProvider = OnlineQuery['kind']
export interface WebHit {
  title: string
  url: string
  snippet: string
}
export interface OnlineGroup {
  /** 每次请求更换。响应只写回仍持有同一编号的分组。 */
  id: number
  query: string
  loading: boolean
  hits: WebHit[]
  pages: Partial<Record<DirectoryProvider, DirectoryPage>>
  error?: string
  needsSetup?: boolean
}
type OnlineGroups = Partial<Record<OnlineSource, OnlineGroup>>

export type MarketView = '精选' | '全部' | '已添加'
export interface MarketFilter {
  /** 仅记录手动选择。为空时按查询状态自动选择视图。 */
  view?: MarketView
  oss?: boolean
  category?: McpCategory
  /** 该来源最近一次联网查询的词，用于区分新词与同词重试。 */
  searched?: string
}

/** 每个项目独立保留一份搜索现场，只存在内存中。 */
export interface SearchScene {
  query: string
  submitted: string
  selected: Source[]
  site?: SiteId
  provider?: SearchProviderId
  all: boolean
  /** 选中结果的行标识。为空或已不存在时选中第一行。 */
  active: string
  expanded: Source[]
  online: OnlineGroups
  /** 各目录来源的筛选，仅在单独查看该来源时生效。 */
  filters: Partial<Record<DirectorySource, MarketFilter>>
}
const initialScene: SearchScene = {
  query: '',
  submitted: '',
  selected: ['local'],
  all: false,
  active: '',
  expanded: [],
  online: {},
  filters: {},
}

export const useSearchStore = create<{
  open: boolean
  session: number
  scenes: Record<string, SearchScene>
}>(() => ({ open: false, session: 0, scenes: {} }))

/** 滚动位置不参与渲染。 */
export const sceneScroll = new Map<string, number>()

export function sceneKey(ref: WorkspaceRef): string {
  return JSON.stringify([ref.kind, workspaceRefKey(ref), ref.kind === 'remote' ? ref.path : ''])
}
export function currentSceneKey() {
  return sceneKey(useWorkspaceStore.getState().activeWorkspaceRef)
}
export function getScene(key = currentSceneKey()): SearchScene {
  return useSearchStore.getState().scenes[key] ?? initialScene
}
export function useScene(): SearchScene {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  return useSearchStore((s) => s.scenes[sceneKey(ref)] ?? initialScene)
}
export function patchScene(
  patch: Partial<SearchScene> | ((scene: SearchScene) => Partial<SearchScene>),
  key = currentSceneKey(),
) {
  useSearchStore.setState(({ scenes }) => {
    const scene = scenes[key] ?? initialScene
    return {
      scenes: {
        ...scenes,
        [key]: { ...scene, ...(typeof patch === 'function' ? patch(scene) : patch) },
      },
    }
  })
}

export function patchFilter(source: DirectorySource, patch: MarketFilter, key = currentSceneKey()) {
  patchScene(
    ({ filters }) => ({ filters: { ...filters, [source]: { ...filters[source], ...patch } } }),
    key,
  )
}

let serial = 0
export const nextRequestId = () => ++serial

/** 作废进行中的请求。已经取得的目录页继续保留。 */
function dropPending(groups: OnlineGroups): OnlineGroups {
  const kept: OnlineGroups = {}
  for (const [name, group] of Object.entries(groups) as Array<[OnlineSource, OnlineGroup]>) {
    if (!group.loading) kept[name] = group
    else if (Object.keys(group.pages).length)
      kept[name] = { ...group, id: nextRequestId(), loading: false }
  }
  return kept
}
export function cancelPendingSearches() {
  useSearchStore.setState(({ scenes }) => ({
    scenes: Object.fromEntries(
      Object.entries(scenes).map(([key, scene]) => [
        key,
        { ...scene, online: dropPending(scene.online) },
      ]),
    ),
  }))
}

/** 编辑只更新输入并作废旧请求，不联网。 */
export function editQuery(query: string) {
  const key = currentSceneKey()
  if (getScene(key).query.trim() === query.trim()) {
    patchScene({ query }, key)
    return
  }
  sceneScroll.delete(key)
  patchScene(
    (scene) => ({ query, active: '', expanded: [], online: dropPending(scene.online) }),
    key,
  )
}

export function selectOnly(source: Source) {
  patchScene(({ online }) => {
    const kept: OnlineGroups = {}
    const name = source as OnlineSource
    if (online[name]) kept[name] = online[name]
    return { selected: [source], site: undefined, active: '', online: kept }
  })
}

/** 供命令和设置页调用。仅 `open` 时恢复当前项目的现场。 */
export function updateSearch(input: {
  open?: boolean
  source?: Source
  query?: string
  all?: boolean
  index?: number
}) {
  const { open, source, query, all, index } = input
  if (source) {
    // 从设置页返回时保留原有多选。携带新词的入口则聚焦指定来源。
    if (query !== undefined || !getScene().selected.includes(source)) selectOnly(source)
    else patchScene({ site: undefined })
  }
  if (query !== undefined) editQuery(query)
  if (all !== undefined) patchScene({ all })
  if (index !== undefined) patchScene({ active: '' })
  if (open === false) closeSearch()
  else if (open) useSearchStore.setState({ open })
}

/** 浮层每关闭一次就更换编号，切换项目时不变。 */
export const searchSession = () => useSearchStore.getState().session
/** 传入编号时，只关闭该次打开的浮层，不影响之后重新打开的浮层。 */
export function closeSearch(expected = searchSession()) {
  if (expected !== searchSession()) return
  useSearchStore.setState({ open: false, session: expected + 1 })
}

/** 网站打开后只消费发起项目的原预选，保留用户随后输入的内容。 */
export async function visitSite(open: () => Promise<void>) {
  const key = currentSceneKey()
  const session = searchSession()
  const { site, query } = getScene(key)
  await open()
  const latest = getScene(key)
  if (site && session === searchSession() && latest.site === site && latest.query === query)
    patchScene({ site: undefined }, key)
}
