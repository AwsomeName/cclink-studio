import React, { useMemo, useState } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { isOwnerConversationId } from '@shared/owner/profile'
import { IconArchive } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useAgentStore } from '../../stores/agent-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useUIStore } from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import {
  codexHostActivityBadge,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import {
  currentCodexHostSessions,
  setCodexHostSessionArchived,
} from '../codexhost-workspace/codexhost-session-nodes'
import { remoteSessionBadge } from '../cclink-remote/remote-session-rows'
import {
  closeSessionTabs,
  offerBatchArchiveUndo,
  type BatchArchiveUndoEntry,
} from '../context-actions/domains/session-archive'
import type { SessionTarget } from '../context-actions/domains/session-menu'
import { conversationBusyStatus, unseenCompletionAt } from './conversation-state'
import {
  openConversationInWorkbench,
  openRemoteConversationInWorkbench,
} from './conversation-workbench'
import { conversationWorkspaceKey } from './conversation-workspace-state'
import type { SessionRowActions } from './local-session-sidebar'
import { selectedProjectConversation } from './project-conversations'
import type { LogicalSession, SessionGroup, SessionNode } from './session-groups'
import { sessionPinKey } from './session-pins'

export type ArchivableSessionNode = SessionNode & {
  actions: SessionRowActions
}

const inFlightWorkspaces = new Set<string>()

function isSessionReadArchivable(session: LogicalSession): boolean {
  return !session.archived && session.badge === null && !session.pinOrder && !session.active
}

export interface ReadArchivableGroup {
  root: SessionTarget
  children: SessionTarget[]
}

/**
 * Selects all unarchived read session groups that can be safely archived in one click.
 * Skips running, waiting, unread, pinned and currently active sessions.
 * Delegated groups are archived as a whole unit (children first, root last) so active/unread/pinned
 * sub-tasks are never orphaned.
 */
export function selectReadArchivableGroups<T extends ArchivableSessionNode>(
  groups: readonly SessionGroup<T>[],
): ReadArchivableGroup[] {
  const selected: ReadArchivableGroup[] = []
  for (const group of groups) {
    if (group.root.archived) continue
    if (
      !isSessionReadArchivable(group.root) ||
      !group.children.every((child) => isSessionReadArchivable(child))
    ) {
      continue
    }
    selected.push({
      root: group.root.row.actions.target,
      children: group.children.map((child) => child.row.actions.target),
    })
  }
  return selected
}

export function selectReadArchivableSessions<T extends ArchivableSessionNode>(
  groups: readonly SessionGroup<T>[],
): SessionTarget[] {
  return selectReadArchivableGroups(groups).flatMap((group) => [...group.children, group.root])
}

type SingleArchiveOutcome =
  | { status: 'archived'; undo: BatchArchiveUndoEntry; closedTab: boolean }
  | { status: 'skipped' }

async function archiveSingleReadTarget(
  workspace: WorkspaceTarget,
  target: SessionTarget,
): Promise<SingleArchiveOutcome> {
  if (target.kind === 'thread') {
    const state = useAgentStore.getState()
    const item = state.conversations[target.conversationId]
    if (
      !item ||
      item.archivedAt ||
      isOwnerConversationId(item.id) ||
      conversationWorkspaceKey(item) !== target.workspaceKey
    )
      return { status: 'skipped' }
    if (
      conversationBusyStatus(item, state.pendingConfirmations) ||
      unseenCompletionAt(item) ||
      selectedProjectConversation(state, workspace.ref, item.hubSource ?? undefined)?.id === item.id
    )
      return { status: 'skipped' }
    if (useUIStore.getState().sessionPins[sessionPinKey(workspace.ref, item.id, item.hubSource)])
      return { status: 'skipped' }

    const { id, updatedAt } = item
    await useAgentStore.getState().archiveConversation(id)
    const archivedAt = useAgentStore.getState().conversations[id]?.archivedAt
    if (!archivedAt) return { status: 'skipped' }
    const reopen = closeSessionTabs(target)
    return {
      status: 'archived',
      closedTab: Boolean(reopen),
      undo: {
        restore: () =>
          useAgentStore.getState().restoreArchivedConversation(id, {
            archivedAt,
            updatedAt,
            activate: false,
          }),
        reopen: reopen ? () => reopen(() => openConversationInWorkbench(id)) : undefined,
      },
    }
  }

  if (target.kind === 'codexhost-thread') {
    const ref = workspace.ref
    if (
      ref.kind !== 'remote' ||
      ref.transport !== 'codexhost' ||
      workspaceRefKey(ref) !== target.workspaceKey
    )
      return { status: 'skipped' }
    const store = useCodexHostSessionStore.getState()
    const entry = codexHostWorkspaceEntry(store, ref)
    const session = entry?.data?.sessions.find((item) => item.id === target.sessionId)
    if (!session || session.archivedAt) return { status: 'skipped' }
    const link = store.links[session.machineId] ?? entry?.data?.link ?? 'idle'
    const badge = codexHostActivityBadge(
      store.activities[session.id],
      store.seenTurns[session.id],
      link,
    )
    const logical = currentCodexHostSessions(ref).ownerOf(session.id)
    const whole = logical?.row.id === session.id ? logical : undefined
    const segmentIds = whole ? whole.segments.map((node) => node.id) : [session.id]
    const pins = useUIStore.getState().sessionPins
    if (
      badge !== null ||
      (whole && (whole.badge !== null || whole.active)) ||
      segmentIds.some(
        (id) => id === entry?.selectedSessionId || Boolean(pins[sessionPinKey(ref, id)]),
      )
    )
      return { status: 'skipped' }

    const archivedIds = await setCodexHostSessionArchived(ref, session.id, true)
    const latest = codexHostWorkspaceEntry(
      useCodexHostSessionStore.getState(),
      ref,
    )?.data?.sessions.find((item) => item.id === session.id)
    const stamp = latest?.archivedAt
    if (!stamp || !archivedIds.length) return { status: 'skipped' }
    return {
      status: 'archived',
      closedTab: false,
      undo: {
        restore: async () => {
          const current = codexHostWorkspaceEntry(
            useCodexHostSessionStore.getState(),
            ref,
          )?.data?.sessions.find((item) => item.id === session.id)
          if (current?.archivedAt !== stamp) throw new Error('归档记录已变化')
          await setCodexHostSessionArchived(ref, session.id, false, archivedIds)
        },
      },
    }
  }

  const ref = workspace.ref
  if (
    ref.kind !== 'remote' ||
    ref.transport !== 'cclink' ||
    workspaceRefKey(ref) !== target.workspaceKey ||
    !sameWorkspaceIdentity(ref, target.ref)
  )
    return { status: 'skipped' }
  const store = useCclinkStore.getState()
  const session = store.sessions.find(
    (item) => item.id === target.sessionId && sessionMatchesRemoteWorkspace(item, target.ref),
  )
  if (!session || session.status === 'archived') return { status: 'skipped' }
  if (
    remoteSessionBadge(store, ref, session) !== null ||
    store.selectedSessionId === session.id ||
    Boolean(useUIStore.getState().sessionPins[sessionPinKey(ref, session.id)])
  )
    return { status: 'skipped' }

  const userId = store.session.user?.id
  if (!(await store.setSessionArchived(session.id, true)))
    throw new Error(useCclinkStore.getState().error || '归档失败')
  const archived = useCclinkStore
    .getState()
    .sessions.find(
      (item) => item.id === target.sessionId && sessionMatchesRemoteWorkspace(item, target.ref),
    )
  if (archived?.status !== 'archived') return { status: 'skipped' }
  const reopen = closeSessionTabs(target)
  return {
    status: 'archived',
    closedTab: Boolean(reopen),
    undo: {
      restore: async () => {
        const latestState = useCclinkStore.getState()
        const latest = latestState.sessions.find(
          (item) => item.id === target.sessionId && sessionMatchesRemoteWorkspace(item, target.ref),
        )
        if (
          latest?.status !== 'archived' ||
          latest.updatedAt !== archived.updatedAt ||
          latestState.session.user?.id !== userId
        )
          throw new Error('归档记录已变化')
        if (!(await latestState.setSessionArchived(session.id, false)))
          throw new Error(useCclinkStore.getState().error || '恢复失败')
      },
      reopen: reopen
        ? () => reopen(() => openRemoteConversationInWorkbench(session.id, ref))
        : undefined,
    },
  }
}

export async function archiveReadSessions(
  items: readonly (SessionTarget | ReadArchivableGroup)[],
): Promise<{ archived: number; failed: number }> {
  const workspace = captureActiveWorkspaceTarget()
  const lockKey = workspaceRefKey(workspace.ref) ?? 'global'
  if (inFlightWorkspaces.has(lockKey)) return { archived: 0, failed: 0 }
  const groups: ReadArchivableGroup[] = items.map((item) =>
    'root' in item ? item : { root: item, children: [] },
  )
  if (!groups.length) {
    useToastStore.getState().show('暂无可归档的已读会话', 'info')
    return { archived: 0, failed: 0 }
  }

  inFlightWorkspaces.add(lockKey)
  const undoEntries: BatchArchiveUndoEntry[] = []
  let closedTabs = false
  let failed = 0
  let lastError: unknown
  try {
    for (const group of groups) {
      if (!isWorkspaceTargetCurrent(workspace)) break
      let childrenAllArchived = true
      for (const child of group.children) {
        if (!isWorkspaceTargetCurrent(workspace)) {
          childrenAllArchived = false
          break
        }
        try {
          const outcome = await archiveSingleReadTarget(workspace, child)
          if (outcome.status === 'archived') {
            undoEntries.push(outcome.undo)
            if (outcome.closedTab) closedTabs = true
          } else {
            childrenAllArchived = false
          }
        } catch (error) {
          failed += 1
          lastError = error
          childrenAllArchived = false
        }
      }
      if (!childrenAllArchived || !isWorkspaceTargetCurrent(workspace)) continue
      try {
        const outcome = await archiveSingleReadTarget(workspace, group.root)
        if (outcome.status === 'archived') {
          undoEntries.push(outcome.undo)
          if (outcome.closedTab) closedTabs = true
        }
      } catch (error) {
        failed += 1
        lastError = error
      }
    }
  } finally {
    inFlightWorkspaces.delete(lockKey)
  }

  if (undoEntries.length > 0) {
    offerBatchArchiveUndo(workspace, undoEntries, { failed, closedTabs })
  } else if (failed > 0 && isWorkspaceTargetCurrent(workspace)) {
    useToastStore
      .getState()
      .show(
        '归档已读会话失败：' + (lastError instanceof Error ? lastError.message : String(lastError)),
        'error',
      )
  } else if (isWorkspaceTargetCurrent(workspace)) {
    useToastStore.getState().show('暂无可归档的已读会话', 'info')
  }

  return { archived: undoEntries.length, failed }
}

export function ArchiveReadSessionsButton<T extends ArchivableSessionNode>({
  groups,
  className,
}: {
  groups: readonly SessionGroup<T>[]
  className?: string
}): React.ReactElement {
  const [archiving, setArchiving] = useState(false)
  const archivableGroups = useMemo(() => selectReadArchivableGroups(groups), [groups])
  const count = archivableGroups.reduce((sum, group) => sum + 1 + group.children.length, 0)
  const label = archiving
    ? '正在归档已读会话…'
    : count > 0
      ? `归档全部已读会话（${count} 个）`
      : '归档全部已读会话'
  const title = archiving
    ? '正在归档已读会话…'
    : count > 0
      ? `一键归档全部已读会话（${count} 个，跳过置顶与当前会话）`
      : '暂无可归档的已读会话（跳过置顶、当前、未读与运行中）'

  const handleClick = async () => {
    if (archiving || !count) return
    setArchiving(true)
    try {
      await archiveReadSessions(archivableGroups)
    } finally {
      setArchiving(false)
    }
  }

  return (
    <button
      type="button"
      className={className}
      title={title}
      aria-label={label}
      disabled={archiving || count === 0}
      onClick={() => void handleClick()}
    >
      <IconArchive size={14} />
    </button>
  )
}
