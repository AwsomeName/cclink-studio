import React, { useMemo, useSyncExternalStore } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { isOwnerConversationId } from '@shared/legacy-owner'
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
import { localSessionSortTime } from './session-order'
import { prepareMarkArchive, sessionPinKey } from './session-pins'
import { useToday } from './session-sidebar-primitives'

type ArchiveCandidate = SessionNode & {
  /** Populated on CodexHost rows once `readSession`/`refreshActivity` has landed. */
  activity?: CodexHostSessionActivity
  pendingAction?: boolean
}

export type ArchivableSessionNode = ArchiveCandidate & { actions: SessionRowActions }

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
 * (even when the link is temporarily offline) before one-click archiving can touch them.
 */
function isCodexHostActivityReadyToArchive(
  activity: CodexHostSessionActivity | undefined,
): boolean {
  if (!activity) return false
  return codexHostActivityBadge(activity, activity.turnId, 'online') === null
}

function hostSegmentsReady(session: LogicalSession<ArchiveCandidate>) {
  return session.segments.every(
    (segment) =>
      !segment.activeTab &&
      !segment.pendingAction &&
      (segment.archived || isCodexHostActivityReadyToArchive(segment.activity)),
  )
}

/**
 * An unread result does not keep a finished delegated task, or a session from before today, in the
 * list. `sortedAt` is the time the list groups by, so this matches its「今天」heading.
 */
function canArchiveUnread(delegated: boolean, sortedAt: number, now = new Date()): boolean {
  return delegated || sortedAt < new Date(now).setHours(0, 0, 0, 0)
}

/** Read, or unread but no longer worth keeping. Running and waiting sessions never qualify. */
function isBadgeArchivable(session: LogicalSession<ArchiveCandidate>, now?: Date): boolean {
  if (session.badge === null) return true
  if (session.badge !== '新完成') return false
  const delegated =
    !session.independent && session.segments.some((node) => node.relation?.delegation)
  return canArchiveUnread(delegated, session.sortedAt, now)
}

function isSessionArchivable<T extends ArchivableSessionNode>(
  session: LogicalSession<T>,
  now?: Date,
): boolean {
  if (session.archived || session.pinOrder || session.active || !isBadgeArchivable(session, now))
    return false
  return session.row.actions.target.kind !== 'codexhost-thread' || hostSegmentsReady(session)
}

export interface ReadArchivableGroup {
  root: SessionTarget
  children: SessionTarget[]
}

/**
 * Selects the sessions one click archives: read ones, finished delegated tasks, and those from
 * before today. Skips running, waiting, pinned and currently active sessions.
 * A session that stays keeps its ancestors, never its siblings or descendants. Each result is a
 * whole subtree, children first, so no remaining task is orphaned.
 */
export function selectReadArchivableGroups<T extends ArchivableSessionNode>(
  groups: readonly SessionGroup<T>[],
  now?: Date,
): ReadArchivableGroup[] {
  return groups.flatMap((group) => {
    if (group.root.archived) return []
    // `children` is deepest first, so a session is reached after everything below it.
    const sessions = [...group.children, group.root]
    const kept = new Set<LogicalSession<T>>()
    for (const session of sessions) {
      if (!kept.has(session) && isSessionArchivable(session, now)) continue
      kept.add(session)
      if (session.parent) kept.add(session.parent)
    }
    const subtrees = new Map<LogicalSession<T>, ReadArchivableGroup>()
    for (const session of sessions) {
      if (!kept.has(session) && (!session.parent || kept.has(session.parent)))
        subtrees.set(session, { root: session.row.actions.target, children: [] })
    }
    for (const session of sessions) {
      if (kept.has(session) || subtrees.has(session)) continue
      let top = session
      while (!subtrees.has(top)) top = top.parent!
      subtrees.get(top)!.children.push(session.row.actions.target)
    }
    return [...subtrees.values()]
  })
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
    const key = sessionPinKey(workspace.ref, item.id, item.hubSource)
    const { sessionPins, independentSessions } = useUIStore.getState()
    if (
      sessionPins[key] ||
      conversationBusyStatus(item, state.pendingConfirmations) ||
      (unseenCompletionAt(item) &&
        !canArchiveUnread(
          Boolean(item.delegationParentId && !independentSessions[key]),
          localSessionSortTime(item),
        )) ||
      selectedProjectConversation(state, workspace.ref, item.hubSource ?? undefined)?.id === item.id
    )
      return { status: 'skipped' }

    const finish = prepareMarkArchive(workspace, item)
    const { id, updatedAt } = item
    await useAgentStore.getState().archiveConversation(id)
    const archivedAt = useAgentStore.getState().conversations[id]?.archivedAt
    if (!archivedAt) return { status: 'skipped' }
    const restoreMarks = finish()
    const reopen = closeSessionTabs(target)
    return {
      status: 'archived',
      closedTab: Boolean(reopen),
      undo: {
        restore: async () => {
          await useAgentStore.getState().restoreArchivedConversation(id, {
            archivedAt,
            updatedAt,
            activate: false,
          })
          restoreMarks?.()
        },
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
    const sessionId = target.sessionId
    const liveTarget = () => {
      const projection = currentCodexHostSessions(ref)
      const logical = projection.ownerOf(sessionId)
      if (!logical || logical.archived || logical.row.id !== sessionId) return
      // A failed or newly arrived child must also protect intermediate parents.
      if (projection.sessions.some((item) => item.parent === logical)) return
      const pins = useUIStore.getState().sessionPins
      if (
        !isBadgeArchivable(logical) ||
        logical.active ||
        !hostSegmentsReady(logical) ||
        logical.segments.some(({ id }) => Boolean(pins[sessionPinKey(ref, id)]))
      )
        return
      return logical
    }
    const logical = liveTarget()
    if (!logical) return { status: 'skipped' }
    const stillCurrent = () => isWorkspaceTargetCurrent(workspace) && currentHubScope() === hubScope
    const parentId = logical.parent?.row.id
    const stamps = new Map<string, number>()
    const finish = new Map(
      logical.segments.map((node) => [node.id, prepareMarkArchive(workspace, node)]),
    )
    const restoreMarks = new Map<string, () => void>()
    const currentSegment = (id: string) =>
      codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)?.data?.sessions.find(
        (item) => item.id === id,
      )
    const checkStamps = () => {
      for (const [id, stamp] of stamps) {
        if (currentSegment(id)?.archivedAt !== stamp) throw new Error('归档记录已变化')
      }
    }
    const restore = async () => {
      if (parentId) {
        const parent = currentCodexHostSessions(ref).ownerOf(parentId)
        if (!parent || parent.archived) throw new Error('父会话尚未恢复')
      }
      checkStamps()
      await setCodexHostSessionArchived(ref, sessionId, false, [...stamps.keys()], (id) => {
        const restored = currentSegment(id)
        if (!stillCurrent() || !restored || restored.archivedAt) throw new Error('恢复结果未确认')
        restoreMarks.get(id)?.()
        stamps.delete(id)
        checkStamps()
      })
    }
    // Record only the segments this action actually changed, including partial failures.
    try {
      await setCodexHostSessionArchived(
        ref,
        sessionId,
        true,
        logical.segments.map((item) => item.id),
        (id) => {
          const stamp = currentSegment(id)?.archivedAt
          if (!stamp) throw new Error('归档结果未确认')
          stamps.set(id, stamp)
          const undo = finish.get(id)?.()
          if (undo) restoreMarks.set(id, undo)
          if (id !== sessionId && (!stillCurrent() || liveTarget()?.key !== logical.key))
            throw new Error('归档期间会话状态已变化')
        },
      )
    } catch (error) {
      if (stamps.size && stillCurrent()) await restore()
      throw error
    }
    if (!stamps.has(sessionId)) return { status: 'skipped' }
    return { status: 'archived', closedTab: false, undo: { restore } }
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
    useToastStore.getState().show('暂无可归档的会话', 'info')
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
        '归档会话失败：' + (lastError instanceof Error ? lastError.message : String(lastError)),
        'error',
      )
  } else if (isCurrent()) {
    useToastStore.getState().show('暂无可归档的会话', 'info')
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
  const today = useToday()
  const archivableGroups = useMemo(() => selectReadArchivableGroups(groups, today), [groups, today])
  const count = archivableGroups.reduce((sum, group) => sum + 1 + group.children.length, 0)
  const label = archiving
    ? '正在归档会话…'
    : count > 0
      ? `一键归档会话（${count} 个）`
      : '一键归档会话'
  const title = archiving
    ? '正在归档会话…'
    : count > 0
      ? `一键归档 ${count} 个会话：已读、已结束的派生会话、今天之前的会话（跳过置顶、当前、运行中与待确认）`
      : '暂无可归档的会话（跳过置顶、当前、运行中、待确认、未加载，以及今天未读的原生会话）'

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
