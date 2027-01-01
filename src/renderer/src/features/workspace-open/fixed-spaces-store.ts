import type { FixedSpaceRole } from '@shared/fixed-spaces'
import type { LocalWorkspaceRef, WorkspaceRef } from '@shared/workspace-ref'
import { isHubWorkspace, useFixedSpacesStore } from './fixed-spaces-state'
import { useToastStore } from '../../components/common/Toast'
import { useAppPageStore, type FixedPage } from '../../stores/app-page-store'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import {
  beginWorkspaceRuntimeTransition,
  isWorkspaceRuntimeTransitionCurrent,
} from '../../utils/workspace-transition'
import { openWorkspaceRef } from './workspace-open-controller'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import type { CompanySection } from '../company-workspace/company-workspace-commands'
import { showDefaultWorkspaceHome, showWorkspaceHome } from './workspace-home-navigation'

export { isHubWorkspace, useFixedSpacesStore }

export function dismissIdleFirstUse() {
  const { firstUse, firstUseBusy } = useFixedSpacesStore.getState()
  if (useFixedSpacesStore.getState().setup) useFixedSpacesStore.setState({ setup: null })
  if (firstUse && !firstUseBusy) useFixedSpacesStore.setState({ firstUse: false })
}

export async function refreshFixedSpaces(): Promise<FixedSpaces> {
  const spaces = await window.cclinkStudio.workspaceState.getFixedSpaces()
  useFixedSpacesStore.setState({ spaces })
  return spaces
}

export function isHostsWorkspace(
  ref: WorkspaceRef,
  spaces = useFixedSpacesStore.getState().spaces,
) {
  return ref.kind === 'local' && ref.path === spaces?.hosts?.workspacePath
}

export function isMemoryWorkspace(
  ref: WorkspaceRef,
  spaces = useFixedSpacesStore.getState().spaces,
) {
  return ref.kind === 'local' && ref.path === spaces?.memory?.workspacePath
}

export function isSettingsWorkspace(
  ref: WorkspaceRef,
  spaces = useFixedSpacesStore.getState().spaces,
) {
  return ref.kind === 'local' && ref.path === spaces?.settings?.workspacePath
}

export function workspacePage(
  ref = useWorkspaceStore.getState().activeWorkspaceRef,
  spaces = useFixedSpacesStore.getState().spaces,
): FixedPage | 'workbench' {
  if (isMemoryWorkspace(ref, spaces)) return 'memory'
  if (isSettingsWorkspace(ref, spaces)) return 'settings'
  if (isHubWorkspace(ref, spaces)) return 'project-hub'
  return 'workbench'
}

export async function openPersonalSpace(): Promise<LocalWorkspaceRef | null> {
  const ref = await openFixedSpace('personal')
  if (!ref) return null
  return showDefaultWorkspaceHome(ref) ? ref : null
}

export async function openBoundCompany(
  section: CompanySection,
  generation?: number,
): Promise<boolean> {
  return !!(await openFixedSpace('company', section, generation))
}

// Only first-use setup and identity checks depend on the role.
async function resolveFixedPath(role: FixedSpaceRole, generation: number, section: CompanySection) {
  const api = window.cclinkStudio.workspaceState
  if (role === 'personal') {
    const spaces = await api.ensurePersonalSpace().catch((error) => {
      useFsStore.setState({ error: '我的空间暂时打不开，资料已保留：' + String(error) })
      throw error
    })
    if (!isWorkspaceRuntimeTransitionCurrent(generation)) return
    useFixedSpacesStore.setState({ spaces })
    if (!spaces.personal) {
      useAppPageStore.getState().showWorkbench()
      useFixedSpacesStore.setState({ firstUse: true })
    }
    return spaces.personal?.workspacePath
  }
  if (role === 'company') {
    const spaces = await refreshFixedSpaces()
    if (!isWorkspaceRuntimeTransitionCurrent(generation)) return
    if (!spaces.company) {
      useFixedSpacesStore.setState({ setup: { section, generation } })
      return
    }
  }
  const result = await api.resolveFixedSpace(role)
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return
  if (!result.success || !result.workspacePath) {
    if (role === 'hub') throw Error(result.error || '项目管理工作空间不可用')
    if (role === 'hosts') throw Error(result.error || '主机工作空间不可用')
    if (role === 'memory') throw Error(result.error || '记忆工作空间不可用')
    if (role === 'settings') throw Error(result.error || '设置工作空间不可用')
    useFixedSpacesStore.setState({
      setup: { section, generation, error: result.error || '原公司目录不可用' },
    })
    return
  }
  if (useFixedSpacesStore.getState().spaces?.[role]?.workspacePath !== result.workspacePath) {
    const spaces = await refreshFixedSpaces()
    if (spaces[role]?.workspacePath !== result.workspacePath) throw Error('工作空间已变化，请重试')
  }
  return result.workspacePath
}

export async function openFixedSpace(
  role: FixedSpaceRole,
  section: CompanySection = 'overview',
  generation = beginWorkspaceRuntimeTransition(),
): Promise<LocalWorkspaceRef | null> {
  const path = await resolveFixedPath(role, generation, section)
  if (!path || !isWorkspaceRuntimeTransitionCurrent(generation)) return null
  await openWorkspaceRef({ kind: 'local', path }, { generation })
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  return active.kind === 'local' && active.path === path ? active : null
}

/** The fixed label does not override the project's explicit type. */
export async function openCompanySpaceHome(): Promise<boolean> {
  const generation = beginWorkspaceRuntimeTransition()
  try {
    if (!(await openBoundCompany('overview', generation))) return false
    if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
    const {
      activeWorkspaceRef: ref,
      settingsSnapshot: previous,
      refreshSettings,
    } = useWorkspaceStore.getState()
    if (ref.kind !== 'local') return false
    await refreshSettings()
    if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
    const { activeWorkspaceRef: active, settingsSnapshot: snapshot } = useWorkspaceStore.getState()
    if (active.kind !== 'local' || active.path !== ref.path) return false
    // refreshSettings ignores mismatched IPC replies and keeps the previous snapshot.
    if (snapshot === previous || snapshot?.workspacePath !== ref.path)
      throw Error('项目设置未刷新，请重试')
    if (snapshot.status === 'unavailable' || snapshot.status === 'invalid') {
      useToastStore.getState().show(snapshot.error || '无法读取项目设置，请重试', 'error')
      return false
    }
    return showWorkspaceHome(ref)
  } catch (error) {
    if (isWorkspaceRuntimeTransitionCurrent(generation))
      useToastStore.getState().show(String(error), 'error')
    return false
  }
}
