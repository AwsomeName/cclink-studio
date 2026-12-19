import { create } from 'zustand'

/**
 * 紧凑浏览器工具栏的临时编辑状态。
 *
 * 紧凑模式下后退 / 前进 / 刷新和网站名常驻标签行；点网站名或按 ⌘L 时，网站名原地变成
 * 网址输入框（editingTabId）。状态只在 renderer 内存中存在，不写入 WorkspaceState：
 * 切换标签、点网页、回车、Esc、失焦都回到网站名。网页尺寸与缩放仍由主进程 BrowserManager
 * 唯一拥有；编辑网址不改变网页高度。
 */

interface PageSignals {
  canGoBack?: boolean
  canGoForward?: boolean
  loading: boolean
  pagePointerSequence: number
}

interface BrowserAddressBarState {
  /** 正在标签行内编辑网址的浏览器标签；同一时刻最多一个。 */
  editingTabId: string | null
  /** 主进程上报的页面加载与网页点击信号。 */
  pages: Record<string, PageSignals>
  startEditing: (tabId: string) => void
  stopEditing: (tabId: string) => void
  stopAllEditing: () => void
  applyPageSignals: (tabId: string, signals: Partial<PageSignals>) => void
}

export const useBrowserAddressBarStore = create<BrowserAddressBarState>((set) => ({
  editingTabId: null,
  pages: {},
  startEditing: (tabId) =>
    set((state) => (state.editingTabId === tabId ? state : { editingTabId: tabId })),
  stopEditing: (tabId) =>
    set((state) => (state.editingTabId === tabId ? { editingTabId: null } : state)),
  stopAllEditing: () =>
    set((state) => (state.editingTabId === null ? state : { editingTabId: null })),
  applyPageSignals: (tabId, signals) =>
    set((state) => {
      const previous = state.pages[tabId]
      const next: PageSignals = {
        canGoBack: signals.canGoBack ?? previous?.canGoBack,
        canGoForward: signals.canGoForward ?? previous?.canGoForward,
        loading: signals.loading ?? previous?.loading ?? false,
        pagePointerSequence: signals.pagePointerSequence ?? previous?.pagePointerSequence ?? 0,
      }
      // 网页内按下鼠标 = 焦点回到网页：结束网址编辑。
      const clickedPage =
        previous !== undefined && next.pagePointerSequence > previous.pagePointerSequence
      const stop = clickedPage && state.editingTabId === tabId
      if (
        !stop &&
        previous?.canGoBack === next.canGoBack &&
        previous?.canGoForward === next.canGoForward &&
        previous?.loading === next.loading &&
        previous.pagePointerSequence === next.pagePointerSequence
      ) {
        return state
      }
      return {
        pages: { ...state.pages, [tabId]: next },
        ...(stop ? { editingTabId: null } : {}),
      }
    }),
}))

/** 网站名胶囊显示的主机名；不是 http(s) 网页时返回 null（显示“搜索或输入网址”）。 */
export function getBrowserSiteLabel(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}
