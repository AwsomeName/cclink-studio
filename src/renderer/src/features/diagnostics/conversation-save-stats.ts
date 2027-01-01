import type { WorkspaceStateSetSectionResult } from '@shared/ipc/workspace-state'

export type FullSaveReason =
  | 'no-baseline'
  | 'invalid-id'
  | 'duplicate-id'
  | 'all-changed'
  | 'missing-base'
  | 'explicit'
type Rejection =
  | NonNullable<WorkspaceStateSetSectionResult['rejectionReason']>
  | 'missing-base'
  | 'ipc'

// Process lifetime counters only. Neither payloads nor user-supplied errors are retained.
const full = new Map<FullSaveReason, number>()
const rejected = new Map<Rejection, number>()
let batches = 0
let transfers = 0
let bytes = 0

export function recordFullSave(reason: FullSaveReason) {
  full.set(reason, (full.get(reason) ?? 0) + 1)
}
export function recordRejectedSave(reason: Rejection) {
  rejected.set(reason, (rejected.get(reason) ?? 0) + 1)
}
export function recordConversationTransfer(count: number, size: number) {
  batches += count
  transfers++
  bytes += size
}

export function conversationSaveReport() {
  if (!transfers && !rejected.size && !full.size) return []
  const counts = (values: ReadonlyMap<string, number>) =>
    [...values].map(([reason, count]) => reason + ' × ' + count).join('，') || '无'
  return [
    `[会话保存] 本窗口累计 ${batches} 批，${transfers} 次传输，${bytes} 字节`,
    '[会话保存] 全量会话原因及次数 ' + counts(full),
    '[会话保存] 拒收原因及次数 ' + counts(rejected),
  ]
}
