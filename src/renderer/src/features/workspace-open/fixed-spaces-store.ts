import type { FixedSpaceRole } from '@shared/fixed-spaces'
import type { LocalWorkspaceRef, WorkspaceRef } from '@shared/workspace-ref'
import { useDiaryNavigation } from './personal-diary-navigation'
import { create } from 'zustand'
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
import { showWorkspaceHome } from './workspace-home-navigation'

/** Main owns bindings; this is a disposable projection and a transient setup request. */
export const useFixedSpacesStore = create<{
  spaces: FixedSpaces | null
  setup: { section: CompanySection; generation: number; error?: string } | null
  /** My Space is not set up yet: the first-use wizard is shown; nothing exists on disk. */
  firstUse: boolean
  firstUseBusy: boolean
}>(() => ({ spaces: null, setup: null, firstUse: false, firstUseBusy: false }))

export function dismissIdleFirstUse() {
  const { firstUse, firstUseBusy } = useFixedSpacesStore.getState()
  if (firstUse && !firstUseBusy) useFixedSpacesStore.setState({ firstUse: false })
}

export async function refreshFixedSpaces(): Promise<FixedSpaces> {
  const spaces = await window.cclinkStudio.workspaceState.getFixedSpaces()
  useFixedSpacesStore.setState({ spaces })
  return spaces
}

export function isHubWorkspace(ref: WorkspaceRef, spaces = useFixedSpacesStore.getState().spaces) {
  return ref.kind === 'local' && ref.path === spaces?.hub?.workspacePath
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
  const nav = useDiaryNavigation.getState()
  const home = nav.personal?.path === ref.path ? nav.personal.layout.home : undefined
  nav.setPage(home && home !== '文件' && home !== '记忆' ? home : '今天')
  return showWorkspaceHome(ref) ? ref : null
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
    if (spaces[role]?.workspacePath !== result.workspacePath) throw Error('固定空间已变化，请重试')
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
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    await useWorkspaceStore.getState().refreshSettings()
    if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
    return showWorkspaceHome(ref)
  } catch (error) {
    if (isWorkspaceRuntimeTransitionCurrent(generation))
      useToastStore.getState().show(String(error), 'error')
    return false
  }
}
