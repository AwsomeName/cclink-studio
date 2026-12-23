import React, { useEffect, useRef, useState } from 'react'
import { workspaceRefKey, type RemoteWorkspaceRef, type WorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore, useCclinkStore, useUIStore } from '../../stores'
import { groupSegments, HostSessionGroup } from '../codexhost-workspace/HostSessionGroup'
import type { CodexHostSessionSummary } from '@shared/codexhost-session'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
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
  conversationActivityBadge,
  conversationRowActions,
  type SessionRowActions,
  matchesConversationSearch,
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
  selectedProjectConversation,
  runNewConversationCommand,
  useProjectSessions,
} from './project-conversations'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { useContextMenuStore } from '../context-actions/context-menu-store'

import { comparePinOrder, useSessionPins } from './session-pins'
import './project-sessions-dock.css'

type Badge = ReturnType<typeof conversationActivityBadge>
const statusClass = { 待确认: 'waiting', 运行中: 'running', 新完成: 'completed' }
const priority = (badge: Badge) => (badge === '待确认' ? 0 : badge === '运行中' ? 1 : 2)

type SessionSortFields = Pick<
  DockSession,
  'id' | 'pinOrder' | 'badge' | 'createdAt' | 'lastRunStartedAt' | 'updatedAt'
>

export function sortedSessionRows<T extends SessionSortFields>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const pinned = comparePinOrder(a.pinOrder, b.pinOrder)
    if (pinned) return pinned
    const group = priority(a.badge) - priority(b.badge)
    if (group) return group
    // Streaming updates change updatedAt on every delta. Remote rows may lack a run start.
    if (a.badge === '运行中' || a.badge === '待确认') {
      return (
        (b.lastRunStartedAt ?? b.createdAt) - (a.lastRunStartedAt ?? a.createdAt) ||
        a.id.localeCompare(b.id)
      )
    }
    return sessionTimeMs(b.updatedAt) - sessionTimeMs(a.updatedAt)
  })
}

/** One dock row, whichever store the session lives in. */
export interface DockSession {
  session?: CodexHostSessionSummary
  id: string
  title: string
  badge: Badge
  pinOrder?: number
  createdAt: number
  lastRunStartedAt?: number
  updatedAt: number
  active: boolean
  matches: (query: string) => boolean
  actions: SessionRowActions
  archived: boolean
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

function SessionRows({
  rows,
  afterOpen,
}: {
  rows: DockSession[]
  afterOpen: (archived: boolean) => void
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
  const counts = { 置顶: 0, 待确认: 0 }
  const section = ({ pinOrder, badge }: DockSession) =>
    pinOrder ? '置顶' : badge === '待确认' ? badge : null
  for (const row of rows) {
    const name = section(row)
    if (name) counts[name]++
  }
  let previous: string | null = null
  return groupSegments(rows).map((segments) => {
    const row = segments.latest
    const stamp = calendar(row.updatedAt)
    const name = section(row)
    const group = name ?? (row.badge === '运行中' ? null : stamp.day)
    const heading = group !== null && previous !== group
    previous = group
    return (
      <React.Fragment key={row.id}>
        {heading && (
          <div className="dock-group">
            {group}
            {name && <span>{counts[name]}</span>}
          </div>
        )}
        <HostSessionGroup
          {...segments}
          render={(item, title) => (
            <CompactSessionRow
              session={item}
              displayTitle={title}
              afterOpen={afterOpen}
              stamp={item === row ? stamp : calendar(item.updatedAt)}
            />
          )}
        />
      </React.Fragment>
    )
  })
}

function CompactSessionRow({
  displayTitle,
  session: { id, title, pinOrder, badge, updatedAt, active, actions, archived, detail },
  afterOpen,
  stamp,
}: {
  stamp: { day: string; time: string }
  session: DockSession
  displayTitle?: string
  afterOpen: (archived: boolean) => void
}): React.ReactElement {
  const [editing, setEditing] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const target = { ...actions.target, surface: 'project-dock' as const }
  const commands = sessionCommands[target.kind]
  const rename = 'rename' in commands ? commands.rename : undefined
  const openId = archived && 'restore' in commands ? commands.restore : commands.open
  const workspace = captureActiveWorkspaceTarget()
  const onExecuted = (commandId: string) => {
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
    const selected =
      target.kind === 'remote-thread'
        ? useCclinkStore.getState().selectedSessionId
        : target.kind === 'codexhost-thread'
          ? useCodexHostSessionStore.getState().workspaces[target.workspaceKey]?.selectedSessionId
          : selectedProjectConversation(
              useAgentStore.getState(),
              workspace.ref,
              useAgentStore.getState().conversations[id]?.hubSource ?? undefined,
            )?.id
    if (selected === id) afterOpen(archived)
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
    if (command === openId) setOpening(true)
    try {
      const result = await useCommandStore
        .getState()
        .executeCommand(command, { ...context, inputValue })
      if (!result.ok) useToastStore.getState().show(result.message ?? '操作无法完成', 'error')
      else onExecuted(command)
    } finally {
      if (command === openId) setOpening(false)
    }
  }
  const time = formatRelativeSessionTime(updatedAt)
  const tooltip = [title, pinOrder ? '已置顶' : null, archived ? '已归档' : badge, detail, time]
    .filter(Boolean)
    .join(' · ')
  const status = badge ? statusClass[badge] : ''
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
            <span className="dock-session-title">{displayTitle ?? title}</span>
          </button>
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
  hubSource,
  defaultExpanded,
  revealChatLayout,
}: {
  workspace: WorkspaceRef
  hasPanel?: boolean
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
    if (!hasPanel) setManual(null)
  }, [hasPanel])
  const compact = short && hasPanel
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
      id: conversation.id,
      title: conversation.title,
      badge: conversation.archivedAt ? null : conversationActivityBadge(conversation, pending),
      createdAt: conversation.createdAt,
      lastRunStartedAt: conversation.lastRunStartedAt,
      updatedAt: conversation.updatedAt,
      active: conversation.id === activeId,
      matches: (query) => matchesConversationSearch(conversation, query),
      archived: !!conversation.archivedAt,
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
    createdAt: session.createdAt,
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
  const sessions = rows.map((row) => ({
    ...row,
    title: row.session.title,
    createdAt: row.session.createdAt,
    updatedAt: row.session.updatedAt,
    archived: !!row.session.archivedAt,
  }))
  return (
    <DockContent
      {...frame}
      sessions={sessions}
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
  const [filter, setFilter] = useState<'全部' | '待关注' | '已归档'>('全部')
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const sorted = expanded
    ? sortedSessionRows(
        sessions.map((row) => (row.archived ? row : { ...row, pinOrder: pinOrder(row) })),
      )
    : sessions
  const current = sorted.filter((row) => !row.archived)
  const closed = sorted.filter((row) => row.archived)
  const closedCount = closed.length
  const counts = { 待确认: 0, 运行中: 0, 新完成: 0 }
  for (const { badge } of current) if (badge) counts[badge]++
  const attention = counts.待确认 + counts.运行中 + counts.新完成
  const summary = SESSION_ACTIVITY_LABELS.filter((label) => counts[label])
    .map((label) => label + ' ' + counts[label])
    .join(' · ')
  const resetFilters = () => {
    setSearch(false)
    setQuery('')
    setFilter('全部')
  }
  const afterOpen = (archived: boolean) => {
    if (archived) resetFilters()
    revealChatLayout()
    useUIStore.getState().showAgentChat()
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
  const other = filter === '已归档' ? current : closed
  const rows = expanded
    ? (filter === '已归档' ? closed : current).filter(
        (row) => (filter !== '待关注' || row.badge) && row.matches(query),
      )
    : []
  const matchesElsewhere =
    expanded && !rows.length && query.trim() ? other.filter((row) => row.matches(query)).length : 0
  return (
    <>
      <header>
        {heading(groupSegments(current).length)}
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
            {(['全部', '待关注', '已归档'] as const).map((label) => (
              <button
                type="button"
                key={label}
                aria-label={
                  label === '待关注' && attention
                    ? '待关注 ' + attention
                    : label === '已归档'
                      ? '已归档 ' + closedCount
                      : label
                }
                aria-pressed={filter === label}
                title={
                  label === '全部'
                    ? '全部未归档会话'
                    : label === '待关注'
                      ? '待确认、运行中与新完成'
                      : '已归档 ' + closedCount
                }
                onClick={() => setFilter(label)}
              >
                {label === '已归档' ? '归档' : label}
                {label === '待关注' ? (
                  count
                ) : label === '已归档' ? (
                  <span className="dock-archive-count">{closedCount}</span>
                ) : null}
              </button>
            ))}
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
            <SessionRows rows={rows} afterOpen={afterOpen} />
            {notice && (
              <div className="dock-empty" role="status">
                {notice}
              </div>
            )}
            {!rows.length && !notice && (
              <div className="dock-empty">
                {query.trim()
                  ? '没有匹配的会话'
                  : filter === '已归档'
                    ? '暂无已归档会话'
                    : filter === '待关注'
                      ? '暂无待关注会话'
                      : '暂无项目会话'}
                {matchesElsewhere > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilter(filter === '已归档' ? '全部' : '已归档')}
                  >
                    查看{filter === '已归档' ? '未归档' : '已归档'}中的 {matchesElsewhere} 条匹配
                  </button>
                )}
                {!query.trim() && filter === '全部' && (
                  <>
                    <button type="button" onClick={newConversation}>
                      + 新建项目会话
                    </button>
                    {closedCount > 0 && (
                      <button type="button" onClick={() => setFilter('已归档')}>
                        查看已归档 ({closedCount})
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {filter === '全部' && more}
          </div>
        </div>
      )}
    </>
  )
}
