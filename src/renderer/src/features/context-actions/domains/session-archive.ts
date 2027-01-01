import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../../components/common/Toast'
import { useTabStore } from '../../../stores/tab-store'
import { useAppPageStore } from '../../../stores/app-page-store'
import { isWorkspaceTargetCurrent, type WorkspaceTarget } from '../../../stores/workspace-store'
import type { SessionTarget } from './session-menu'

export function matchesSessionTab(
  target: SessionTarget,
  tab: ReturnType<typeof useTabStore.getState>['tabs'][number],
) {
  if ((tab.workspaceRef ? workspaceRefKey(tab.workspaceRef) : null) !== target.workspaceKey)
    return false
  if (target.kind === 'thread')
    return tab.type === 'conversation' && tab.conversation?.sessionId === target.conversationId
  return (
    target.kind === 'remote-thread' &&
    !!tab.workspaceRef &&
    sameWorkspaceIdentity(tab.workspaceRef, target.ref) &&
    tab.type === 'remote-conversation' &&
    tab.remoteConversation?.sessionId === target.sessionId
  )
}

/** Only close tabs after the owning store has confirmed the mutation. */
export function closeSessionTabs(target: SessionTarget) {
  const { tabs, activeTabId, closeTab } = useTabStore.getState()
  const matches = (tab: (typeof tabs)[number]) => matchesSessionTab(target, tab)
  const index = tabs.findIndex(matches)
  if (index < 0) return
  const closed = tabs[index]
  tabs.filter(matches).forEach((tab) => closeTab(tab.id))
  const neighbor = useTabStore.getState().activeTabId
  return (open: () => boolean) => {
    const before = useTabStore.getState()
    if (
      useAppPageStore.getState().page !== 'workbench' ||
      before.tabScope !== closed.tabScope ||
      before.tabs.some(matches)
    )
      return
    if (!open()) throw new Error('会话已恢复，标签页未重新打开')
    const reopened = useTabStore.getState().activeTabId
    if (!reopened) return
    if (closed.pinned) before.setTabPinned(reopened, true)
    before.placeTabAt(reopened, index)
    if (before.activeTabId && (before.activeTabId !== neighbor || closed.id !== activeTabId))
      before.activateTab(before.activeTabId)
  }
}

export interface BatchArchiveUndoEntry {
  restore: () => Promise<void>
  reopen?: () => void
}

export function offerSessionUndo(
  workspace: WorkspaceTarget,
  message: string,
  undo: () => void | Promise<void>,
  { durationMs, staleMessage }: { durationMs: number; staleMessage: string },
) {
  if (!isWorkspaceTargetCurrent(workspace)) return
  const run = async () => {
    if (!isWorkspaceTargetCurrent(workspace)) throw new Error(staleMessage)
    await undo()
  }
  useToastStore.getState().show(message, 'info', {
    durationMs,
    action: {
      label: '撤销',
      run: () =>
        void run().catch((error) =>
          useToastStore
            .getState()
            .show(error instanceof Error ? error.message : '恢复会话失败', 'error'),
        ),
    },
  })
}

export function offerArchiveUndo(
  workspace: WorkspaceTarget,
  restore: () => Promise<void>,
  reopen?: () => void,
  restoreMarks?: () => void,
) {
  offerSessionUndo(
    workspace,
    reopen ? '已归档并关闭关联标签页' : '已归档会话',
    async () => {
      await restore()
      restoreMarks?.()
      if (isWorkspaceTargetCurrent(workspace)) reopen?.()
    },
    { durationMs: 4000, staleMessage: '项目已切换，请在原项目的已归档列表中恢复' },
  )
}

export function offerBatchArchiveUndo(
  workspace: WorkspaceTarget,
  entries: readonly BatchArchiveUndoEntry[],
  options: {
    failed?: number
    closedTabs?: boolean
    isCurrent?: () => boolean
    runWithLock?: (task: () => Promise<void>) => Promise<void>
  } = {},
) {
  const isCurrent = options.isCurrent ?? (() => isWorkspaceTargetCurrent(workspace))
  if (!entries.length || !isCurrent()) return
  const { failed = 0, closedTabs = false } = options
  const count = entries.length
  const message =
    failed > 0
      ? `已归档 ${count} 个会话，${failed} 个归档失败`
      : closedTabs
        ? `已归档 ${count} 个会话并关闭关联标签页`
        : `已归档 ${count} 个会话`

  const undoBody = async () => {
    if (!isCurrent()) {
      useToastStore.getState().show('项目已切换，请在原项目的已归档列表中恢复', 'error')
      return
    }
    let restored = 0
    let restoreFailed = 0
    let reopenFailed = 0
    let lastError: unknown
    // Restore in reverse order so parent sessions return before their delegated children.
    for (const entry of [...entries].reverse()) {
      if (!isCurrent()) break
      try {
        await entry.restore()
        restored += 1
      } catch (error) {
        restoreFailed += 1
        lastError = error
        continue
      }
      if (isCurrent() && entry.reopen) {
        try {
          entry.reopen()
        } catch {
          reopenFailed += 1
        }
      }
    }
    if (restoreFailed > 0 && restored > 0) {
      useToastStore
        .getState()
        .show(`已恢复 ${restored} 个会话，${restoreFailed} 个恢复失败`, 'warning')
    } else if (restoreFailed > 0) {
      useToastStore
        .getState()
        .show(lastError instanceof Error ? lastError.message : '恢复会话失败', 'error')
    } else if (restored > 0 && reopenFailed > 0) {
      useToastStore
        .getState()
        .show(`已恢复 ${restored} 个会话，${reopenFailed} 个关联标签页未重新打开`, 'warning')
    } else if (restored > 0) {
      useToastStore.getState().show(`已恢复 ${restored} 个会话`, 'info')
    }
  }

  const undo = () => (options.runWithLock ? options.runWithLock(undoBody) : undoBody())

  useToastStore.getState().show(message, failed > 0 ? 'warning' : 'info', {
    durationMs: 6000,
    action: {
      label: '撤销',
      run: () => void undo(),
    },
  })
}
