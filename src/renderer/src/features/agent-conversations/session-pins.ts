import { useEffect } from 'react'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  useWorkspaceStore,
  isWorkspaceTargetCurrent,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import { isWorkspaceStateRestoring } from '../../utils/workspace-state'

// Layout is already owner-scoped. Include the remote root in case a host rebinds its workspace id.
export function sessionPinKey(ref: WorkspaceRef, id: string, source?: string | null) {
  return JSON.stringify([
    workspaceRefKey(ref),
    ref.kind === 'remote' ? ref.path : (source ?? null),
    id,
  ])
}

/** Ids pinned in this project, whether or not their rows are listed at the moment. */
export function pinnedSessionIds(ref: WorkspaceRef, pins: Record<string, number>): string[] {
  return Object.keys(pins).flatMap((key) => {
    try {
      const id: unknown = JSON.parse(key)[2]
      return typeof id === 'string' && sessionPinKey(ref, id) === key ? [id] : []
    } catch {
      return []
    }
  })
}

export function comparePinOrder(a = 0, b = 0) {
  return b - a
}

type PinRow = { id: string; hubSource?: string | null }
export function useSessionPins(ref: WorkspaceRef, source?: string) {
  const pins = useUIStore((s) => s.sessionPins)
  const order = ({ id, hubSource }: PinRow) =>
    pins[sessionPinKey(ref, id, hubSource ?? source)] ?? 0
  return { order }
}

export function toggleSessionPin(key: string) {
  const { sessionPins, setSessionPin } = useUIStore.getState()
  if (sessionPins[key]) return setSessionPin(key, null)
  // Even a same-millisecond pin or a clock change must put this row first.
  const order = Object.values(sessionPins).reduce((max, n) => Math.max(max, n + 1), Date.now())
  setSessionPin(key, order)
}

// Only an explicit archive is evidence. Search, pagination and disconnection can all hide live rows.
export function useClearArchivedPins(ref: WorkspaceRef, archived: readonly PinRow[]) {
  const pins = useUIStore((s) => s.sessionPins)
  const committing = useWorkspaceStore((s) => s.committing)
  const { generation, ownerRevision } = captureActiveWorkspaceTarget()
  useEffect(() => {
    if (committing || !archived.length || !Object.keys(pins).length) return
    if (
      !isWorkspaceTargetCurrent({ generation, ownerRevision, ref }) ||
      isWorkspaceStateRestoring()
    )
      return
    const store = useUIStore.getState()
    if (store.sessionPins !== pins) return
    for (const row of archived) {
      const key = sessionPinKey(ref, row.id, row.hubSource)
      if (pins[key]) store.setSessionPin(key, null)
    }
  }, [archived, committing, pins, ref, generation, ownerRevision])
}

export function clearSessionPin(workspace: WorkspaceTarget, id: string, source?: string | null) {
  if (!isWorkspaceTargetCurrent(workspace) || isWorkspaceStateRestoring()) return
  const key = sessionPinKey(workspace.ref, id, source)
  const { sessionPins, setSessionPin } = useUIStore.getState()
  const order = sessionPins[key]
  if (order) setSessionPin(key, null)
  return order
}

// The list can receive the confirmed archive before the command's promise settles.
export function preparePinArchive(workspace: WorkspaceTarget, { id, hubSource }: PinRow) {
  const key = sessionPinKey(workspace.ref, id, hubSource)
  const before = useUIStore.getState().sessionPins[key]
  return () => {
    const order = clearSessionPin(workspace, id, hubSource) ?? before
    if (!order) return
    return () => {
      if (
        isWorkspaceTargetCurrent(workspace) &&
        !isWorkspaceStateRestoring() &&
        !useUIStore.getState().sessionPins[key]
      )
        useUIStore.getState().setSessionPin(key, order)
    }
  }
}
