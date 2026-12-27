import { Fragment } from 'react'
import {
  orphanText,
  type LogicalSession,
  type SessionNode,
  type SessionProjection,
} from './session-groups'
import { BADGE_CLASS, HarnessTag, useSessionGroupExpansion } from './session-group-view'

function ancestorsOf<T extends SessionNode>(session: LogicalSession<T>) {
  const ancestors: LogicalSession<T>[] = []
  for (let at = session.parent; at && ancestors.length < 64; at = at.parent) ancestors.push(at)
  return ancestors.reverse()
}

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
  const ancestors = ancestorsOf(session)
  const openTask = (target: LogicalSession<T>, id = target.row.id) => {
    const path = ancestorsOf(target)
    if (path.length) {
      useSessionGroupExpansion.setState((state) => ({
        expanded: { ...state.expanded, ...Object.fromEntries(path.map(({ key }) => [key, true])) },
      }))
    }
    onOpen(id)
  }
  return (
    <div className="session-relations" aria-label="会话关联">
      {earlier && (
        <div>
          <span>正在查看原段 · {viewed.relation?.label}</span>
          <button type="button" onClick={() => openTask(session)}>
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
            onClick={() => openTask(session, waiting.id)}
          >
            {waiting.relation?.label} · {waiting.badge}
          </button>
        </div>
      )}
      {(parent || orphan || worktree) && (
        <div>
          {parent ? (
            <>
              <span>{ancestors.length === 1 ? '↳ 派生自：' : '↳ 派生路径：'}</span>
              {ancestors.map((ancestor, index) => (
                <Fragment key={ancestor.key}>
                  {index > 0 && <span>→</span>}
                  <button
                    type="button"
                    title={'返回父会话「' + ancestor.row.title + '」'}
                    onClick={() => openTask(ancestor)}
                  >
                    <b>{ancestor.row.title}</b>
                    {ancestor.row.relation && <small>{ancestor.row.relation.label}</small>}
                  </button>
                </Fragment>
              ))}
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
