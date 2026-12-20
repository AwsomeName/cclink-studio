import type { WebResourceLaunchDescriptor } from '@shared/web-resources/web-resource-types'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { belongsToWorkspace, currentTabWorkspace, useTabStore } from '../../stores/tab-store'

export function openResolvedWebResourceTab(
  descriptor: WebResourceLaunchDescriptor,
  workspaceRef: WorkspaceRef,
  agentRequestId?: string,
  matchEntry = false,
): string {
  if (workspaceRefKey(currentTabWorkspace()) !== workspaceRefKey(workspaceRef))
    throw new Error('来源项目已切换')
  const store = useTabStore.getState()
  if (agentRequestId) {
    const id = 'browser-request-' + agentRequestId
    const accepted = store.adoptBrowserRuntimeTab({
      id,
      title: descriptor.title,
      initialUrl: descriptor.entryUrl,
      browserProfile: descriptor.browserProfileId,
      webResourceRef: descriptor.webResourceRef,
      workspaceRef,
      activate: false,
    })
    if (!accepted) throw new Error('无法创建后台账号页')
    return id
  }
  if (matchEntry) {
    const existing = store.tabs.find(
      (tab) =>
        tab.type === 'browser' &&
        belongsToWorkspace(tab, workspaceRefKey(workspaceRef), store.tabScope) &&
        tab.webResourceRef?.accountId === descriptor.webResourceRef.accountId &&
        tab.browserProfile === descriptor.browserProfileId &&
        tab.initialUrl === descriptor.entryUrl,
    )
    if (existing) {
      store.activateTab(existing.id)
      return existing.id
    }
  }
  store.openTab({
    forceNew: matchEntry,
    type: 'browser',
    title: descriptor.title,
    icon: '🌐',
    initialUrl: descriptor.entryUrl,
    browserProfile: descriptor.browserProfileId,
    webResourceRef: descriptor.webResourceRef,
    workspaceRef,
  })
  const tabId = useTabStore.getState().activeTabId
  if (!tabId) throw new Error('网页 Tab 创建失败')
  return tabId
}

/** Resolve the project-owned account in main, then open or activate its single Browser Tab. */
export async function resolveAndOpenWebResourceTab(
  accountId: string,
  workspaceRef: WorkspaceRef,
  options?: { matchEntry: boolean },
): Promise<string> {
  const scope = useTabStore.getState().tabScope
  const result = await window.cclinkStudio.webResources.resolveLaunch({
    workspaceRef,
    accountId,
  })
  if (scope !== useTabStore.getState().tabScope) throw new Error('来源页面已切换')
  if (!result.success) throw new Error(result.error.message)
  return openResolvedWebResourceTab(result.data, workspaceRef, undefined, options?.matchEntry)
}
