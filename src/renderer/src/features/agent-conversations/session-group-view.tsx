import type { ReactNode } from 'react'
import { create } from 'zustand'
import { IconChevronDown, IconChevronRight } from '../../components/common/Icons'
import {
  delegationSummary,
  independentText,
  orphanText,
  type LogicalSession,
  type SessionBranch,
  type SessionGroup,
  type SessionNode,
  type SessionRelation,
} from './session-groups'
import './session-groups.css'

let moveTimer: ReturnType<typeof setTimeout> | undefined

/** What the user folded or opened, by workspace, source and first segment id, shared by both lists. */
export const useSessionGroupExpansion = create<{
  expanded: Record<string, boolean>
  moved?: string
  markMoved: (key: string) => void
  setExpanded: (key: string, value: boolean) => void
}>((set) => ({
  expanded: {},
  markMoved: (key) => {
    clearTimeout(moveTimer)
    set({ moved: key })
    moveTimer = setTimeout(
      () => set((state) => (state.moved === key ? { moved: undefined } : state)),
      1200,
    )
  },
  setExpanded: (key, value) => set((state) => ({ expanded: { ...state.expanded, [key]: value } })),
}))

export const BADGE_CLASS = { 待确认: 'waiting', 运行中: 'running', 新完成: 'completed' } as const

type HarnessInfo = Pick<SessionRelation, 'harness' | 'label' | 'harnessSource'>

/** Keep the original harness for handoff matching. Only the tag distinguishes Studio API. */
export function sessionHarness({ harness, label, harnessSource }: HarnessInfo) {
  const title = harnessSource ? `${label} · ${harnessSource}` : label
  if (harness === 'claude-code' && label === 'Studio API' && !harnessSource)
    return { harness: 'studio-api', name: label, title }
  switch (harness) {
    case 'codex':
      return { harness, name: 'Codex', title }
    case 'claude-local':
    case 'claude-code':
      return { harness, name: 'Claude', title }
    case 'agy':
    case 'antigravity':
      return { harness, name: 'agy', title }
    case 'opencode':
      return { harness, name: 'OpenCode', title }
    default:
      return { harness, name: label, title }
  }
}

/** Which AI runs a delegated session. */
export function HarnessTag({ relation }: { relation: HarnessInfo }): React.ReactElement {
  const { harness, name, title } = sessionHarness(relation)
  return (
    <span className="session-harness-tag" data-harness={harness} title={title}>
      {name}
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

function relationSlots(session: LogicalSession): SessionRowSlots {
  const { row, parent, orphan, branch, depth } = session
  const { relation } = row
  const line = session.segments.map((node) => node.relation?.label).join(' → ')
  const detail = [
    parent && '由「' + parent.row.title + '」派生给 ' + relation?.label,
    orphan && orphanText(orphan),
    session.independent && independentText(session.independent),
    branch && '从较早一段继续的分支',
    session.segments.length > 1 && '接手 ' + line,
    relation?.worktree && 'worktree ' + relation.worktree,
  ]
    .filter(Boolean)
    .join(' · ')
  const { relation: direct } = parent?.row ?? {}
  return {
    child: !!parent,
    detail: detail || undefined,
    tag: parent ? (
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
    via:
      relation?.worktree || depth >= 3 ? (
        <>
          {relation?.worktree && (
            <span className="session-worktree-tag" title={relation.worktree}>
              worktree
            </span>
          )}
          {depth >= 3 && (
            <span
              className="session-via-tag"
              title={
                `第 ${depth + 1} 层任务 · 由 L${depth}` +
                (parent ? `「${parent.row.title}」` : '') +
                (direct ? ` (${sessionHarness(direct).name})` : '') +
                ' 再次派生'
              }
            >
              ↳ L{depth}
            </span>
          )}
        </>
      ) : undefined,
  }
}

/** Only roots and L2 branches can fold. Both use the same expansion state and controls. */
export function SessionGroupView<T extends SessionNode>({
  group,
  keyFor,
  render,
}: {
  group: (SessionGroup<T> & { open?: boolean }) | SessionBranch<T>
  keyFor: (id: string) => string
  render: (session: LogicalSession<T>, slots: SessionRowSlots) => ReactNode
}): React.ReactElement {
  const { children, open } = group
  const isRoot = 'root' in group
  const root = isRoot ? group.root : group.session
  const key = keyFor(root.key)
  const expanded = useSessionGroupExpansion((state) => state.expanded[key] === true)
  const own = relationSlots(root)
  if (!children.length) {
    const row = render(root, own)
    return isRoot ? <>{row}</> : <div className="session-node-leaf">{row}</div>
  }
  const shown = open || expanded
  const toggle = () => useSessionGroupExpansion.getState().setExpanded(key, !shown)
  const { badge, text, detail } = delegationSummary(children)
  const Icon = shown ? IconChevronDown : IconChevronRight
  return (
    <div
      className={isRoot ? 'session-group' : 'session-node-branch'}
      role="group"
      aria-label={root.row.title}
    >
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
        <div className={`session-group-children ${isRoot ? 'depth-1' : 'depth-2'}`}>
          {isRoot
            ? group.branches.map((branch) => (
                <SessionGroupView
                  key={branch.session.key}
                  group={branch}
                  keyFor={keyFor}
                  render={render}
                />
              ))
            : children.map((child) => (
                <div key={child.key}>{render(child, relationSlots(child))}</div>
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
