import { useWorkspaceStore } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import { useAppPageStore } from '../../stores/app-page-store'
export function openDrive(root: string) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || ref.path !== root) return
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  useTabStore
    .getState()
    .openTab({ type: 'cloud-storage', workspaceRef: ref, title: '云盘 · Google Drive', icon: '☁' })
}
export function openDriveSettings() {
  useAppPageStore.getState().openSettings('connections:google-drive')
}
