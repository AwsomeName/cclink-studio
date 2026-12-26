import { isFixedSpacePath } from '@shared/fixed-spaces'
import type { DeclarativeSettingsFileName } from '@shared/ipc/settings'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { fileTabDraft } from '../../features/local-browse/local-file-draft'
import {
  isSettingsWorkspace,
  openFixedSpace,
  openPersonalSpace,
  useFixedSpacesStore,
} from '../../features/workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { useFsStore } from '../../stores/fs-store'
import { projectStripEntries, useOpenProjectsStore } from '../../stores/open-projects-store'
import { useSettingsStore } from '../../stores/settings-store'
import { openAgentFileTab } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  leaveBlocked,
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
  if (isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) {
    if (!useUIStore.getState().sidebarVisible) useUIStore.setState({ sidebarVisible: true })
    return true
  }
  try {
    const ref = await openFixedSpace('settings')
    const active = Boolean(
      ref && isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef),
    )
    if (active && !useUIStore.getState().sidebarVisible) {
      useUIStore.setState({ sidebarVisible: true })
    }
    return active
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

/**
 * 在 `~/CCLink Studio/设置` 固定空间的工作台编辑器中打开指定受管声明文件进行修正：
 * 遵守 `leaveBlocked` 未保存草稿守卫，且保留进入设置前的 `settingsReturnTarget`。
 */
export async function openDeclarativeSettingsFileInWorkbench(
  file: DeclarativeSettingsFileName,
): Promise<boolean> {
  if (
    leaveBlocked(() => {
      void openDeclarativeSettingsFileInWorkbench(file)
    })
  ) {
    return false
  }
  await waitForSettingsNavigationIdle()
  let settingsRoot =
    useSettingsStore.getState().syncDiagnostics?.workspacePath ??
    useFixedSpacesStore.getState().spaces?.settings?.workspacePath ??
    null
  if (!settingsRoot || !isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) {
    const opened = await openFixedSpace('settings')
    if (!opened || opened.kind !== 'local') return false
    settingsRoot = opened.path
  }
  const normalizedRoot = settingsRoot.replace(/[/\\]+$/, '')
  const filePath = `${normalizedRoot}/${file}`
  const dot = file.lastIndexOf('.')
  const workspaceKey = workspaceRefKey({ kind: 'local', path: normalizedRoot }) ?? normalizedRoot
  useAppPageStore.getState().showWorkbench({
    restoreWorkspace: false,
    keepReturnTarget: true,
  })
  openAgentFileTab(
    fileTabDraft(
      {
        name: file,
        path: filePath,
        type: 'file',
        extension: dot > 0 ? file.slice(dot).toLowerCase() : undefined,
      },
      workspaceKey,
    ),
    workspaceKey,
    true,
  )
  return true
}
