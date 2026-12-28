import { findFixedSpaceRoleByPath } from '@shared/fixed-spaces'
import type { DeclarativeSettingsFileName } from '@shared/ipc/settings'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { resolveSettingsAgentWorkspaceLabel } from './SettingsAgentBanner'
import { fileTabDraft } from '../../features/local-browse/local-file-draft'
import {
  isSettingsWorkspace,
  workspacePage,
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
  type FixedPage,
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

async function activateFixedWorkspace(page: FixedPage): Promise<boolean> {
  try {
    if (workspacePage() !== page && !(await openFixedSpace(page === 'project-hub' ? 'hub' : page)))
      return false
    if (workspacePage() !== page) return false
    const ui = useUIStore.getState()
    if (!ui.sidebarVisible) useUIStore.setState({ sidebarVisible: true })
    if (page !== 'settings') ui.showAgentChat()
    return true
  } catch (error) {
    if (page === 'project-hub') throw error
    useToastStore
      .getState()
      .show(error instanceof Error ? error.message : '打开固定空间失败', 'error')
    return false
  }
}

async function restoreReturnWorkspace(target?: WorkspaceRef): Promise<boolean> {
  const origin = workspacePage()
  if (origin === 'workbench') return true
  const projects = useOpenProjectsStore.getState()
  const spaces = useFixedSpacesStore.getState().spaces
  try {
    if (target === undefined) {
      // A cold restore has no transient source. Never initialize My Space here.
      target = projectStripEntries(projects, spaces)[0]
      if (!target && spaces?.personal) return !!(await openPersonalSpace())
    }
    if (target?.kind === 'local') {
      const role = findFixedSpaceRoleByPath(spaces, target.path)
      if (role) {
        const page = workspacePage(target)
        if (page !== origin)
          return page === 'workbench'
            ? !!(await openFixedSpace(role))
            : await activateFixedWorkspace(page)
      } else if (projects.openProjectPaths.includes(target.path)) {
        await openWorkspaceRef(target)
        return workspacePage() !== origin
      }
    } else if (target?.kind === 'remote') {
      const key = workspaceRefKey(target)
      const opened = projects.openRemoteWorkspaceRefs.find((ref) => workspaceRefKey(ref) === key)
      if (opened) {
        await openWorkspaceRef(opened)
        return workspacePage() !== origin
      }
    }
    await useFsStore.getState().closeWorkspace()
    return workspacePage() !== origin
  } catch (error) {
    useToastStore.getState().show(String(error), 'error')
    return false
  }
}

export function installSettingsWorkspaceNavigation(): void {
  registerSettingsWorkspaceDriver({
    canDriveWorkspace: canDriveSettingsWorkspace,
    captureReturnTarget: () => useWorkspaceStore.getState().activeWorkspaceRef,
    workspaceLabel: (ref) =>
      resolveSettingsAgentWorkspaceLabel(
        ref,
        useFixedSpacesStore.getState().spaces,
        useWorkspaceStore.getState().settingsSnapshot,
      ),
    workspacePage,
    openFixedWorkspace: activateFixedWorkspace,
    restoreReturnWorkspace,
  })
}

installSettingsWorkspaceNavigation()

export async function openMemoryWorkbench(): Promise<boolean> {
  useAppPageStore.getState().openMemory()
  await waitForSettingsNavigationIdle()
  return useAppPageStore.getState().page === 'memory'
}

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
