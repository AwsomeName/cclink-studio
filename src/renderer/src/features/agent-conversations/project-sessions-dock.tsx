import React, { useEffect, useRef, useState } from 'react'
import { workspaceRefKey, type RemoteWorkspaceRef, type WorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore, useCclinkStore, useUIStore } from '../../stores'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { cancelPendingDeskSelection } from '../owner/owner-workbench'
import { SidebarHeightSash } from '../../components/sidebar/SidebarHeightSash'
import { MIN_LEFT_SESSIONS_HEIGHT } from '../../stores/ui-store'
import {
  IconClose,
  IconDownload,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconPin,
  IconSearch,
} from '../../components/common/Icons'
import {
  conversationRowActions,
  type SessionRowActions,
  localSessionNode,
  sessionRowActions,
  SESSION_ACTIVITY_LABELS,
} from './local-session-sidebar'
import { formatRelativeSessionTime, sessionTimeMs } from './session-sidebar-primitives'
import { CodexRecoveryDialog } from './codex-recovery-dialog'
import { useRemoteSessionRows, remoteThreadTargetFor } from '../cclink-remote/remote-session-rows'
import { writeRemoteConversationDragData } from './conversation-workbench'
import { sessionCommands } from '../context-actions/domains/session-menu'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import {
  LoadMoreSessions,
  useCodexHostSessionRows,
} from '../codexhost-workspace/codexhost-session-list'
import {
  revealAgentChatAndFocus,
  selectedProjectConversation,
  runNewConversationCommand,
  useProjectSessions,
} from './project-conversations'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { useContextMenuStore } from '../context-actions/context-menu-store'

import { useSessionPins } from './session-pins'
import {
  countBadges,
  filterSessionGroups,
  projectSessions,
  type LogicalSession,
  type SessionGroup,
  type SessionNode,
} from './session-groups'
import { BADGE_CLASS, SessionGroupView, type SessionRowSlots } from './session-group-view'
import './project-sessions-dock.css'

/** One dock row, whichever store the session lives in. */
export interface DockSession extends SessionNode {
  matches: (query: string) => boolean
  actions: SessionRowActions
  detail?: string
}

// Use calendar boundaries even on days when the local UTC offset changes.
export function sessionCalendar(now: Date) {
  const boundary = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime()
  const today = boundary(0)
  const yesterday = boundary(-1)
  const week = boundary(-6)
  const pad = (value: number) => String(value).padStart(2, '0')
  return (timestamp: number) => {
    const ms = sessionTimeMs(timestamp)
    const date = new Date(ms)
    if (!ms || !Number.isFinite(date.getTime())) return { day: '更早', time: '未知' }
    const day = ms >= today ? '今天' : ms >= yesterday ? '昨天' : ms >= week ? '过去 7 天' : '更早'
    const time =
      ms >= yesterday
        ? pad(date.getHours()) + ':' + pad(date.getMinutes())
        : pad(date.getMonth() + 1) + '/' + pad(date.getDate())
    return { day, time }
  }
}

type DockGroup = SessionGroup<DockSession> & { open?: boolean }

function SessionRows({
  groups,
  afterOpen,
}: {
  groups: DockGroup[]
  afterOpen: (archived: boolean, shouldFocus: () => boolean) => void
}) {
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    const refresh = () => setToday(new Date())
    const midnight = new Date(today).setHours(24, 0, 0, 0)
    const timer = window.setTimeout(refresh, Math.max(0, midnight - Date.now()))
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [today])
  const calendar = sessionCalendar(today)
  const pinnedCount = groups.filter((group) => group.pinOrder).length
  let previous: string | null = null
  return groups.map((group) => {
    const day = group.pinOrder ? '置顶' : calendar(group.sortedAt).day
    const heading = previous !== day
    previous = day
    return (
      <React.Fragment key={group.root.key}>
        {heading && (
          <div className="dock-group">
            {day}
            {group.pinOrder && <span>{pinnedCount}</span>}
          </div>
        )}
        <SessionGroupView
          group={group}
          render={(session, slots) => (
            <CompactSessionRow
              key={session.key}
              session={session}
              slots={slots}
              afterOpen={afterOpen}
              stamp={calendar(session.sortedAt)}
              updated={calendar(session.row.updatedAt)}
            />
          )}
        />
      </React.Fragment>
    )
  })
}

function CompactSessionRow({
  session: { row: node, pinOrder, badge, sortedAt, active, archived },
  slots,
  afterOpen,
  stamp,
  updated,
}: {
  /** Same clock as the date heading; `updated` only describes the latest result. */
  stamp: { day: string; time: string }
  updated: { day: string; time: string }
  session: LogicalSession<DockSession>
  slots: SessionRowSlots
  afterOpen: (archived: boolean, shouldFocus: () => boolean) => void
}): React.ReactElement {
  const { id, title, actions, detail } = node
  const [editing, setEditing] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const target = { ...actions.target, surface: 'project-dock' as const }
  const commands = sessionCommands[target.kind]
  const rename = 'rename' in commands ? commands.rename : undefined
  const openId = archived && 'restore' in commands ? commands.restore : commands.open
  const onExecuted = (
    commandId: string,
    workspace = captureActiveWorkspaceTarget(),
  ) => {
    if (!isWorkspaceTargetCurrent(workspace)) return
    if (commandId === commands.pin) {
      const list = row.current?.closest('.dock-session-list')
      if (!pinOrder && list) list.scrollTop = 0
      row.current
        ?.querySelector<HTMLButtonElement>('.dock-session-open')
        ?.focus({ preventScroll: true })
      return
    }
    if (commandId !== openId) return
    const isSelected = () => {
      if (!isWorkspaceTargetCurrent(workspace)) return false
      if (target.kind === 'remote-thread')
        return useCclinkStore.getState().selectedSessionId === id
      if (target.kind === 'codexhost-thread')
        return (
          workspace.ref.kind === 'remote' &&
          codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), workspace.ref)
            ?.selectedSessionId === id
        )
      const state = useAgentStore.getState()
      const conversation = state.conversations[id]
      if (!conversation) return false
      const { page, hubSource } = useAppPageStore.getState()
      const activeSource = page === 'project-hub' ? (hubSource ?? null) : undefined
      if (activeSource !== (conversation.hubSource ?? undefined)) return false
      return selectedProjectConversation(state, workspace.ref, conversation.hubSource ?? undefined)
        ?.id === id
    }
    if (isSelected()) afterOpen(archived, isSelected)
  }
  const { rowProps, showMore } = sessionRowActions(target, actions.rowProps.onDragStart, {
    beginRename: rename ? () => setEditing(true) : undefined,
    onExecuted,
  })
  const menuOpen = useContextMenuStore((s) => !!s.rowAnchor && s.rowAnchor.element === row.current)
  const pendingHostAction = useCodexHostSessionStore(
    (s) => target.kind === 'codexhost-thread' && !!s.pendingActions[id],
  )
  const stopCommand = useCommandStore((s) =>
    badge === '运行中' ? s.commands.find((command) => command.id === commands.stop) : undefined,
  )
  const context = { source: 'toolbar' as const, target }
  const allowed = stopCommand?.enabled?.(context)
  // Invalidate the open menu when a pending action changes stop availability.
  const canStop =
    !pendingHostAction &&
    !!stopCommand &&
    stopCommand.visible?.(context) !== false &&
    (typeof allowed === 'object' ? allowed.enabled : allowed !== false)
  const runId =
    target.kind === 'thread'
      ? target.activeRunId
      : target.kind === 'codexhost-thread'
        ? target.turnId
        : undefined
  const epoch = target.kind === 'codexhost-thread' ? target.epoch : undefined
  useEffect(() => {
    const element = row.current
    return () => {
      const menu = useContextMenuStore.getState()
      if (element && menu.rowAnchor?.element === element) menu.hide('target-invalidated')
    }
  }, [id, badge, runId, epoch, canStop, archived, pinOrder])
  const [opening, setOpening] = useState(false)
  const execute = async (command: string, inputValue?: string) => {
    if (opening) return
    const executionWorkspace = captureActiveWorkspaceTarget()
    if (command === openId) {
      cancelPendingDeskSelection()
      setOpening(true)
    }
    try {
      const result = await useCommandStore
        .getState()
        .executeCommand(command, { ...context, inputValue })
      if (!result.ok) useToastStore.getState().show(result.message ?? '操作无法完成', 'error')
      else onExecuted(command, executionWorkspace)
    } finally {
      if (command === openId) setOpening(false)
    }
  }
  const unread = badge === '新完成'
  const unreadTime = updated.day === '昨天' ? '昨天 ' + updated.time : updated.time
  const time = unread ? unreadTime : formatRelativeSessionTime(sortedAt)
  const trackLabel = unread ? '未读' : badge === '待确认' ? badge : null
  const activity = unread ? '运行已完成，结果未查看' : badge
  const tooltip = [
    title,
    pinOrder ? '已置顶' : null,
    archived ? '已归档' : activity,
    slots.detail,
    detail,
    time,
  ]
    .filter(Boolean)
    .join(' · ')
  const status = badge ? BADGE_CLASS[badge] : ''
  return (
    <div
      ref={row}
      className={[
        'dock-session-row',
        active ? 'active' : '',
        menuOpen ? 'menu-open' : '',
        archived ? 'archived' : '',
      ].join(' ')}
    >
      {editing ? (
        <input
          aria-label="重命名会话"
          autoFocus
          defaultValue={title}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            const value = e.currentTarget.value.trim()
            setEditing(false)
            if (rename && value && value !== title) void execute(rename, value)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape' || e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              if (e.key === 'Escape') e.currentTarget.value = title
              else if (!e.currentTarget.value.trim()) {
                useToastStore.getState().show('名称不能为空', 'warning')
                return
              }
              e.currentTarget.blur()
              requestAnimationFrame(() => row.current?.querySelector('button')?.focus())
            }
          }}
        />
      ) : (
        <>
          {slots.caret}
          <button
            type="button"
            className="dock-session-open"
            data-conversation-id={id}
            aria-current={active || undefined}
            title={archived ? tooltip + ' · 点击恢复' : tooltip}
            aria-label={archived ? tooltip + ' · 点击恢复' : tooltip}
            draggable={Boolean(rowProps.onDragStart)}
            {...rowProps}
            disabled={opening}
            onClick={() => void execute(openId)}
          >
            {pinOrder ? <IconPin className="dock-pin" size={14} /> : null}
            {slots.tag}
            <span className="dock-session-title">{title}</span>
            {slots.via}
          </button>
          {slots.summary}
          <button
            type="button"
            className="dock-more"
            title={tooltip + ' · 更多会话操作'}
            aria-label={tooltip + ' · 更多操作'}
            onContextMenu={rowProps.onContextMenu}
            onKeyDown={rowProps.onKeyDown}
            aria-haspopup="menu"
            disabled={opening}
            aria-expanded={menuOpen}
            onClick={(event) => showMore(event.currentTarget)}
          >
            {badge ? (
              <span aria-hidden="true" className={'dock-track ' + status}>
                <i />
                {trackLabel && <span className="dock-track-label">{trackLabel}</span>}
              </span>
            ) : (
              <span aria-hidden="true" className="dock-time">
                {stamp.day === '昨天' ? (
                  <>
                    <span className="dock-yesterday">{stamp.time}</span>
                    <span className="dock-short-time">昨天</span>
                  </>
                ) : (
                  stamp.time
                )}
              </span>
            )}
          </button>
        </>
      )}
    </div>
  )
}

export function ProjectSessionsDock({
  workspace,
  hasPanel = false,
  autoCollapse = hasPanel,
  hubSource,
  defaultExpanded,
  revealChatLayout,
}: {
  workspace: WorkspaceRef
  /** Content above the dock makes its height adjustable. */
  hasPanel?: boolean
  /** Fold in short windows, without touching the persisted open state. */
  autoCollapse?: boolean
  hubSource?: string
  defaultExpanded: boolean
  revealChatLayout: () => void
}): React.ReactElement {
  const preferred = useUIStore((s) => s.leftSessionsExpanded) ?? defaultExpanded
  const [short, setShort] = useState(
    () => typeof window !== 'undefined' && window.innerHeight < 760,
  )
  const [manual, setManual] = useState<boolean | null>(null)
  useEffect(() => {
    const resize = () => setShort(window.innerHeight < 760)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => {
    if (!autoCollapse) setManual(null)
  }, [autoCollapse])
  const compact = short && autoCollapse
  const expanded = compact ? (manual ?? false) : preferred
  const height = useUIStore((s) => s.leftSessionsHeight)
  const newConversation = () => runNewConversationCommand(workspace)
  const setExpanded = (value: boolean) =>
    compact ? setManual(value) : useUIStore.getState().setLeftSessionsExpanded(value)
  const heading = (count?: number) => (
    <button
      type="button"
      className="dock-heading"
      aria-expanded={expanded}
      aria-controls="project-sessions-body"
      onClick={() => setExpanded(!expanded)}
    >
      {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
      项目会话 {count !== undefined && <span>{count}</span>}
    </button>
  )
  const newButton = (onClick: () => void = newConversation) => (
    <button type="button" title="新建项目会话" aria-label="新建项目会话" onClick={onClick}>
      <IconPlus size={14} />
    </button>
  )
  const { order: pinOrder } = useSessionPins(workspace, hubSource)
  const frame = {
    pinOrder,
    expanded,
    setExpanded,
    heading,
    newButton,
    newConversation,
    revealChatLayout,
  }
  const key = JSON.stringify([workspaceRefKey(workspace), hubSource])
  return (
    <>
      {expanded && hasPanel && <SidebarHeightSash pane="sessions" />}
      <section
        id="project-sessions"
        className={`project-sessions-dock ${expanded && !hasPanel ? 'fill' : ''}`}
        aria-label="项目会话"
        style={{
          height: expanded
            ? `clamp(${MIN_LEFT_SESSIONS_HEIGHT}px, var(--pane-preview, ${height}px), 70%)`
            : 30,
        }}
      >
        {workspace.kind === 'remote' ? (
          workspace.transport === 'codexhost' ? (
            <CodexHostDockContent key={key} workspace={workspace} {...frame} />
          ) : (
            <CclinkDockContent key={key} workspace={workspace} {...frame} />
          )
        ) : (
          <LocalDockContent key={key} workspace={workspace} hubSource={hubSource} {...frame} />
        )}
      </section>
    </>
  )
}

interface DockFrame {
  pinOrder: (row: DockSession) => number
  revealChatLayout: () => void
  setExpanded: (value: boolean) => void
  expanded: boolean
  heading: (count?: number) => React.ReactElement
  newConversation: () => Promise<void>
  newButton: (onClick?: () => void) => React.ReactElement
}

function LocalDockContent({
  workspace,
  hubSource,
  ...frame
}: DockFrame & {
  workspace: Exclude<WorkspaceRef, { kind: 'remote' }>
  hubSource?: string
}): React.ReactElement {
  const [recovering, setRecovering] = useState(false)
  const { groups, activeId, pending } = useProjectSessions(workspace, hubSource)
  const sessions = groups.current
    .concat(frame.expanded ? groups.closed : [])
    .map<DockSession>((conversation) => ({
      ...localSessionNode(conversation, activeId, pending),
      actions: conversationRowActions(conversation),
    }))
  return (
    <>
      <DockContent
        {...frame}
        sessions={sessions}
        extraAction={
          !hubSource &&
          workspace.kind === 'local' && (
            <button
              type="button"
              className="dock-recover"
              aria-label="导入会话"
              title="导入会话"
              onClick={() => setRecovering(true)}
            >
              <IconDownload size={14} />
            </button>
          )
        }
      />
      {recovering && workspace.kind === 'local' && (
        <CodexRecoveryDialog workspacePath={workspace.path} onClose={() => setRecovering(false)} />
      )}
    </>
  )
}

function CclinkDockContent({ workspace, ...frame }: DockFrame & { workspace: RemoteWorkspaceRef }) {
  const { rows, loading, error } = useRemoteSessionRows(workspace)
  const sessions = rows.map(({ session, ...row }) => ({
    ...row,
    detail: session.messageCount + ' 条',
    actions: sessionRowActions(
      remoteThreadTargetFor(workspace, session.id),
      row.archived
        ? undefined
        : (event) => writeRemoteConversationDragData(event.dataTransfer, session.id, workspace),
    ),
  }))
  return (
    <DockContent
      {...frame}
      sessions={sessions}
      notice={error ?? (loading ? '正在加载会话…' : undefined)}
    />
  )
}

function CodexHostDockContent({
  workspace,
  ...frame
}: DockFrame & { workspace: RemoteWorkspaceRef }) {
  const { rows, loaded, error, notice, hasMore } = useCodexHostSessionRows(workspace)
  return (
    <DockContent
      {...frame}
      sessions={rows}
      notice={error ?? notice ?? (loaded ? undefined : '正在加载会话…')}
      more={hasMore ? <LoadMoreSessions workspaceRef={workspace} /> : undefined}
    />
  )
}

function DockContent({
  pinOrder,
  expanded,
  setExpanded,
  heading,
  newButton,
  newConversation,
  sessions,
  extraAction,
  revealChatLayout,
  notice,
  more,
}: DockFrame & {
  sessions: DockSession[]
  extraAction?: React.ReactNode
  /** Loading or failure text; replaces the empty state, never existing rows. */
  notice?: string
  /** Loads sessions older than the listed ones. */
  more?: React.ReactNode
}): React.ReactElement {
  const [view, setView] = useState<'all' | 'attention' | 'archived'>('all')
  const showArchived = view === 'archived'
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const projection = projectSessions(
    sessions.map((row) => (row.archived ? row : { ...row, pinOrder: pinOrder(row) })),
  )
  const current = projection.groups.filter((group) => !group.root.archived)
  const closed = projection.groups.filter((group) => group.root.archived)
  const closedCount = closed.length
  const counts = countBadges(projection.sessions.filter((session) => !session.archived))
  const attention = counts.待确认 + counts.运行中 + counts.新完成
  const summary = SESSION_ACTIVITY_LABELS.filter((label) => counts[label])
    .map((label) => label + ' ' + counts[label])
    .join(' · ')
  const resetFilters = () => {
    setSearch(false)
    setQuery('')
    setView('all')
  }
  const afterOpen = (archived: boolean, shouldFocus: () => boolean) => {
    if (archived) resetFilters()
    revealAgentChatAndFocus({ revealLayout: revealChatLayout, shouldFocus })
  }
  const count = attention > 0 && (
    <span
      className={'dock-badge' + (counts.待确认 ? ' waiting' : '')}
      title={summary}
      aria-label={summary}
    >
      {attention > 99 ? '99+' : attention}
    </span>
  )
  const visible = showArchived ? closed : current
  const other = showArchived ? current : closed
  const searching = !!query.trim()
  const matching = (session: LogicalSession<DockSession>) =>
    (view !== 'attention' || !!session.badge) &&
    (!searching || session.segments.some((row) => row.matches(query)))
  const narrow = (groups: SessionGroup<DockSession>[]) =>
    searching || view === 'attention' ? filterSessionGroups(groups, matching) : groups
  const rows: DockGroup[] = expanded ? narrow(visible) : []
  const matchesElsewhere =
    expanded && !rows.length && searching && view !== 'attention' ? narrow(other).length : 0
  return (
    <>
      <header>
        {heading(current.length)}
        {!expanded && <span className="dock-counts">{count}</span>}
        <span className="dock-spacer" />
        <button
          type="button"
          title="搜索项目会话"
          aria-label="搜索项目会话"
          aria-pressed={expanded && search}
          onClick={() => {
            if (!expanded) setExpanded(true)
            setSearch(!expanded || !search)
            setQuery('')
          }}
        >
          <IconSearch size={14} />
        </button>
        {extraAction}
        {newButton(() => {
          resetFilters()
          void newConversation()
        })}
      </header>
      {expanded && (
        <div id="project-sessions-body">
          <div className="dock-filters" role="group" aria-label="筛选项目会话">
            <button
              type="button"
              aria-pressed={view === 'all'}
              title="全部未归档会话"
              onClick={() => setView('all')}
            >
              全部
            </button>
            <button
              type="button"
              aria-label={'待关注 ' + attention}
              aria-pressed={view === 'attention'}
              title={summary || '没有待关注的会话'}
              onClick={() => setView('attention')}
            >
              待关注<span className="dock-attention-count">{attention}</span>
            </button>
            <button
              type="button"
              aria-label={'已归档 ' + closedCount}
              aria-pressed={showArchived}
              title={'已归档 ' + closedCount}
              onClick={() => setView('archived')}
            >
              归档<span className="dock-archive-count">{closedCount}</span>
            </button>
          </div>
          {search && (
            <div className="dock-search">
              <input
                autoFocus
                type="text"
                aria-label="搜索项目会话"
                placeholder="搜索项目会话"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    e.stopPropagation()
                    setSearch(false)
                    setQuery('')
                  }
                }}
              />
              <button
                type="button"
                aria-label="退出搜索"
                onClick={() => {
                  setSearch(false)
                  setQuery('')
                }}
              >
                <IconClose size={13} />
              </button>
            </div>
          )}
          <div
            className="dock-session-list"
            onKeyDown={(event) => {
              if (
                !['ArrowDown', 'ArrowUp'].includes(event.key) ||
                event.altKey ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey
              )
                return
              const target = event.target
              if (
                !(target instanceof HTMLButtonElement) ||
                !target.matches('.dock-session-open,.dock-more')
              )
                return
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('.dock-session-open'),
              )
              const index = buttons.findIndex(
                (button) => button.parentElement === target.parentElement,
              )
              if (index < 0) return
              event.preventDefault()
              buttons[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
            }}
          >
            <SessionRows groups={rows} afterOpen={afterOpen} />
            {notice && (
              <div className="dock-empty" role="status">
                {notice}
              </div>
            )}
            {!rows.length && !notice && (
              <div className="dock-empty">
                {searching
                  ? '没有匹配的会话'
                  : view === 'attention'
                    ? '暂无待关注会话'
                    : showArchived
                      ? '暂无已归档会话'
                      : '暂无项目会话'}
                {matchesElsewhere > 0 && (
                  <button type="button" onClick={() => setView(showArchived ? 'all' : 'archived')}>
                    查看{showArchived ? '未归档' : '已归档'}中的 {matchesElsewhere} 条匹配
                  </button>
                )}
                {!searching && view === 'all' && (
                  <>
                    <button type="button" onClick={newConversation}>
                      + 新建项目会话
                    </button>
                    {closedCount > 0 && (
                      <button type="button" onClick={() => setView('archived')}>
                        查看已归档 ({closedCount})
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {view === 'all' && more}
          </div>
        </div>
      )}
    </>
  )
}
