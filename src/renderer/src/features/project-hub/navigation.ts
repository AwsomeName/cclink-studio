import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { isHubWorkspace, openFixedSpace } from '../workspace-open/fixed-spaces-store'
import { useUIStore } from '../../stores/ui-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { openHttpUrlInNewBrowserTab } from '../browser/browser-link-navigation'
export async function openResearchBoard() {
  const previous = useWorkspaceStore.getState().activeWorkspaceRef
  if (!(await openFixedSpace('hub'))) return false
  if (!isHubWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) return false
  useAppPageStore.getState().openProjectHub(isHubWorkspace(previous) ? undefined : previous)
  const ui = useUIStore.getState()
  if (!ui.sidebarVisible) ui.toggleSidebar()
  ui.showAgentChat()
  return true
}

// Back is a real switch as well. Never reopen a project that the user has closed.
export async function returnFromResearchBoard() {
  if (!isHubWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) return
  const target = useAppPageStore.getState().hubReturnTarget
  const projects = useOpenProjectsStore.getState()
  try {
    if (target?.kind === 'local' && projects.openProjectPaths.includes(target.path))
      await openWorkspaceRef(target)
    else if (
      target?.kind === 'remote' &&
      projects.openRemoteWorkspaceRefs.some(
        (ref) => workspaceRefKey(ref) === workspaceRefKey(target),
      )
    )
      await openWorkspaceRef(target)
    else await useFsStore.getState().closeWorkspace()
  } catch (error) {
    useToastStore.getState().show(String(error), 'error')
  }
}

export async function visit(url: string, title: string) {
  try {
    await openHttpUrlInNewBrowserTab({ url, title })
  } catch {
    useToastStore.getState().show('未打开网页', 'error')
  }
}
