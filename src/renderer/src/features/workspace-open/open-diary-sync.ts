import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useDiaryNavigation } from './personal-diary-navigation'
import { showWorkspaceHome } from './workspace-home-navigation'

export function openDiarySync(ref: WorkspaceRef) {
  const current = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || current.kind !== 'local' || ref.path !== current.path) return
  const { tabs, activeTabId } = useTabStore.getState()
  const tab = tabs.find((t) => t.id === activeTabId)
  if (tab?.type !== 'workspace-home') {
    useDiaryNavigation.setState({
      syncReturn:
        tab && (tab.type === 'terminal' || tab.filePath?.startsWith(ref.path + '/'))
          ? { path: ref.path, id: tab.id }
          : undefined,
    })
  }
  useDiaryNavigation.getState().setPage('Git')
  showWorkspaceHome(current)
}
