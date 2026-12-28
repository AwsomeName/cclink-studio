import { useEffect, useState, type ReactNode } from 'react'
import { IconPin } from '../../components/common/Icons'

export type SessionSidebarStatusKind = 'active' | 'running' | 'closed' | 'error' | 'idle'

export interface SessionSidebarAction {
  label: string
  title: string
  kind?: 'default' | 'danger'
  onAction: () => void
}

export function SessionSidebarRow({
  title,
  titleTag,
  titleSuffix,
  rowTitle,
  pinned,
  statusKind,
  active = false,
  muted = false,
  time,
  preview,
  activityTitle,
  compactStatus,
  meta,
  metaTitle,
  actions = [],
  onOpen,
  onContextMenu,
  onKeyDown,
  conversationId,
  onDragStart,
}: {
  title: string
  /** Small marks before and after the title. */
  titleTag?: ReactNode
  titleSuffix?: ReactNode
  rowTitle?: string
  pinned?: boolean
  statusKind: SessionSidebarStatusKind
  active?: boolean
  muted?: boolean
  time: string
  preview: string
  activityTitle?: string
  compactStatus?: string
  meta?: string
  metaTitle?: string
  actions?: SessionSidebarAction[]
  onOpen: () => void
  onContextMenu?: React.MouseEventHandler<HTMLButtonElement>
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>
  conversationId?: string
  onDragStart?: React.DragEventHandler<HTMLButtonElement>
}): React.ReactElement {
  return (
    <button
      className={`session-sidebar-row ${active ? 'active' : ''} ${muted ? 'muted' : ''}`}
      data-conversation-id={conversationId}
      draggable={Boolean(onDragStart)}
      onDragStart={onDragStart}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      title={rowTitle ?? title}
    >
      <span className={`session-sidebar-status ${statusKind}`} />
      <span className="session-sidebar-row-main">
        <span className="session-sidebar-row-head">
          <span className="session-sidebar-row-title">
            {pinned && <IconPin size={13} className="dock-pin" />}
            {titleTag}
            {titleSuffix || titleTag ? <span className="session-title-text">{title}</span> : title}
            {titleSuffix}
          </span>
          {compactStatus && (
            <span className="session-sidebar-row-compact-status" title={activityTitle}>
              {compactStatus}
            </span>
          )}
          <span className="session-sidebar-row-time">{time}</span>
        </span>
        <span className="session-sidebar-row-preview" title={preview}>
          {preview}
        </span>
        {meta && (
          <span className="session-sidebar-row-details" title={metaTitle}>
            <span className="session-sidebar-row-meta">{meta}</span>
          </span>
        )}
      </span>
      {actions.length > 0 && (
        <span className="session-sidebar-row-actions">
          {actions.map((action) => (
            <span
              key={`${action.label}:${action.title}`}
              className={`session-sidebar-row-action ${action.kind === 'danger' ? 'danger' : ''}`}
              role="button"
              tabIndex={0}
              title={action.title}
              onClick={(event) => {
                event.stopPropagation()
                action.onAction()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  event.stopPropagation()
                  action.onAction()
                }
              }}
            >
              {action.label}
            </span>
          ))}
        </span>
      )}
    </button>
  )
}

export function sessionTimeMs(timestamp: number): number {
  return timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp
}

/** Renders again when the calendar day changes, also after the computer slept through midnight. */
export function useToday(): Date {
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
  return today
}

export function formatRelativeSessionTime(timestamp: number): string {
  if (!timestamp) return '未知'
  const diff = Date.now() - sessionTimeMs(timestamp)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`
  if (diff < 86_400_000) return `${Math.max(1, Math.floor(diff / 3_600_000))} 小时前`
  return `${Math.max(1, Math.floor(diff / 86_400_000))} 天前`
}
