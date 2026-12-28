import { useWorkspaceStore } from '../../stores/workspace-store'
import { isHubWorkspace } from '../workspace-open/fixed-spaces-store'
import { useAppPageStore, waitForSettingsNavigationIdle } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { openHttpUrlInNewBrowserTab } from '../browser/browser-link-navigation'

export async function openResearchBoard() {
  await useAppPageStore.getState().openHubWorkspace()
  return (
    useAppPageStore.getState().page === 'project-hub' &&
    isHubWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)
  )
}

export async function returnFromResearchBoard() {
  if (!isHubWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) return
  useAppPageStore.getState().returnFromHub()
  await waitForSettingsNavigationIdle()
}

export async function visit(url: string, title: string) {
  try {
    await openHttpUrlInNewBrowserTab({ url, title })
  } catch {
    useToastStore.getState().show('未打开网页', 'error')
  }
}
