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

export type WorkspaceRemoteStatus = Pick<
  RemoteStatus,
  'state' | 'capabilities' | 'compatibility' | 'endpointName' | 'remoteError'
>

interface WorkspaceState {
  committing: boolean
  /** Incoming routing ids are reserved only while main confirms activation. */
  committingConversationIds?: ReadonlySet<string>
  activeWorkspaceRef: WorkspaceRef
  settingsSnapshot: WorkspaceSettingsSnapshot | null
  refreshSettings: () => Promise<void>
  remoteStatus: WorkspaceRemoteStatus | null | undefined
  remoteStatusError: string | null
  invalidateRemoteStatus: () => void
  refreshRemoteStatus: () => Promise<void>
  homeRevision: number
  homeDrafting: boolean
  refreshing: boolean
  generation: number
  commitActiveWorkspace: (ref: WorkspaceRef, confirmedGeneration?: number) => void
}

let statusRequest = 0
let settingsRequest = 0

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  committing: false,
  activeWorkspaceRef: globalWorkspaceRef(),
  remoteStatus: undefined,
  remoteStatusError: null,
  invalidateRemoteStatus: () => {
    statusRequest++
    set({ remoteStatus: null, remoteStatusError: null })
  },
  refreshRemoteStatus: async () => {
    const target = captureActiveWorkspaceTarget()
    const { ref } = target
    if (ref.kind !== 'remote') return
    const request = ++statusRequest
    set({ remoteStatus: undefined, remoteStatusError: null })
    try {
      const status = await window.cclinkStudio.remote.getStatus(ref)
      if (isWorkspaceTargetCurrent(target) && request === statusRequest)
        set({
          remoteStatus: sameRemoteWorkspace(status.ref, ref)
            ? {
                state: status.state,
                capabilities: status.capabilities,
                compatibility: status.compatibility,
                endpointName: status.endpointName,
                remoteError: status.remoteError,
              }
            : null,
        })
    } catch (error) {
      if (isWorkspaceTargetCurrent(target) && request === statusRequest)
        set({
          remoteStatus: null,
          remoteStatusError: error instanceof Error ? error.message : String(error),
        })
    }
  },
  homeRevision: 0,
  homeDrafting: false,
  refreshing: false,
  generation: 0,
  settingsSnapshot: null,
  refreshSettings: async () => {
    const target = captureActiveWorkspaceTarget()
    const { ref } = target
    if (ref.kind !== 'local') return
    const request = ++settingsRequest
    // A refresh starts inside commitActiveWorkspace, before the committing flag
    // is released. Its receipt belongs to the committed identity.
    const current = () => request === settingsRequest && matchesActiveWorkspace(target)
    try {
      const snapshot = await window.cclinkStudio.workspaceState.getSettings?.(ref.path)
      if (snapshot?.workspacePath === ref.path && current()) set({ settingsSnapshot: snapshot })
    } catch (error) {
      if (current())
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
    settingsRequest++
    statusRequest++
    setWorkspaceStateRef(ref)
    set((state) => ({
      activeWorkspaceRef: ref,
      remoteStatus: undefined,
      remoteStatusError: null,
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
  return !useWorkspaceStore.getState().committing && matchesActiveWorkspace(target)
}

function matchesActiveWorkspace(target: WorkspaceTarget) {
  const state = useWorkspaceStore.getState()
  return (
    state.generation === target.generation &&
    (target.ownerRevision === undefined || target.ownerRevision === getWorkspaceOwnerRevision()) &&
    sameWorkspaceIdentity(state.activeWorkspaceRef, target.ref)
  )
}

export function workspaceSettingsTitle(ref: WorkspaceRef) {
  return ref.kind === 'remote' ? '项目信息' : '项目设置'
}

export function getWorkspaceDisplayTitle(ref: WorkspaceRef): string {
  return workspaceRefLabel(ref)
}

export function getWorkspaceDisplayMeta(ref: WorkspaceRef): string {
  return workspaceRefSourceLabel(ref)
}

// During commit the renderer still shows the outgoing project but its snapshot
// has already been captured. Resolve ownership only after hydration is complete.
export function afterWorkspaceCommit() {
  return new Promise<void>((resolve) => {
    const off = useWorkspaceStore.subscribe((state) => {
      if (!state.committing) {
        off()
        resolve()
      }
    })
  })
}
