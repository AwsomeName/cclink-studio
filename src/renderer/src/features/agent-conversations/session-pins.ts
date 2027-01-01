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
export function useSessionMarks(ref: WorkspaceRef, source?: string) {
  const pins = useUIStore((s) => s.sessionPins)
  const independent = useUIStore((s) => s.independentSessions)
  const keyFor = (id: string, hubSource?: string | null) =>
    sessionPinKey(ref, id, hubSource ?? source)
  const order = ({ id, hubSource }: PinRow) => pins[keyFor(id, hubSource)] ?? 0
  const independentAt = ({ id, hubSource }: PinRow) => independent[keyFor(id, hubSource)]
  return { keyFor, order, independentAt }
}

export function toggleSessionPin(key: string) {
  const { sessionPins, setSessionPin } = useUIStore.getState()
  if (sessionPins[key]) return setSessionPin(key, null)
  // Even a same-millisecond pin or a clock change must put this row first.
  const order = Object.values(sessionPins).reduce((max, n) => Math.max(max, n + 1), Date.now())
  setSessionPin(key, order)
}

// Only an explicit archive is evidence. Search, pagination and disconnection can all hide live rows.
export function useClearArchivedMarks(ref: WorkspaceRef, archived: readonly PinRow[]) {
  const pins = useUIStore((s) => s.sessionPins)
  const independent = useUIStore((s) => s.independentSessions)
  const committing = useWorkspaceStore((s) => s.committing)
  const { generation, ownerRevision } = captureActiveWorkspaceTarget()
  useEffect(() => {
    if (
      committing ||
      !archived.length ||
      (!Object.keys(pins).length && !Object.keys(independent).length)
    )
      return
    if (
      !isWorkspaceTargetCurrent({ generation, ownerRevision, ref }) ||
      isWorkspaceStateRestoring()
    )
      return
    const store = useUIStore.getState()
    if (store.sessionPins !== pins || store.independentSessions !== independent) return
    for (const row of archived)
      clearSessionMarks({ generation, ownerRevision, ref }, row.id, row.hubSource)
  }, [archived, committing, pins, independent, ref, generation, ownerRevision])
}

function marksFor(key: string) {
  const { sessionPins, independentSessions } = useUIStore.getState()
  return { order: sessionPins[key], at: independentSessions[key] }
}

export function clearSessionMarks(workspace: WorkspaceTarget, id: string, source?: string | null) {
  if (!isWorkspaceTargetCurrent(workspace) || isWorkspaceStateRestoring()) return
  const key = sessionPinKey(workspace.ref, id, source)
  const marks = marksFor(key)
  const ui = useUIStore.getState()
  if (marks.order) ui.setSessionPin(key, null)
  if (marks.at) ui.setIndependentSessions([key], null)
  return marks
}

// The list can receive the confirmed archive before the command's promise settles.
export function prepareMarkArchive(workspace: WorkspaceTarget, { id, hubSource }: PinRow) {
  const key = sessionPinKey(workspace.ref, id, hubSource)
  const before = marksFor(key)
  return () => {
    const latest = clearSessionMarks(workspace, id, hubSource)
    const order = latest?.order ?? before.order
    const at = latest?.at ?? before.at
    if (!order && !at) return
    return () => {
      if (!isWorkspaceTargetCurrent(workspace) || isWorkspaceStateRestoring()) return
      const ui = useUIStore.getState()
      if (order && !ui.sessionPins[key]) ui.setSessionPin(key, order)
      if (at && !ui.independentSessions[key]) ui.setIndependentSessions([key], at)
    }
  }
}
