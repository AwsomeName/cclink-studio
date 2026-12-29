import {
  codexHostNodes,
  harnessLabel,
  removeCodexHostSession,
  setCodexHostSessionArchived,
} from './codexhost-session-nodes'
import type { SessionBadge } from '../agent-conversations/session-groups'
import { ProjectSessionList } from '../agent-conversations/project-session-list'
import { pinnedSessionIds, useClearArchivedMarks } from '../agent-conversations/session-pins'
import { activeTabSessionId, useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useEffect, useMemo, useState } from 'react'
import {
  CODEXHOST_ORIGIN_LABEL,
  type CodexHostSessionSummary,
  type CodexHostWorkspaceSessions,
} from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { openCodexHostSession } from '../context-actions/domains/codexhost-thread-context-actions'
import { useToastStore } from '../../components/common/Toast'
import { sessionRowActions } from '../agent-conversations/local-session-sidebar'
import { useWorkspaceEntry } from './CodexHostAgentPanel'
import { useCodexHostSessionStore, type CodexHostSessionActivity } from './codexhost-session-store'

/** Where the session was started if that was not in this Studio. */
const sourceLabel = (session: CodexHostSessionSummary) =>
  session.origin && session.origin !== 'studio'
    ? `来自 ${CODEXHOST_ORIGIN_LABEL[session.origin]}`
    : undefined

/** Every user session of this project on that computer (ADR 0058), as list rows. */
export function useCodexHostSessionRows(workspaceRef: RemoteWorkspaceRef) {
  const { entry, link } = useWorkspaceEntry(workspaceRef)
  const activities = useCodexHostSessionStore((state) => state.activities)
  const seenTurns = useCodexHostSessionStore((state) => state.seenTurns)
  const activeTab = useTabStore((state) => activeTabSessionId(state, workspaceRef))
  const pendingActions = useCodexHostSessionStore((state) => state.pendingActions)
  const rows = codexHostNodes(
    entry?.data?.sessions ?? [],
    { activities, seenTurns, pendingActions },
    link,
    entry?.selectedSessionId,
    activeTab,
  ).map((node) => {
    const { session, activity } = node
    const text = [
      session.title,
      session.annotation,
      activity?.preview,
      harnessLabel(session),
      sourceLabel(session),
    ]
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
  useClearArchivedMarks(workspaceRef, archived)
  // Pins restored after the first read still have to reach the list.
  const pins = useUIStore((state) => state.sessionPins)
  const listedIds = new Set(sessions?.map((session) => session.id))
  const missingPins = sessions
    ? pinnedSessionIds(workspaceRef, pins)
        .filter((id) => !listedIds.has(id))
        .join('\n')
    : ''
  const workspaceKey = workspaceRefKey(workspaceRef)
  useEffect(() => {
    if (missingPins) void useCodexHostSessionStore.getState().loadWorkspace(workspaceRef, true)
    // The key names the project; a new ref object for the same one is no reason to read again.
  }, [missingPins, workspaceKey])
  return {
    rows,
    loaded: Boolean(entry?.data),
    error: entry?.error,
    notice: listNotice(entry?.data),
    hasMore: entry?.data?.hasMore === true,
    machineName: entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost',
  }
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

/** The right-hand「项目会话列表」of a CodexHost workspace. */
export function CodexHostSessionsList({
  workspaceRef,
}: {
  workspaceRef: RemoteWorkspaceRef
}): React.ReactElement {
  const { rows, loaded, error, notice, hasMore, machineName } =
    useCodexHostSessionRows(workspaceRef)
  return (
    <ProjectSessionList
      workspaceRef={workspaceRef}
      searchHint="搜索项目会话标题、标注或摘要"
      rows={rows}
      loading={!loaded}
      error={error}
      notice={notice}
      more={hasMore && <LoadMoreSessions workspaceRef={workspaceRef} />}
      describe={({ row: { session, activity, actions }, badge }) => ({
        annotation: session.annotation,
        preview: [sourceLabel(session), session.annotation || activity?.preview]
          .filter(Boolean)
          .join(' · '),
        status: failure(activity, badge),
        removal: {
          label: '从 Studio 移除',
          question: `从 Studio 移除「${session.title}」？`,
          consequence: `对话仍保留在 ${machineName} 的 CodexHost 里，但 Studio 不再显示它，也不能在 Studio 里恢复。只想收起请用归档。`,
          confirm: '确认移除',
          done: '会话已从 Studio 移除',
        },
        onOpen: () => openCodexHostSession({ source: 'toolbar', target: actions.target }),
        onRename: (title, annotation) =>
          useCodexHostSessionStore
            .getState()
            .updateSession({ sessionId: session.id, title, annotation }),
        onArchive: () => setCodexHostSessionArchived(workspaceRef, session.id, true),
        onRestore: () => setCodexHostSessionArchived(workspaceRef, session.id, false),
        onDelete: () => removeCodexHostSession(workspaceRef, session.id),
      })}
    />
  )
}

/** What only CodexHost can report; the shared list shows running, waiting and idle itself. */
function failure(
  activity: CodexHostSessionActivity | undefined,
  badge: SessionBadge,
): { kind: 'error'; label: string } | undefined {
  if (activity?.removed) return { kind: 'error', label: '远端已删除' }
  if (badge === '待确认' || badge === '运行中') return undefined
  if (activity?.state === 'failed') return { kind: 'error', label: '执行失败' }
  if (activity?.state === 'unknown') return { kind: 'error', label: '结果未知' }
  return undefined
}
