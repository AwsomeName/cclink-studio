import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../components/common/Toast'
import { useTabStore } from '../stores/tab-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../stores/workbench-window-store'
import { useWorkspaceStore } from '../stores/workspace-store'

/** Show a page wherever it lives: activate its tab here, or focus the window it was moved to. */
export async function activateOrFocusTab(tabId: string): Promise<void> {
  if (!isDetachedFromMain(useWorkbenchWindowStore.getState().placements[tabId])) {
    useTabStore.getState().activateTab(tabId)
    return
  }
  try {
    const result = await window.cclinkStudio.workbenchWindow.focusTabWindow({
      tabId,
      workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
    })
    if (!result.success) throw new Error(result.error.message)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    useToastStore.getState().show(`无法聚焦独立窗口：${reason}`, 'error')
  }
}
