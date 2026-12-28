import { belongsToWorkspace, useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import type { Tab } from '../../types'
import { selectConversationBrowserTask } from './browser-task-binding'
import { isBrowserTaskSuperseded } from './browser-task-visibility'
import { conversationWorkspaceKey } from './conversation-workspace-state'
import { toMountedResource } from './payload'
import { browserTarget } from './tab-mounts'
import { tabResourceCandidate } from './view-model'

/** 只认关闭时的任务和会话。进入恢复队列前记录用户选中的操作目标。 */
export function captureClosedBrowserTask(tabId: string, workspaceKey: string | null) {
  const task = useBrowserTaskStore.getState().getLatestTaskForTab(tabId)
  if (task?.failureReason !== 'tab_closed' || task.correlation?.workspaceKey !== workspaceKey)
    return
  const origin = task?.correlation
  if (!origin?.conversationId) return
  const conversationId = origin.conversationId
  const target = () => {
    const chat = useAgentStore.getState().conversations[conversationId]
    if (
      !chat ||
      chat.archivedAt ||
      conversationWorkspaceKey(chat) !== workspaceKey ||
      isBrowserTaskSuperseded(task, chat) ||
      selectConversationBrowserTask({
        tasks: Object.values(useBrowserTaskStore.getState().tasks),
        conversationId,
        workspaceKey,
      })?.id !== task.id
    )
      return
    return chat
  }
  const chat = target()
  const previous = chat && browserTarget(chat.mountedResources)
  const canMount = () => {
    const current = target()
    return (
      !!chat &&
      !!current &&
      !origin.accountId &&
      !origin.affairId &&
      browserTarget(current.mountedResources) === previous
    )
  }
  return {
    canMount,
    complete(tab: Tab) {
      if (
        tab.type === 'browser' &&
        belongsToWorkspace(tab, workspaceKey, useTabStore.getState().tabScope) &&
        canMount()
      ) {
        const resource = tabResourceCandidate(tab, tab.tabScope)
        if (resource)
          useAgentStore.getState().addMountedResource(toMountedResource(resource), conversationId)
      }
      useBrowserTaskStore.getState().markRestored(task.id)
    },
  }
}
