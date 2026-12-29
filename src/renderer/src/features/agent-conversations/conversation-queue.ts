import type { TransientImageAttachment } from '@shared/image-attachment'
import type { AgentMountedResource } from '../../types'

// Execution-specific context (local mounts or Host turn/epoch) stays with the caller.
export interface QueueMessage {
  id: string
  content: string
  pendingImages: TransientImageAttachment[]
  afterCancellation?: {
    runId: string
    phase: 'waiting' | 'ready' | 'paused'
    deadlineAt: number
  }
}

/** A waiting message keeps the grants it was submitted with, never ones mounted later. */
export interface TerminalQueueMessage extends QueueMessage {
  terminalMounts?: string[]
}

export function terminalMountKeys(resources: AgentMountedResource[] | undefined): string[] {
  return resources?.flatMap((r) => (r.ref.terminalMount ? [r.ref.terminalMount] : [])) ?? []
}

export const QUEUE_LIMIT = 20
export const QUEUE_FULL = `队列已满（最多 ${QUEUE_LIMIT} 条），请处理后再发送`
export const WAIT_FOR_STOP = '等待当前任务停止确认；原队列保持暂停'
export const EDIT_PAUSE = '正在编辑待发送消息；重新发送后点击继续队列'
export const STOP_PAUSE = '已手动停止，请确认后继续队列'

// Only consuming the composer ends an edit. A separate instruction or a BUSY
// retry can enter the same queue while the draft is still being edited.
export function pauseAfterEnqueue(reason: string | null | undefined, consumedDraft: boolean) {
  return consumedDraft && reason === EDIT_PAUSE ? '已重新加入队列，点击继续队列后发送' : reason
}

// The last waiting message is temporarily in the composer. Preserve its manual
// resume requirement even if a transport refresh sees an empty outbox.
export function editingLastQueuedMessage(queue: {
  items: readonly QueueMessage[]
  pauseReason?: string | null
}) {
  return !queue.items.length && queue.pauseReason === EDIT_PAUSE
}

export function queueFull(items?: readonly QueueMessage[]) {
  return (items?.length ?? 0) >= QUEUE_LIMIT
}

export function insertWaiting<T extends QueueMessage>(items: T[] | undefined, message: T): T[] {
  return message.afterCancellation ? [message, ...(items ?? [])] : [...(items ?? []), message]
}

export function replacementMessage(
  content: string,
  images: TransientImageAttachment[],
  runId: string,
): QueueMessage {
  return {
    ...queueMessage(content, images),
    afterCancellation: { runId, phase: 'waiting', deadlineAt: Date.now() + 30_000 },
  }
}

export function queueAfterStop<T extends QueueMessage>(
  items: T[],
  runId: string,
  cancelled: boolean,
): T[] {
  return items.map((item) => {
    const pending = item.afterCancellation
    if (!pending || pending.phase !== 'waiting' || pending.runId !== runId) return item
    return {
      ...item,
      afterCancellation: {
        ...pending,
        phase: cancelled && Date.now() < pending.deadlineAt ? 'ready' : 'paused',
      },
    }
  })
}

export function waitingForStop(items?: readonly QueueMessage[]) {
  const phase = items?.[0]?.afterCancellation?.phase
  return phase === 'waiting' || phase === 'ready'
}

export function pauseReplacements<T extends QueueMessage>(items: T[], pause: boolean): T[] {
  return items.map((item) =>
    item.afterCancellation
      ? {
          ...item,
          afterCancellation: pause ? { ...item.afterCancellation, phase: 'paused' } : undefined,
        }
      : item,
  )
}

export function stopGuard(item: QueueMessage, wrongWorkspace: boolean): string | undefined {
  const pending = item.afterCancellation
  if (!pending || pending.phase === 'paused') return
  if (wrongWorkspace) return '工作空间已切换，新消息已保留，请返回后确认继续'
  if (Date.now() >= pending.deadlineAt)
    return '停止确认等待超时，新消息已保留，请核对任务状态后继续'
}

export function queueMessage(
  content: string,
  pendingImages: TransientImageAttachment[],
): QueueMessage {
  return { id: crypto.randomUUID(), content, pendingImages }
}

export function shouldEnqueue(
  running: boolean,
  items: readonly QueueMessage[] | undefined,
  paused?: string | null,
): boolean {
  return running || Boolean(items?.length || paused)
}

/** Selecting the head never consumes it. Only the executor can acknowledge a send. */
export function dispatchableHead<T extends QueueMessage>(
  items: readonly T[] | undefined,
  state: { paused?: string | null; resume?: boolean; sending: boolean },
): T | undefined {
  const item = items?.[0]
  if (!item || state.sending || item.afterCancellation?.phase === 'waiting') return
  if (item.afterCancellation?.phase === 'paused' && !state.resume) return
  if (state.paused && !state.resume && item.afterCancellation?.phase !== 'ready') return
  return item
}

interface QueueDraft {
  text: string
  images?: TransientImageAttachment[]
  hasTransientResources?: boolean
}

export function canEditQueuedMessage(draft: QueueDraft) {
  return !draft.text.trim() && !draft.images?.length && !draft.hasTransientResources
}

/** Compute one change against the live store. Providers commit the queue and draft together. */
export function changeWaiting<T extends QueueMessage>(
  queue: { items?: T[]; dispatchId?: string | null; pauseReason?: string | null },
  id: string,
  action: 'edit' | 'remove',
  draft: QueueDraft,
) {
  if (id === queue.dispatchId) return
  const item = queue.items?.find((entry) => entry.id === id)
  if (!item || !queue.items) return
  const empty = canEditQueuedMessage(draft)
  if (action === 'edit' && !empty) return
  const items = queue.items.filter((entry) => entry.id !== id)
  if (action === 'edit')
    return { item, items: pauseReplacements(items, true), pauseReason: EDIT_PAUSE }
  // Deleting the last row must not leave an invisible pause. A different row may
  // still be in the composer waiting for the user to finish editing it.
  const retain = items.length || (queue.pauseReason === EDIT_PAUSE && !empty)
  return { item, items, pauseReason: retain ? (queue.pauseReason ?? undefined) : undefined }
}
