import type { FullSaveReason } from '../diagnostics/conversation-save-stats'
import { conversationJsonParts } from '@shared/conversation-json'
import type { AgentConversationWorkspaceSnapshot } from './conversation-workspace-state'

export const MAX_CONVERSATION_SAVE_BATCH_BYTES = 8 * 1024 * 1024
export const MAX_CONVERSATION_SAVE_BATCH_NODES = 50_000

type PersistedConversation = AgentConversationWorkspaceSnapshot['conversations'][string]
type PersistedMessage = PersistedConversation['messages'][number]

export type AgentConversationBatchConversation = PersistedConversation & {
  messageOrder?: string[]
  messageDelta?: true
}

// A hint is valid only for this immutable snapshot. Keep the complete value in
// the queue so a missing/corrupt base can be retried before any later write.
const deltas = new WeakMap<
  PersistedConversation,
  () => AgentConversationBatchConversation | FullSaveReason
>()

// Persistence projects new objects each time. Key deterministic failures by
// the store's immutable source revision, so an edited history can retry.
const sources = new WeakMap<PersistedMessage[], readonly PersistedMessage[]>()
export function conversationRevision(snapshot: PersistedConversation) {
  return sources.get(snapshot.messages) ?? snapshot.messages
}

function validId(id: string) {
  return typeof id === 'string' && id.length > 0 && id.length <= 1024 && !id.includes('\0')
}

export function markConversationDelta(
  snapshot: PersistedConversation,
  messages: readonly PersistedMessage[],
  confirmed: () => readonly PersistedMessage[] | undefined,
): void {
  sources.set(snapshot.messages, messages)
  deltas.set(snapshot, () => {
    const acknowledged = confirmed()
    if (!acknowledged?.length) return 'no-baseline'
    const messageOrder = messages.map((m) => m.id)
    if (!messageOrder.every(validId)) return 'invalid-id'
    if (new Set(messageOrder).size !== messageOrder.length) return 'duplicate-id'
    const prior = new Set(acknowledged)
    const changed = snapshot.messages.filter((_, index) => !prior.has(messages[index]!))
    if (changed.length === messages.length) return 'all-changed'
    return {
      ...snapshot,
      messages: changed,
      messageOrder,
      messageDelta: true,
    }
  })
}

export interface AgentConversationSaveBatch {
  schemaVersion: AgentConversationWorkspaceSnapshot['schemaVersion']
  conversations: Record<string, AgentConversationBatchConversation>
  conversationOrder: string[]
  activeConversationId: string | null
}

export interface ConversationSaveBatchLimits {
  maxBytes?: number
  maxNodes?: number
}

const textEncoder = new TextEncoder()

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength
}

export function countJsonNodes(value: unknown): number {
  if (value === null || typeof value !== 'object') return 1
  let nodes = 1
  if (Array.isArray(value)) {
    for (const entry of value) {
      nodes += entry === undefined ? 1 : countJsonNodes(entry)
    }
    return nodes
  }
  for (const entry of Object.values(value)) {
    if (entry !== undefined && typeof entry !== 'function' && typeof entry !== 'symbol') {
      nodes += countJsonNodes(entry)
    }
  }
  return nodes
}

interface MeasuredMessage {
  message: PersistedMessage
  bytes: number
  nodes: number
}

export interface ConversationTransfer {
  batch: AgentConversationSaveBatch
  frames?: { value: unknown; bytes: number; nodes: number; isolatedMessage?: PersistedMessage }[]
  count: number
  bytes: number
  nodes: number
}

function serializeOnce(value: unknown): string {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new Error('工作空间状态必须是可序列化 JSON')
  return serialized
}

function orderedConversationIds(snapshot: AgentConversationWorkspaceSnapshot): string[] {
  const present = new Set(Object.keys(snapshot.conversations))
  const ordered: string[] = []
  for (const id of snapshot.conversationOrder) {
    if (present.delete(id)) ordered.push(id)
  }
  for (const id of present) ordered.push(id)
  return ordered
}

/**
 * 把会话工作区快照拆分为单批 ≤8MiB 且 ≤5 万 JSON 节点的批次。
 * 每条消息最多序列化一次；超限单会话按消息拆分并附带完整 messageOrder。
 */
export function buildConversationSaveBatches(...args: Parameters<typeof planConversationSave>) {
  const plan = planConversationSave(...args)
  let step = plan.next()
  while (!step.done) step = plan.next()
  return step.value.batches
}

// Keep the normal small-save path synchronous, but allow the renderer to yield
// while measuring an unavoidable full replay (including a single giant message).
export function* planConversationSave(
  snapshot: AgentConversationWorkspaceSnapshot,
  limits: ConversationSaveBatchLimits = {},
  allowDelta = false,
  onFull?: (reason: FullSaveReason) => void,
): Generator<void, { batches: AgentConversationSaveBatch[]; transfers: ConversationTransfer[] }> {
  const transfers: ConversationTransfer[] = []
  let sliceStart = performance.now()
  const maxBytes = limits.maxBytes ?? MAX_CONVERSATION_SAVE_BATCH_BYTES
  const maxNodes = limits.maxNodes ?? MAX_CONVERSATION_SAVE_BATCH_NODES

  const makeEmptyBatch = (): AgentConversationSaveBatch => ({
    schemaVersion: snapshot.schemaVersion,
    conversations: {},
    conversationOrder: snapshot.conversationOrder,
    activeConversationId: snapshot.activeConversationId,
  })

  const emptyBatch = makeEmptyBatch()
  const envelopeBytes = utf8ByteLength(serializeOnce(emptyBatch))
  const envelopeNodes = countJsonNodes(emptyBatch)

  const ids = orderedConversationIds(snapshot)
  if (ids.length === 0)
    return {
      batches: [emptyBatch],
      transfers: [{ batch: emptyBatch, count: 1, bytes: envelopeBytes, nodes: envelopeNodes }],
    }

  const batches: AgentConversationSaveBatch[] = []
  let currentConversations: Record<string, AgentConversationBatchConversation> = {}
  let currentCount = 0
  let currentBytes = envelopeBytes
  let currentNodes = envelopeNodes

  const flushCurrent = (): void => {
    if (currentCount === 0) return
    batches.push({
      schemaVersion: snapshot.schemaVersion,
      conversations: currentConversations,
      conversationOrder: snapshot.conversationOrder,
      activeConversationId: snapshot.activeConversationId,
    })
    transfers.push({ batch: batches.at(-1)!, count: 1, bytes: currentBytes, nodes: currentNodes })
    currentConversations = {}
    currentCount = 0
    currentBytes = envelopeBytes
    currentNodes = envelopeNodes
  }

  for (const id of ids) {
    const original = snapshot.conversations[id]
    if (!original) continue
    const delta = allowDelta ? (deltas.get(original)?.() ?? 'no-baseline') : 'explicit'
    if (typeof delta === 'string') onFull?.(delta)
    const conversation: AgentConversationBatchConversation =
      typeof delta === 'string' ? original : delta

    const keyPrefixBytes = utf8ByteLength(serializeOnce(id)) + 1
    const shell: PersistedConversation = { ...conversation, messages: [] }
    const shellBytes = utf8ByteLength(serializeOnce(shell))
    const shellNodes = countJsonNodes(shell)

    const measuredMessages: MeasuredMessage[] = []
    let messagesBytes = 0
    let messagesNodes = 0
    for (const message of conversation.messages) {
      let bytes = 0
      for (const part of conversationJsonParts(message)) {
        bytes += utf8ByteLength(part)
        if (performance.now() - sliceStart >= 12) {
          yield
          sliceStart = performance.now()
        }
      }
      const nodes = countJsonNodes(message)
      measuredMessages.push({ message, bytes, nodes })
      messagesBytes += bytes
      messagesNodes += nodes
    }
    if (measuredMessages.length > 1) messagesBytes += measuredMessages.length - 1

    const entryBytes = keyPrefixBytes + shellBytes + messagesBytes
    const entryNodes = shellNodes + messagesNodes

    const singleConvBatchBytes = envelopeBytes + entryBytes
    const singleConvBatchNodes = envelopeNodes + entryNodes

    // 单个会话本身不超限：尽可能与小会话合批。
    if (singleConvBatchBytes <= maxBytes && singleConvBatchNodes <= maxNodes) {
      const nextBytes = currentBytes + (currentCount > 0 ? 1 : 0) + entryBytes
      const nextNodes = currentNodes + entryNodes
      if (currentCount > 0 && (nextBytes > maxBytes || nextNodes > maxNodes)) {
        flushCurrent()
      }
      currentConversations[id] = conversation
      currentBytes += (currentCount > 0 ? 1 : 0) + entryBytes
      currentNodes += entryNodes
      currentCount += 1
      continue
    }

    // 单个会话超限：先落盘已积攒的小会话，再按消息拆批。
    flushCurrent()

    if (measuredMessages.length === 0) {
      batches.push({
        schemaVersion: snapshot.schemaVersion,
        conversations: { [id]: conversation },
        conversationOrder: snapshot.conversationOrder,
        activeConversationId: snapshot.activeConversationId,
      })
      transfers.push({
        batch: batches.at(-1)!,
        count: 1,
        bytes: singleConvBatchBytes,
        nodes: singleConvBatchNodes,
      })
      continue
    }

    const orderedIds =
      conversation.messageOrder ?? conversation.messages.map((message) => message.id)
    // Full snapshots with malformed IDs already carry their original array order.
    const messageOrder =
      orderedIds.every(validId) && new Set(orderedIds).size === orderedIds.length
        ? orderedIds
        : undefined
    const splitShell: AgentConversationBatchConversation = {
      ...conversation,
      messages: [],
      messageOrder,
    }
    const splitShellBytes = utf8ByteLength(serializeOnce(splitShell))
    const splitBaseBytes = envelopeBytes + keyPrefixBytes + splitShellBytes
    const splitBaseNodes = envelopeNodes + countJsonNodes(splitShell)

    // Keep metadata and the full order only in frame zero. Following frames
    // carry just the same identity and the next disjoint slice of messages.
    const frames: NonNullable<ConversationTransfer['frames']> = []
    const continuation = (messages: PersistedMessage[]) => ({
      conversations: { [id]: { id, messages } },
    })
    const extra = continuation([])
    const extraBytes = utf8ByteLength(serializeOnce(extra))
    const extraNodes = countJsonNodes(extra)
    let firstMessage = 0
    let chunk: PersistedMessage[] = []
    let chunkBytes = splitBaseBytes
    let chunkNodes = splitBaseNodes

    const flushChunk = (): void => {
      if (chunk.length === 0) return
      batches.push({
        schemaVersion: snapshot.schemaVersion,
        conversations: {
          [id]: {
            ...conversation,
            messages: chunk,
            messageOrder,
          },
        },
        conversationOrder: snapshot.conversationOrder,
        activeConversationId: snapshot.activeConversationId,
      })
      frames.push(
        frames.length
          ? {
              value: continuation(chunk),
              // A continuation has no mutable metadata or order. A rejected
              // singleton stays invalid even if the streaming tail changes.
              isolatedMessage:
                chunk.length === 1 && !conversation.messageDelta
                  ? conversationRevision(original)[firstMessage]
                  : undefined,
              bytes: chunkBytes - splitBaseBytes + extraBytes,
              nodes: chunkNodes - splitBaseNodes + extraNodes,
            }
          : { value: batches.at(-1)!, bytes: chunkBytes, nodes: chunkNodes },
      )
      firstMessage += chunk.length
      chunk = []
      chunkBytes = splitBaseBytes
      chunkNodes = splitBaseNodes
    }

    for (const item of measuredMessages) {
      if (chunk.length === 0) {
        chunk.push(item.message)
        chunkBytes = splitBaseBytes + item.bytes
        chunkNodes = splitBaseNodes + item.nodes
        if (chunkBytes > maxBytes || chunkNodes > maxNodes) {
          // 超预算的单条消息独占一批，由传输层分块。
          flushChunk()
        }
        continue
      }

      if (chunkBytes + 1 + item.bytes <= maxBytes && chunkNodes + item.nodes <= maxNodes) {
        chunk.push(item.message)
        chunkBytes += 1 + item.bytes
        chunkNodes += item.nodes
      } else {
        flushChunk()
        chunk.push(item.message)
        chunkBytes = splitBaseBytes + item.bytes
        chunkNodes = splitBaseNodes + item.nodes
        if (chunkBytes > maxBytes || chunkNodes > maxNodes) {
          flushChunk()
        }
      }
    }

    flushChunk()
    const framed =
      frames.length > 1 &&
      (splitBaseNodes + messagesNodes > MAX_CONVERSATION_SAVE_BATCH_NODES ||
        splitBaseBytes + messagesBytes > MAX_CONVERSATION_SAVE_BATCH_BYTES)
    transfers.push({
      count: frames.length,
      frames: framed ? frames : undefined,
      bytes: framed
        ? frames.reduce((sum, frame) => sum + frame.bytes, 0)
        : splitBaseBytes + messagesBytes,
      nodes: splitBaseNodes + messagesNodes,
      batch: { ...makeEmptyBatch(), conversations: { [id]: { ...conversation, messageOrder } } },
    })
  }

  flushCurrent()
  return { batches, transfers }
}
