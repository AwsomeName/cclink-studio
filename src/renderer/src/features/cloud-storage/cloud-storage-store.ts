import { useFsStore } from '../../stores/fs-store'
import { useSyncExternalStore } from 'react'
import type { CloudStatus, Transfer } from '@shared/cloud-storage'

const empty: Transfer[] = []
let transfers = empty
let snapshot: CloudStatus | undefined
let dispose: (() => void) | undefined
let sequence = 0
const listeners = new Set<() => void>()
export async function refreshDrive() {
  const request = ++sequence
  const result = await window.cclinkStudio?.cloudStorage
    ?.query({ action: 'status' })
    .catch(() => undefined)
  if (request !== sequence) return
  snapshot = result?.ok ? result.status : undefined
  const status = snapshot
  if (status?.activeCount !== undefined) {
    const page = await window.cclinkStudio.cloudStorage
      .query({ action: 'transfers' })
      .catch(() => undefined)
    if (request !== sequence) return
    const previous = transfers
    transfers =
      page?.ok && page.status.revision === status.revision ? (page.transfers ?? empty) : empty
    const fs = useFsStore.getState()
    if (
      transfers.some(
        (t) =>
          (t.direction === 'download' || t.localTrash === 'moved') &&
          t.state === 'done' &&
          t.root === fs.workspacePath &&
          previous.some((old) => old.taskId === t.taskId && old.state !== 'done'),
      )
    )
      void fs.refreshWorkspace().catch(() => {})
  } else transfers = empty
  for (const notify of listeners) notify()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    dispose = window.cclinkStudio?.cloudStorage?.onChanged(() => void refreshDrive())
    void refreshDrive()
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      dispose?.()
      dispose = undefined
      transfers = empty
      snapshot = undefined
      sequence++
    }
  }
}
export function useTransfers() {
  return useSyncExternalStore(
    subscribe,
    () => transfers,
    () => empty,
  )
}
export function useDriveStatus() {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => undefined,
  )
}
