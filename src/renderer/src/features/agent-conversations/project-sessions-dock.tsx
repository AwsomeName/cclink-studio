import React, { useEffect, useRef, useState } from 'react'
import { workspaceRefKey, type RemoteWorkspaceRef, type WorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore, useCclinkStore, useUIStore } from '../../stores'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { MIN_LEFT_SESSIONS_HEIGHT, UI_DEFAULTS } from '../../stores/ui-store'
import {
  IconArchive,
  IconClose,
  IconConversation,
  IconDownload,
  IconHistory,
  IconStop,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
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
import { formatRelativeSessionTime } from './session-sidebar-primitives'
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

import './project-sessions-dock.css'

type Badge = ReturnType<typeof conversationActivityBadge>
const statusClass = { 待确认: 'waiting', 运行中: 'running', 新完成: 'completed' }
const priority = (badge: Badge) => (badge === '待确认' ? 0 : badge === '运行中' ? 1 : 2)

type SessionSortFields = Pick<
  DockSession,
  'id' | 'badge' | 'createdAt' | 'lastRunStartedAt' | 'updatedAt'
>

export function sortedSessionRows<T extends SessionSortFields>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const group = priority(a.badge) - priority(b.badge)
    if (group) return group
    // Streaming updates change updatedAt on every delta. Remote rows may lack a run start.
    if (a.badge === '运行中' || a.badge === '待确认') {
      return (
        (b.lastRunStartedAt ?? b.createdAt) - (a.lastRunStartedAt ?? a.createdAt) ||
        a.id.localeCompare(b.id)
      )
    }
    return b.updatedAt - a.updatedAt
  })
}

/** One dock row, whichever store the session lives in. */
export interface DockSession {
  id: string
  title: string
  badge: Badge
  createdAt: number
  lastRunStartedAt?: number
  updatedAt: number
  active: boolean
  matches: (query: string) => boolean
  actions: SessionRowActions
  archived: boolean
  detail?: string
}

function CompactSessionRow({
  session: { id, title, badge, updatedAt, active, actions, archived, detail },
  afterOpen,
}: {
  session: DockSession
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
    if (commandId !== openId || !isWorkspaceTargetCurrent(workspace)) return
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
  const stop =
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
  }, [id, badge, runId, epoch, stop, archived])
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
  const compact = time.replace(' 分钟前', 'm').replace(' 小时前', 'h').replace(' 天前', 'd')
  const tooltip = [title, archived ? '已归档，点击恢复' : badge, detail, time]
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
            title={tooltip}
            aria-label={tooltip}
            draggable={Boolean(rowProps.onDragStart)}
            {...rowProps}
            disabled={opening}
            onClick={() => void execute(openId)}
          >
            <span aria-hidden="true" className={'dock-track ' + status}>
              {archived ? (
                <IconArchive size={14} />
              ) : badge ? (
                <i />
              ) : (
                <IconConversation size={13} />
              )}
            </span>
            <span className="dock-session-title">{title}</span>
            {!stop && (
              <span className={'dock-session-meta ' + status}>
                {badge ?? (
                  <>
                    <span className="dock-time">{time.replace('前', '')}</span>
                    <span className="dock-short-time">{compact}</span>
                  </>
                )}
              </span>
            )}
          </button>
          {stop && (
            <button
              type="button"
              className="dock-stop"
              title="停止运行"
              aria-label={title + ' · 停止运行'}
              onClick={() => void execute(commands.stop)}
            >
              <IconStop size={14} />
            </button>
          )}
          {archived && (
            <button
              type="button"
              className="dock-restore"
              title="恢复会话"
              aria-label={title + ' · 恢复会话'}
              disabled={opening}
              onClick={() => void execute(openId)}
            >
              <IconHistory size={14} />
            </button>
          )}
          <button
            type="button"
            className="dock-more"
            title="更多会话操作"
            aria-label={title + '的更多操作'}
            aria-haspopup="menu"
            disabled={opening}
            aria-expanded={menuOpen}
            onClick={(event) => showMore(event.currentTarget)}
          >
            ⋯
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
  const [previewHeight, setPreviewHeight] = useState<number | null>(null)
  const section = useRef<HTMLElement>(null)
  const drag = useRef<{ y: number; height: number; max: number } | null>(null)
  const newConversation = () => runNewConversationCommand(workspace, revealChatLayout)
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
  const frame = { expanded, setExpanded, heading, newButton, newConversation, revealChatLayout }
  const key = JSON.stringify([workspaceRefKey(workspace), hubSource])
  const draggedHeight = (y: number) => {
    const start = drag.current!
    return Math.max(MIN_LEFT_SESSIONS_HEIGHT, Math.min(start.max, start.height + start.y - y))
  }

  return (
    <>
      {expanded && hasPanel && (
        <div
          className="dock-sash"
          role="separator"
          aria-label="调整会话分区高度"
          aria-orientation="horizontal"
          aria-controls="project-sessions"
          tabIndex={0}
          aria-valuenow={previewHeight ?? height}
          title="拖动调整会话分区高度，双击恢复默认"
          onPointerDown={(e) => {
            if (e.button !== 0 || !section.current || !section.current.parentElement) return
            e.preventDefault()
            const actual = section.current.offsetHeight
            const upper = e.currentTarget.previousElementSibling
            drag.current = {
              y: e.clientY,
              height: actual,
              max: Math.min(
                section.current.parentElement.clientHeight * 0.7,
                actual + (upper?.clientHeight ?? 110) - 110,
              ),
            }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (drag.current) setPreviewHeight(draggedHeight(e.clientY))
          }}
          onPointerUp={(e) => {
            if (drag.current && drag.current.y !== e.clientY)
              useUIStore.getState().setLeftSessionsHeight(draggedHeight(e.clientY))
            drag.current = null
            setPreviewHeight(null)
          }}
          onLostPointerCapture={() => {
            drag.current = null
            setPreviewHeight(null)
          }}
          onDoubleClick={() =>
            useUIStore.getState().setLeftSessionsHeight(UI_DEFAULTS.leftSessionsHeight)
          }
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Home') return
            e.preventDefault()
            const actual = section.current?.offsetHeight ?? height
            useUIStore
              .getState()
              .setLeftSessionsHeight(
                e.key === 'Home'
                  ? UI_DEFAULTS.leftSessionsHeight
                  : actual + (e.key === 'ArrowUp' ? 16 : -16),
              )
          }}
        />
      )}
      <section
        id="project-sessions"
        ref={section}
        className={`project-sessions-dock ${expanded && !hasPanel ? 'fill' : ''}`}
        aria-label="项目会话"
        style={{
          height: expanded
            ? `clamp(${MIN_LEFT_SESSIONS_HEIGHT}px, ${previewHeight ?? height}px, 70%)`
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
  const sorted = expanded ? sortedSessionRows(sessions) : sessions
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
                {label}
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
          <div className="dock-session-list">
            {rows.map((row) => (
              <CompactSessionRow key={row.id} session={row} afterOpen={afterOpen} />
            ))}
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
