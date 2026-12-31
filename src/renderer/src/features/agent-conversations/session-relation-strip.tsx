import { useToastStore } from '../../components/common/Toast'
import { useCommandStore } from '../../stores/command-store'
import { sessionCommands, type SessionTarget } from '../context-actions/domains/session-menu'
import {
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconLevelUp,
  IconLevelDown,
} from '../../components/common/Icons'
import { useUIStore } from '../../stores/ui-store'
import { Fragment, useState } from 'react'
import {
  delegationSummary,
  independentText,
  orphanText,
  sessionAncestors,
  type LogicalSession,
  type SessionNode,
  type SessionProjection,
} from './session-groups'
import { BADGE_CLASS, HarnessTag, revealSession } from './session-group-view'

/** Below the title of an open conversation: where it came from and what it delegated. */
export function SessionRelationStrip<T extends SessionNode>({
  target,
  projection,
  sessionId,
  onOpen,
}: {
  target?: SessionTarget
  projection: SessionProjection<T>
  sessionId: string | null
  onOpen: (id: string) => void
}): React.ReactElement | null {
  const session = sessionId ? projection.ownerOf(sessionId) : undefined
  if (!session) return null
  const { parent, orphan, row, alert, independent } = session
  const children = projection.sessions
    .filter((item) => item.parent === session)
    .sort((a, b) => a.sortedAt - b.sortedAt)
  const viewed = session.segments.find((node) => node.id === sessionId)!
  const worktree = viewed.relation?.worktree
  const earlier = viewed !== row
  const waiting = alert && alert !== viewed ? alert : undefined
  if (!independent && !parent && !orphan && !children.length && !earlier && !waiting && !worktree)
    return null
  const action = () => {
    if (!target || target.kind === 'remote-thread' || session.archived || independent?.blocked)
      return null
    const commands = sessionCommands[target.kind]
    const execute = async () => {
      const result = await useCommandStore
        .getState()
        .executeCommand(independent ? commands.putBack : commands.promote, {
          source: 'toolbar',
          target,
        })
      if (!result.ok) useToastStore.getState().show(result.message ?? '会话层级已变化', 'error')
    }
    return (
      <button type="button" className="session-relation-action" onClick={execute}>
        {independent ? <IconLevelDown size={14} /> : <IconLevelUp size={14} />}
        {independent ? '放回原父会话' : '提级为独立会话'}
      </button>
    )
  }
  const ancestors = sessionAncestors(session)
  const openTask = (target: LogicalSession<T>, id = target.row.id) => {
    revealSession(target)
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
      {(parent || independent || orphan || worktree) && (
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
              {action()}
            </>
          ) : independent ? (
            <>
              <span className="session-independent">{independentText(independent)}</span>
              {action()}
            </>
          ) : (
            orphan && <span>↳ {orphanText(orphan)}</span>
          )}
          {worktree && <span title={'独立 worktree：' + worktree}>worktree · {worktree}</span>}
        </div>
      )}
      {children.length > 0 && <DelegatedTasks tasks={children} target={target} onOpen={openTask} />}
    </div>
  )
}

/** Foldable list of the delegated tasks. Folded, it still says what needs attention. */
function DelegatedTasks<T extends SessionNode>({
  tasks,
  target,
  onOpen,
}: {
  tasks: LogicalSession<T>[]
  target?: SessionTarget
  onOpen: (task: LogicalSession<T>) => void
}): React.ReactElement {
  const collapsed = useUIStore((state) => state.delegatedTasksCollapsed)
  const { badge, text, detail } = delegationSummary(tasks)
  return (
    <div role="group" aria-label="已派生子任务">
      <button
        type="button"
        className={'session-relation-toggle ' + (badge ? BADGE_CLASS[badge] : '')}
        aria-expanded={!collapsed}
        title={(collapsed ? '展开' : '折叠') + '子任务 · ' + detail}
        onClick={() => useUIStore.getState().setDelegatedTasksCollapsed(!collapsed)}
      >
        {collapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
        已派生子任务 ({tasks.length}){collapsed && badge && <small>{text}</small>}
      </button>
      {!collapsed &&
        tasks.map((task) => (
          <DelegatedTask key={task.key} task={task} target={target} onOpen={() => onOpen(task)} />
        ))}
    </div>
  )
}

function DelegatedTask<T extends SessionNode>({
  task: { row, badge, archived },
  target,
  onOpen,
}: {
  task: LogicalSession<T>
  target?: SessionTarget
  onOpen: () => void
}): React.ReactElement {
  const [pending, setPending] = useState(false)
  const busy = badge === '待确认' || badge === '运行中'
  // Same command as the session lists: it closes tabs, clears marks and offers to undo.
  const archive = async () => {
    if (!target || target.kind === 'remote-thread') return
    setPending(true)
    const result = await useCommandStore
      .getState()
      .executeCommand(sessionCommands[target.kind].archive, {
        source: 'toolbar',
        target:
          target.kind === 'thread'
            ? {
                kind: 'thread',
                surface: 'project-dock',
                workspaceKey: target.workspaceKey,
                conversationId: row.id,
              }
            : {
                kind: 'codexhost-thread',
                surface: 'project-dock',
                workspaceKey: target.workspaceKey,
                sessionId: row.id,
              },
      })
    setPending(false)
    if (!result.ok) useToastStore.getState().show(result.message ?? '归档会话失败', 'error')
  }
  return (
    <span className={'session-relation-task ' + (badge ? BADGE_CLASS[badge] : '')}>
      <button type="button" title={row.title} onClick={onOpen}>
        {row.relation && <HarnessTag relation={row.relation} />}
        <b>{row.title}</b>
        {badge && <small>{badge === '新完成' ? '未读' : badge}</small>}
      </button>
      {target && target.kind !== 'remote-thread' && !archived && (
        <button
          type="button"
          className="session-relation-archive"
          title={busy ? '请先结束本轮任务' : '归档会话'}
          aria-label={'归档会话「' + row.title + '」'}
          disabled={busy || pending}
          onClick={() => void archive()}
        >
          <IconClose size={12} />
        </button>
      )}
    </span>
  )
}
