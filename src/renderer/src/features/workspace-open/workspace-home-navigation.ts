import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useFixedSpacesStore } from './fixed-spaces-state'
import {
  isHostsWorkspace,
  isHubWorkspace,
  isMemoryWorkspace,
  isSettingsWorkspace,
} from './fixed-spaces-store'
import { useDiaryNavigation } from './personal-diary-navigation'
import { useAppPageStore } from '../../stores/app-page-store'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import { openHosting } from '../personal-app/hosting-navigation'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore, type AgentPanelModeSource } from '../../stores/ui-store'
import { useWorkspaceStore, workspaceSettingsTitle } from '../../stores/workspace-store'

export function showDefaultWorkspaceHome(ref: WorkspaceRef): boolean {
  const { activeWorkspaceRef, settingsSnapshot } = useWorkspaceStore.getState()
  if (!sameWorkspaceIdentity(activeWorkspaceRef, ref)) return false
  if (
    ref.kind === 'local' &&
    settingsSnapshot?.workspacePath === ref.path &&
    settingsSnapshot.settings.type === 'diary'
  ) {
    useDiaryNavigation.getState().showHome(ref.path)
  }
  return showWorkspaceHome(ref)
}

/** Reveal the requested landing page without discarding the workspace's restored tabs. */
export function showWorkspaceHome(
  ref: WorkspaceRef,
  source: AgentPanelModeSource = 'user',
  section?: 'workspace' | 'progress' | 'personalization',
): boolean {
  if (
    ref.kind === 'global' ||
    !sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, ref)
  )
    return false
  if (isHubWorkspace(ref) && (!section || section === 'workspace')) {
    useAppPageStore.getState().openProjectHub()
    if (section === 'workspace') useAppPageStore.setState({ hubSettingsRequested: true })
    else
      useTabStore
        .getState()
        .openTab({ type: 'workspace-home', title: '研发总览', icon: '⌂', hubPath: ['home'] })
    return true
  }
  if (
    section === 'workspace' &&
    (isHostsWorkspace(ref) || isSettingsWorkspace(ref) || isMemoryWorkspace(ref))
  )
    return false
  if (isHostsWorkspace(ref) && !section) {
    useAppPageStore.getState().showWorkbench()
    useUIStore.getState().showPanel('workspace-home')
    // The host scope always has an overview; its title names the selected host.
    const { tabs, tabScope, activateTab } = useTabStore.getState()
    const home = tabs.find((tab) => tab.type === 'workspace-home' && tab.tabScope === tabScope)
    if (home) activateTab(home.id)
    return true
  }
  if (
    section === 'personalization' &&
    ref.kind === 'local' &&
    !isFixedSpacePath(useFixedSpacesStore.getState().spaces, ref.path)
  ) {
    openHosting(ref.path, 'apps')
    return true
  }
  if (
    (section && section !== 'workspace') ||
    (ref.kind === 'local' && isFixedSpacePath(useFixedSpacesStore.getState().spaces, ref.path))
  )
    useUIStore.getState().showPanel('workspace-home')
  if (useUIStore.getState().agentPanelMode === 'center')
    useUIStore.getState().setAgentPanelMode('right', source)
  useTabStore.getState().openTab({
    type:
      section === 'workspace' || section === 'personalization'
        ? 'settings'
        : section === 'progress'
          ? 'workspace-progress'
          : 'workspace-home',
    title:
      section === 'personalization'
        ? '个性化设置'
        : section === 'workspace'
          ? workspaceSettingsTitle(ref)
          : section === 'progress'
            ? '进度'
            : '项目首页',
    settingsSection: section === 'workspace' || section === 'personalization' ? section : undefined,
    icon:
      section === 'personalization'
        ? '☷'
        : section === 'workspace'
          ? '⚙'
          : section === 'progress'
            ? '◷'
            : '⌂',
    workspaceRef: ref,
  })
  return true
}
