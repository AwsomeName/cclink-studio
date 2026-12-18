import type { WebResourceLaunchDescriptor } from '@shared/web-resources/web-resource-types'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { currentTabWorkspace, useTabStore } from '../../stores/tab-store'

export function openResolvedWebResourceTab(
  descriptor: WebResourceLaunchDescriptor,
  workspaceRef: WorkspaceRef,
  agentRequestId?: string,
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
  store.openTab({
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
): Promise<string> {
  const result = await window.cclinkStudio.webResources.resolveLaunch({
    workspaceRef,
    accountId,
  })
  if (!result.success) throw new Error(result.error.message)
  return openResolvedWebResourceTab(result.data, workspaceRef)
}
