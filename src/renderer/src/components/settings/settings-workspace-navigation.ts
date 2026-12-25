import { isFixedSpacePath } from '@shared/fixed-spaces'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import {
  isSettingsWorkspace,
  openFixedSpace,
  openPersonalSpace,
  useFixedSpacesStore,
} from '../../features/workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { useFsStore } from '../../stores/fs-store'
import { projectStripEntries, useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  registerSettingsWorkspaceDriver,
  useAppPageStore,
  waitForSettingsNavigationIdle,
} from '../../stores/app-page-store'
import { useToastStore } from '../common/Toast'

function canDriveSettingsWorkspace(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.cclinkStudio?.workspaceState?.resolveFixedSpace === 'function'
  )
}

function captureSettingsReturnTarget(existing?: WorkspaceRef): WorkspaceRef | undefined {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (!isSettingsWorkspace(active)) return active
  return existing
}

async function activateSettingsFixedWorkspace(): Promise<boolean> {
  if (isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) return true
  try {
    const ref = await openFixedSpace('settings')
    return Boolean(ref && isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef))
  } catch (error) {
    useToastStore
      .getState()
      .show(error instanceof Error ? error.message : '打开设置工作空间失败', 'error')
    return false
  }
}

async function restoreFromSettingsFixedWorkspace(target?: WorkspaceRef): Promise<boolean> {
  if (!isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) return true
  const projects = useOpenProjectsStore.getState()
  const spaces = useFixedSpacesStore.getState().spaces
  try {
    if (target?.kind === 'local') {
      const nonSettingsFixed =
        isFixedSpacePath(spaces, target.path) && target.path !== spaces?.settings?.workspacePath
      if (projects.openProjectPaths.includes(target.path) || nonSettingsFixed) {
        await openWorkspaceRef(target)
        return !isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)
      }
    } else if (
      target?.kind === 'remote' &&
      projects.openRemoteWorkspaceRefs.some(
        (ref) => workspaceRefKey(ref) === workspaceRefKey(target),
      )
    ) {
      await openWorkspaceRef(target)
      return !isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)
    } else if (target === undefined) {
      // 冷启动直接恢复在设置空间后点「返回工作台」：优先回已打开项目或已初始化的我的空间。
      const strip = projectStripEntries(projects, spaces)
      if (strip.length > 0) {
        await openWorkspaceRef(strip[0])
        return !isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)
      }
      if (spaces?.personal) {
        const opened = await openPersonalSpace()
        if (opened) return !isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)
      }
    }
    await useFsStore.getState().closeWorkspace()
    return !isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)
  } catch (error) {
    useToastStore.getState().show(String(error), 'error')
    return false
  }
}

export function installSettingsWorkspaceNavigation(): void {
  registerSettingsWorkspaceDriver({
    canDriveWorkspace: canDriveSettingsWorkspace,
    captureReturnTarget: captureSettingsReturnTarget,
    openSettingsWorkspace: activateSettingsFixedWorkspace,
    restoreReturnWorkspace: restoreFromSettingsFixedWorkspace,
  })
}

installSettingsWorkspaceNavigation()

export async function openSettingsWorkbench(
  section?: string,
  onCloudVerified?: (account: string) => void,
): Promise<boolean> {
  useAppPageStore.getState().openSettings(section, onCloudVerified)
  await waitForSettingsNavigationIdle()
  return useAppPageStore.getState().page === 'settings'
}

export async function returnFromSettings(): Promise<boolean> {
  useAppPageStore.getState().showWorkbench()
  await waitForSettingsNavigationIdle()
  return useAppPageStore.getState().page !== 'settings'
}
