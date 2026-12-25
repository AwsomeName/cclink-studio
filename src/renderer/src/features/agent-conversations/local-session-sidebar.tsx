import { messageSummary } from './pasted-text'
import { clearSessionPin, useSessionPins } from './session-pins'
import { localSessionSortTime } from './session-order'
import {
  filterSessionGroups,
  projectSessions,
  type SessionGroup,
  type SessionNode,
} from './session-groups'
import { SessionGroupView, SessionListRow, type SessionRowSlots } from './session-group-view'
import {
  useProjectSessions,
  selectedProjectConversation,
  selectProjectConversation,
  type WorkspaceConversationGroups,
} from './project-conversations'
export {
  projectConversationGroups,
  type WorkspaceConversationGroups,
} from './project-conversations'
import { useState } from 'react'
import type { WorkspaceRef } from '../../../../shared/workspace-ref'
import { workspaceRefKey, workspaceRefLabel } from '../../../../shared/workspace-ref'
import type { AgentConversationState } from '../../stores/agent-store'
import { isOwnerConversationId } from '@shared/owner/profile'
import { useAppPageStore } from '../../stores/app-page-store'
import { useAgentStore, useTabStore, useWorkspaceStore } from '../../stores'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { conversationBusyStatus, unseenCompletionAt } from './conversation-state'
import { ConversationTitleEditor } from './conversation-title-editor'
import { IconSearch } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { getConversationActivity } from './activity'
import { conversationWorkspaceKey } from './conversation-workspace-state'
import { recordConversationNavigation } from '../diagnostics/conversation-context-diagnostics'
import { writeConversationDragData } from './conversation-workbench'
import type { SessionTarget } from '../context-actions/domains/session-menu'
import { useContextMenuStore, type RowMenuAnchor } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'
import {
  formatRelativeSessionTime,
  SessionSidebarGroup,
  SessionSidebarRow,
  type SessionSidebarStatusKind,
} from './session-sidebar-primitives'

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
  const inHub = useAppPageStore((state) => state.page === 'project-hub')
  const source = useAppPageStore((state) => state.hubSource)
  const { groups, activeId, pending } = useProjectSessions(workspace, inHub ? source : undefined)
  if (inHub && (!source || workspace.kind === 'remote')) return false
  const byStatus = conversationsByActivity(groups.current, activeId, pending)
  return byStatus['待确认'].length + byStatus['运行中'].length > 0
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
  revealConversation: (shouldFocus: () => boolean) => void,
): Promise<void> {
  const target = captureActiveWorkspaceTarget()
  const source = () => {
    const { page, hubSource } = useAppPageStore.getState()
    return page === 'project-hub' ? (hubSource ?? null) : undefined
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
 * changes the AI, and no local runtime records delegated sessions, so there is no relation. */
export function localSessionNode(
  conversation: AgentConversationState,
  activeId: string,
  pending: ReturnType<typeof useAgentStore.getState>['pendingConfirmations'],
): LocalNode {
  return {
    id: conversation.id,
    title: conversation.title,
    badge: conversation.archivedAt ? null : conversationActivityBadge(conversation, pending),
    sortedAt: localSessionSortTime(conversation),
    updatedAt: conversation.updatedAt,
    active: conversation.id === activeId,
    archived: !!conversation.archivedAt,
    matches: (query: string) => matchesConversationSearch(conversation, query),
    conversation,
  }
}
export function LocalSessionsList({
  workspaceRef,
  sessionGroups,
  activityFilter = null,
  archivedOnly = false,
  activeConversationId,
  archiveConversation,
  restoreArchivedConversation,
  deleteConversation,
  renameConversation,
  tabs,
  closeTab,
  revealConversation,
}: {
  workspaceRef: WorkspaceRef
  sessionGroups: WorkspaceConversationGroups
  archivedOnly?: boolean
  activityFilter?: ReturnType<typeof conversationActivityBadge>
  activeConversationId: string
  archiveConversation: ReturnType<typeof useAgentStore.getState>['archiveConversation']
  restoreArchivedConversation: ReturnType<
    typeof useAgentStore.getState
  >['restoreArchivedConversation']
  deleteConversation: ReturnType<typeof useAgentStore.getState>['deleteConversation']
  renameConversation: ReturnType<typeof useAgentStore.getState>['renameConversation']
  tabs: ReturnType<typeof useTabStore.getState>['tabs']
  closeTab: ReturnType<typeof useTabStore.getState>['closeTab']
  revealConversation: (shouldFocus: () => boolean) => void
}): React.ReactElement {
  const [query, setQuery] = useState('')
  const [showClosed, setShowClosed] = useState(false)
  const pending = useAgentStore((state) => state.pendingConfirmations)
  const pins = useSessionPins(workspaceRef)
  const { groups } = projectSessions(
    [...sessionGroups.current, ...sessionGroups.closed].map((conversation) => ({
      ...localSessionNode(conversation, activeConversationId, pending),
      pinOrder: conversation.archivedAt ? 0 : pins.order(conversation),
    })),
  )
  const filtered =
    !activityFilter && query.trim()
      ? filterSessionGroups(groups, (session) => session.segments.some((row) => row.matches(query)))
      : groups
  const current = filtered.filter((group) => !group.root.archived)
  const closed = filtered.filter((group) => group.root.archived)

  return (
    <div className="sidebar-section">
      {!activityFilter && (
        <label className="session-sidebar-search" title="搜索项目会话标题、摘要或工作空间">
          <IconSearch size={13} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索项目会话"
          />
        </label>
      )}
      {filtered.length > 0 ? (
        <>
          <ConversationGroup
            title={workspaceRef.kind === 'global' ? '未归档' : '当前项目'}
            groups={current}
            onOpen={(conversation) => openProjectConversation(conversation, revealConversation)}
            onRename={renameConversation}
            onDelete={async (id) => {
              await deleteConversation(id)
              closeConversationTabs(tabs, closeTab, id)
            }}
            onArchive={async (id) => {
              await archiveConversation(id)
              closeConversationTabs(tabs, closeTab, id)
            }}
            showTitle={false}
          />
          {closed.length > 0 && (
            <ConversationGroup
              title="已归档"
              groups={closed}
              onOpen={(conversation) => openProjectConversation(conversation, revealConversation)}
              onRename={renameConversation}
              onRestore={restoreArchivedConversation}
              onDelete={deleteConversation}
              muted
              showTitle={!archivedOnly}
              collapsed={!archivedOnly && !showClosed}
              onToggleCollapsed={() => setShowClosed((value) => !value)}
            />
          )}
        </>
      ) : (
        <div className="project-panel-empty">
          {activityFilter
            ? '暂无其他' + activityFilter + '会话'
            : query.trim()
              ? '没有匹配的会话'
              : archivedOnly
                ? '暂无已归档会话'
                : '当前工作空间暂无会话'}
        </div>
      )}
    </div>
  )
}

function ConversationGroup({
  title,
  groups,
  onOpen,
  onRename,
  onArchive,
  onRestore,
  onDelete,
  muted = false,
  collapsed = false,
  onToggleCollapsed,
  showTitle = true,
}: {
  title: string
  groups: SessionGroup<LocalNode>[]
  onOpen: (conversation: AgentConversationState) => void
  onRename?: (id: string, title: string, note: string) => void
  onArchive?: (conversationId: string) => void
  onRestore?: (conversationId: string) => void
  onDelete?: (conversationId: string) => void
  muted?: boolean
  collapsed?: boolean
  onToggleCollapsed?: () => void
  showTitle?: boolean
}): React.ReactElement | null {
  return (
    <SessionSidebarGroup
      title={title}
      count={groups.length}
      collapsed={collapsed}
      collapsedText="点击展开已归档会话"
      onToggleCollapsed={onToggleCollapsed}
      showTitle={showTitle}
    >
      {groups.map((group) => (
        <SessionGroupView
          key={group.root.key}
          group={group}
          render={({ row: { conversation }, pinOrder, active }, slots) => (
            <ConversationRow
              key={conversation.id}
              conversation={conversation}
              slots={slots}
              pinned={!!pinOrder}
              active={active}
              muted={muted}
              onOpen={() => onOpen(conversation)}
              onRename={onRename}
              onArchive={onArchive ? () => onArchive(conversation.id) : undefined}
              onRestore={onRestore ? () => onRestore(conversation.id) : undefined}
              onDelete={onDelete ? () => onDelete(conversation.id) : undefined}
            />
          )}
        />
      ))}
    </SessionSidebarGroup>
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
    conversation.archivedAt || conversation.hubSource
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

function ConversationRow({
  slots,
  pinned,
  conversation,
  active,
  muted,
  onOpen,
  onRename,
  onArchive,
  onRestore,
  onDelete,
}: {
  conversation: AgentConversationState
  slots: SessionRowSlots
  pinned: boolean
  active: boolean
  muted: boolean
  onOpen: () => void
  onRename?: (id: string, title: string, note: string) => void
  onArchive?: () => void
  onRestore?: () => void
  onDelete?: () => void
}): React.ReactElement {
  const status = getConversationStatus(conversation, active)
  const activity = getConversationActivity(conversation)
  const preview = getConversationPreview(conversation)
  const { rowProps } = conversationRowActions(conversation)
  const requests = useAgentStore((state) => state.pendingConfirmations)
  const badge = conversationActivityBadge(conversation, requests)
  return (
    <SessionListRow slots={slots}>
      <ManagedSessionRow
        sessionId={conversation.id}
        hubSource={conversation.hubSource}
        title={conversation.title}
        annotation={conversation.annotation}
        busy={badge === '运行中' || badge === '待确认'}
        removal={{
          label: '删除会话',
          question: `删除「${conversation.title}」？`,
          consequence: '消息和标注将永久删除，工作区文件不受影响。',
          confirm: '确认删除',
          done: '会话已删除',
        }}
        onRename={onRename && ((name, note) => onRename(conversation.id, name, note))}
        onArchive={onArchive}
        onRestore={onRestore}
        onDelete={onDelete}
      >
        <SessionSidebarRow
          title={conversation.title}
          titleTag={slots.tag}
          titleSuffix={slots.via}
          conversationId={conversation.id}
          {...rowProps}
          pinned={pinned}
          rowTitle={conversation.title}
          statusKind={status.kind}
          active={active}
          muted={muted}
          time={formatRelativeSessionTime(
            badge === '新完成' ? conversation.updatedAt : localSessionSortTime(conversation),
          )}
          preview={[badge, conversation.annotation || preview].filter(Boolean).join(' · ')}
          activity={`${activity.label} · ${activity.detail}`}
          activityTitle={activity.detail}
          compactStatus={
            activity.kind === 'error' || activity.kind === 'running' ? activity.label : undefined
          }
          meta={`${status.label} · ${conversation.messages.length} 条消息${
            activity.toolCount > 0 ? ` · ${activity.toolCount} 次工具` : ''
          }${activity.errorCount > 0 ? ` · ${activity.errorCount} 个错误` : ''}${
            conversation.mountedResources.length > 0
              ? ` · ${conversation.mountedResources.length} 个资源`
              : ''
          }`}
          onOpen={onOpen}
        />
      </ManagedSessionRow>
    </SessionListRow>
  )
}

/** One list row with its edit, archive and delete tools; shared with CodexHost sessions. */
export function ManagedSessionRow({
  sessionId,
  hubSource,
  title,
  annotation,
  busy,
  removal,
  onRename,
  onArchive,
  onRestore,
  onDelete,
  children,
}: {
  title: string
  annotation?: string
  busy: boolean
  sessionId: string
  hubSource?: string | null
  removal: { label: string; question: string; consequence: string; confirm: string; done: string }
  onRename?: (title: string, note: string) => unknown
  onArchive?: () => unknown
  onRestore?: () => unknown
  onDelete?: () => unknown
  children: React.ReactNode
}): React.ReactElement {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const invoke = async (action?: () => unknown) => {
    if (!action || pending || busy) return
    setPending(true)
    try {
      const workspace = captureActiveWorkspaceTarget()
      await action()
      if (action === onArchive || action === onDelete)
        clearSessionPin(workspace, sessionId, hubSource)
      if (action === onDelete) useToastStore.getState().show(removal.done, 'success')
      setConfirm(false)
    } catch (error) {
      setConfirm(false)
      useToastStore
        .getState()
        .show(
          (action === onDelete ? removal.label + '失败：' : '会话操作失败：') +
            (error instanceof Error ? error.message : String(error)),
          'error',
        )
    } finally {
      setPending(false)
    }
  }
  const rename = async (name: string, note: string) => {
    try {
      await onRename?.(name, note)
    } catch (error) {
      useToastStore
        .getState()
        .show('会话操作失败：' + (error instanceof Error ? error.message : String(error)), 'error')
    }
  }
  if (editing)
    return (
      <ConversationTitleEditor
        title={title}
        annotation={annotation}
        onCancel={() => setEditing(false)}
        onSave={(name, note) => {
          setEditing(false)
          void rename(name, note)
        }}
      />
    )
  if (confirm)
    return (
      <div className="conversation-inline-form" role="group" aria-label={removal.label + '确认'}>
        <strong>{removal.question}</strong>
        <p>{removal.consequence}</p>
        <div>
          <button disabled={pending} onClick={() => setConfirm(false)}>
            取消
          </button>
          <button disabled={pending || busy} onClick={() => void invoke(onDelete)}>
            {removal.confirm}
          </button>
        </div>
      </div>
    )
  return (
    <div className="conversation-managed-row">
      {children}
      <div className="conversation-row-tools">
        {[
          {
            label: '编辑标题与标注',
            path: 'm4 14 3-1 8-8-2-2-8 8z',
            click: () => setEditing(true),
            disabled: !onRename,
          },
          {
            label: onRestore ? '恢复会话' : '归档会话',
            path: onRestore ? 'M3 9h4V5 M4 9a6 6 0 1 1 1 4' : 'M2 3h14v4H2z M4 7v8h10V7 M7 10h4',
            click: () => void invoke(onRestore ?? onArchive),
            disabled: busy || pending,
          },
          {
            label: removal.label,
            path: 'M2 5h14 M7 5V3h4v2 M4 5l1 11h8l1-11 M7 8v5 M11 8v5',
            click: () => setConfirm(true),
            disabled: busy || pending || !onDelete,
          },
        ].map((tool) => (
          <button
            key={tool.label}
            type="button"
            title={tool.disabled && busy ? '请先结束本轮任务' : tool.label}
            aria-label={tool.label}
            disabled={tool.disabled}
            onClick={tool.click}
          >
            <svg
              viewBox="0 0 18 18"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d={tool.path} />
            </svg>
          </button>
        ))}
      </div>
    </div>
  )
}

function closeConversationTabs(
  tabs: ReturnType<typeof useTabStore.getState>['tabs'],
  closeTab: ReturnType<typeof useTabStore.getState>['closeTab'],
  conversationId: string,
): void {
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

function getConversationStatus(
  conversation: AgentConversationState,
  active: boolean,
): { kind: SessionSidebarStatusKind; label: string } {
  const activity = getConversationActivity(conversation)
  if (conversation.archivedAt) return { kind: 'closed', label: '已关闭' }
  if (activity.kind === 'error') return { kind: 'error', label: activity.label }
  if (activity.kind === 'running') return { kind: 'running', label: activity.label }
  if (active) return { kind: 'active', label: '已激活' }
  return { kind: 'idle', label: '未激活' }
}
