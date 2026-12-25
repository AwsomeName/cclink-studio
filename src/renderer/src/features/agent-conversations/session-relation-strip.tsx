import {
  orphanText,
  type LogicalSession,
  type SessionNode,
  type SessionProjection,
} from './session-groups'
import { BADGE_CLASS, HarnessTag, useSessionGroupExpansion } from './session-group-view'

/** Below the title of an open conversation: where it came from and what it delegated. */
export function SessionRelationStrip<T extends SessionNode>({
  projection,
  sessionId,
  onOpen,
}: {
  projection: SessionProjection<T>
  sessionId: string | null
  onOpen: (id: string) => void
}): React.ReactElement | null {
  const session = sessionId ? projection.ownerOf(sessionId) : undefined
  if (!session) return null
  const { parent, orphan, row, alert } = session
  const children = projection.sessions
    .filter((item) => item.parent === session)
    .sort((a, b) => a.sortedAt - b.sortedAt)
  const viewed = session.segments.find((node) => node.id === sessionId)!
  const worktree = viewed.relation?.worktree
  const earlier = viewed !== row
  const waiting = alert && alert !== viewed ? alert : undefined
  if (!parent && !orphan && !children.length && !earlier && !waiting && !worktree) return null
  const openTask = (child: LogicalSession<T>) => {
    // Otherwise the session on screen would be hidden inside a folded parent.
    let root: LogicalSession<T> = session
    for (let depth = 0; root.parent && depth < 64; depth++) root = root.parent
    useSessionGroupExpansion.getState().setExpanded(root.key, true)
    onOpen(child.row.id)
  }
  return (
    <div className="session-relations" aria-label="会话关联">
      {earlier && (
        <div>
          <span>正在查看原段 · {viewed.relation?.label}</span>
          <button type="button" onClick={() => onOpen(row.id)}>
            返回当前段 · {row.relation?.label}
          </button>
        </div>
      )}
      {waiting && (
        <div>
          <span>原段仍有任务</span>
          <button
            type="button"
            className={BADGE_CLASS[waiting.badge!]}
            onClick={() => onOpen(waiting.id)}
          >
            {waiting.relation?.label} · {waiting.badge}
          </button>
        </div>
      )}
      {(parent || orphan || worktree) && (
        <div>
          {parent ? (
            <>
              <span>↳ 派生自：</span>
              <button
                type="button"
                title={'返回父会话「' + parent.row.title + '」'}
                onClick={() => onOpen(parent.row.id)}
              >
                <b>{parent.row.title}</b>
                {parent.row.relation && <small>{parent.row.relation.label}</small>}
              </button>
            </>
          ) : (
            orphan && <span>↳ {orphanText(orphan)}</span>
          )}
          {worktree && <span title={'独立 worktree：' + worktree}>worktree · {worktree}</span>}
        </div>
      )}
      {children.length > 0 && (
        <div>
          <span>已派生子任务 ({children.length})：</span>
          {children.map((child) => (
            <button
              key={child.key}
              type="button"
              className={child.badge ? BADGE_CLASS[child.badge] : ''}
              title={child.row.title}
              onClick={() => openTask(child)}
            >
              {child.row.relation && <HarnessTag relation={child.row.relation} />}
              <b>{child.row.title}</b>
              {child.badge && <small>{child.badge === '新完成' ? '未读' : child.badge}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
