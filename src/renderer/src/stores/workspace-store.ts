import type { RemoteStatus } from '@shared/remote-protocol'
import { sameRemoteWorkspace } from '@shared/remote-file-path'
import { create } from 'zustand'
import type { WorkspaceSettingsSnapshot } from '@shared/workspace-settings'
import type { WorkspaceRef } from '../../../shared/workspace-ref'
import {
  globalWorkspaceRef,
  sameWorkspaceIdentity,
  workspaceRefLabel,
  workspaceRefSourceLabel,
} from '../../../shared/workspace-ref'
import { getWorkspaceOwnerRevision, setWorkspaceStateRef } from '../utils/workspace-state'

export interface WorkspaceTarget {
  readonly ref: WorkspaceRef
  readonly generation: number
  readonly ownerRevision?: number
}

interface WorkspaceState {
  committing: boolean
  /** Incoming routing ids are reserved only while main confirms activation. */
  committingConversationIds?: ReadonlySet<string>
  activeWorkspaceRef: WorkspaceRef
  settingsSnapshot: WorkspaceSettingsSnapshot | null
  refreshSettings: () => Promise<void>
  remoteStatus: Pick<RemoteStatus, 'state' | 'capabilities' | 'compatibility'> | null | undefined
  refreshRemoteStatus: () => Promise<void>
  homeRevision: number
  homeDrafting: boolean
  refreshing: boolean
  generation: number
  commitActiveWorkspace: (ref: WorkspaceRef, confirmedGeneration?: number) => void
}

let statusRequest = 0

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  committing: false,
  activeWorkspaceRef: globalWorkspaceRef(),
  remoteStatus: undefined,
  refreshRemoteStatus: async () => {
    const { activeWorkspaceRef: ref, generation } = get()
    if (ref.kind !== 'remote') return
    const request = ++statusRequest
    set({ remoteStatus: undefined })
    try {
      const status = await window.cclinkStudio.remote.getStatus(ref)
      if (get().generation === generation && request === statusRequest)
        set({
          remoteStatus: sameRemoteWorkspace(status.ref, ref)
            ? {
                state: status.state,
                capabilities: status.capabilities,
                compatibility: status.compatibility,
              }
            : null,
        })
    } catch {
      if (get().generation === generation && request === statusRequest) set({ remoteStatus: null })
    }
  },
  homeRevision: 0,
  homeDrafting: false,
  refreshing: false,
  generation: 0,
  settingsSnapshot: null,
  refreshSettings: async () => {
    const { activeWorkspaceRef: ref, generation } = get()
    if (ref.kind !== 'local') return
    try {
      const snapshot = await window.cclinkStudio.workspaceState.getSettings?.(ref.path)
      if (snapshot && get().generation === generation) set({ settingsSnapshot: snapshot })
    } catch (error) {
      if (get().generation === generation)
        set({
          settingsSnapshot: {
            workspacePath: ref.path,
            settings: { version: 1, name: workspaceRefLabel(ref), type: 'general' },
            revision: null,
            status: 'unavailable',
            error: String(error),
          },
        })
    }
  },

  commitActiveWorkspace: (ref, confirmedGeneration) => {
    setWorkspaceStateRef(ref)
    set((state) => ({
      activeWorkspaceRef: ref,
      remoteStatus: undefined,
      generation: confirmedGeneration ?? state.generation + 1,
      homeRevision: 0,
      homeDrafting: false,
      refreshing: false,
      settingsSnapshot: null,
    }))
    void get().refreshSettings()
  },
}))

/** Ordinary projects share the same navigation, including after a Git clone. */
export function isStandardProject({ activeWorkspaceRef: ref, settingsSnapshot }: WorkspaceState) {
  if (ref.kind !== 'local') return false
  const snapshot = settingsSnapshot?.workspacePath === ref.path ? settingsSnapshot : null
  const type = snapshot?.settings.type ?? 'general'
  return !snapshot?.customSpace && (type === 'general' || type === 'electronics')
}

export function captureActiveWorkspaceTarget(): WorkspaceTarget {
  const state = useWorkspaceStore.getState()
  return {
    ref: state.activeWorkspaceRef,
    generation: state.generation,
    ownerRevision: getWorkspaceOwnerRevision(),
  }
}

export function isWorkspaceTargetCurrent(target: WorkspaceTarget): boolean {
  const state = useWorkspaceStore.getState()
  return (
    !state.committing &&
    state.generation === target.generation &&
    (target.ownerRevision === undefined || target.ownerRevision === getWorkspaceOwnerRevision()) &&
    sameWorkspaceIdentity(state.activeWorkspaceRef, target.ref)
  )
}

export function getWorkspaceDisplayTitle(ref: WorkspaceRef): string {
  return workspaceRefLabel(ref)
}

export function getWorkspaceDisplayMeta(ref: WorkspaceRef): string {
  return workspaceRefSourceLabel(ref)
}
