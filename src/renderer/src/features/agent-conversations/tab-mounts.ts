import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import type { AgentMountedResource, Tab } from '../../types'
import type { AgentConversationState, PendingMessageResources } from './conversation-state'
import { tabResourceCandidate } from './view-model'

/** Replacing a grant keeps its chip in place. The last browser is the active page. */
export function upsertMountedResource(
  items: AgentMountedResource[],
  resource: AgentMountedResource,
) {
  if (resource.kind === 'browser')
    return [...items.filter((item) => item.id !== resource.id), resource]
  return items.some((item) => item.id === resource.id)
    ? items.map((item) => (item.id === resource.id ? resource : item))
    : [...items, resource]
}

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
  source?: string | null,
): TabMount[] {
  const resourceId = tabResourceCandidate(tab, tab.tabScope)?.id
  const workspaceKey = workspaceRefKey(workspaceRef)
  return Object.values(conversations).flatMap((conversation) => {
    if (
      conversation.archivedAt ||
      !conversation.mountedResources.length ||
      (conversation.hubSource ?? null) !== (source ?? null)
    )
      return []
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

function browserTabId(resource: AgentMountedResource): string | undefined {
  return resource.kind === 'browser' || resource.ref.type === 'browser'
    ? resource.ref.tabId
    : undefined
}

export function browserTarget(resources: readonly AgentMountedResource[]): string | undefined {
  return resources.findLast((item) => browserTabId(item))?.ref.tabId
}

/** Pending sends must never inherit a different page when the original target is removed. */
export function pruneBrowserSnapshot<T extends PendingMessageResources>(
  snapshot: T,
  isClosed: (tabId: string) => boolean,
): T {
  const mountedResources = withoutClosedBrowserMounts(snapshot.mountedResources, isClosed)
  if (mountedResources === snapshot.mountedResources) return snapshot
  const lost = browserTarget(snapshot.mountedResources) !== browserTarget(mountedResources)
  return { ...snapshot, mountedResources, ...(lost ? { browserTargetLost: true } : {}) }
}

/** Only a workbench Tab closing invalidates a mount. A restored Tab can still lack a native view. */
export function withoutClosedBrowserMounts(
  resources: AgentMountedResource[],
  isClosed: (tabId: string) => boolean,
): AgentMountedResource[] {
  const keep = (resource: AgentMountedResource) => {
    const id = browserTabId(resource)
    return !id || !isClosed(id)
  }
  return resources.every(keep) ? resources : resources.filter(keep)
}

export function openBrowserTabIds(
  tabs: readonly Tab[],
  workspaceKey: string | null,
  scope?: string,
): Set<string> {
  return new Set(
    tabs
      .filter(
        (tab) =>
          tab.type === 'browser' &&
          !tab.localExternal &&
          tab.tabScope === scope &&
          (tab.workspaceRef ? workspaceRefKey(tab.workspaceRef) : null) === workspaceKey,
      )
      .map((tab) => tab.id),
  )
}

/** The page the Agent will operate: the one sent last whose Tab is still open. */
export function operatedBrowserResourceId(
  resources: readonly AgentMountedResource[],
  openTabIds: ReadonlySet<string>,
): string | null {
  return resources.findLast((item) => openTabIds.has(browserTabId(item) ?? ''))?.id ?? null
}
