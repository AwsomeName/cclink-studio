import {
  codexHostNodes,
  harnessLabel,
  removeCodexHostSession,
  setCodexHostSessionArchived,
} from './codexhost-session-nodes'
import {
  countBadges,
  filterSessionGroups,
  projectSessions,
} from '../agent-conversations/session-groups'
import { SessionGroupView, SessionListRow } from '../agent-conversations/session-group-view'
import { useClearArchivedPins, useSessionPins } from '../agent-conversations/session-pins'
import { useMemo, useState } from 'react'
import {
  CODEXHOST_ORIGIN_LABEL,
  type CodexHostSessionSummary,
  type CodexHostWorkspaceSessions,
} from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { IconSearch } from '../../components/common/Icons'
import { openCodexHostSession } from '../context-actions/domains/codexhost-thread-context-actions'
import { useToastStore } from '../../components/common/Toast'
import type { SessionActivityFilter } from '../../stores/ui-store'
import { ManagedSessionRow, sessionRowActions } from '../agent-conversations/local-session-sidebar'
import {
  formatRelativeSessionTime,
  SessionSidebarRow,
  type SessionSidebarStatusKind,
} from '../agent-conversations/session-sidebar-primitives'
import { useWorkspaceEntry } from './CodexHostAgentPanel'
import {
  codexHostWorkspaceEntry,
  codexHostActivityBadge,
  useCodexHostSessionStore,
  type CodexHostSessionActivity,
} from './codexhost-session-store'

/** Which AI, and where the session was started if that was not in this Studio. */
const sourceLabel = (session: CodexHostSessionSummary): string =>
  session.origin && session.origin !== 'studio'
    ? `${harnessLabel(session)} · 来自 ${CODEXHOST_ORIGIN_LABEL[session.origin]}`
    : harnessLabel(session)

/** Every user session of this project on that computer (ADR 0058), as list rows. */
export function useCodexHostSessionRows(workspaceRef: RemoteWorkspaceRef) {
  const { entry, link } = useWorkspaceEntry(workspaceRef)
  const activities = useCodexHostSessionStore((state) => state.activities)
  const seenTurns = useCodexHostSessionStore((state) => state.seenTurns)
  const rows = codexHostNodes(
    entry?.data?.sessions ?? [],
    { activities, seenTurns },
    link,
    entry?.selectedSessionId,
  ).map((node) => {
    const { session, activity } = node
    const text = [session.title, session.annotation, activity?.preview, sourceLabel(session)]
      .join(' ')
      .toLowerCase()
    return {
      ...node,
      matches: (query: string) => text.includes(query.trim().toLowerCase()),
      actions: sessionRowActions({
        kind: 'codexhost-thread',
        turnId: activity?.turnId,
        epoch: activity?.epoch,
        workspaceKey: workspaceRefKey(workspaceRef)!,
        sessionId: session.id,
      }),
    }
  })
  const sessions = entry?.data?.sessions
  const archived = useMemo(
    () => sessions?.filter((session) => session.archivedAt) ?? [],
    [sessions],
  )
  useClearArchivedPins(workspaceRef, archived)
  return {
    rows,
    loaded: Boolean(entry?.data),
    error: entry?.error,
    notice: listNotice(entry?.data),
    hasMore: entry?.data?.hasMore === true,
    machineName: entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost',
  }
}

/**
 * How many other sessions of the project need the user, run, or just ended (as local projects),
 * and how many rows the archive has. A conversation counts once, whatever AIs it went through.
 */
export function useCodexHostActivityCounts(
  workspaceRef: RemoteWorkspaceRef | null,
): Record<SessionActivityFilter | 'archived', number> {
  const entry = useCodexHostSessionStore((state) =>
    workspaceRef ? codexHostWorkspaceEntry(state, workspaceRef) : undefined,
  )
  const link = useCodexHostSessionStore((state) =>
    workspaceRef ? state.links[workspaceRef.endpointId] : undefined,
  )
  const activities = useCodexHostSessionStore((state) => state.activities)
  const seenTurns = useCodexHostSessionStore((state) => state.seenTurns)
  return useMemo(() => {
    const { groups, sessions } = projectSessions(
      codexHostNodes(
        entry?.data?.sessions ?? [],
        { activities, seenTurns },
        link ?? entry?.data?.link ?? 'idle',
        entry?.selectedSessionId,
      ),
    )
    return {
      ...countBadges(sessions.filter((session) => !session.archived && !session.active)),
      archived: groups.filter((group) => group.root.archived).length,
    }
  }, [entry, link, activities, seenTurns])
}

function listNotice(data: CodexHostWorkspaceSessions | undefined): string | undefined {
  if (!data) return undefined
  if (data.listError) return `会话列表未能更新：${data.listError}`
  return data.cached && data.sessions.length ? '显示的是上次同步的会话列表' : undefined
}

/** Shown under a session list while that computer has older sessions. */
export function LoadMoreSessions({
  workspaceRef,
}: {
  workspaceRef: RemoteWorkspaceRef
}): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const load = async (): Promise<void> => {
    setBusy(true)
    try {
      await useCodexHostSessionStore.getState().loadMore(workspaceRef)
    } catch (error) {
      useToastStore
        .getState()
        .show(
          '加载更早的会话失败：' + (error instanceof Error ? error.message : String(error)),
          'error',
        )
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      className="codexhost-load-more"
      disabled={busy}
      onClick={() => void load()}
    >
      {busy ? '正在加载…' : '加载更早的会话'}
    </button>
  )
}

/** The right-hand「项目会话列表」of a CodexHost workspace: same rows and tools as a local project. */
export function CodexHostSessionsList({
  workspaceRef,
  archivedOnly = false,
  activityFilter = null,
}: {
  workspaceRef: RemoteWorkspaceRef
  archivedOnly?: boolean
  activityFilter?: SessionActivityFilter | null
}): React.ReactElement {
  const { rows, loaded, error, notice, hasMore, machineName } =
    useCodexHostSessionRows(workspaceRef)
  const [query, setQuery] = useState('')
  const pins = useSessionPins(workspaceRef)
  const listed = projectSessions(
    rows.map((row) => ({ ...row, pinOrder: row.archived ? 0 : pins.order(row) })),
  ).groups.filter((group) => group.root.archived === (archivedOnly && !activityFilter))
  const visible =
    activityFilter || query.trim()
      ? filterSessionGroups(
          listed,
          (session) =>
            (!activityFilter || (session.badge === activityFilter && !session.active)) &&
            session.segments.some((row) => row.matches(query)),
        )
      : listed
  return (
    <div className="sidebar-section">
      <label className="session-sidebar-search" title="搜索项目会话标题、标注或摘要">
        <IconSearch size={13} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索项目会话"
        />
      </label>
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
          render={(logical, slots) => {
            const { row, badge, active, sortedAt, pinOrder } = logical
            const { session, activity, actions } = row
            const status = rowStatus(activity, badge, active, archivedOnly)
            const { updateSession } = useCodexHostSessionStore.getState()
            return (
              <SessionListRow key={session.id} slots={slots}>
                <ManagedSessionRow
                  sessionId={session.id}
                  title={session.title}
                  annotation={session.annotation}
                  busy={badge === '运行中' || badge === '待确认'}
                  removal={{
                    label: '从 Studio 移除',
                    question: `从 Studio 移除「${session.title}」？`,
                    consequence: `对话仍保留在 ${machineName} 的 CodexHost 里，但 Studio 不再显示它，也不能在 Studio 里恢复。只想收起请用归档。`,
                    confirm: '确认移除',
                    done: '会话已从 Studio 移除',
                  }}
                  onRename={(title, annotation) =>
                    updateSession({ sessionId: session.id, title, annotation })
                  }
                  onArchive={() => setCodexHostSessionArchived(workspaceRef, session.id, true)}
                  onRestore={
                    archivedOnly
                      ? () => setCodexHostSessionArchived(workspaceRef, session.id, false)
                      : undefined
                  }
                  onDelete={() => removeCodexHostSession(workspaceRef, session.id)}
                >
                  <SessionSidebarRow
                    title={session.title}
                    titleTag={slots.tag}
                    titleSuffix={slots.via}
                    rowTitle={[session.title, slots.detail].filter(Boolean).join(' · ')}
                    conversationId={session.id}
                    pinned={!!pinOrder}
                    {...actions.rowProps}
                    statusKind={status.kind}
                    active={active}
                    muted={archivedOnly}
                    time={formatRelativeSessionTime(
                      badge === '新完成' ? session.updatedAt : sortedAt,
                    )}
                    preview={[badge, sourceLabel(session), session.annotation || activity?.preview]
                      .filter(Boolean)
                      .join(' · ')}
                    compactStatus={status.label}
                    meta={harnessLabel(session)}
                    onOpen={async () => {
                      try {
                        await openCodexHostSession({ source: 'toolbar', target: actions.target })
                      } catch (error) {
                        useToastStore
                          .getState()
                          .show(error instanceof Error ? error.message : '打开会话失败', 'error')
                      }
                    }}
                  />
                </ManagedSessionRow>
              </SessionListRow>
            )
          }}
        />
      ))}
      {!visible.length && !error && (
        <div className="project-panel-empty">
          {!loaded
            ? '正在加载会话…'
            : query.trim()
              ? '没有匹配的会话'
              : activityFilter
                ? `暂无${activityFilter}会话`
                : archivedOnly
                  ? '暂无已归档会话'
                  : '当前工作空间暂无会话'}
        </div>
      )}
      {hasMore && !archivedOnly && !activityFilter && (
        <LoadMoreSessions workspaceRef={workspaceRef} />
      )}
    </div>
  )
}

function rowStatus(
  activity: CodexHostSessionActivity | undefined,
  badge: ReturnType<typeof codexHostActivityBadge>,
  active: boolean,
  archived: boolean,
): { kind: SessionSidebarStatusKind; label?: string } {
  if (archived) return { kind: 'closed' }
  if (activity?.removed) return { kind: 'error', label: '远端已删除' }
  if (badge === '待确认' || badge === '运行中') return { kind: 'running', label: badge }
  if (activity?.state === 'failed') return { kind: 'error', label: '执行失败' }
  if (activity?.state === 'unknown') return { kind: 'error', label: '结果未知' }
  return { kind: active ? 'active' : 'idle' }
}
