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
const deltas = new WeakMap<PersistedConversation, () => AgentConversationBatchConversation>()

export function markConversationDelta(
  snapshot: PersistedConversation,
  messages: readonly PersistedMessage[],
  confirmed: () => readonly PersistedMessage[] | undefined,
): void {
  deltas.set(snapshot, () => {
    const acknowledged = confirmed()
    if (!acknowledged) return snapshot
    const messageOrder = messages.map((m) => m.id)
    if (
      !acknowledged.length ||
      !messageOrder.every(
        (id) => typeof id === 'string' && id.length > 0 && id.length <= 1024 && !id.includes('\0'),
      ) ||
      new Set(messageOrder).size !== messageOrder.length
    )
      return snapshot
    const prior = new Set(acknowledged)
    const changed = snapshot.messages.filter((_, index) => !prior.has(messages[index]!))
    if (changed.length === messages.length) return snapshot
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

function measureMessage(message: PersistedMessage, budget: number): number {
  let bytes = 0
  for (const part of conversationJsonParts(message)) {
    bytes += utf8ByteLength(part)
    if (bytes > budget) break
  }
  return bytes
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
export function buildConversationSaveBatches(
  snapshot: AgentConversationWorkspaceSnapshot,
  limits: ConversationSaveBatchLimits = {},
  allowDelta = false,
): AgentConversationSaveBatch[] {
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
  if (ids.length === 0) return [emptyBatch]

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
    currentConversations = {}
    currentCount = 0
    currentBytes = envelopeBytes
    currentNodes = envelopeNodes
  }

  for (const id of ids) {
    const original = snapshot.conversations[id]
    if (!original) continue
    const conversation = allowDelta ? (deltas.get(original)?.() ?? original) : original

    const keyPrefixBytes = utf8ByteLength(serializeOnce(id)) + 1
    const shell: PersistedConversation = { ...conversation, messages: [] }
    const shellBytes = utf8ByteLength(serializeOnce(shell))
    const shellNodes = countJsonNodes(shell)

    const measuredMessages: MeasuredMessage[] = conversation.messages.map((message) => ({
      message,
      bytes: measureMessage(message, maxBytes),
      nodes: countJsonNodes(message),
    }))

    let messagesBytes = 0
    let messagesNodes = 0
    for (const item of measuredMessages) {
      messagesBytes += item.bytes
      messagesNodes += item.nodes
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

    // A single changed message is indivisible even in a full replay. Keep its
    // verified delta isolated instead of resending every unchanged history batch.
    if (conversation !== original && measuredMessages.length === 1) {
      flushCurrent()
      batches.push({ ...makeEmptyBatch(), conversations: { [id]: conversation } })
      continue
    }
    // The receiver verifies all omitted IDs in one call. Revert to ordinary
    // bounded batches if a delta itself would have to be split.
    if (conversation !== original) return buildConversationSaveBatches(snapshot, limits)
    // 单个会话超限：先落盘已积攒的小会话，再按消息拆批。
    flushCurrent()

    if (measuredMessages.length === 0) {
      batches.push({
        schemaVersion: snapshot.schemaVersion,
        conversations: { [id]: conversation },
        conversationOrder: snapshot.conversationOrder,
        activeConversationId: snapshot.activeConversationId,
      })
      continue
    }

    const messageOrder = conversation.messages.map((message) => message.id)
    const splitShell: AgentConversationBatchConversation = {
      ...conversation,
      messages: [],
      messageOrder,
    }
    const splitShellBytes = utf8ByteLength(serializeOnce(splitShell))
    const splitBaseBytes = envelopeBytes + keyPrefixBytes + splitShellBytes
    const splitBaseNodes = envelopeNodes + countJsonNodes(splitShell)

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
  }

  flushCurrent()
  return batches
}
