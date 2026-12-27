import type { Tab } from '../../types'
import { useBrowserStore } from '../../stores/browser-store'

/** 仅确认原生 View 创建，不等待网页加载或改变当前选择。 */
export async function createBrowserTabView(
  currentTab: Tab,
  generation: number,
  activeWorkspaceKey: string | null,
): Promise<void> {
  const activeTabId = currentTab.id
  const initialUrl = currentTab.initialUrl
  const state = useBrowserStore.getState().ensureTab(activeTabId, initialUrl)
  const restore = currentTab?.restore ?? {
    viewMode: state.viewMode,
    zoomMode: state.zoomMode,
    manualZoom: state.zoomFactor,
    history: state.history,
    historyIndex: state.historyIndex,
  }

  await window.cclinkStudio.browser.createView(activeTabId, state.url, {
    generation,
    ...(restore ? { restore } : {}),
    ...(currentTab.localExternal ? { localHtmlPath: currentTab.filePath } : {}),
    profileId: currentTab?.browserProfile ?? null,
    workspaceKey: activeWorkspaceKey,
  })
}
