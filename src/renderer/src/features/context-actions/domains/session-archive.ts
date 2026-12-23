import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../../components/common/Toast'
import { useTabStore } from '../../../stores/tab-store'
import { useAppPageStore } from '../../../stores/app-page-store'
import { isWorkspaceTargetCurrent, type WorkspaceTarget } from '../../../stores/workspace-store'
import type { SessionTarget } from './session-menu'

/** Only close tabs after the owning store has confirmed the mutation. */
export function closeSessionTabs(target: SessionTarget) {
  const { tabs, activeTabId, closeTab } = useTabStore.getState()
  const matches = (tab: (typeof tabs)[number]) => {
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

export function offerArchiveUndo(
  workspace: WorkspaceTarget,
  restore: () => Promise<void>,
  reopen?: () => void,
  restorePin?: () => void,
) {
  if (!isWorkspaceTargetCurrent(workspace)) return
  const undo = async () => {
    if (!isWorkspaceTargetCurrent(workspace))
      throw new Error('项目已切换，请在原项目的已归档列表中恢复')
    await restore()
    restorePin?.()
    if (isWorkspaceTargetCurrent(workspace)) reopen?.()
  }
  useToastStore.getState().show(reopen ? '已归档并关闭关联标签页' : '已归档会话', 'info', {
    durationMs: 4000,
    action: {
      label: '撤销',
      run: () =>
        void undo().catch((error) =>
          useToastStore
            .getState()
            .show(error instanceof Error ? error.message : '恢复会话失败', 'error'),
        ),
    },
  })
}
