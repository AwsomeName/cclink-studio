import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../components/common/Toast'
import { useTabStore } from '../stores/tab-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../stores/workbench-window-store'
import { useUIStore } from '../stores/ui-store'
import { useWorkspaceStore } from '../stores/workspace-store'

/** Preserve the user's explicit layout preference when leaving center chat. */
export function revealTabFromConversation(): void {
  const { agentPanelMode, agentPanelModeSource, setAgentPanelMode } = useUIStore.getState()
  if (agentPanelMode === 'center') setAgentPanelMode('right', agentPanelModeSource)
}

/** Show a page wherever it lives: activate its tab here, or focus the window it was moved to. */
export async function activateOrFocusTab(
  tabId: string,
  beforeActivate?: () => void,
): Promise<void> {
  if (!isDetachedFromMain(useWorkbenchWindowStore.getState().placements[tabId])) {
    beforeActivate?.()
    useTabStore.getState().activateTab(tabId)
    return
  }
  try {
    await focusTabWindow(tabId)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    useToastStore.getState().show(`无法聚焦独立窗口：${reason}`, 'error')
  }
}

export async function focusTabWindow(tabId: string): Promise<void> {
  const result = await window.cclinkStudio.workbenchWindow.focusTabWindow({
    tabId,
    workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
  })
  if (!result.success) throw new Error(result.error.message)
}
