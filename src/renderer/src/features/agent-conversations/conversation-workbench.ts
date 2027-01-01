import { remoteScopes, remoteTitle } from '../remote-session/project-session-bindings'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { isOwnerConversationId } from '@shared/legacy-owner'
import { useAgentStore } from '../../stores/agent-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { currentTabWorkspace, useTabStore } from '../../stores/tab-store'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { workspaceRefKey, sameWorkspaceIdentity } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import {
  codexHostTabSession,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { belongsToProject } from './project-conversations'
import { scheduleAgentComposerFocus } from '../markdown/markdown-navigation'

function focusActiveConversationTab(): void {
  const { activeTabId } = useTabStore.getState()
  if (!activeTabId) return
  const target = captureActiveWorkspaceTarget()
  scheduleAgentComposerFocus({
    tabId: activeTabId,
    shouldFocus: () =>
      isWorkspaceTargetCurrent(target) && useTabStore.getState().activeTabId === activeTabId,
  })
}

function dragReceipt() {
  const { generation, ownerRevision } = captureActiveWorkspaceTarget()
  return { generation, ownerRevision }
}
function currentDrag(data: DataTransfer, type: string) {
  const raw = data.getData(type)
  if (!raw || raw.length > 8192) return null
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    const target = captureActiveWorkspaceTarget()
    return value &&
      value.generation === target.generation &&
      value.ownerRevision === target.ownerRevision &&
      isWorkspaceTargetCurrent(target)
      ? value
      : null
  } catch {
    return null
  }
}

export const CONVERSATION_DRAG_TYPE = 'application/x-cclink-conversation-id'
export const REMOTE_CONVERSATION_DRAG_TYPE = 'application/x-cclink-remote-conversation'

export interface RemoteConversationDragData {
  sessionId: string
  workspaceKey: string
}

export function writeConversationDragData(
  dataTransfer: DataTransfer,
  conversationId: string,
): void {
  dataTransfer.effectAllowed = 'copy'
  const chat = useAgentStore.getState().conversations[conversationId]
  if (!chat || !belongsToProject(chat, currentTabWorkspace())) return
  dataTransfer.setData(
    CONVERSATION_DRAG_TYPE,
    JSON.stringify({ ...dragReceipt(), conversationId, createdAt: chat.createdAt }),
  )
}

export function readConversationDragData(dataTransfer: DataTransfer): string | null {
  const value = currentDrag(dataTransfer, CONVERSATION_DRAG_TYPE)
  const id = value?.conversationId
  if (typeof id !== 'string' || !id.trim() || id.length > 512) return null
  const chat = useAgentStore.getState().conversations[id]
  return chat &&
    chat.archivedAt == null &&
    chat.createdAt === value?.createdAt &&
    belongsToProject(chat, currentTabWorkspace())
    ? id
    : null
}

export function hasConversationDragData(dataTransfer: DataTransfer): boolean {
  const types = Array.from(dataTransfer.types)
  return types.includes(CONVERSATION_DRAG_TYPE) || types.includes(REMOTE_CONVERSATION_DRAG_TYPE)
}

export function writeRemoteConversationDragData(
  dataTransfer: DataTransfer,
  sessionId: string,
  workspaceRef: RemoteWorkspaceRef,
): void {
  dataTransfer.effectAllowed = 'copy'
  dataTransfer.setData(
    REMOTE_CONVERSATION_DRAG_TYPE,
    JSON.stringify({
      ...dragReceipt(),
      sessionId,
      workspaceKey: workspaceRefKey(workspaceRef),
      path: workspaceRef.path,
    }),
  )
}

export function readRemoteConversationDragData(
  dataTransfer: DataTransfer,
): RemoteConversationDragData | null {
  const value = currentDrag(dataTransfer, REMOTE_CONVERSATION_DRAG_TYPE)
  const active = currentTabWorkspace()
  if (
    !value ||
    active.kind !== 'remote' ||
    value.path !== active.path ||
    value.workspaceKey !== workspaceRefKey(active) ||
    typeof value.sessionId !== 'string' ||
    !value.sessionId.trim() ||
    value.sessionId.length > 256 ||
    typeof value.workspaceKey !== 'string' ||
    !value.workspaceKey.trim() ||
    value.workspaceKey.length > 1_024
  ) {
    return null
  }
  return { sessionId: value.sessionId, workspaceKey: value.workspaceKey }
}

export function openConversationInWorkbench(conversationId: string): boolean {
  const conversation = useAgentStore.getState().conversations[conversationId]
  if (!conversation || conversation.archivedAt || isOwnerConversationId(conversationId))
    return false

  if (!belongsToProject(conversation, currentTabWorkspace())) return false
  useTabStore.getState().openTab({
    type: 'conversation',
    title: conversation.title === '新会话' ? '新工作会话' : conversation.title,
    icon: '🤖',
    workspaceRef: conversation.runtime.workspaceRef,
    conversation: {
      surface: 'workbench-tab',
      runtime: conversation.runtime,
      sessionId: conversation.id,
    },
  })
  focusActiveConversationTab()
  return true
}

export function openRemoteConversationInWorkbench(
  sessionId: string | null,
  workspaceRef: RemoteWorkspaceRef,
  options?: { allowNewWhenSelected?: boolean },
): boolean {
  if (!sameWorkspaceIdentity(workspaceRef, currentTabWorkspace())) return false
  let title = '新会话'
  if (workspaceRef.transport === 'codexhost') {
    const state = useCodexHostSessionStore.getState()
    if (sessionId === null) {
      if (
        !options?.allowNewWhenSelected &&
        codexHostWorkspaceEntry(state, workspaceRef)?.selectedSessionId !== null
      )
        return false
    } else {
      const session = codexHostTabSession(state, workspaceRef, sessionId)
      if (!session) return false
      title = session.title
    }
  } else if (workspaceRef.transport !== 'cclink') return false
  else if (sessionId !== null) {
    const session = useCclinkStore
      .getState()
      .sessions.find(
        (candidate) =>
          candidate.id === sessionId &&
          candidate.status !== 'archived' &&
          sessionMatchesRemoteWorkspace(candidate, workspaceRef),
      )
    if (!session) return false
    title = session.name
  }

  useTabStore.getState().openTab({
    type: 'remote-conversation',
    title: sessionId
      ? (remoteTitle(
          workspaceRef,
          remoteScopes(workspaceRef, useCclinkStore.getState().session.user?.id).get(sessionId),
        ) ?? title)
      : title,
    icon: '☁️',
    workspaceRef,
    remoteConversation: { sessionId },
  })
  focusActiveConversationTab()
  return true
}
