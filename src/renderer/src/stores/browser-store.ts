import { create } from 'zustand'
import type { BrowserViewModeType, BrowserZoomModeType } from '@shared/ipc/browser'
import {
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  isWorkspaceStateRestoring,
} from '../utils/workspace-state'
import { syncWorkbenchBookmarks, syncWorkbenchBrowserState } from '../utils/workbench-browser-state'

/** 设备模式：桌面 / 移动 */
export type ViewMode = BrowserViewModeType
/** 缩放模式：适应宽度（自动） / 手动 */
export type ZoomMode = BrowserZoomModeType

export interface BrowserNavigationState {
  targetUrl: string
  status: 'loading' | 'failed'
  error: string | null
}

/** 默认首页 */
const DEFAULT_URL = 'https://www.baidu.com'
const EMPTY_TAB_URL = 'about:blank'

/** 单个浏览器 Tab 的状态（每个浏览器 Tab 对应一个独立视图） */
export interface BrowserTabState {
  /** 当前 URL */
  url: string
  /** 运行时网页已确认地址。初始值、还原快照和导航请求均不能证明页面已到达。 */
  urlConfirmed?: boolean
  /** URL 输入框内容 */
  urlInput: string
  /** 用户输入了还没提交的网址；同一页面的状态更新不能覆盖它。不进入 WorkspaceState。 */
  addressDraft?: boolean
  /** 页面标题；独立于用户可重命名的 Workbench Tab 标题。 */
  title?: string | null
  /** 页面 favicon；不存在或加载失败时 UI 使用通用浏览器图标。 */
  faviconUrl?: string | null
  /** 设备模式（桌面 / 移动） */
  viewMode: ViewMode
  /** 缩放模式（适应宽度 / 手动） */
  zoomMode: ZoomMode
  /** 当前生效的缩放系数 */
  zoomFactor: number
  /** CCLink Studio 维护的导航栈（重启后恢复后退/前进） */
  history: string[]
  historyIndex: number
  /** 主进程视图是否已创建 */
  ready: boolean
  /** 地址栏提交后的瞬态反馈；不进入 WorkspaceState。 */
  navigation?: BrowserNavigationState | null
}

export interface BrowserBookmark {
  id: string
  url: string
  title: string
  faviconUrl: string | null
  createdAt: number
}

interface BrowserState {
  /** tabId → 浏览器 Tab 状态 */
  tabs: Record<string, BrowserTabState>
  /** 当前项目收藏的网页；随 browserTabs 分区持久化。 */
  bookmarks: BrowserBookmark[]

  // --- Actions ---
  /** 确保某个浏览器 Tab 状态存在（不存在则用默认值创建），返回该状态 */
  ensureTab: (tabId: string, initialUrl?: string) => BrowserTabState
  /** 标记视图已创建 */
  setReady: (tabId: string) => void
  /** 移除某个浏览器 Tab 状态（Tab 关闭时调用） */
  removeTab: (tabId: string) => void
  /** 设置 URL（同时更新输入框） */
  setUrl: (
    tabId: string,
    url: string,
    nav?: { history?: string[]; historyIndex?: number; pending?: boolean },
  ) => void
  /** 仅设置 URL 输入框内容 */
  setUrlInput: (tabId: string, url: string) => void
  /** 地址栏已经提交，等待主进程发布真实导航结果。 */
  beginNavigation: (tabId: string, url: string) => void
  /** 导航失败；保留目标地址供用户重试。 */
  failNavigation: (tabId: string, url: string, error: string) => void
  /** 对应提交已完成；只清理同一目标，避免旧请求覆盖新请求。 */
  completeNavigation: (tabId: string, url: string) => void
  /** 返回提交前的真实页面或空白新标签页。 */
  clearNavigation: (tabId: string) => void
  /** 同步页面标题与 favicon。 */
  setPageMeta: (tabId: string, meta: { title?: string; faviconUrl?: string | null }) => void
  /** 同步主进程下发的视图状态 */
  setViewState: (
    tabId: string,
    state: { viewMode: ViewMode; zoomMode: ZoomMode; zoomFactor: number },
  ) => void
  /** 从主进程 WorkspaceState 恢复浏览器 Tab 状态 */
  hydrateFromWorkspaceState: (value: unknown) => void
  /** 收藏网页到当前项目。 */
  addBookmark: (bookmark: Omit<BrowserBookmark, 'id' | 'createdAt'>) => void
  /** 从当前项目收藏中移除网页。 */
  removeBookmark: (id: string) => void
}

/** 构造默认浏览器 Tab 状态 */
function defaultTab(url: string = DEFAULT_URL): BrowserTabState {
  return {
    url,
    urlInput: url === EMPTY_TAB_URL ? '' : url,
    title: null,
    faviconUrl: null,
    viewMode: 'desktop',
    zoomMode: 'fit',
    zoomFactor: 1,
    history: [url],
    historyIndex: 0,
    ready: false,
    navigation: null,
  }
}

function normalizeBrowserSnapshot(value: unknown): {
  tabs: Record<string, BrowserTabState>
  bookmarks: BrowserBookmark[]
} {
  if (!value || typeof value !== 'object') return { tabs: {}, bookmarks: [] }
  const parsed = value as {
    tabs?: Record<string, BrowserTabState>
    bookmarks?: BrowserBookmark[]
  }
  const tabs: Record<string, BrowserTabState> = {}
  for (const [id, tab] of Object.entries(parsed.tabs ?? {})) {
    if (!id || !tab?.url) continue
    const history = Array.isArray(tab.history) && tab.history.length > 0 ? tab.history : [tab.url]
    tabs[id] = {
      url: tab.url,
      urlInput: tab.url === EMPTY_TAB_URL ? '' : tab.urlInput || tab.url,
      title: typeof tab.title === 'string' && tab.title.trim() ? tab.title.trim() : null,
      faviconUrl:
        typeof tab.faviconUrl === 'string' && tab.faviconUrl.trim() ? tab.faviconUrl : null,
      viewMode: tab.viewMode === 'mobile' ? 'mobile' : 'desktop',
      zoomMode: tab.zoomMode === 'manual' ? 'manual' : 'fit',
      zoomFactor: typeof tab.zoomFactor === 'number' ? tab.zoomFactor : 1,
      history,
      historyIndex:
        typeof tab.historyIndex === 'number'
          ? Math.min(Math.max(tab.historyIndex, 0), Math.max(history.length - 1, 0))
          : 0,
      ready: false,
      navigation: null,
    }
  }
  const bookmarks = Array.isArray(parsed.bookmarks)
    ? parsed.bookmarks.flatMap((bookmark) => {
        if (!bookmark || typeof bookmark.url !== 'string' || !bookmark.url.trim()) return []
        return [
          {
            id:
              typeof bookmark.id === 'string' && bookmark.id
                ? bookmark.id
                : `bookmark-${bookmark.createdAt || Date.now()}`,
            url: bookmark.url.trim(),
            title:
              typeof bookmark.title === 'string' && bookmark.title.trim()
                ? bookmark.title.trim()
                : bookmark.url.trim(),
            faviconUrl:
              typeof bookmark.faviconUrl === 'string' && bookmark.faviconUrl.trim()
                ? bookmark.faviconUrl
                : null,
            createdAt: typeof bookmark.createdAt === 'number' ? bookmark.createdAt : Date.now(),
          },
        ]
      })
    : []
  return { tabs, bookmarks }
}

export function persistedBrowserTab(tab: BrowserTabState): BrowserTabState {
  const {
    urlConfirmed: _confirmed,
    navigation: _navigation,
    addressDraft: _addressDraft,
    ...persistedTab
  } = tab
  return { ...persistedTab, ready: false }
}

export function saveStoredBrowserTabs(state: BrowserState, transientIds: Set<string>): void {
  try {
    if (isWorkspaceStateRestoring()) return
    const tabs: Record<string, BrowserTabState> = {}
    for (const [id, tab] of Object.entries(state.tabs)) {
      if (transientIds.has(id)) continue
      tabs[id] = persistedBrowserTab(tab)
    }
    const workspaceKey = getWorkspaceStateKey()
    const ownerKey = getWorkspaceStateOwnerKey()
    syncWorkbenchBrowserState({ workspaceKey, ownerKey, tabs })
    syncWorkbenchBookmarks({ workspaceKey, ownerKey, bookmarks: state.bookmarks })
  } catch {
    // WorkspaceState 镜像失败不应影响当前浏览器状态。
  }
}

export const useBrowserStore = create<BrowserState>((set, get) => ({
  // 项目相关浏览器状态以 main process WorkspaceState 为权威，避免全局 localStorage 串项目。
  tabs: {},
  bookmarks: [],

  ensureTab: (tabId, initialUrl) => {
    const existing = get().tabs[tabId]
    if (existing) return existing
    const entry = defaultTab(initialUrl)
    set((state) => ({ tabs: { ...state.tabs, [tabId]: entry } }))
    return entry
  },

  setReady: (tabId) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return { tabs: { ...state.tabs, [tabId]: { ...tab, ready: true } } }
    }),

  removeTab: (tabId) =>
    set((state) => {
      if (!state.tabs[tabId]) return state
      const { [tabId]: _removed, ...rest } = state.tabs
      return { tabs: rest }
    }),

  setUrl: (tabId, url, nav) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: {
            ...tab,
            url,
            urlConfirmed: !nav?.pending,
            // 页面加载收尾会重复上报同一网址，不能冲掉正在输入的内容；真的换了页面才刷新。
            ...(tab.addressDraft && url === tab.url
              ? {}
              : { urlInput: url === EMPTY_TAB_URL ? '' : url, addressDraft: false }),
            history: nav?.history?.length ? nav.history : tab.history,
            historyIndex:
              typeof nav?.historyIndex === 'number' ? nav.historyIndex : tab.historyIndex,
          },
        },
      }
    }),

  setUrlInput: (tabId, url) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return {
        tabs: { ...state.tabs, [tabId]: { ...tab, urlInput: url, addressDraft: url !== tab.url } },
      }
    }),

  beginNavigation: (tabId, url) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: {
            ...tab,
            urlInput: url,
            addressDraft: false,
            urlConfirmed: false,
            navigation: { targetUrl: url, status: 'loading', error: null },
          },
        },
      }
    }),

  failNavigation: (tabId, url, error) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab || tab.navigation?.targetUrl !== url) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: {
            ...tab,
            navigation: { targetUrl: url, status: 'failed', error },
          },
        },
      }
    }),

  completeNavigation: (tabId, url) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab || tab.navigation?.targetUrl !== url) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: { ...tab, navigation: null },
        },
      }
    }),

  clearNavigation: (tabId) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: {
            ...tab,
            urlInput: tab.url === EMPTY_TAB_URL ? '' : tab.url,
            addressDraft: false,
            navigation: null,
          },
        },
      }
    }),

  setPageMeta: (tabId, meta) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: {
            ...tab,
            ...(typeof meta.title === 'string' ? { title: meta.title.trim() || null } : {}),
            ...(meta.faviconUrl !== undefined
              ? { faviconUrl: meta.faviconUrl?.trim() || null }
              : {}),
          },
        },
      }
    }),

  setViewState: (tabId, viewState) =>
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab) return state
      return {
        tabs: {
          ...state.tabs,
          [tabId]: {
            ...tab,
            viewMode: viewState.viewMode,
            zoomMode: viewState.zoomMode,
            zoomFactor: viewState.zoomFactor,
          },
        },
      }
    }),

  hydrateFromWorkspaceState: (value) => {
    set(normalizeBrowserSnapshot(value))
  },

  addBookmark: (bookmark) =>
    set((state) => {
      const existing = state.bookmarks.find((item) => item.url === bookmark.url)
      if (existing) {
        return {
          bookmarks: state.bookmarks.map((item) =>
            item.id === existing.id ? { ...item, ...bookmark } : item,
          ),
        }
      }
      return {
        bookmarks: [
          ...state.bookmarks,
          {
            ...bookmark,
            id: `bookmark-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            createdAt: Date.now(),
          },
        ],
      }
    }),

  removeBookmark: (id) =>
    set((state) => ({ bookmarks: state.bookmarks.filter((bookmark) => bookmark.id !== id) })),
}))
