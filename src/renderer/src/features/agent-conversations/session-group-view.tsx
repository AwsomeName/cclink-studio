import type { ReactNode } from 'react'
import { create } from 'zustand'
import { IconChevronDown, IconChevronRight } from '../../components/common/Icons'
import {
  delegationSummary,
  opensByDefault,
  orphanText,
  type LogicalSession,
  type SessionGroup,
  type SessionNode,
  type SessionRelation,
} from './session-groups'
import './session-groups.css'

/** What the user folded or opened, by the first segment's id; both lists of a project agree. */
export const useSessionGroupExpansion = create<{
  expanded: Record<string, boolean>
  setExpanded: (key: string, value: boolean) => void
}>((set) => ({
  expanded: {},
  setExpanded: (key, value) => set((state) => ({ expanded: { ...state.expanded, [key]: value } })),
}))

export const BADGE_CLASS = { 待确认: 'waiting', 运行中: 'running', 新完成: 'completed' } as const

const shortName = ({ harness, label }: Pick<SessionRelation, 'harness' | 'label'>) =>
  harness === 'claude-code' ? 'Claude' : label

/** Which AI runs a delegated session. */
export function HarnessTag({
  relation,
}: {
  relation: Pick<SessionRelation, 'harness' | 'label'>
}): React.ReactElement {
  return (
    <span className="session-harness-tag" data-harness={relation.harness} title={relation.label}>
      {shortName(relation)}
    </span>
  )
}

export interface SessionRowSlots {
  /** Folds the tasks; only on a session that has some. */
  caret?: ReactNode
  /** Folded tasks at a glance. */
  summary?: ReactNode
  /** Before the title: the AI of a task, or where a session without its parent came from. */
  tag?: ReactNode
  /** After the title: the session in between, when a task was delegated further. */
  via?: ReactNode
  /** The same in words, for the tooltip. */
  detail?: string
  child: boolean
}

function relationSlots(session: LogicalSession, root?: LogicalSession): SessionRowSlots {
  const { row, parent, orphan, branch } = session
  const { relation } = row
  const line = session.segments.map((node) => node.relation?.label).join(' → ')
  const detail = [
    root && parent && '由「' + parent.row.title + '」派生给 ' + relation?.label,
    orphan && orphanText(orphan),
    branch && '从较早一段继续的分支',
    session.segments.length > 1 && '接手 ' + line,
    relation?.worktree && 'worktree ' + relation.worktree,
  ]
    .filter(Boolean)
    .join(' · ')
  const { relation: direct } = parent?.row ?? {}
  const via = root && parent !== root && direct ? shortName(direct) : undefined
  return {
    child: !!root,
    detail: detail || undefined,
    tag: root ? (
      relation && <HarnessTag relation={relation} />
    ) : orphan ? (
      <span className="session-origin-tag" title={orphanText(orphan)}>
        派生
      </span>
    ) : branch ? (
      <span className="session-origin-tag" title="从较早一段继续的分支">
        分支
      </span>
    ) : undefined,
    via: via && (
      <span className="session-via-tag" title={'由 ' + via + ' 再次派生'}>
        ↳ {via}
      </span>
    ),
  }
}

/** A session and, one level in, everything delegated below it. The lists only draw the rows. */
export function SessionGroupView<T extends SessionNode>({
  group,
  render,
}: {
  /** `open` is set while a filter shows matching tasks. */
  group: SessionGroup<T> & { open?: boolean }
  render: (session: LogicalSession<T>, slots: SessionRowSlots) => ReactNode
}): React.ReactElement {
  const { root, children, open } = group
  const chosen = useSessionGroupExpansion((state) => state.expanded[root.key])
  const own = relationSlots(root)
  if (!children.length) return <>{render(root, own)}</>
  const shown = open || (chosen ?? opensByDefault(group))
  const toggle = () => useSessionGroupExpansion.getState().setExpanded(root.key, !shown)
  const { badge, text, detail } = delegationSummary(children)
  const Icon = shown ? IconChevronDown : IconChevronRight
  return (
    <div className="session-group" role="group" aria-label={root.row.title}>
      {render(root, {
        ...own,
        caret: (
          <button
            type="button"
            className="session-group-caret"
            aria-expanded={shown}
            aria-label={(shown ? '收起' : '展开') + '派生子任务'}
            title={(shown ? '收起' : '展开') + '派生子任务 · ' + detail}
            disabled={open}
            onClick={toggle}
          >
            <Icon size={12} />
          </button>
        ),
        summary: !shown && (
          <button
            type="button"
            className={'session-group-summary ' + (badge ? BADGE_CLASS[badge] : '')}
            title={detail + ' · 点击展开'}
            aria-label={detail + '，展开'}
            onClick={toggle}
          >
            {text}
          </button>
        ),
      })}
      {shown && (
        <div className="session-group-children">
          {children.map((child) => (
            <div key={child.key}>{render(child, relationSlots(child, root))}</div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Fold control and summary around the taller rows of the right-hand lists. */
export function SessionListRow({
  slots: { caret, summary },
  children,
}: {
  slots: SessionRowSlots
  children: ReactNode
}): React.ReactElement {
  if (!caret) return <>{children}</>
  return (
    <div className="session-list-parent">
      {caret}
      <div>{children}</div>
      {summary}
    </div>
  )
}
