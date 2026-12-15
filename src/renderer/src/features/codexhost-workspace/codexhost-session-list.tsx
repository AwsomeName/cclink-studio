import { useState } from 'react'
import { CODEXHOST_HARNESS_LABEL, type CodexHostSessionSummary } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { IconSearch } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useUIStore } from '../../stores/ui-store'
import { ManagedSessionRow, sessionRowActions } from '../agent-conversations/local-session-sidebar'
import {
  formatRelativeSessionTime,
  SessionSidebarRow,
  type SessionSidebarStatusKind,
} from '../agent-conversations/session-sidebar-primitives'
import { useWorkspaceEntry } from './CodexHostAgentPanel'
import {
  codexHostActivityBadge,
  useCodexHostSessionStore,
  type CodexHostSessionActivity,
} from './codexhost-session-store'

const harnessLabel = (session: CodexHostSessionSummary): string =>
  session.harnessName ??
  (Object.hasOwn(CODEXHOST_HARNESS_LABEL, session.harness)
    ? CODEXHOST_HARNESS_LABEL[session.harness]!
    : session.harness)

/** Sessions Studio created in a CodexHost workspace (ADR 0045 §3), as list rows. */
export function useCodexHostSessionRows(workspaceRef: RemoteWorkspaceRef) {
  const { entry, link } = useWorkspaceEntry(workspaceRef)
  const activities = useCodexHostSessionStore((state) => state.activities)
  const seenTurns = useCodexHostSessionStore((state) => state.seenTurns)
  const rows = (entry?.data?.sessions ?? []).map((session) => {
    const activity = activities[session.id]
    const text = [session.title, session.annotation, activity?.preview, harnessLabel(session)]
      .join(' ')
      .toLowerCase()
    return {
      id: session.id,
      session,
      activity,
      badge: session.archivedAt
        ? null
        : codexHostActivityBadge(activity, seenTurns[session.id], link),
      active: entry?.selectedSessionId === session.id,
      matches: (query: string) => text.includes(query.trim().toLowerCase()),
      actions: sessionRowActions({
        kind: 'codexhost-thread',
        workspaceKey: workspaceRefKey(workspaceRef)!,
        sessionId: session.id,
      }),
      async open(reveal?: () => void) {
        const store = useCodexHostSessionStore.getState()
        try {
          if (session.archivedAt)
            await store.updateSession({ sessionId: session.id, archived: false })
        } catch (error) {
          useToastStore
            .getState()
            .show(
              '恢复会话失败：' + (error instanceof Error ? error.message : String(error)),
              'error',
            )
          return
        }
        store.select(workspaceRef, session.id)
        reveal?.()
        useUIStore.getState().showAgentChat()
      },
    }
  })
  return {
    rows,
    loaded: Boolean(entry?.data),
    error: entry?.error,
    machineName: entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost',
  }
}

/** The right-hand「项目会话列表」of a CodexHost workspace: same rows and tools as a local project. */
export function CodexHostSessionsList({
  workspaceRef,
  archivedOnly = false,
}: {
  workspaceRef: RemoteWorkspaceRef
  archivedOnly?: boolean
}): React.ReactElement {
  const { rows, loaded, error, machineName } = useCodexHostSessionRows(workspaceRef)
  const [query, setQuery] = useState('')
  const visible = rows
    .filter((row) => Boolean(row.session.archivedAt) === archivedOnly && row.matches(query))
    .sort((a, b) => b.session.createdAt - a.session.createdAt)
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
      {visible.map(({ session, activity, badge, active, actions, open }) => {
        const status = rowStatus(activity, badge, active, archivedOnly)
        const { updateSession, removeSession } = useCodexHostSessionStore.getState()
        return (
          <ManagedSessionRow
            key={session.id}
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
            onArchive={() => updateSession({ sessionId: session.id, archived: true })}
            onRestore={
              archivedOnly
                ? () => updateSession({ sessionId: session.id, archived: false })
                : undefined
            }
            onDelete={() => removeSession(session.id)}
          >
            <SessionSidebarRow
              title={session.title}
              conversationId={session.id}
              {...actions.rowProps}
              statusKind={status.kind}
              active={active}
              muted={archivedOnly}
              time={formatRelativeSessionTime(session.updatedAt)}
              preview={[badge, harnessLabel(session), session.annotation || activity?.preview]
                .filter(Boolean)
                .join(' · ')}
              compactStatus={status.label}
              meta={harnessLabel(session)}
              onOpen={() => void open()}
            />
          </ManagedSessionRow>
        )
      })}
      {!visible.length && !error && (
        <div className="project-panel-empty">
          {!loaded
            ? '正在加载会话…'
            : query.trim()
              ? '没有匹配的会话'
              : archivedOnly
                ? '暂无已归档会话'
                : '当前工作空间暂无会话'}
        </div>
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
