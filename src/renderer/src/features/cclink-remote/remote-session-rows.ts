import { remoteScopes, remoteTitle } from '../remote-session/project-session-bindings'
import { useMemo } from 'react'
import { useClearArchivedMarks } from '../agent-conversations/session-pins'
import { lastUserMessageAt, sessionSortTime } from '../agent-conversations/session-order'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import type { CclinkRemoteSession } from '@shared/cclink'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore, type CclinkState } from '../../stores/cclink-store'
import { needsApproval } from './remote-control-state'
import { findReplyableRemoteQuestion } from './remote-question-state'
import type { ProjectActivityItem } from '../agent-conversations/project-activity'
import { deviceAvailable, remoteAgentComposerKey } from './remote-message-queue-state'

export function remoteThreadTargetFor(ref: RemoteWorkspaceRef, sessionId: string) {
  return {
    kind: 'remote-thread' as const,
    workspaceKey: workspaceRefKey(ref)!,
    sessionId,
    ref,
  }
}

export function remoteSessionBadge(
  state: Pick<CclinkState, 'messages' | 'remoteMessageQueues'>,
  ref: RemoteWorkspaceRef,
  session: CclinkRemoteSession,
) {
  if (session.status === 'archived') return null
  const queue = state.remoteMessageQueues[remoteAgentComposerKey(ref, session.id)]
  if (session.status !== 'active' && !queue?.awaitingCompletion && !queue?.dispatchId) return null
  const messages = state.messages[remoteAgentComposerKey(ref, session.id)] ?? []
  return messages.some(needsApproval) || findReplyableRemoteQuestion(messages)
    ? ('待确认' as const)
    : ('运行中' as const)
}

/** Left and right lists share the same scope, search terms and remote lifecycle projection. */
export function useRemoteSessionRows(ref: RemoteWorkspaceRef) {
  const sessions = useCclinkStore((s) => s.sessions)
  const selected = useCclinkStore((s) => s.selectedSessionId)
  const loading = useCclinkStore((s) => s.loading)
  const error = useCclinkStore((s) => s.error)
  const messages = useCclinkStore((s) => s.messages)
  const remoteMessageQueues = useCclinkStore((s) => s.remoteMessageQueues)
  const controls = useCclinkStore((s) => s.remoteControls)
  const scoped = useMemo(
    () => sessions.filter((s) => sessionMatchesRemoteWorkspace(s, ref)),
    [sessions, ref],
  )
  const archivedSessions = useMemo(() => scoped.filter((s) => s.status === 'archived'), [scoped])
  useClearArchivedMarks(ref, archivedSessions)
  const account = useCclinkStore((s) => s.session.user?.id)
  const scopes = remoteScopes(ref, account)
  const rows = scoped.map((session) => {
    const name = remoteTitle(ref, scopes.get(session.id))
    if (name) session = { ...session, name }
    const badge = remoteSessionBadge({ messages, remoteMessageQueues }, ref, session)
    const archived = session.status === 'archived'
    const text = [
      session.name,
      session.workspacePath,
      session.serverId,
      archived ? '已归档 archived' : badge ? '响应中 active' : '空闲 idle',
      badge,
      ref.endpointName,
    ]
      .join(' ')
      .toLocaleLowerCase()
    return {
      session,
      id: session.id,
      title: session.name,
      sortedAt: sessionSortTime(
        session,
        archived,
        lastUserMessageAt(messages[remoteAgentComposerKey(ref, session.id)]),
      ),
      updatedAt: session.updatedAt,
      active: selected === session.id,
      badge,
      archived,
      stopping: !!controls[remoteAgentComposerKey(ref, session.id)]?.submitting,
      matches: (query: string) => text.includes(query.trim().toLocaleLowerCase()),
    }
  })
  return { rows, loading, error }
}

export function* cclinkProjectActivity(
  state: CclinkState,
  refs: readonly RemoteWorkspaceRef[],
): Generator<ProjectActivityItem> {
  for (const ref of refs) {
    if (ref.transport !== 'cclink' || !deviceAvailable(state, ref)) continue
    for (const session of state.sessions) {
      if (!sessionMatchesRemoteWorkspace(session, ref)) continue
      const badge = remoteSessionBadge(state, ref, session)
      if (badge)
        yield {
          workspaceKey: workspaceRefKey(ref)!,
          running: true,
          waiting: badge === '待确认',
          unread: false,
          primary: true,
        }
    }
  }
}
