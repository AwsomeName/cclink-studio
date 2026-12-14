import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore, useUIStore, useTabStore } from '../../stores'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { getBrowserTabsForWorkspace } from '../../components/sidebar/browser-sidebar-view-model'
import { useToastStore } from '../../components/common/Toast'
const opening = new Set<string | null>()
export async function toggleBrowserPanel(): Promise<void> {
  const ui = useUIStore.getState()
  if (ui.activePanel === 'browser' && ui.sidebarVisible) {
    ui.showProjectNav()
    return
  }
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  ui.showPanel('browser')
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const key = workspaceRefKey(ref)
  if (opening.has(key) || getBrowserTabsForWorkspace(useTabStore.getState().tabs, ref).length)
    return
  opening.add(key)
  try {
    await openDefaultBrowserTab(ref)
  } catch (error) {
    useToastStore.getState().show(String(error), 'error')
  } finally {
    opening.delete(key)
  }
}
