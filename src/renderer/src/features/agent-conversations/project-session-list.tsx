import { DeleteArchivedSessionsButton } from './delete-archived-sessions-button'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { IconSearch } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useUIStore, type SessionActivityFilter } from '../../stores/ui-store'
import type { SessionRowActions } from './local-session-sidebar'
import { ManagedSessionRow, type SessionRemoval } from './managed-session-row'
import {
  countBadges,
  filterSessionGroups,
  projectMarkedSessions,
  type LogicalSession,
  type SessionNode,
} from './session-groups'
import {
  sessionHarness,
  SessionGroupView,
  SessionListRow,
  type SessionRowSlots,
} from './session-group-view'
import { ArchiveReadSessionsButton } from './archive-read-sessions'
import { useSessionMarks } from './session-pins'
import {
  formatRelativeSessionTime,
  SessionSidebarRow,
  type SessionSidebarStatusKind,
} from './session-sidebar-primitives'

/** One session of the right-hand list, whichever store it lives in. */
export interface ProjectSessionRow extends SessionNode {
  hubSource?: string | null
  matches: (query: string) => boolean
  actions: SessionRowActions
}

/** What a backend shows and can do beyond the shared row. */
export interface ProjectSessionDetails {
  annotation?: string
  preview?: string
  /** Overrides the shared running, waiting and idle states. */
  status?: { kind: SessionSidebarStatusKind; label: string }
  activityTitle?: string
  meta?: string
  removal: SessionRemoval
  stopping?: boolean
  onStop?: () => unknown
  onOpen: () => unknown
  onRename?: (title: string, note: string) => unknown
  onArchive: () => unknown
  onRestore: () => unknown
  onDelete: () => unknown
}

const scrollPositions = new Map<string, number>()

/**
 * The right-hand「项目会话列表」for local, CodexHost and CCLink projects: scope filter, search,
 * grouping, rows and empty states. A backend supplies its rows and `describe`, nothing else.
 */
export function ProjectSessionList<T extends ProjectSessionRow>({
  workspaceRef,
  source,
  searchHint,
  rows,
  loading = false,
  error,
  notice,
  more,
  describe,
}: {
  workspaceRef: WorkspaceRef
  /** Project-hub source, whose list keeps its own scroll position. */
  source?: string
  searchHint: string
  rows: readonly T[]
  loading?: boolean
  error?: string | null
  notice?: string
  /** Below the current sessions, e.g. to load older ones. */
  more?: ReactNode
  describe: (session: LogicalSession<T>) => ProjectSessionDetails
}): React.ReactElement {
  const activityFilter = useUIStore((state) => state.sessionActivityFilter)
  const archivedOnly = useUIStore((state) => state.agentArchivedOnly) && !activityFilter
  const [query, setQuery] = useState('')
  const marks = useSessionMarks(workspaceRef, source)
  const scroll = useRef<HTMLDivElement>(null)
  const scrollKey = JSON.stringify([workspaceRefKey(workspaceRef), source])
  useLayoutEffect(() => {
    if (scroll.current)
      scroll.current.scrollTop = activityFilter ? 0 : (scrollPositions.get(scrollKey) ?? 0)
  }, [scrollKey, activityFilter])

  const { groups, sessions } = projectMarkedSessions(rows, marks)
  // The session on screen needs no reminder, so neither the count nor the filter includes it.
  const counts = countBadges(sessions.filter((session) => !session.archived && !session.active))
  const unarchivedGroups = groups.filter((group) => !group.root.archived)
  const archivedCount = groups.length - unarchivedGroups.length
  const listed = archivedOnly ? groups.filter((group) => group.root.archived) : unarchivedGroups
  const visible =
    activityFilter || query.trim()
      ? filterSessionGroups(
          listed,
          (session) =>
            (!activityFilter || (session.badge === activityFilter && !session.active)) &&
            session.segments.some((row) => row.matches(query)),
        )
      : listed
  const show = (filter: SessionActivityFilter | null, archived = false) => {
    useUIStore.getState().setAgentArchivedOnly(archived)
    useUIStore.getState().setSessionActivityFilter(filter)
  }

  return (
    <>
      <div className="agent-navigation-list-heading">
        <span>项目会话列表</span>
        {activityFilter ? (
          <>
            <span>
              {activityFilter} · {counts[activityFilter]}
            </span>
            <button type="button" onClick={() => show(null)}>
              查看全部
            </button>
          </>
        ) : (
          <div className="agent-list-heading-actions">
            <ArchiveReadSessionsButton
              groups={unarchivedGroups}
              className="agent-list-archive-read"
            />
            <div className="agent-list-filters" role="group" aria-label="会话范围">
              <button type="button" aria-pressed={!archivedOnly} onClick={() => show(null)}>
                全部
              </button>
              <button type="button" aria-pressed={archivedOnly} onClick={() => show(null, true)}>
                已归档 <span>{archivedCount}</span>
              </button>
            </div>
          </div>
        )}
      </div>
      <div
        className="agent-navigation-list-content"
        ref={scroll}
        onScroll={(event) => {
          if (!activityFilter && event.currentTarget.clientHeight > 0)
            scrollPositions.set(scrollKey, event.currentTarget.scrollTop)
        }}
      >
        <div className="sidebar-section">
          <label className="session-sidebar-search" title={searchHint}>
            <IconSearch size={13} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索项目会话"
            />
          </label>
          {archivedOnly && workspaceRef.kind === 'local' && (
            <DeleteArchivedSessionsButton workspace={workspaceRef} source={source} />
          )}
          {error && (
            <div role="alert" className="project-panel-empty">
              {error}
            </div>
          )}
          {notice && !error && (
            <div role="status" className="project-panel-empty">
              {notice}
            </div>
          )}
          {visible.map((group) => (
            <SessionGroupView
              key={group.root.key}
              group={group}
              keyFor={marks.keyFor}
              render={(session, slots) => (
                <ProjectSessionItem
                  key={session.row.id}
                  session={session}
                  slots={slots}
                  details={describe(session)}
                />
              )}
            />
          ))}
          {!visible.length && !error && (
            <div className="project-panel-empty">
              {loading
                ? '正在加载会话…'
                : query.trim()
                  ? '没有匹配的会话'
                  : activityFilter
                    ? `暂无其他${activityFilter}会话`
                    : archivedOnly
                      ? '暂无已归档会话'
                      : '当前工作空间暂无会话'}
            </div>
          )}
          {!archivedOnly && !activityFilter && more}
        </div>
      </div>
    </>
  )
}

function ProjectSessionItem({
  session: { row, badge, active, archived, sortedAt, pinOrder, segments },
  slots,
  details,
}: {
  session: LogicalSession<ProjectSessionRow>
  slots: SessionRowSlots
  details: ProjectSessionDetails
}): React.ReactElement {
  const opening = useRef(false)
  const ai = row.relation && sessionHarness(row.relation)
  const meta = [ai?.name, details.meta].filter(Boolean).join(' · ')
  const busy = badge === '运行中' || badge === '待确认'
  const status: { kind: SessionSidebarStatusKind; label?: string } = archived
    ? { kind: 'closed' }
    : (details.status ??
      (busy ? { kind: 'running', label: badge } : { kind: active ? 'active' : 'idle' }))
  const open = async (): Promise<void> => {
    if (opening.current) return
    opening.current = true
    try {
      await details.onOpen()
    } catch (error) {
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : '打开会话失败', 'error')
    } finally {
      opening.current = false
    }
  }
  return (
    <SessionListRow slots={slots}>
      <ManagedSessionRow
        sessionId={row.id}
        segmentIds={segments.map((node) => node.id)}
        hubSource={row.hubSource}
        title={row.title}
        annotation={details.annotation}
        busy={busy}
        removal={details.removal}
        stopping={details.stopping}
        onStop={details.onStop}
        onRename={details.onRename}
        onArchive={details.onArchive}
        onRestore={archived ? details.onRestore : undefined}
        onDelete={details.onDelete}
      >
        <SessionSidebarRow
          title={row.title}
          titleTag={slots.tag}
          titleSuffix={slots.via}
          rowTitle={[row.title, slots.detail].filter(Boolean).join(' · ')}
          conversationId={row.id}
          pinned={!!pinOrder}
          {...row.actions.rowProps}
          statusKind={status.kind}
          compactStatus={status.label}
          active={active}
          muted={archived}
          time={formatRelativeSessionTime(badge === '新完成' ? row.updatedAt : sortedAt)}
          preview={[badge, details.preview].filter(Boolean).join(' · ')}
          activityTitle={details.activityTitle}
          meta={ai || meta !== details.preview ? meta : undefined}
          metaTitle={[ai?.title, details.meta, details.activityTitle].filter(Boolean).join(' · ')}
          onOpen={() => void open()}
        />
      </ManagedSessionRow>
    </SessionListRow>
  )
}
