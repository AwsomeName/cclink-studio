import { sameRemoteWorkspace, isRemotePathWithin } from '@shared/remote-file-path'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteFileDraft } from '@shared/ipc/remote'

export interface RemoteFileDraftController {
  save(): Promise<boolean>
  discard(): void
}

export interface RemoteFileDraftSnapshot {
  ref: RemoteWorkspaceRef
  path: string
  content: string
  savedContent: string
  sha256: string
  pendingMutation?: RemoteFileDraft['pendingMutation']
}

const controllers = new Map<string, RemoteFileDraftController>()
const snapshots = new Map<string, RemoteFileDraftSnapshot>()
const persistenceTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function registerRemoteFileDraft(
  tabId: string,
  controller: RemoteFileDraftController,
): () => void {
  controllers.set(tabId, controller)
  return () => {
    if (controllers.get(tabId) === controller) controllers.delete(tabId)
  }
}

export function getRemoteFileDraft(tabId: string): RemoteFileDraftController | undefined {
  return controllers.get(tabId)
}

export function rememberRemoteFileDraft(
  tabId: string,
  snapshot: RemoteFileDraftSnapshot,
  onError?: () => void,
): void {
  snapshots.set(tabId, snapshot)
  const currentTimer = persistenceTimers.get(tabId)
  if (currentTimer) clearTimeout(currentTimer)
  persistenceTimers.set(
    tabId,
    setTimeout(() => {
      persistenceTimers.delete(tabId)
      // A rename or delete can land while this write is debounced.
      const current = snapshots.get(tabId)
      if (!current) return
      void window.cclinkStudio.remote
        .saveDraft({ ...current, updatedAt: Date.now() })
        .catch((error: unknown) => {
          if (snapshots.get(tabId) !== current) return
          console.error('[RemoteDraftPersistence] save failed', error)
          onError?.()
        })
    }, 150),
  )
}

export async function flushRemoteFileDrafts(): Promise<void> {
  for (const timer of persistenceTimers.values()) clearTimeout(timer)
  persistenceTimers.clear()
  await Promise.all(
    [...snapshots.values()].map((snapshot) =>
      window.cclinkStudio.remote.saveDraft({ ...snapshot, updatedAt: Date.now() }),
    ),
  )
}

export async function restoreRemoteFileDraft(
  tabId: string,
  ref: RemoteWorkspaceRef,
  path: string,
  active: () => boolean = () => true,
): Promise<RemoteFileDraftSnapshot | undefined> {
  // Only CCLink owns persisted text drafts, even after write access is revoked.
  if (ref.transport !== 'cclink') return undefined
  const memory = snapshots.get(tabId)
  if (memory && sameRemoteWorkspace(memory.ref, ref) && memory.path === path) return memory
  const persisted = await window.cclinkStudio.remote.getDraft({ ref, path })
  if (
    !active() ||
    !persisted ||
    !sameRemoteWorkspace(persisted.ref, ref) ||
    persisted.path !== path
  )
    return undefined
  const latest = snapshots.get(tabId)
  if (latest !== memory)
    return latest && sameRemoteWorkspace(latest.ref, ref) && latest.path === path
      ? latest
      : undefined
  const snapshot: RemoteFileDraftSnapshot = {
    ref: persisted.ref,
    path: persisted.path,
    content: persisted.content,
    savedContent: persisted.savedContent,
    sha256: persisted.sha256,
    pendingMutation: persisted.pendingMutation,
  }
  snapshots.set(tabId, snapshot)
  return snapshot
}

function forgetSnapshot(tabId: string): void {
  const timer = persistenceTimers.get(tabId)
  if (timer) clearTimeout(timer)
  persistenceTimers.delete(tabId)
  snapshots.delete(tabId)
}

export function clearRemoteFileDraft(tabId: string): void {
  const snapshot = snapshots.get(tabId)
  forgetSnapshot(tabId)
  if (snapshot) {
    void window.cclinkStudio.remote.deleteDraft({ ref: snapshot.ref, path: snapshot.path })
  }
}

export function rebaseRemoteFileDraftPaths(
  ref: RemoteWorkspaceRef,
  oldPrefix: string,
  newPrefix: string,
): void {
  for (const [tabId, snapshot] of snapshots) {
    if (!sameRemoteWorkspace(snapshot.ref, ref) || !isRemotePathWithin(snapshot.path, oldPrefix))
      continue
    snapshots.set(tabId, {
      ...snapshot,
      path: `${newPrefix}${snapshot.path.slice(oldPrefix.length)}`,
      pendingMutation: undefined,
    })
  }
  void window.cclinkStudio.remote.rebaseDraftPrefix({ ref, oldPrefix, newPrefix })
}

export function clearRemoteFileDraftPaths(ref: RemoteWorkspaceRef, pathPrefix: string): void {
  for (const [tabId, snapshot] of snapshots) {
    if (sameRemoteWorkspace(snapshot.ref, ref) && isRemotePathWithin(snapshot.path, pathPrefix)) {
      forgetSnapshot(tabId)
    }
  }
  void window.cclinkStudio.remote.deleteDraftPrefix({ ref, pathPrefix })
}
