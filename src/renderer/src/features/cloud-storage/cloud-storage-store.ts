import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useSyncExternalStore } from 'react'
import type { CloudStatus, Transfer } from '@shared/cloud-storage'

export function driveConnectionLabel(status?: CloudStatus) {
  if (!status) return '未读取'
  if (status.authorizing) return '等待浏览器授权'
  if (status.reason) return status.authorized ? '连接异常' : '需要重新连接'
  if (status.connected) return '已连接'
  if (status.authorized) return '待核验'
  return status.configured ? '已保存 · 未连接' : '未配置'
}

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
  const status = result?.ok ? result.status : undefined
  let next = status
  if (status?.activeCount !== undefined) {
    const page = await window.cclinkStudio.cloudStorage
      .query({ action: 'transfers' })
      .catch(() => undefined)
    if (request !== sequence) return
    const previous = transfers
    if (page?.ok) next = page.status
    transfers = page?.ok ? (page.transfers ?? empty) : empty
    const fs = useFsStore.getState()
    if (
      transfers.some(
        (t) =>
          (t.direction === 'download' || t.localTrash === 'moved') &&
          t.state === 'done' &&
          fs.workspacePath &&
          t.localPath.startsWith(fs.workspacePath + '/') &&
          snapshot?.revision === next?.revision &&
          !previous.some((old) => old.taskId === t.taskId && old.state === 'done'),
      )
    )
      void fs.refreshWorkspace().catch(() => {})
  } else transfers = empty
  snapshot = next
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
const skipSubscription = () => () => {}

export function useDriveStatus(scope: 'workspace' | 'account' = 'workspace') {
  // Account settings are global. Remote workspace controls must not start a local Drive query.
  const enabled = useWorkspaceStore(
    (s) => scope === 'account' || s.activeWorkspaceRef.kind !== 'remote',
  )
  return useSyncExternalStore(
    enabled ? subscribe : skipSubscription,
    () => (enabled ? snapshot : undefined),
    () => undefined,
  )
}
