import { useClearArchivedMarks, sessionPinKey } from './session-pins'
import { revealSettingsAgent, useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { activeProjectSource, isHubWorkspace } from '../workspace-open/fixed-spaces-state'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { useMemo } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { isOwnerConversationId } from '@shared/legacy-owner'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import {
  conversationWorkspaceKey,
  lastOrdinaryConversation,
  isOrdinaryConversation,
  rememberWorkspaceActiveConversation,
} from './conversation-workspace-state'
import { createConversationRuntimeForWorkspace } from './view-model'
import {
  findAgentComposerElement,
  scheduleAgentComposerFocus,
} from '../markdown/markdown-navigation'

export { activeProjectSource }

type AgentState = ReturnType<typeof useAgentStore.getState>

export function belongsToProject(
  conversation: AgentConversationState,
  workspace: WorkspaceRef,
  ...scope: [source?: string | null]
) {
  // Omitted means the visible project. Explicit undefined means the unassigned list.
  const source = scope.length ? scope[0] : activeProjectSource(workspace)
  return (
    conversationWorkspaceKey(conversation) === workspaceRefKey(workspace) &&
    (!conversation.runtime.workspaceRef ||
      sameWorkspaceIdentity(conversation.runtime.workspaceRef, workspace)) &&
    (conversation.hubSource ?? null) === (source ?? null)
  )
}

/** Shared selection for the dock, conversation panel, commands and citations. */
export function selectedProjectConversation(
  state: AgentState,
  workspace: WorkspaceRef,
  ...scope: [source?: string | null]
) {
  const id = state.activeConversationId
  const chat = id ? state.conversations[id] : undefined
  return chat && !chat.archivedAt && belongsToProject(chat, workspace, ...scope) ? chat : undefined
}

export function rememberSelectedOrdinaryConversation(workspace: WorkspaceRef) {
  const previous = selectedProjectConversation(useAgentStore.getState(), workspace, undefined)
  const key = workspaceRefKey(workspace)
  if (previous && previous.managedBy !== 'bot' && isOrdinaryConversation(key, previous.id))
    rememberWorkspaceActiveConversation(key, previous.id)
}

export function selectionMountConversation(workspace: WorkspaceRef) {
  const { agentPanelMode, agentContentMode } = useUIStore.getState()
  if (agentPanelMode !== 'right' || agentContentMode !== 'chat') return undefined
  const chat = selectedProjectConversation(useAgentStore.getState(), workspace)
  const input = chat && findAgentComposerElement((id) => id === chat.id)
  return input?.closest('.agent-side-shell') ? chat : undefined
}

export function selectProjectConversation(
  workspace: WorkspaceRef,
  source: string | undefined,
  id: string,
) {
  const state = useAgentStore.getState()
  const chat = state.conversations[id]
  if (
    !chat ||
    chat.archivedAt ||
    isOwnerConversationId(id) ||
    !belongsToProject(chat, workspace, source)
  )
    return false
  state.switchConversation(id)
  return selectedProjectConversation(useAgentStore.getState(), workspace, source)?.id === id
}

export interface WorkspaceConversationGroups {
  current: AgentConversationState[]
  closed: AgentConversationState[]
}

export function projectConversationGroups(
  conversationOrder: ReturnType<typeof useAgentStore.getState>['conversationOrder'],
  conversations: ReturnType<typeof useAgentStore.getState>['conversations'],
  workspaceRef: WorkspaceRef,
  hubSource?: string,
): WorkspaceConversationGroups {
  const ordered = conversationOrder
    .flatMap((id, orderIndex) => {
      const conversation = conversations[id]
      return conversation && conversation.managedBy !== 'bot' && !isOwnerConversationId(id)
        ? [{ conversation, orderIndex }]
        : []
    })
    .sort(
      (a, b) => b.conversation.createdAt - a.conversation.createdAt || b.orderIndex - a.orderIndex,
    )
    .map(({ conversation }) => conversation)

  const scoped = ordered.filter((conversation) =>
    belongsToProject(conversation, workspaceRef, hubSource),
  )
  return {
    current: scoped.filter((conversation) => !conversation.archivedAt),
    closed: scoped.filter((conversation) => conversation.archivedAt),
  }
}

export function useProjectSessions(workspace: WorkspaceRef, source?: string) {
  const conversations = useAgentStore((s) => s.conversations)
  const order = useAgentStore((s) => s.conversationOrder)
  const active = useAgentStore((s) => selectedProjectConversation(s, workspace, source))
  const pending = useAgentStore((s) => s.pendingConfirmations)
  const groups = useMemo(
    () => projectConversationGroups(order, conversations, workspace, source),
    [order, conversations, workspace, source],
  )
  useClearArchivedMarks(workspace, workspace.kind === 'remote' ? [] : groups.closed)
  return { groups, active, activeId: active?.id ?? '', pending }
}

export function showBoundChat() {
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  ui.showAgentChat()
}

export function revealChatLayout(): void {
  const { tabs, activeTabId, setTabLayout } = useTabStore.getState()
  if (activeTabId && tabs.find((tab) => tab.id === activeTabId)?.workbenchLayout === 'focus')
    setTabLayout(activeTabId, 'standard')
}

/**
 * Shared reveal + composer-focus flow for every project session (local, CCLink remote, CodexHost).
 */
export function revealAgentChatAndFocus(
  options: {
    shouldFocus?: () => boolean
    revealLayout?: () => void
    conversationId?: string
  } = {},
): void {
  ;(options.revealLayout ?? revealChatLayout)()
  useUIStore.getState().showAgentChat()
  scheduleAgentComposerFocus({
    shouldFocus: options.shouldFocus,
    conversationId: options.conversationId,
  })
}

export async function runNewConversationCommand(workspace: WorkspaceRef) {
  const result = await useCommandStore.getState().executeCommand('agent.newConversation', {
    source: 'toolbar',
    target: { kind: 'layout', workspaceKey: workspaceRefKey(workspace), area: 'agent' },
  })
  if (!result.ok) useToastStore.getState().show(result.message ?? '新建项目会话失败', 'error')
}

export function revealProjectChat(source?: string) {
  const app = useAppPageStore.getState()
  if (app.page === 'settings') {
    revealSettingsAgent()
  } else if (source || app.page === 'project-hub') {
    app.openProjectHub()
  } else if (app.page !== 'memory') {
    app.showWorkbench()
  }
  useUIStore.getState().showAgentChat()
}

export function startProjectConversation(
  workspace: WorkspaceRef,
  runtimeBinding?: AgentConversationState['runtimeBinding'],
  draft?: string,
) {
  const source = activeProjectSource(workspace)
  const id = createProjectConversation(workspace, source, runtimeBinding, draft)
  revealProjectChat(source)
  return id
}

export function createProjectConversation(
  workspace: WorkspaceRef,
  hubSource?: string,
  runtimeBinding?: AgentConversationState['runtimeBinding'],
  input?: string,
  { activate = true, id }: { activate?: boolean; id?: string } = {},
) {
  return useAgentStore.getState().createConversation({
    runtime: createConversationRuntimeForWorkspace(workspace),
    hubSource,
    runtimeBinding,
    input,
    id,
    activate,
  })
}

// Journal editing and drafts created before connecting a source had no source key.
// Bind only those records in the fixed workspace. A later source switch must never move them.
export function bindUnassignedConversations(workspace: WorkspaceRef, source: string) {
  if (!isHubWorkspace(workspace)) return
  const state = useAgentStore.getState()
  const { current, closed } = projectConversationGroups(
    state.conversationOrder,
    state.conversations,
    workspace,
  )
  const ui = useUIStore.getState()
  const updates: Record<string, AgentConversationState> = {}
  for (const chat of [...current, ...closed]) {
    const key = sessionPinKey(workspace, chat.id)
    const pin = ui.sessionPins[key]
    const at = ui.independentSessions[key]
    if (
      !at &&
      !pin &&
      !chat.archivedAt &&
      chat.title === '新会话' &&
      !chat.input &&
      !chat.sessionId &&
      !chat.messages.some((m) => m.id !== 'welcome') &&
      !chat.queuedMessages?.length &&
      !chat.pendingImages?.length &&
      !chat.mountedResources.length &&
      !chat.mountedSkills.length
    )
      continue
    updates[chat.id] = {
      ...chat,
      hubSource: source,
      queuedMessages: chat.queuedMessages?.map((item) =>
        item.reference && !item.reference.source
          ? { ...item, reference: { ...item.reference, source } }
          : item,
      ),
    }
    if (at) {
      ui.setIndependentSessions([sessionPinKey(workspace, chat.id, source)], at)
      ui.setIndependentSessions([key], null)
    }
    if (pin) {
      ui.setSessionPin(sessionPinKey(workspace, chat.id, source), pin)
      ui.setSessionPin(key, null)
    }
  }
  if (Object.keys(updates).length)
    useAgentStore.setState((s) => ({ conversations: { ...s.conversations, ...updates } }))
}

/** Only an empty group needs a new conversation. Hub snapshots resume the last edited thread. */
export function ensureProjectConversation(
  workspace: WorkspaceRef,
  ...options: [source?: string, initialTitle?: string]
) {
  const [hubSource, initialTitle] = options.length ? options : [activeProjectSource(workspace)]
  const state = useAgentStore.getState()
  const selected = selectedProjectConversation(state, workspace, hubSource)
  if (selected && !isOwnerConversationId(selected.id)) return selected.id
  if (!hubSource && isOwnerConversationId(state.activeConversationId)) {
    const previous = lastOrdinaryConversation(workspace)
    if (previous && selectProjectConversation(workspace, undefined, previous)) return previous
  }
  const { current } = projectConversationGroups(
    state.conversationOrder,
    state.conversations,
    workspace,
    hubSource,
  )
  const first = hubSource ? current.sort((a, b) => b.updatedAt - a.updatedAt)[0] : current[0]
  if (first) {
    selectProjectConversation(workspace, hubSource, first.id)
    return first.id
  }
  const id = createProjectConversation(workspace, hubSource)
  if (initialTitle) state.renameConversation(id, initialTitle)
  return id
}
