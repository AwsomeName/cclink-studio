import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { isWorkspaceTargetCurrent, type WorkspaceTarget } from '../../stores/workspace-store'
import { isWorkspaceStateRestoring } from '../../utils/workspace-state'

// Layout is already owner-scoped. Include the remote root in case a host rebinds its workspace id.
export function sessionPinKey(ref: WorkspaceRef, id: string, source?: string | null) {
  return JSON.stringify([
    workspaceRefKey(ref),
    ref.kind === 'remote' ? ref.path : (source ?? null),
    id,
  ])
}

export function comparePinOrder(a = 0, b = 0) {
  return b - a
}

type PinRow = { id: string; hubSource?: string | null }
export function useSessionPins(ref: WorkspaceRef, source?: string) {
  const pins = useUIStore((s) => s.sessionPins)
  const order = ({ id, hubSource }: PinRow) =>
    pins[sessionPinKey(ref, id, hubSource ?? source)] ?? 0
  return { order, compare: (a: PinRow, b: PinRow) => comparePinOrder(order(a), order(b)) }
}

export function toggleSessionPin(key: string) {
  const { sessionPins, setSessionPin } = useUIStore.getState()
  if (sessionPins[key]) return setSessionPin(key, null)
  // Even a same-millisecond pin or a clock change must put this row first.
  const order = Object.values(sessionPins).reduce((max, n) => Math.max(max, n + 1), Date.now())
  setSessionPin(key, order)
}

// Called after a successful archive/delete. Only the matching undo may restore this order.
export function clearSessionPin(workspace: WorkspaceTarget, id: string, source?: string | null) {
  if (!isWorkspaceTargetCurrent(workspace) || isWorkspaceStateRestoring()) return
  const key = sessionPinKey(workspace.ref, id, source)
  const { sessionPins, setSessionPin } = useUIStore.getState()
  const order = sessionPins[key]
  if (!order) return
  setSessionPin(key, null)
  return () => {
    if (
      isWorkspaceTargetCurrent(workspace) &&
      !isWorkspaceStateRestoring() &&
      !useUIStore.getState().sessionPins[key]
    )
      setSessionPin(key, order)
  }
}
