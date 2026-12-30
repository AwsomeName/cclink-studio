import { create } from 'zustand'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import type { CompanySection } from '../company-workspace/company-workspace-commands'

/** Main owns bindings; this is a disposable projection and a transient setup request. */
export const useFixedSpacesStore = create<{
  spaces: FixedSpaces | null
  setup: {
    preferredPath?: string
    section: CompanySection
    generation: number
    error?: string
  } | null
  /** My Space is not set up yet: the first-use wizard is shown; nothing exists on disk. */
  firstUse: boolean
  firstUseBusy: boolean
}>(() => ({ spaces: null, setup: null, firstUse: false, firstUseBusy: false }))

export function isHubWorkspace(ref: WorkspaceRef, spaces = useFixedSpacesStore.getState().spaces) {
  return ref.kind === 'local' && ref.path === spaces?.hub?.workspacePath
}

export function activeProjectSource(workspace: WorkspaceRef) {
  return isHubWorkspace(workspace) ? useAppPageStore.getState().hubSource : undefined
}
