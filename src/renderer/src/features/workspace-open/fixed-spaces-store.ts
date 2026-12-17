import { useDiaryNavigation } from './personal-diary-navigation'
import { create } from 'zustand'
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
}>(() => ({ spaces: null, setup: null, firstUse: false }))

export async function refreshFixedSpaces(): Promise<FixedSpaces> {
  const spaces = await window.cclinkStudio.workspaceState.getFixedSpaces()
  useFixedSpacesStore.setState({ spaces })
  return spaces
}

export async function openPersonalSpace(): Promise<void> {
  const nav = useDiaryNavigation.getState()
  const home =
    nav.personal?.path === useFixedSpacesStore.getState().spaces?.personal?.workspacePath
      ? nav.personal?.layout.home
      : undefined
  nav.setPage(home && home !== '文件' ? home : '今天')
  const generation = beginWorkspaceRuntimeTransition()
  const spaces = await window.cclinkStudio.workspaceState.ensurePersonalSpace().catch((error) => {
    useFsStore.setState({ error: '我的空间暂时打不开，资料已保留：' + String(error) })
    throw error
  })
  useFixedSpacesStore.setState({ spaces })
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return
  const path = spaces.personal?.workspacePath
  if (!path) {
    useFixedSpacesStore.setState({ firstUse: true })
    return
  }
  const ref = { kind: 'local' as const, path }
  await openWorkspaceRef(ref)
  showWorkspaceHome(ref)
}

export async function openBoundCompany(section: CompanySection): Promise<boolean> {
  const generation = beginWorkspaceRuntimeTransition()
  const spaces = await refreshFixedSpaces()
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
  if (!spaces.company) {
    useFixedSpacesStore.setState({ setup: { section, generation } })
    return false
  }
  const result = await window.cclinkStudio.workspaceState.resolveFixedSpace('company')
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
  if (!result.success || !result.workspacePath) {
    useFixedSpacesStore.setState({
      setup: { section, generation, error: result.error || '原公司目录不可用' },
    })
    return false
  }
  await openWorkspaceRef({ kind: 'local', path: result.workspacePath })
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  return active.kind === 'local' && active.path === result.workspacePath
}

/** The fixed label does not override the project's explicit type. */
export async function openCompanySpaceHome(): Promise<void> {
  if (await openBoundCompany('overview')) {
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    await useWorkspaceStore.getState().refreshSettings()
    showWorkspaceHome(ref)
  }
}
