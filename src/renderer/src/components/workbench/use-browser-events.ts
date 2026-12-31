import { afterWorkspaceCommit, useWorkspaceStore } from '../../stores/workspace-store'
import { getWorkspaceStateKey, getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { patchBackgroundBrowser } from '../../utils/workbench-browser-state'
import { useEffect } from 'react'
import { useBrowserStore } from '../../stores/browser-store'
import { connectBrowserAudio } from '../../features/browser-audio/browser-audio-store'
import { useBrowserAddressBarStore } from '../../features/browser/browser-address-bar-store'

/** 将主进程浏览器事件分发到 per-tab browser store。 */
export function useBrowserEvents(): void {
  useEffect(() => {
    const offUrlChanged = window.cclinkStudio.browser.onUrlChanged(async (payload) => {
      while (payload.projectOwner && useWorkspaceStore.getState().committing)
        await afterWorkspaceCommit()
      const { workspaceKey, projectOwner, tabId, url, history, historyIndex } = payload
      if (projectOwner && projectOwner !== getWorkspaceStateOwnerKey()) return
      if (projectOwner && workspaceKey && workspaceKey !== getWorkspaceStateKey()) {
        patchBackgroundBrowser(workspaceKey, projectOwner, tabId, {
          url,
          urlInput: url === 'about:blank' ? '' : url,
          history: history ?? [url],
          historyIndex: historyIndex ?? 0,
        })
        return
      }
      useBrowserStore.getState().setUrl(payload.tabId, payload.url, payload)
    })
    const offPageMetaChanged = window.cclinkStudio.browser.onPageMetaChanged(async (payload) => {
      while (payload.projectOwner && useWorkspaceStore.getState().committing)
        await afterWorkspaceCommit()
      const { workspaceKey, projectOwner, tabId, title, faviconUrl } = payload
      if (projectOwner && projectOwner !== getWorkspaceStateOwnerKey()) return
      if (projectOwner && workspaceKey && workspaceKey !== getWorkspaceStateKey()) {
        patchBackgroundBrowser(workspaceKey, projectOwner, tabId, {
          ...(title !== undefined && { title: title.trim().slice(0, 500) || null }),
          ...(faviconUrl !== undefined && { faviconUrl: faviconUrl?.trim() || null }),
        })
        return
      }
      useBrowserStore.getState().setPageMeta(payload.tabId, payload)
    })
    const offViewStateChanged = window.cclinkStudio.browser.onViewStateChanged((state) => {
      if (state?.tabId) {
        useBrowserStore.getState().setViewState(state.tabId, state)
        useBrowserAddressBarStore.getState().applyPageSignals(state.tabId, {
          canGoBack: state.canGoBack,
          canGoForward: state.canGoForward,
          loading: state.loading,
          pagePointerSequence: state.pagePointerSequence,
        })
      }
    })
    const offAudio = connectBrowserAudio()
    return () => {
      offAudio()
      offUrlChanged()
      offPageMetaChanged()
      offViewStateChanged()
    }
  }, [])
}
