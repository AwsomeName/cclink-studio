import React, { useEffect, useMemo, useRef, useState } from 'react'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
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
  matchesConversationSearch,
  openProjectConversation,
  projectConversationGroups,
  SESSION_ACTIVITY_LABELS,
} from './local-session-sidebar'
import { formatRelativeSessionTime } from './session-sidebar-primitives'
import { CodexRecoveryDialog } from './codex-recovery-dialog'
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

function CompactSessionRow({
  conversation,
  badge,
  active,
  onOpen,
}: SessionRow & {
  active: boolean
  onOpen: () => void
}): React.ReactElement {
  const { rowProps, showMore } = conversationRowActions(conversation)
  return (
    <div className={'dock-session-row' + (active ? ' active' : '')}>
      <button
        type="button"
        className="dock-session-open"
        data-conversation-id={conversation.id}
        aria-current={active || undefined}
        title={[conversation.title, badge].filter(Boolean).join(' · ')}
        draggable={Boolean(rowProps.onDragStart)}
        {...rowProps}
        onClick={onOpen}
      >
        <i aria-hidden="true" className={'dock-dot ' + (badge ? statusClass[badge] : '')} />
        <span className="dock-session-title">{conversation.title}</span>
        <span className={'dock-session-meta ' + (badge ? statusClass[badge] : '')}>
          {badge ?? formatRelativeSessionTime(conversation.updatedAt)}
        </span>
      </button>
      <button
        type="button"
        className="dock-more"
        title="更多会话操作"
        aria-label={conversation.title + '的更多操作'}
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
  defaultExpanded,
  revealChatLayout,
}: {
  workspace: Exclude<WorkspaceRef, { kind: 'remote' }>
  hasPanel?: boolean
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
  const [filter, setFilter] = useState<'全部' | '待关注' | '已归档'>('全部')
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const [recovering, setRecovering] = useState(false)
  const conversations = useAgentStore((s) => s.conversations)
  const order = useAgentStore((s) => s.conversationOrder)
  const activeId = useAgentStore((s) => s.activeConversationId)
  const pending = useAgentStore((s) => s.pendingConfirmations)
  const groups = useMemo(
    () => projectConversationGroups(order, conversations, workspace),
    [order, conversations, workspace],
  )
  const current = useMemo(() => sortedSessionRows(groups.current, pending), [groups, pending])
  const counts = { 待确认: 0, 运行中: 0, 新完成: 0 }
  for (const { badge } of current) if (badge) counts[badge]++
  const attention = counts.待确认 + counts.运行中 + counts.新完成
  const rows = useMemo(() => {
    if (!expanded) return []
    const source = filter === '已归档' ? sortedSessionRows(groups.closed, pending) : current
    return source.filter(
      (row) =>
        (filter !== '待关注' || row.badge) && matchesConversationSearch(row.conversation, query),
    )
  }, [expanded, filter, groups, pending, current, query])

  const newConversation = async () => {
    revealChatLayout()
    const result = await useCommandStore.getState().executeCommand('agent.newConversation', {
      source: 'toolbar',
      target: { kind: 'layout', workspaceKey: workspaceRefKey(workspace), area: 'agent' },
    })
    if (!result.ok) useToastStore.getState().show(result.message ?? '新建项目会话失败', 'error')
  }
  const open = (conversation: AgentConversationState) =>
    openProjectConversation(conversation, () => {
      revealChatLayout()
      useUIStore.getState().showAgentChat()
    })
  const draggedHeight = (y: number) => {
    const start = drag.current!
    return Math.max(MIN_LEFT_SESSIONS_HEIGHT, Math.min(start.max, start.height + start.y - y))
  }

  return (
    <>
      {expanded && (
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
              hasPanel ? '.activity-panel' : '.open-pages',
            )
            drag.current = {
              y: e.clientY,
              height: hasPanel ? actual : Math.min(height, actual),
              max: hasPanel
                ? Math.min(
                    section.current.parentElement.clientHeight * 0.7,
                    actual + (upper?.clientHeight ?? 110) - 110,
                  )
                : section.current.parentElement.clientHeight - 123,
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
            const actual = (hasPanel ? section.current?.offsetHeight : height) ?? height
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
          flexBasis:
            expanded && !hasPanel
              ? `min(${previewHeight ?? height}px, max(30px, calc(100% - 123px)))`
              : undefined,
          height: expanded
            ? `clamp(${MIN_LEFT_SESSIONS_HEIGHT}px, ${previewHeight ?? height}px, 70%)`
            : 30,
        }}
      >
        <header>
          <button
            type="button"
            className="dock-heading"
            aria-expanded={expanded}
            aria-controls="project-sessions-body"
            onClick={() =>
              compact
                ? setManual(!expanded)
                : useUIStore.getState().setLeftSessionsExpanded(!expanded)
            }
          >
            {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
            项目会话 <span>{current.length}</span>
          </button>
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
          <button
            type="button"
            title="新建项目会话"
            aria-label="新建项目会话"
            onClick={newConversation}
          >
            <IconPlus size={14} />
          </button>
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
                  {label === '待关注'
                    ? ' ' + attention
                    : label === '已归档'
                      ? ' ' + groups.closed.length
                      : ''}
                </button>
              ))}
              {workspace.kind === 'local' && (
                <button
                  type="button"
                  className="dock-recover"
                  title="会话缺内容时，从本机 Codex 的记录里找回"
                  onClick={() => setRecovering(true)}
                >
                  从 Codex 找回
                </button>
              )}
            </div>
            <div className="dock-session-list">
              {rows.map((row) => (
                <CompactSessionRow
                  {...row}
                  key={row.conversation.id}
                  active={row.conversation.id === activeId}
                  onOpen={() => void open(row.conversation)}
                />
              ))}
              {!rows.length && (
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
                      {groups.closed.length > 0 && (
                        <button type="button" onClick={() => setFilter('已归档')}>
                          查看已归档 ({groups.closed.length})
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
      {recovering && workspace.kind === 'local' && (
        <CodexRecoveryDialog workspacePath={workspace.path} onClose={() => setRecovering(false)} />
      )}
    </>
  )
}
