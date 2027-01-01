import { useSyncExternalStore } from 'react'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'

const inFlightScopes = new Set<string>()
const inFlightListeners = new Set<() => void>()

function notifyInFlight(): void {
  for (const listener of inFlightListeners) listener()
}

function subscribeInFlight(listener: () => void): () => void {
  inFlightListeners.add(listener)
  return () => inFlightListeners.delete(listener)
}

function hubForPage({ page, hubSource }: ReturnType<typeof useAppPageStore.getState>) {
  if (page === 'project-hub') return hubSource ?? null
  return page === 'settings' ? hubSource : undefined
}

export function currentHubScope() {
  return hubForPage(useAppPageStore.getState())
}

function scopeLockKey(ref: WorkspaceRef, hubScope: string | null | undefined): string {
  return JSON.stringify([workspaceRefKey(ref) ?? 'global', hubScope ?? null])
}

async function runWithScopeLock(key: string, task: () => Promise<void>): Promise<void> {
  if (inFlightScopes.has(key)) return
  inFlightScopes.add(key)
  try {
    notifyInFlight()
    await task()
  } finally {
    inFlightScopes.delete(key)
    notifyInFlight()
  }
}

export function useSessionBatchBusy() {
  const activeRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const hubScope = useAppPageStore(hubForPage)
  const lockKey = scopeLockKey(activeRef, hubScope)
  return useSyncExternalStore(
    subscribeInFlight,
    () => inFlightScopes.has(lockKey),
    () => false,
  )
}

export function captureSessionBatch() {
  const workspace = captureActiveWorkspaceTarget()
  const hubScope = currentHubScope()
  const lockKey = scopeLockKey(workspace.ref, hubScope)
  return {
    workspace,
    hubScope,
    busy: () => inFlightScopes.has(lockKey),
    isCurrent: () => isWorkspaceTargetCurrent(workspace) && currentHubScope() === hubScope,
    runWithLock: (task: () => Promise<void>) => runWithScopeLock(lockKey, task),
  }
}

export async function runSerially<T>(
  items: readonly T[],
  current: () => boolean,
  task: (item: T) => Promise<void>,
) {
  for (const item of items) {
    if (!current()) break
    await task(item)
  }
}
