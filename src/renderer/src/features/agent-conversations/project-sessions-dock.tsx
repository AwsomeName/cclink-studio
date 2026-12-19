import React, { useEffect, useMemo, useRef, useState } from 'react'
import { workspaceRefKey, type RemoteWorkspaceRef, type WorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore, useCommandStore, useUIStore } from '../../stores'
import type { AgentConversationState } from '../../stores/agent-store'
import { MIN_LEFT_SESSIONS_HEIGHT, UI_DEFAULTS } from '../../stores/ui-store'
import {
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconSearch,
} from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import {
  conversationActivityBadge,
  conversationRowActions,
  type SessionRowActions,
  matchesConversationSearch,
  openProjectConversation,
  projectConversationGroups,
  SESSION_ACTIVITY_LABELS,
} from './local-session-sidebar'
import { formatRelativeSessionTime } from './session-sidebar-primitives'
import { CodexRecoveryDialog } from './codex-recovery-dialog'
import { RemoteSessionsSidebar } from '../cclink-remote/RemoteSessionsSidebar'
import {
  LoadMoreSessions,
  useCodexHostSessionRows,
} from '../codexhost-workspace/codexhost-session-list'
import './project-sessions-dock.css'

type Badge = ReturnType<typeof conversationActivityBadge>
type SessionRow = { conversation: AgentConversationState; badge: Badge }
const statusClass = { 待确认: 'waiting', 运行中: 'running', 新完成: 'completed' }
const priority = (badge: Badge) => (badge === '待确认' ? 0 : badge === '运行中' ? 1 : 2)

export function sortedSessionRows(
  conversations: AgentConversationState[],
  pending: ReturnType<typeof useAgentStore.getState>['pendingConfirmations'],
): SessionRow[] {
  return conversations
    .map<SessionRow>((conversation) => ({
      conversation,
      badge: conversation.archivedAt ? null : conversationActivityBadge(conversation, pending),
    }))
    .sort(
      (a, b) =>
        priority(a.badge) - priority(b.badge) ||
        b.conversation.updatedAt - a.conversation.updatedAt,
    )
}

/** One dock row, whichever store the session lives in. */
export interface DockSession {
  id: string
  title: string
  badge: Badge
  updatedAt: number
  active: boolean
  matches: (query: string) => boolean
  open: () => void
  actions: SessionRowActions
}

function CompactSessionRow({
  session: { id, title, badge, updatedAt, active, open, actions },
}: {
  session: DockSession
}): React.ReactElement {
  const { rowProps, showMore } = actions
  return (
    <div className={'dock-session-row' + (active ? ' active' : '')}>
      <button
        type="button"
        className="dock-session-open"
        data-conversation-id={id}
        aria-current={active || undefined}
        title={[title, badge].filter(Boolean).join(' · ')}
        draggable={Boolean(rowProps.onDragStart)}
        {...rowProps}
        onClick={open}
      >
        <i aria-hidden="true" className={'dock-dot ' + (badge ? statusClass[badge] : '')} />
        <span className="dock-session-title">{title}</span>
        <span className={'dock-session-meta ' + (badge ? statusClass[badge] : '')}>
          {badge ?? formatRelativeSessionTime(updatedAt)}
        </span>
      </button>
      <button
        type="button"
        className="dock-more"
        title="更多会话操作"
        aria-label={title + '的更多操作'}
        onClick={(event) => showMore(event.currentTarget)}
      >
        ⋯
      </button>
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
  const newConversation = async () => {
    revealChatLayout()
    const result = await useCommandStore.getState().executeCommand('agent.newConversation', {
      source: 'toolbar',
      target: { kind: 'layout', workspaceKey: workspaceRefKey(workspace), area: 'agent' },
    })
    if (!result.ok) useToastStore.getState().show(result.message ?? '新建项目会话失败', 'error')
  }
  const heading = (count?: number) => (
    <button
      type="button"
      className="dock-heading"
      aria-expanded={expanded}
      aria-controls="project-sessions-body"
      onClick={() =>
        compact ? setManual(!expanded) : useUIStore.getState().setLeftSessionsExpanded(!expanded)
      }
    >
      {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
      项目会话 {count !== undefined && <span>{count}</span>}
    </button>
  )
  const newButton = (
    <button type="button" title="新建项目会话" aria-label="新建项目会话" onClick={newConversation}>
      <IconPlus size={14} />
    </button>
  )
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
            const upper = section.current.parentElement.querySelector(
              '.activity-panel, .hub-sidebar',
            )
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
        {workspace.kind === 'remote' && workspace.transport === 'codexhost' ? (
          <CodexHostDockContent
            {...{ workspace, expanded, heading, newButton, newConversation, revealChatLayout }}
          />
        ) : workspace.kind === 'remote' ? (
          <>
            <header>
              {heading()}
              <div className="dock-counts" />
              {newButton}
            </header>
            {expanded && (
              <div id="project-sessions-body" className="dock-remote">
                <RemoteSessionsSidebar
                  workspaceRef={workspace}
                  onOpened={() => {
                    revealChatLayout()
                    useUIStore.getState().showAgentChat()
                  }}
                />
              </div>
            )}
          </>
        ) : (
          <LocalDockContent
            hubSource={hubSource}
            {...{ workspace, expanded, heading, newButton, newConversation, revealChatLayout }}
          />
        )}
      </section>
    </>
  )
}

interface DockFrame {
  expanded: boolean
  heading: (count?: number) => React.ReactElement
  newConversation: () => Promise<void>
  newButton: React.ReactElement
}

function LocalDockContent({
  workspace,
  hubSource,
  revealChatLayout,
  ...frame
}: DockFrame & {
  workspace: Exclude<WorkspaceRef, { kind: 'remote' }>
  hubSource?: string
  revealChatLayout: () => void
}): React.ReactElement {
  const [recovering, setRecovering] = useState(false)
  const conversations = useAgentStore((s) => s.conversations)
  const order = useAgentStore((s) => s.conversationOrder)
  const activeId = useAgentStore((s) =>
    hubSource ? s.selectedHubConversationId : s.activeConversationId,
  )
  const pending = useAgentStore((s) => s.pendingConfirmations)
  const groups = useMemo(
    () => projectConversationGroups(order, conversations, workspace, hubSource),
    [order, conversations, workspace, hubSource],
  )
  const current = useMemo(() => sortedSessionRows(groups.current, pending), [groups, pending])
  const { expanded } = frame
  const closed = useMemo(
    () => (expanded ? sortedSessionRows(groups.closed, pending) : []),
    [expanded, groups, pending],
  )
  const toRow = ({ conversation, badge }: SessionRow): DockSession => ({
    id: conversation.id,
    title: conversation.title,
    badge,
    updatedAt: conversation.updatedAt,
    active: conversation.id === activeId,
    matches: (query) => matchesConversationSearch(conversation, query),
    open: () =>
      void openProjectConversation(conversation, () => {
        revealChatLayout()
        useUIStore.getState().showAgentChat()
      }),
    actions: conversationRowActions(conversation),
  })
  return (
    <>
      <DockContent
        {...frame}
        current={current.map(toRow)}
        closed={closed.map(toRow)}
        closedCount={groups.closed.length}
        extraFilter={
          !hubSource &&
          workspace.kind === 'local' && (
            <button
              type="button"
              className="dock-recover"
              title="导入会话"
              onClick={() => setRecovering(true)}
            >
              导入会话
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

function CodexHostDockContent({
  workspace,
  revealChatLayout,
  ...frame
}: DockFrame & {
  workspace: RemoteWorkspaceRef
  revealChatLayout: () => void
}): React.ReactElement {
  const { rows, loaded, error, notice, hasMore } = useCodexHostSessionRows(workspace)
  const toRow = (row: (typeof rows)[number]): DockSession => ({
    ...row,
    title: row.session.title,
    updatedAt: row.session.updatedAt,
    open: () => void row.open(revealChatLayout),
  })
  const sorted = [...rows].sort(
    (a, b) => priority(a.badge) - priority(b.badge) || b.session.updatedAt - a.session.updatedAt,
  )
  const closed = sorted.filter((row) => row.session.archivedAt)
  return (
    <DockContent
      {...frame}
      current={sorted.filter((row) => !row.session.archivedAt).map(toRow)}
      closed={closed.map(toRow)}
      closedCount={closed.length}
      notice={error ?? notice ?? (loaded ? undefined : '正在加载会话…')}
      more={hasMore ? <LoadMoreSessions workspaceRef={workspace} /> : undefined}
    />
  )
}

function DockContent({
  expanded,
  heading,
  newButton,
  newConversation,
  current,
  closed,
  closedCount,
  extraFilter,
  notice,
  more,
}: DockFrame & {
  current: DockSession[]
  closed: DockSession[]
  closedCount: number
  extraFilter?: React.ReactNode
  /** Loading or failure text; replaces the empty state, never existing rows. */
  notice?: string
  /** Loads sessions older than the listed ones. */
  more?: React.ReactNode
}): React.ReactElement {
  const [filter, setFilter] = useState<'全部' | '待关注' | '已归档'>('全部')
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const counts = { 待确认: 0, 运行中: 0, 新完成: 0 }
  for (const { badge } of current) if (badge) counts[badge]++
  const attention = counts.待确认 + counts.运行中 + counts.新完成
  const rows = expanded
    ? (filter === '已归档' ? closed : current).filter(
        (row) => (filter !== '待关注' || row.badge) && row.matches(query),
      )
    : []
  return (
    <>
      <header>
        {heading(current.length)}{' '}
        <div className="dock-counts">
          {SESSION_ACTIVITY_LABELS.filter((label) => counts[label]).map((label) => (
            <span
              key={label}
              title={label + ' ' + counts[label]}
              aria-label={label + ' ' + counts[label]}
            >
              <i className={'dock-dot ' + statusClass[label]} />
              {counts[label]}
              <small>{label === '待确认' ? '确认' : label === '运行中' ? '运行' : '新'}</small>
            </span>
          ))}
        </div>
        {expanded && (
          <button
            type="button"
            title="搜索项目会话"
            aria-pressed={search}
            onClick={() => {
              setSearch(!search)
              setQuery('')
            }}
          >
            <IconSearch size={13} />
          </button>
        )}
        {newButton}{' '}
      </header>
      {expanded && (
        <div id="project-sessions-body">
          {search && (
            <input
              autoFocus
              type="search"
              aria-label="搜索项目会话"
              placeholder="搜索项目会话"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          <div className="dock-filters" role="group" aria-label="筛选项目会话">
            {(['全部', '待关注', '已归档'] as const).map((label) => (
              <button
                type="button"
                key={label}
                aria-pressed={filter === label}
                onClick={() => setFilter(label)}
              >
                {label}
                {label === '待关注' ? ' ' + attention : label === '已归档' ? ' ' + closedCount : ''}
              </button>
            ))}
            {extraFilter}
          </div>
          <div className="dock-session-list">
            {rows.map((row) => (
              <CompactSessionRow key={row.id} session={row} />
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
