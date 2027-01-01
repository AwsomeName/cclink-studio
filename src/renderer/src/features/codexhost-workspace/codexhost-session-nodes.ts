import { remoteScopes, remoteTitle } from '../remote-session/project-session-bindings'
import {
  CODEXHOST_HARNESS_LABEL,
  type CodexHostLinkState,
  type CodexHostSessionSummary,
} from '@shared/codexhost-session'
import type { ProjectActivityItem } from '../agent-conversations/project-activity'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { sessionPinKey } from '../agent-conversations/session-pins'
import { activeTabSessionId, useTabStore } from '../../stores/tab-store'
import {
  projectSessions,
  type LogicalSession,
  type SessionNode,
  type SessionProjection,
  type SessionRelation,
} from '../agent-conversations/session-groups'
import { sessionSortTime } from '../agent-conversations/session-order'
import {
  codexHostActivityBadge,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
  type CodexHostSessionActivity,
} from './codexhost-session-store'

/** CodexHost facts for the shared session model; grouping itself lives in `session-groups`. */

export const harnessLabel = (session: CodexHostSessionSummary): string =>
  session.harnessName ??
  (Object.hasOwn(CODEXHOST_HARNESS_LABEL, session.harness)
    ? CODEXHOST_HARNESS_LABEL[session.harness]!
    : session.harness)

export function codexHostRelation(session: CodexHostSessionSummary): SessionRelation {
  return {
    scope: JSON.stringify([session.machineId, session.workspacePath]),
    harness: session.harness,
    label: harnessLabel(session),
    harnessSource: 'CodexHost',
    handoff: session.handoffUnavailable ? undefined : session.handoff,
    delegation: session.delegation,
    worktree: session.worktree,
  }
}

export interface CodexHostNode extends SessionNode {
  session: CodexHostSessionSummary
  activity?: CodexHostSessionActivity
  pendingAction?: boolean
}

type HostState = ReturnType<typeof useCodexHostSessionStore.getState>

export function codexHostNodes(
  sessions: readonly CodexHostSessionSummary[],
  {
    activities,
    seenTurns,
    pendingActions,
  }: Pick<HostState, 'activities' | 'seenTurns'> & Partial<Pick<HostState, 'pendingActions'>>,
  link: CodexHostLinkState,
  selectedId?: string | null,
  tabId?: string,
  ref?: RemoteWorkspaceRef,
): CodexHostNode[] {
  const scopes = ref && remoteScopes(ref)
  return sessions.map((session) => {
    const activity = activities[session.id]
    const title = ref && remoteTitle(ref, scopes?.get(session.id))
    if (title) session = { ...session, title }
    return {
      id: session.id,
      session,
      activity,
      title: session.title,
      archived: !!session.archivedAt,
      badge: session.archivedAt
        ? null
        : codexHostActivityBadge(activity, seenTurns[session.id], link),
      active: selectedId === session.id,
      activeTab: tabId === session.id,
      pendingAction: Boolean(pendingActions?.[session.id]),
      sortedAt: sessionSortTime(session, !!session.archivedAt, activity?.lastUserAt),
      updatedAt: session.updatedAt,
      relation: { ...codexHostRelation(session), lastUserAt: activity?.lastUserAt },
    }
  })
}

export function projectCodexHostSessions(
  ref: RemoteWorkspaceRef,
  nodes: CodexHostNode[],
  marks: Record<string, number>,
) {
  return projectSessions(
    nodes.map((node) => ({ ...node, independentAt: marks[sessionPinKey(ref, node.id)] })),
  )
}

/** The same projection the lists show, for commands that run outside a component. */
export function currentCodexHostSessions(
  ref: RemoteWorkspaceRef,
): SessionProjection<CodexHostNode> {
  const state = useCodexHostSessionStore.getState()
  const entry = codexHostWorkspaceEntry(state, ref)
  return projectCodexHostSessions(
    ref,
    codexHostNodes(
      entry?.data?.sessions ?? [],
      state,
      state.links[ref.endpointId] ?? entry?.data?.link ?? 'idle',
      entry?.selectedSessionId,
      activeTabSessionId(useTabStore.getState(), ref),
      ref,
    ),
    useUIStore.getState().independentSessions,
  )
}

/** The whole conversation a list row stands for: `id` is where it goes on. */
function segmentsOf(ref: RemoteWorkspaceRef, id: string): string[] {
  const owner = currentCodexHostSessions(ref).ownerOf(id)
  return owner?.row.id === id ? owner.segments.map((node) => node.id) : [id]
}

/**
 * Archives or restores every segment and returns the ones that changed. The segment the row
 * shows decides where the conversation is listed, so it goes last into the archive and first out:
 * a failure in between leaves one row in its old place.
 */
export async function setCodexHostSessionArchived(
  ref: RemoteWorkspaceRef,
  id: string,
  archived: boolean,
  only: string[] = segmentsOf(ref, id),
  onChanged?: (id: string) => void,
): Promise<string[]> {
  const { updateSession } = useCodexHostSessionStore.getState()
  const listed = new Map(
    codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)?.data?.sessions.map(
      (session) => [session.id, session],
    ),
  )
  const wanted = only.filter((segment) => {
    const session = listed.get(segment)
    return session && !!session.archivedAt !== archived
  })
  for (const sessionId of archived ? wanted : [...wanted].reverse()) {
    await updateSession({ sessionId, archived })
    onChanged?.(sessionId)
  }
  return wanted
}

/** Hides every segment in Studio; earlier ones first, or they would come back as rows. */
export async function removeCodexHostSession(ref: RemoteWorkspaceRef, id: string): Promise<void> {
  for (const segment of segmentsOf(ref, id))
    await useCodexHostSessionStore.getState().removeSession(segment)
}

export type CodexHostLogicalSession = LogicalSession<CodexHostNode>

export function* codexHostProjectActivity(
  state: Pick<HostState, 'workspaces' | 'activities' | 'seenTurns' | 'links'>,
  refs: readonly RemoteWorkspaceRef[],
): Generator<ProjectActivityItem> {
  for (const ref of refs) {
    if (ref.transport !== 'codexhost') continue
    const data = codexHostWorkspaceEntry(state, ref)?.data
    if (!data) continue
    const workspaceKey = workspaceRefKey(ref)!
    const link = state.links[ref.endpointId] ?? data.link
    const rows = data.sessions.filter(
      (row) => !row.archivedAt && !state.activities[row.id]?.removed,
    )
    // Only the visible continuation can clear an unread result. Keep older live alerts.
    const projection = rows.some((row) => row.handoff)
      ? projectSessions(codexHostNodes(rows, state, link))
      : undefined
    for (const row of rows) {
      const badge = codexHostActivityBadge(
        state.activities[row.id],
        state.seenTurns[row.id] ?? row.seenTurnId,
        link,
      )
      if (!badge) continue
      const owner = projection?.ownerOf(row.id)
      yield {
        workspaceKey,
        running: badge !== '新完成',
        waiting: badge === '待确认',
        unread: badge === '新完成' && (!owner || owner.row.id === row.id),
        primary:
          !row.delegation &&
          !row.studioDelegated &&
          !row.branch &&
          !owner?.branch &&
          !owner?.segments.some(
            ({ session }) => session.delegation || session.studioDelegated || session.branch,
          ),
      }
    }
  }
}
