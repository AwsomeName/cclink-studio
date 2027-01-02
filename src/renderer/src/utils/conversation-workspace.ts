import type { PromotionStage } from '../features/promotion/promotion-stages'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { isWorkspaceFile, tabMatchesWorkspace } from '@shared/tab-workspace'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { globalWorkspaceRef, localWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'

const LEGACY_DEFAULT_CONVERSATION_ID = 'agent-default'

export async function boundConversationId(
  ref: WorkspaceRef,
  prefix:
    | 'circuit'
    | 'design'
    | 'board'
    | 'document'
    | PromotionStage
    | 'frontend'
    | 'backend'
    | 'video',
  projectId: string,
) {
  const data = JSON.stringify([workspaceRefKey(ref), projectId])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return (
    prefix +
    '-' +
    Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
  )
}
export function isBoundConversation(id: string) {
  return /^(assets|topics|drafts|publish|video|design|circuit|board|document|writing|frontend|backend)-[a-f0-9]{64}$/.test(
    id,
  )
}

export function workspaceRefFromKey(workspaceKey: string | null | undefined): WorkspaceRef {
  return workspaceKey ? localWorkspaceRef(workspaceKey) : globalWorkspaceRef()
}

export function scopeLegacyConversationId(
  conversationId: string,
  workspaceRef: WorkspaceRef,
): string {
  if (conversationId !== LEGACY_DEFAULT_CONVERSATION_ID) return conversationId
  return `${LEGACY_DEFAULT_CONVERSATION_ID}-${stableWorkspaceHash(workspaceRefKey(workspaceRef))}`
}

export function scopeWorkspaceAgentSnapshot(
  value: unknown,
  workspaceRef: WorkspaceRef,
): { value: unknown; conversationIdMap: Map<string, string> } {
  const conversationIdMap = new Map<string, string>()
  if (!value || typeof value !== 'object') return { value, conversationIdMap }

  const parsed = value as {
    conversations?: Record<string, unknown>
    unavailableConversationIds?: unknown
    conversationOrder?: unknown
    activeConversationId?: unknown
  }
  if (!parsed.conversations || typeof parsed.conversations !== 'object') {
    return { value, conversationIdMap }
  }

  const conversations: Record<string, unknown> = {}
  for (const [id, rawConversation] of Object.entries(parsed.conversations)) {
    const conversation =
      rawConversation && typeof rawConversation === 'object'
        ? (rawConversation as Record<string, unknown>)
        : {}
    const runtime =
      conversation.runtime && typeof conversation.runtime === 'object'
        ? (conversation.runtime as Record<string, unknown>)
        : {}
    if (
      isBoundConversation(id) &&
      (conversation.id !== id || !Array.isArray(conversation.messages))
    )
      continue
    if (!isRuntimeCompatibleWithWorkspace(runtime, workspaceRef)) continue
    const scopedId = scopeLegacyConversationId(id, workspaceRef)
    conversationIdMap.set(id, scopedId)
    // Split storage can retain the original default alongside its migrated copy.
    // Keep legacy tab references, but never overwrite the workspace copy on a late read.
    if (id !== scopedId && Object.hasOwn(conversations, scopedId)) continue
    conversations[scopedId] = {
      ...conversation,
      id: scopedId,
      runtime: {
        ...runtime,
        workspaceRef,
      },
    }
  }

  const conversationOrder = Array.isArray(parsed.conversationOrder)
    ? parsed.conversationOrder
        .filter((id): id is string => typeof id === 'string')
        .flatMap((id) => {
          const scopedId = conversationIdMap.get(id)
          return scopedId ? [scopedId] : []
        })
    : []
  const restoredIds = new Set(conversationOrder)
  const unavailableConversationIds = [
    ...(Array.isArray(parsed.unavailableConversationIds) ? parsed.unavailableConversationIds : []),
    ...Object.keys(parsed.conversations),
    ...(Array.isArray(parsed.conversationOrder) ? parsed.conversationOrder : []),
  ].filter((id) => typeof id === 'string' && isBoundConversation(id) && !restoredIds.has(id))
  const activeConversationId =
    typeof parsed.activeConversationId === 'string'
      ? (conversationIdMap.get(parsed.activeConversationId) ?? null)
      : parsed.activeConversationId

  return {
    value: {
      ...parsed,
      conversations,
      // Keep evidence of filtered records for the renderer's restore check only.
      ...(unavailableConversationIds.length ? { unavailableConversationIds } : {}),
      conversationOrder: [...new Set(conversationOrder)],
      activeConversationId,
    },
    conversationIdMap,
  }
}

export function scopeWorkspaceTabSnapshot(
  value: unknown,
  conversationIdMap: ReadonlyMap<string, string>,
  workspaceRef: WorkspaceRef,
): unknown {
  if (!value || typeof value !== 'object') return value
  const parsed = value as { tabs?: unknown[]; activeTabId?: unknown }
  if (!Array.isArray(parsed.tabs)) return value

  const tabs = parsed.tabs.flatMap((rawTab) => {
    if (!rawTab || typeof rawTab !== 'object') return []
    const tab = rawTab as Record<string, unknown>
    if (!isTabCompatibleWithWorkspace(tab, workspaceRef)) return []
    if (tab.tabScope !== undefined) return []

    const nextTab: Record<string, unknown> =
      tab.type === 'settings' &&
      tab.settingsSection !== 'workspace' &&
      tab.settingsSection !== 'personalization'
        ? { ...tab }
        : { ...tab, workspaceRef }

    if (tab.type === 'conversation' && tab.conversation && typeof tab.conversation === 'object') {
      const conversation = tab.conversation as Record<string, unknown>
      const runtime =
        conversation.runtime && typeof conversation.runtime === 'object'
          ? (conversation.runtime as Record<string, unknown>)
          : {}
      const sessionId =
        typeof conversation.sessionId === 'string'
          ? (conversationIdMap.get(conversation.sessionId) ?? conversation.sessionId)
          : conversation.sessionId
      nextTab.conversation = {
        ...conversation,
        runtime: { ...runtime, workspaceRef },
        sessionId,
      }
    }

    return [nextTab]
  })
  const activeTabId =
    typeof parsed.activeTabId === 'string' && tabs.some((tab) => tab.id === parsed.activeTabId)
      ? parsed.activeTabId
      : ((tabs[0]?.id as string | undefined) ?? null)

  return {
    ...parsed,
    tabs,
    activeTabId,
  }
}

export function scopeWorkspaceBrowserSnapshot(
  value: unknown,
  tabsSnapshot: unknown,
): { tabs: Record<string, unknown> } {
  if (!value || typeof value !== 'object') return { tabs: {} }
  const parsed = value as { tabs?: Record<string, unknown> }
  const tabState =
    tabsSnapshot && typeof tabsSnapshot === 'object'
      ? (tabsSnapshot as { tabs?: Array<{ id?: unknown; type?: unknown }> })
      : {}
  const allowedIds = new Set(
    Array.isArray(tabState.tabs)
      ? tabState.tabs.flatMap((tab) =>
          tab?.type === 'browser' && typeof tab.id === 'string' ? [tab.id] : [],
        )
      : [],
  )
  const tabs =
    parsed.tabs && typeof parsed.tabs === 'object'
      ? Object.fromEntries(Object.entries(parsed.tabs).filter(([tabId]) => allowedIds.has(tabId)))
      : {}
  return { ...parsed, tabs }
}

export function scopeWorkspaceEditorDraftSnapshot(
  value: unknown,
  workspaceRef: WorkspaceRef,
  externalPaths: ReadonlySet<string> = new Set(),
): unknown {
  if (!value || typeof value !== 'object') return { files: {} }
  const parsed = value as {
    files?: Record<string, unknown>
    markdownViewStates?: Record<string, unknown>
  }
  if (
    (!parsed.files || typeof parsed.files !== 'object') &&
    (!parsed.markdownViewStates || typeof parsed.markdownViewStates !== 'object')
  ) {
    return value
  }
  // 远程第一阶段只读，不应把本地编辑器草稿写入远程工作区快照。
  const allowed = (fileKey: string) =>
    externalPaths.has(fileKey) ||
    (workspaceRef.kind === 'local' &&
      (fileKey.startsWith('virtual:') || isWorkspaceFile(fileKey, workspaceRef.path)))
  const files = Object.fromEntries(
    Object.entries(parsed.files ?? {}).filter(([fileKey]) => allowed(fileKey)),
  )
  const markdownViewStates = Object.fromEntries(
    Object.entries(parsed.markdownViewStates ?? {}).filter(([fileKey]) => allowed(fileKey)),
  )
  return { ...parsed, files, markdownViewStates }
}

function isTabCompatibleWithWorkspace(
  tab: Record<string, unknown>,
  workspaceRef: WorkspaceRef,
): boolean {
  if (tab.type === 'browser' && !tab.workspaceRef && workspaceRef.kind === 'local') return false
  return tabMatchesWorkspace(tab, workspaceRef)
}

function isRuntimeCompatibleWithWorkspace(
  runtime: Record<string, unknown>,
  workspaceRef: WorkspaceRef,
): boolean {
  const existingRef = runtime.workspaceRef
  return (
    existingRef === undefined ||
    (!!existingRef &&
      typeof existingRef === 'object' &&
      sameWorkspaceIdentity(existingRef as WorkspaceRef, workspaceRef))
  )
}

function stableWorkspaceHash(workspaceKey: string | null): string {
  const value = workspaceKey ?? 'global'
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}
