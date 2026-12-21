import { useEffect, useMemo, useRef } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { BrowserViewBinding } from '@shared/ipc/browser'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import { ensureBrowserTabBinding } from '../../features/web-resources/open-default-browser-tab'
import { getBrowserTabMode } from '../../features/browser/browser-tab-mode'
import { isBrowserNewTabUrl } from '../../features/browser/browser-new-tab'
import {
  slotBrowserTabFor,
  useBrowserHostSlotStore,
} from '../../features/browser/browser-host-slot'

/** 管理内嵌浏览器 WebContentsView 的创建、激活、隐藏和销毁。 */
export function useBrowserViewLifecycle(
  activeTab: Tab | undefined,
  tabs: Tab[],
  workspaceRef: WorkspaceRef,
  enabled = true,
): void {
  const ensureBrowserTab = useBrowserStore((s) => s.ensureTab)
  const setBrowserTabReady = useBrowserStore((s) => s.setReady)
  const generation = useWorkspaceStore((s) => s.generation)
  const activeWorkspaceKey = workspaceRefKey(workspaceRef)
  // A short work may show an existing browser Tab's page inside itself (browser-host-slot).
  const slot = useBrowserHostSlotStore((state) => state.slot)
  const slotTabId = slotBrowserTabFor(activeTab?.id, slot)
  const slotTab = slotTabId
    ? tabs.find(
        (tab) =>
          tab.id === slotTabId &&
          tab.type === 'browser' &&
          Boolean(tab.workspaceRef) &&
          workspaceRefKey(tab.workspaceRef!) === activeWorkspaceKey,
      )
    : undefined
  const projectedTab = activeTab?.type === 'browser' ? activeTab : (slotTab ?? activeTab)
  const activeTabId = projectedTab?.id
  const activeBrowserUrl = useBrowserStore((state) =>
    activeTabId ? state.tabs[activeTabId]?.url : undefined,
  )
  const activeBrowserNavigation = useBrowserStore((state) =>
    activeTabId ? state.tabs[activeTabId]?.navigation : undefined,
  )
  const isBrowserTab =
    projectedTab?.type === 'browser' &&
    Boolean(projectedTab.workspaceRef) &&
    workspaceRefKey(projectedTab.workspaceRef!) === activeWorkspaceKey
  const showNativeBrowserView =
    isBrowserTab &&
    !activeBrowserNavigation &&
    !isBrowserNewTabUrl(activeBrowserUrl ?? projectedTab?.initialUrl)
  const browserViewBindingKey = useMemo(
    () =>
      JSON.stringify(
        tabs
          .filter(
            (tab) =>
              tab.type === 'browser' &&
              Boolean(tab.workspaceRef) &&
              workspaceRefKey(tab.workspaceRef!) === activeWorkspaceKey,
          )
          .map((tab) => ({
            tabId: tab.id,
            profileId: tab.browserProfile ?? null,
            accountId: tab.webResourceRef?.accountId ?? null,
          })),
      ),
    [activeWorkspaceKey, tabs],
  )
  const browserViews = useMemo(
    () => JSON.parse(browserViewBindingKey) as BrowserViewBinding[],
    [browserViewBindingKey],
  )
  const browserTabIds = useMemo(() => browserViews.map(({ tabId }) => tabId), [browserViews])
  const prevBrowserIdsRef = useRef<string[]>(browserTabIds)

  useEffect(() => {
    let cancelled = false

    const manage = async (): Promise<void> => {
      if (!enabled) return
      // 收到首次后台导航时也要保存 URL 与历史，不能等到用户首次查看再初始化。
      for (const { tabId } of browserViews) {
        if (!useBrowserStore.getState().tabs[tabId]) {
          const tab = useTabStore.getState().tabs.find((candidate) => candidate.id === tabId)
          if (tab) ensureBrowserTab(tabId, tab.initialUrl)
        }
      }
      await window.cclinkStudio.browser.reconcileViews({
        generation,
        workspaceKey: activeWorkspaceKey,
        views: browserViews,
        // 后台增删标签时保持用户正在输入的原生网页挂载，避免先 detach 再 attach。
        activeTabId:
          showNativeBrowserView &&
          activeTabId &&
          useBrowserStore.getState().tabs[activeTabId]?.ready
            ? activeTabId
            : null,
      })
      if (cancelled) return

      if (isBrowserTab && activeTabId) {
        const currentTab = useTabStore.getState().tabs.find((tab) => tab.id === activeTabId)
        if (!currentTab?.workspaceRef) return
        if (
          !currentTab.localExternal &&
          getBrowserTabMode(currentTab) === 'ordinary' &&
          !currentTab.browserSaveError &&
          !useBrowserStore.getState().tabs[activeTabId]?.ready
        ) {
          await ensureBrowserTabBinding(activeTabId, currentTab.workspaceRef)
          return
        }
        const initialUrl = currentTab.initialUrl
        const state = ensureBrowserTab(activeTabId, initialUrl)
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
        if (cancelled) return
        setBrowserTabReady(activeTabId)
        await window.cclinkStudio.browser.reconcileViews({
          generation,
          workspaceKey: activeWorkspaceKey,
          views: browserViews,
          activeTabId: showNativeBrowserView ? activeTabId : null,
        })
        return
      }

      await window.cclinkStudio.browser.reconcileViews({
        generation,
        workspaceKey: activeWorkspaceKey,
        views: browserViews,
        activeTabId: null,
      })
    }

    void manage().catch((error: unknown) => {
      if (!cancelled) console.warn('[BrowserView] 工作空间视图恢复失败', error)
    })
    return () => {
      cancelled = true
    }
  }, [
    activeTabId,
    activeWorkspaceKey,
    generation,
    projectedTab?.browserSaveError,
    browserViews,
    enabled,
    ensureBrowserTab,
    isBrowserTab,
    setBrowserTabReady,
    showNativeBrowserView,
  ])

  useEffect(() => {
    const next = browserTabIds
    const prev = prevBrowserIdsRef.current
    const removed = prev.filter((id) => !next.includes(id))
    for (const id of removed) {
      useBrowserStore.getState().removeTab(id)
      useBrowserFindStore.getState().remove(id)
    }
    prevBrowserIdsRef.current = next
  }, [browserTabIds])
}
