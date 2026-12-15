import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import type { AgentMountedResource, Tab } from '../../types'
import type { AgentConversationState } from './conversation-state'
import { tabResourceCandidate } from './view-model'

export interface TabMount {
  conversationId: string
  title: string
  resourceIds: string[]
}

function belongsToTab(resource: AgentMountedResource, tab: Tab, resourceId?: string): boolean {
  return (
    resource.id === resourceId ||
    // Page content sent from the web page's own menu also points the Agent at this Tab.
    (resource.kind === 'browser' && tab.type === 'browser' && resource.ref.tabId === tab.id)
  )
}

/** Open conversations of the project that this Tab is mounted on. Derived, never stored. */
export function tabMounts(
  tab: Tab,
  conversations: Record<string, AgentConversationState>,
  workspaceRef: WorkspaceRef,
): TabMount[] {
  const resourceId = tabResourceCandidate(tab)?.id
  const workspaceKey = workspaceRefKey(workspaceRef)
  return Object.values(conversations).flatMap((conversation) => {
    if (conversation.archivedAt || !conversation.mountedResources.length) return []
    const ref = conversation.runtime.workspaceRef
    if ((ref ? workspaceRefKey(ref) : null) !== workspaceKey) return []
    const resourceIds = conversation.mountedResources
      .filter((resource) => belongsToTab(resource, tab, resourceId))
      .map((resource) => resource.id)
    return resourceIds.length
      ? [{ conversationId: conversation.id, title: conversation.title || '新会话', resourceIds }]
      : []
  })
}

/** The page the Agent will operate: the one sent last whose Tab is still open. */
export function operatedBrowserResourceId(
  resources: readonly AgentMountedResource[],
  openTabIds: ReadonlySet<string>,
): string | null {
  const pages = resources.filter((item) => item.kind === 'browser' && item.ref.tabId)
  return (
    (pages.filter((item) => openTabIds.has(item.ref.tabId!)).at(-1) ?? pages.at(-1))?.id ?? null
  )
}

/** Main operates the last page it receives, so the one shown as operated goes to the end. */
export function withOperatedPageLast(
  resources: AgentMountedResource[],
  openTabIds: ReadonlySet<string>,
): AgentMountedResource[] {
  const id = operatedBrowserResourceId(resources, openTabIds)
  const operated = resources.find((item) => item.id === id)
  return operated ? [...resources.filter((item) => item !== operated), operated] : resources
}
