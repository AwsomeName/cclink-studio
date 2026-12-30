import { useShallow } from 'zustand/react/shallow'
import { useUIStore } from '../../stores/ui-store'
import { sessionPinKey, useClearArchivedMarks } from './session-pins'
import { memo, useMemo } from 'react'
import { SessionRelationStrip } from './session-relation-strip'
import { handoffKindOf, handoffLabels } from '@shared/agent-handoff'
import { messageSummary } from '@shared/message-parts'
import { localSessionSortTime } from './session-order'
import { projectSessions, type SessionNode, type SessionProjection } from './session-groups'
import { ProjectSessionList } from './project-session-list'
import {
  belongsToProject,
  projectConversationGroups,
  useProjectSessions,
  selectedProjectConversation,
  selectProjectConversation,
  revealAgentChatAndFocus,
} from './project-conversations'
export {
  projectConversationGroups,
  type WorkspaceConversationGroups,
} from './project-conversations'
import type { WorkspaceRef } from '../../../../shared/workspace-ref'
import { workspaceRefKey, workspaceRefLabel } from '../../../../shared/workspace-ref'
import type { AgentConversationState } from '../../stores/agent-store'
import { isOwnerConversationId } from '@shared/legacy-owner'
import { useAppPageStore } from '../../stores/app-page-store'
import { useAgentStore, useWorkspaceStore } from '../../stores'
import { activeTabSessionId, useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { conversationBusyStatus, unseenCompletionAt } from './conversation-state'
import { useToastStore } from '../../components/common/Toast'
import { getConversationActivity } from './activity'
import { conversationWorkspaceKey } from './conversation-workspace-state'
import { recordConversationNavigation } from '../diagnostics/conversation-context-diagnostics'
import { openConversationInWorkbench, writeConversationDragData } from './conversation-workbench'
import type { SessionTarget } from '../context-actions/domains/session-menu'
import { useContextMenuStore, type RowMenuAnchor } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'

export function conversationActivityBadge(
  conversation: AgentConversationState,
  pending: ReturnType<typeof useAgentStore.getState>['pendingConfirmations'],
) {
  const busy = conversationBusyStatus(conversation, pending)
  if (busy) return busy
  return unseenCompletionAt(conversation) ? '新完成' : null
}

/** 右栏收起时，「会话列表」按钮上的小圆点：本项目别的对话在等确认或在运行。 */
export function useOtherConversationsWaiting(): boolean {
  const workspace = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const source = useAppPageStore((state) => state.hubSource)
  // Studio 设置的右栏仍是原工作区的对话，项目管理的来源也照旧。
  const inHub = useAppPageStore(
    (state) => state.page === 'project-hub' || (state.page === 'settings' && !!state.hubSource),
  )
  const hub = inHub ? source : undefined
  // The app shell stays mounted when both lists are hidden. Only archived rows affect mark cleanup.
  const archived = useAgentStore(
    useShallow((state) => {
      const rows: AgentConversationState[] = []
      if (workspace.kind !== 'remote') {
        for (const id of state.conversationOrder) {
          const chat = state.conversations[id]
          if (
            chat?.archivedAt &&
            !isOwnerConversationId(id) &&
            belongsToProject(chat, workspace, hub)
          )
            rows.push(chat)
        }
      }
      return rows
    }),
  )
  useClearArchivedMarks(workspace, archived)
  return useAgentStore((state) => {
    if (inHub && workspace.kind === 'remote') return false
    const activeId = selectedProjectConversation(state, workspace, hub)?.id
    return state.conversationOrder.some((id) => {
      const chat = state.conversations[id]
      return (
        id !== activeId &&
        chat &&
        !chat.archivedAt &&
        !isOwnerConversationId(id) &&
        belongsToProject(chat, workspace, hub) &&
        !!conversationBusyStatus(chat, state.pendingConfirmations)
      )
    })
  })
}

/** 右侧摘要与左侧筛选共用的三种状态，顺序即显示顺序。 */
export const SESSION_ACTIVITY_LABELS = ['待确认', '运行中', '新完成'] as const

/** 按状态把当前项目的其他会话分组；当前正在看的会话不计入。 */
export function conversationsByActivity(
  current: AgentConversationState[],
  activeConversationId: string,
  pending: ReturnType<typeof useAgentStore.getState>['pendingConfirmations'],
): Record<(typeof SESSION_ACTIVITY_LABELS)[number], AgentConversationState[]> {
  const byStatus: Record<(typeof SESSION_ACTIVITY_LABELS)[number], AgentConversationState[]> = {
    待确认: [],
    运行中: [],
    新完成: [],
  }
  for (const item of current) {
    const status = conversationActivityBadge(item, pending)
    if (item.id !== activeConversationId && status) byStatus[status].push(item)
  }
  return byStatus
}

export async function openProjectConversation(
  conversation: AgentConversationState,
  revealConversation: (shouldFocus: () => boolean) => void = (shouldFocus) =>
    revealAgentChatAndFocus({ shouldFocus }),
): Promise<void> {
  const target = captureActiveWorkspaceTarget()
  const source = () => {
    const { page, hubSource } = useAppPageStore.getState()
    if (page === 'project-hub') return hubSource
    return page === 'settings' ? hubSource : undefined
  }
  const sameSource = () => source() === (conversation.hubSource ?? undefined)
  if (
    !sameSource() ||
    isOwnerConversationId(conversation.id) ||
    workspaceRefKey(target.ref) !== conversationWorkspaceKey(conversation)
  )
    return
  const trace = (event: 'row-click' | 'selection-result' | 'restore-failed'): void => {
    const state = useAgentStore.getState()
    recordConversationNavigation(
      event,
      useWorkspaceStore.getState().activeWorkspaceRef,
      conversation.id,
      state.conversations[conversation.id],
      state.activeConversationId,
    )
  }
  trace('row-click')
  if (conversation.archivedAt) {
    try {
      await useAgentStore.getState().restoreArchivedConversation(conversation.id)
    } catch (error) {
      trace('restore-failed')
      useToastStore
        .getState()
        .show('恢复会话失败：' + (error instanceof Error ? error.message : String(error)), 'error')
      return
    }
  } else {
    selectProjectConversation(target.ref, conversation.hubSource ?? undefined, conversation.id)
  }
  trace('selection-result')
  const stillSelected = () =>
    sameSource() &&
    isWorkspaceTargetCurrent(target) &&
    selectedProjectConversation(
      useAgentStore.getState(),
      target.ref,
      conversation.hubSource ?? undefined,
    )?.id === conversation.id
  if (!stillSelected()) return
  revealConversation(stillSelected)
}

interface LocalNode extends SessionNode {
  conversation: AgentConversationState
  matches: (query: string) => boolean
}

/** A local conversation in the shared session model. One conversation keeps its history when it
 * changes the AI. Only main-issued delegation links nest separate conversations. */
export function localSessionNode(
  conversation: AgentConversationState,
  activeId: string,
  pending: ReturnType<typeof useAgentStore.getState>['pendingConfirmations'],
  tabSessionId?: string,
): LocalNode {
  const harness = handoffKindOf(conversation.runtimeBinding)
  const scope = conversationWorkspaceKey(conversation)
  return {
    ...(scope && harness
      ? {
          relation: {
            scope,
            harness,
            label: handoffLabels[harness],
            ...(conversation.delegationWorktree
              ? { worktree: conversation.delegationWorktree }
              : {}),
            ...(conversation.delegationParentId
              ? { delegation: { parentId: conversation.delegationParentId } }
              : {}),
          },
        }
      : {}),
    id: conversation.id,
    title: conversation.title,
    badge: conversation.archivedAt ? null : conversationActivityBadge(conversation, pending),
    sortedAt: localSessionSortTime(conversation),
    updatedAt: conversation.updatedAt,
    active: conversation.id === activeId,
    activeTab: conversation.id === tabSessionId,
    archived: !!conversation.archivedAt,
    matches: (query: string) => matchesConversationSearch(conversation, query),
    conversation,
  }
}

type AgentState = ReturnType<typeof useAgentStore.getState>

/** Streaming changes messages and updatedAt, but neither changes a local delegation edge. */
function sameRelationInputs(before: AgentState, state: AgentState) {
  if (
    before.conversationOrder !== state.conversationOrder ||
    before.pendingConfirmations !== state.pendingConfirmations
  )
    return false
  if (before.conversations === state.conversations) return true
  return state.conversationOrder.every((id) => {
    const a = before.conversations[id]
    const b = state.conversations[id]
    if (a === b) return true
    return (
      a &&
      b &&
      a.delegationParentId === b.delegationParentId &&
      a.delegationWorktree === b.delegationWorktree &&
      a.runtime === b.runtime &&
      a.hubSource === b.hubSource &&
      a.runtimeBinding === b.runtimeBinding &&
      a.title === b.title &&
      a.archivedAt === b.archivedAt &&
      conversationActivityBadge(a, state.pendingConfirmations) ===
        conversationActivityBadge(b, state.pendingConfirmations) &&
      localSessionSortTime(a) === localSessionSortTime(b)
    )
  })
}

function localProjection(
  state: AgentState,
  chat: AgentConversationState,
  marks: Record<string, number>,
) {
  const workspace = chat.runtime.workspaceRef
  if (workspace?.kind !== 'local') return null
  const { current, closed } = projectConversationGroups(
    state.conversationOrder,
    state.conversations,
    workspace,
    chat.hubSource ?? undefined,
  )
  return projectSessions(
    [...current, ...closed].map((c) => ({
      ...localSessionNode(c, chat.id, state.pendingConfirmations),
      independentAt: marks[sessionPinKey(workspace, c.id, c.hubSource)],
    })),
  )
}

export function currentLocalSession(conversation: AgentConversationState) {
  return localProjection(
    useAgentStore.getState(),
    conversation,
    useUIStore.getState().independentSessions,
  )?.ownerOf(conversation.id)
}

function localRelationSelector(sessionId: string, marks: Record<string, number>) {
  let previous: AgentState | undefined
  let projection: SessionProjection<SessionNode> | null = null
  return (state: AgentState) => {
    const before = previous
    previous = state
    if (before && sameRelationInputs(before, state)) return projection
    const { conversations, conversationOrder } = state
    const chat = conversations[sessionId]
    const workspace = chat?.runtime.workspaceRef
    if (
      workspace?.kind !== 'local' ||
      (!chat.delegationWorktree &&
        !chat.delegationParentId &&
        !conversationOrder.some((id) => conversations[id]?.delegationParentId === sessionId))
    ) {
      projection = null
    } else {
      projection = localProjection(state, chat, marks)
    }
    return projection
  }
}

export const LocalSessionRelations = memo(function LocalSessionRelations({
  sessionId,
  pinned,
}: {
  sessionId: string
  pinned: boolean
}) {
  const marks = useUIStore((state) => state.independentSessions)
  const select = useMemo(() => localRelationSelector(sessionId, marks), [sessionId, marks])
  const projection = useAgentStore(select)
  if (!projection) return null
  const open = (id: string) => {
    const chat = useAgentStore.getState().conversations[id]
    if (!chat) return
    if (pinned) openConversationInWorkbench(id)
    else void openProjectConversation(chat)
  }
  const chat = projection.ownerOf(sessionId)?.row
  const target = chat && {
    kind: 'thread' as const,
    workspaceKey: chat.relation?.scope ?? null,
    conversationId: sessionId,
  }
  return (
    <SessionRelationStrip
      target={target}
      projection={projection}
      sessionId={sessionId}
      onOpen={open}
    />
  )
})

export function useLocalSessionRows(
  workspace: WorkspaceRef,
  source?: string,
  includeClosed = true,
) {
  const { groups, activeId, pending } = useProjectSessions(workspace, source)
  const tabSessionId = useTabStore((state) => activeTabSessionId(state, workspace))
  const conversations = includeClosed ? [...groups.current, ...groups.closed] : groups.current
  return conversations.map((conversation) => ({
    ...localSessionNode(conversation, activeId, pending, tabSessionId),
    hubSource: conversation.hubSource,
    actions: conversationRowActions(conversation),
  }))
}

/** The right-hand list of a local project, the global space or one project-hub source. */
export function LocalSessionsList({
  workspaceRef,
  source,
}: {
  workspaceRef: WorkspaceRef
  source?: string
}): React.ReactElement {
  const rows = useLocalSessionRows(workspaceRef, source)
  const agent = useAgentStore.getState()
  return (
    <ProjectSessionList
      workspaceRef={workspaceRef}
      source={source}
      searchHint="搜索项目会话标题、摘要或工作空间"
      rows={rows}
      describe={({ row: { conversation }, badge }) => {
        const { id } = conversation
        const activity = getConversationActivity(conversation)
        return {
          annotation: conversation.annotation,
          preview: conversation.annotation || getConversationPreview(conversation),
          status:
            badge === '待确认' || badge === '运行中'
              ? undefined
              : activity.kind === 'error' || activity.kind === 'running'
                ? { kind: activity.kind, label: activity.label }
                : undefined,
          activityTitle:
            activity.kind === 'error' || activity.toolName
              ? `${activity.label} · ${activity.detail}`
              : undefined,
          meta: [
            `${conversation.messages.length} 条消息`,
            activity.toolCount > 0 && `${activity.toolCount} 次工具`,
            activity.errorCount > 0 && `${activity.errorCount} 个错误`,
            conversation.mountedResources.length > 0 &&
              `${conversation.mountedResources.length} 个资源`,
          ]
            .filter(Boolean)
            .join(' · '),
          removal: {
            label: '删除会话',
            question: `删除「${conversation.title}」？`,
            consequence: '消息和标注将永久删除，工作区文件不受影响。',
            confirm: '确认删除',
            done: '会话已删除',
          },
          onOpen: () => openProjectConversation(conversation),
          onRename: (title, note) => agent.renameConversation(id, title, note),
          onArchive: async () => {
            await agent.archiveConversation(id)
            closeConversationTabs(id)
          },
          onRestore: () => agent.restoreArchivedConversation(id),
          onDelete: async () => {
            await agent.deleteConversation(id)
            closeConversationTabs(id)
          },
        }
      }}
    />
  )
}

export type SessionRowActions = ReturnType<typeof sessionRowActions>

export function conversationRowActions(conversation: AgentConversationState): SessionRowActions {
  return sessionRowActions(
    {
      kind: 'thread',
      workspaceKey: conversationWorkspaceKey(conversation),
      conversationId: conversation.id,
      activeRunId: conversation.activeRunId,
    },
    conversation.archivedAt
      ? undefined
      : (event) => writeConversationDragData(event.dataTransfer, conversation.id),
  )
}

/** Right click, keyboard menu key and the「⋯」button all open the same context menu. */
export function sessionRowActions(
  target: SessionTarget,
  onDragStart?: (event: React.DragEvent<HTMLButtonElement>) => void,
  dock?: Omit<RowMenuAnchor, 'element'>,
) {
  const menu = useContextMenuStore.getState().show
  const anchor = (button: HTMLButtonElement) =>
    dock && button.parentElement ? { element: button.parentElement, ...dock } : undefined
  const showMore = (button: HTMLButtonElement) =>
    menu({ ...buildKeyboardContextMenuInput(target, button), rowAnchor: anchor(button) })
  return {
    target,
    showMore,
    rowProps: {
      onDragStart,
      onContextMenu(event: React.MouseEvent<HTMLButtonElement>) {
        event.preventDefault()
        event.stopPropagation()
        menu({
          target,
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
          rowAnchor: anchor(event.currentTarget),
        })
      },
      onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
        if (dock?.beginRename && event.key === 'F2' && event.target === event.currentTarget) {
          event.preventDefault()
          event.stopPropagation()
          dock.beginRename()
          return
        }
        if (!isContextMenuKeyboardEvent(event.nativeEvent) || event.target !== event.currentTarget)
          return
        event.preventDefault()
        event.stopPropagation()
        showMore(event.currentTarget)
      },
    },
  }
}

function closeConversationTabs(conversationId: string): void {
  const { tabs, closeTab } = useTabStore.getState()
  tabs
    .filter(
      (tab) =>
        tab.type === 'conversation' &&
        tab.conversation &&
        'runtime' in tab.conversation &&
        tab.conversation.runtime.location === 'local' &&
        tab.conversation.sessionId === conversationId,
    )
    .forEach((tab) => closeTab(tab.id))
}

export function matchesConversationSearch(
  conversation: AgentConversationState,
  query: string,
): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  const workspaceLabel = conversation.runtime.workspaceRef
    ? workspaceRefLabel(conversation.runtime.workspaceRef)
    : '未绑定'
  return [
    conversation.title,
    conversation.annotation,
    getConversationPreview(conversation),
    workspaceLabel,
    conversation.backendState,
  ]
    .join(' ')
    .toLowerCase()
    .includes(normalized)
}

function getConversationPreview(conversation: AgentConversationState): string {
  const message = [...conversation.messages]
    .reverse()
    .find((item) => item.id !== 'welcome' && item.rawText.trim())

  if (!message) return '空会话'

  return messageSummary(message.rawText).replace(/\s+/g, ' ').trim().slice(0, 72)
}
