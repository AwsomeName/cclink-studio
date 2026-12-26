import React, { useMemo, useSyncExternalStore } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { isOwnerConversationId } from '@shared/owner/profile'
import { IconArchive } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useUIStore } from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import {
  codexHostActivityBadge,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
  type CodexHostSessionActivity,
} from '../codexhost-workspace/codexhost-session-store'
import {
  currentCodexHostSessions,
  setCodexHostSessionArchived,
} from '../codexhost-workspace/codexhost-session-nodes'
import { remoteAgentComposerKey } from '../cclink-remote/remote-message-queue-state'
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
  /** Populated on CodexHost rows once `readSession`/`refreshActivity` has landed. */
  activity?: CodexHostSessionActivity
}

const inFlightScopes = new Set<string>()
const inFlightListeners = new Set<() => void>()

function notifyInFlight(): void {
  for (const listener of inFlightListeners) listener()
}

function subscribeInFlight(listener: () => void): () => void {
  inFlightListeners.add(listener)
  return () => inFlightListeners.delete(listener)
}

function currentHubScope(): string | null | undefined {
  const { page, hubSource } = useAppPageStore.getState()
  if (page === 'project-hub') return hubSource ?? null
  return page === 'settings' ? hubSource : undefined
}

function scopeLockKey(workspace: WorkspaceTarget, hubScope: string | null | undefined): string {
  return JSON.stringify([workspaceRefKey(workspace.ref) ?? 'global', hubScope ?? null])
}

async function runWithScopeLock(key: string, task: () => Promise<void>): Promise<void> {
  if (inFlightScopes.has(key)) return
  inFlightScopes.add(key)
  notifyInFlight()
  try {
    await task()
  } finally {
    inFlightScopes.delete(key)
    notifyInFlight()
  }
}

/**
 * CodexHost sessions must have loaded activity and must not have a live running/waiting state
 * (even when the link is temporarily offline) before one-click read archiving can touch them.
 */
function isCodexHostActivityReadyToArchive(
  activity: CodexHostSessionActivity | undefined,
): boolean {
  if (!activity) return false
  return codexHostActivityBadge(activity, activity.turnId, 'online') === null
}

function isSessionReadArchivable<T extends ArchivableSessionNode>(
  session: LogicalSession<T>,
): boolean {
  if (session.archived || session.badge !== null || session.pinOrder || session.active) return false
  if (session.row.actions.target.kind === 'codexhost-thread') {
    if (!isCodexHostActivityReadyToArchive(session.row.activity)) return false
    if (
      session.segments.some(
        (segment) =>
          segment.id !== session.row.id &&
          segment.activity !== undefined &&
          !isCodexHostActivityReadyToArchive(segment.activity),
      )
    )
      return false
  }
  return true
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
  hubScope: string | null | undefined,
  target: SessionTarget,
): Promise<SingleArchiveOutcome> {
  if (target.kind === 'thread') {
    const state = useAgentStore.getState()
    const item = state.conversations[target.conversationId]
    if (
      !item ||
      item.archivedAt ||
      isOwnerConversationId(item.id) ||
      workspaceRefKey(workspace.ref) !== target.workspaceKey ||
      conversationWorkspaceKey(item) !== target.workspaceKey ||
      (item.hubSource ?? undefined) !== (hubScope ?? undefined)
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
    const activity = store.activities[session.id]
    if (!isCodexHostActivityReadyToArchive(activity)) return { status: 'skipped' }
    const badge = codexHostActivityBadge(activity, store.seenTurns[session.id], link)
    const projection = currentCodexHostSessions(ref)
    const logical = projection.ownerOf(session.id)
    // Skip if another newer handoff segment has taken over this logical conversation.
    if (!logical || logical.row.id !== session.id) return { status: 'skipped' }
    // Never archive a root while it still has unarchived delegated children.
    const liveGroup = projection.groups.find((group) => group.root === logical)
    if (liveGroup && liveGroup.children.length > 0) return { status: 'skipped' }
    const segmentIds = logical.segments.map((node) => node.id)
    const pins = useUIStore.getState().sessionPins
    if (
      badge !== null ||
      logical.badge !== null ||
      logical.active ||
      segmentIds.some(
        (id) =>
          id === entry?.selectedSessionId ||
          Boolean(store.pendingActions[id]) ||
          Boolean(pins[sessionPinKey(ref, id)]) ||
          (id !== session.id &&
            store.activities[id] !== undefined &&
            !isCodexHostActivityReadyToArchive(store.activities[id])),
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
    Boolean(store.remoteControls[remoteAgentComposerKey(ref, session.id)]?.submitting) ||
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
  const hubScope = currentHubScope()
  const isCurrent = () => isWorkspaceTargetCurrent(workspace) && currentHubScope() === hubScope
  const lockKey = scopeLockKey(workspace, hubScope)
  if (inFlightScopes.has(lockKey)) return { archived: 0, failed: 0 }
  const groups: ReadArchivableGroup[] = items.map((item) =>
    'root' in item ? item : { root: item, children: [] },
  )
  if (!groups.length) {
    useToastStore.getState().show('暂无可归档的已读会话', 'info')
    return { archived: 0, failed: 0 }
  }

  const undoEntries: BatchArchiveUndoEntry[] = []
  let closedTabs = false
  let failed = 0
  let lastError: unknown
  await runWithScopeLock(lockKey, async () => {
    for (const group of groups) {
      if (!isCurrent()) break
      let childrenAllArchived = true
      for (const child of group.children) {
        if (!isCurrent()) {
          childrenAllArchived = false
          break
        }
        try {
          const outcome = await archiveSingleReadTarget(workspace, hubScope, child)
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
      if (!childrenAllArchived || !isCurrent()) continue
      try {
        const outcome = await archiveSingleReadTarget(workspace, hubScope, group.root)
        if (outcome.status === 'archived') {
          undoEntries.push(outcome.undo)
          if (outcome.closedTab) closedTabs = true
        }
      } catch (error) {
        failed += 1
        lastError = error
      }
    }
  })

  if (undoEntries.length > 0) {
    offerBatchArchiveUndo(workspace, undoEntries, {
      failed,
      closedTabs,
      isCurrent,
      runWithLock: (task) => runWithScopeLock(lockKey, task),
    })
  } else if (failed > 0 && isCurrent()) {
    useToastStore
      .getState()
      .show(
        '归档已读会话失败：' + (lastError instanceof Error ? lastError.message : String(lastError)),
        'error',
      )
  } else if (isCurrent()) {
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
  const activeRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const page = useAppPageStore((state) => state.page)
  const hubSource = useAppPageStore((state) => state.hubSource)
  const hubScope =
    page === 'project-hub' ? (hubSource ?? null) : page === 'settings' ? hubSource : undefined
  const lockKey = JSON.stringify([workspaceRefKey(activeRef) ?? 'global', hubScope ?? null])
  const archiving = useSyncExternalStore(
    subscribeInFlight,
    () => inFlightScopes.has(lockKey),
    () => false,
  )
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
      : '暂无可归档的已读会话（跳过置顶、当前、未读、运行中与未加载）'

  return (
    <button
      type="button"
      className={className}
      title={title}
      aria-label={label}
      disabled={archiving || count === 0}
      onClick={() => {
        if (!archiving && count > 0) void archiveReadSessions(archivableGroups)
      }}
    >
      <IconArchive size={14} />
    </button>
  )
}
