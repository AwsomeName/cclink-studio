import { useClearArchivedPins } from './session-pins'
import { revealSettingsAgent, useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { isHubWorkspace } from '../workspace-open/fixed-spaces-store'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { useMemo } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { isOwnerConversationId } from '@shared/owner/profile'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { conversationWorkspaceKey, lastOrdinaryConversation } from './conversation-workspace-state'
import { createConversationRuntimeForWorkspace } from './view-model'
import {
  findAgentComposer,
  isElementShown,
  scheduleAgentComposerFocus,
} from '../markdown/markdown-navigation'

type AgentState = ReturnType<typeof useAgentStore.getState>

export function belongsToProject(
  conversation: AgentConversationState,
  workspace: WorkspaceRef,
  source?: string | null,
) {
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
  source?: string,
) {
  const id = source ? state.selectedHubConversationId : state.activeConversationId
  const chat = id ? state.conversations[id] : undefined
  return chat && !chat.archivedAt && belongsToProject(chat, workspace, source) ? chat : undefined
}

// A source-scoped reading panel leaves the ordinary conversation selected in
// the store. Only the visible side composer can confirm the mount destination.
export function selectionMountConversation(workspace: WorkspaceRef) {
  const { agentPanelMode, agentContentMode } = useUIStore.getState()
  if (agentPanelMode !== 'right' || agentContentMode !== 'chat') return undefined
  const reading = document.querySelector<HTMLElement>('.agent-side-shell [data-hub-reading]')
  if (reading && isElementShown(reading)) {
    throw new Error(
      reading.dataset.hubReading === 'switchable'
        ? '研发只读问答不能添加选区，请点右侧「编辑规则」切回编辑会话。'
        : '研发只读问答不能添加选区，请将选中的文字粘贴到输入框。',
    )
  }
  const chat = selectedProjectConversation(useAgentStore.getState(), workspace)
  const input = chat && findAgentComposer((id) => id === chat.id)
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
  useClearArchivedPins(workspace, workspace.kind === 'remote' ? [] : groups.closed)
  return { groups, active, activeId: active?.id ?? '', pending }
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

/** null means the fixed local workspace is still waiting for a source. */
export function activeProjectSource(workspace: WorkspaceRef) {
  return isHubWorkspace(workspace) ? (useAppPageStore.getState().hubSource ?? null) : undefined
}

export function revealProjectChat(source?: string) {
  const app = useAppPageStore.getState()
  if (app.page === 'settings') {
    revealSettingsAgent()
  } else if (source) {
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
  if (source === null) throw Error('请先在项目管理中连接汇总仓库')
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

/** Only an empty group needs a new conversation. Hub snapshots resume the last edited thread. */
export function ensureProjectConversation(
  workspace: WorkspaceRef,
  hubSource?: string,
  initialTitle?: string,
) {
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
