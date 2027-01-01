import {
  recordFullSave,
  recordRejectedSave,
  recordConversationTransfer,
} from '../features/diagnostics/conversation-save-stats'
import { conversationJsonParts } from '@shared/conversation-json'
import {
  CONVERSATION_CHUNK_BYTES,
  CONVERSATION_IPC_BYTES,
  MAX_CONVERSATION_FRAMES,
  MAX_CONVERSATION_TRANSFER_BYTES,
  MAX_CONVERSATION_TRANSFER_NODES,
  type WorkspaceStatePersistenceFailureCode,
  type WorkspaceStateSection,
  type WorkspaceStateSetSectionOptions,
  type SavedConversationVersion,
  type WorkspaceStateSetSectionResult,
} from '@shared/ipc/workspace-state'
import type { WorkspaceRef } from '../../../shared/workspace-ref'
import { workspaceRefKey } from '../../../shared/workspace-ref'
import { create } from 'zustand'
import { RENDERER_WORK_SECTION_SERIALIZE_PREFIX } from '@shared/runtime-lag'
import { recordRendererWork } from '../features/diagnostics/renderer-work-stats'
import {
  planConversationSave,
  MAX_CONVERSATION_SAVE_BATCH_NODES,
  type ConversationTransfer,
  conversationRevision,
  type ConversationSaveBatchLimits,
} from '../features/agent-conversations/conversation-save-batches'
import type { AgentConversationWorkspaceSnapshot } from '../features/agent-conversations/conversation-workspace-state'

let activeWorkspaceKey: string | null = null
let activeOwnerKey: string | null = null
let ownerRevision = 0
export function getWorkspaceOwnerRevision() {
  return ownerRevision
}
let pendingStrip: unknown
let restoreDepth = 0
// A failed read must not turn into an empty snapshot on the next automatic
// save. Other projects (including their background work) remain writable.
const blockedRestores = new Set<string>()
export function setWorkspaceRestoreBlocked(
  workspaceKey: string | null,
  ownerKey: string | null,
  blocked: boolean,
) {
  const key = JSON.stringify([ownerKey, workspaceKey])
  if (blocked) blockedRestores.add(key)
  else blockedRestores.delete(key)
}
export function workspaceRestoreBlocked(workspaceKey: string | null, ownerKey: string | null) {
  return blockedRestores.has(JSON.stringify([ownerKey, workspaceKey]))
}
let conversationBatchLimitsOverride: ConversationSaveBatchLimits | undefined

export function setConversationSaveBatchLimitsForTests(limits?: ConversationSaveBatchLimits): void {
  conversationBatchLimitsOverride = limits
}

interface SectionWriteRequest {
  workspaceKey: string | null
  ownerKey: string | null
  section: WorkspaceStateSection
  value: unknown
  options?: WorkspaceStateSetSectionOptions
  waiters: Array<{
    resolve: (versions?: SavedConversationVersion[]) => void
    reject: (error: Error) => void
  }>
}

interface SectionWriteQueue {
  current?: SectionWriteRequest
  running: boolean
  pending: SectionWriteRequest[]
  idleWaiters: Array<() => void>
}

const sectionWriteQueues = new Map<string, SectionWriteQueue>()
// Drafts of a project the user has left are no longer in EditorStore. Keep the last
// unsaved value so a later flush can really retry it instead of failing forever.
const failedDraftWrites = new Map<string, SectionWriteRequest>()

interface SectionPersistenceStatus {
  status: 'saving' | 'saved' | 'error'
  error: Error | null
}

/** Projection of acknowledged writes; document content remains in EditorStore/WorkspaceState. */
export const useWorkspacePersistenceStore = create<{
  ownerKey: string | null
  sections: Record<string, SectionPersistenceStatus>
}>(() => ({ ownerKey: null, sections: {} }))

export function workspaceSectionPersistenceKey(
  section: string,
  workspaceKey = activeWorkspaceKey,
  ownerKey = activeOwnerKey,
): string {
  return JSON.stringify([ownerKey, workspaceKey, section])
}

function reportSectionPersistence(key: string, status: SectionPersistenceStatus): void {
  useWorkspacePersistenceStore.setState((state) => ({
    sections: { ...state.sections, [key]: status },
  }))
}

export class WorkspaceStatePersistenceError extends Error {
  constructor(
    readonly code: WorkspaceStatePersistenceFailureCode,
    message: string,
    readonly failedConversationIds: string[] = [],
  ) {
    super(message)
    this.name = 'WorkspaceStatePersistenceError'
  }
}

interface ConversationMapPayload {
  conversations: Record<string, unknown>
  conversationOrder?: unknown
  [key: string]: unknown
}

function hasConversationMap(value: unknown): value is ConversationMapPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as { conversations?: unknown }
  return (
    Boolean(candidate.conversations) &&
    typeof candidate.conversations === 'object' &&
    !Array.isArray(candidate.conversations)
  )
}

function isBatchableConversationSnapshot(
  value: unknown,
): value is AgentConversationWorkspaceSnapshot {
  return hasConversationMap(value) && Array.isArray(value.conversationOrder)
}

function mergeQueuedConversationValues(previous: unknown, next: unknown): unknown {
  if (!hasConversationMap(previous) || !hasConversationMap(next)) return next
  const rawOrder = Array.isArray(next.conversationOrder) ? next.conversationOrder : null
  const allowedIds = rawOrder
    ? new Set(rawOrder.filter((item): item is string => typeof item === 'string'))
    : null
  const mergedConversations: Record<string, unknown> = {}
  for (const [id, conv] of Object.entries(previous.conversations)) {
    if (!allowedIds || allowedIds.has(id)) mergedConversations[id] = conv
  }
  for (const [id, conv] of Object.entries(next.conversations)) {
    if (!allowedIds || allowedIds.has(id)) mergedConversations[id] = conv
  }
  return {
    ...previous,
    ...next,
    conversations: mergedConversations,
  }
}

function normalizeWorkspaceStateValue(value: unknown, section: string): unknown {
  const startedAt = performance.now()
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new Error('工作空间状态必须是可序列化 JSON')
  const normalized = JSON.parse(serialized) as unknown
  recordRendererWork(
    `${RENDERER_WORK_SECTION_SERIALIZE_PREFIX}${section}`,
    performance.now() - startedAt,
    serialized.length / 1024,
  )
  return normalized
}

/** 设置后续 WorkspaceState 镜像写入的默认身份 key。 */
export function setWorkspaceStateOwnerKey(ownerKey: string | null | undefined): void {
  const next = ownerKey || null
  if (next !== activeOwnerKey) ownerRevision++
  activeOwnerKey = next
  if (useWorkspacePersistenceStore.getState().ownerKey !== next) {
    useWorkspacePersistenceStore.setState({ ownerKey: next })
  }
}

export function getWorkspaceStateOwnerKey(): string | null {
  return activeOwnerKey
}

/** 设置后续 WorkspaceState 镜像写入的默认工作空间 key。null 表示未归档/全局状态。 */
export function setWorkspaceStateKey(workspaceKey: string | null | undefined): void {
  activeWorkspaceKey = workspaceKey || null
}

export function getWorkspaceStateKey(): string | null {
  return activeWorkspaceKey
}

/** 从 WorkspaceRef 设置默认状态 key。 */
export function setWorkspaceStateRef(workspaceRef: WorkspaceRef): void {
  activeWorkspaceKey = workspaceRefKey(workspaceRef)
}

/** 设置本地 workspacePath；当前本地路径也是 workspaceKey。 */
export function setWorkspaceStatePath(workspacePath: string | null | undefined): void {
  setWorkspaceStateKey(workspacePath)
}

/** 获取当前本地 workspacePath。 */
export function getWorkspaceStatePath(): string | null {
  return getWorkspaceStateKey()
}

/** 进入工作台状态恢复事务；事务期间 store 自动订阅不应写回持久化层。 */
export function beginWorkspaceStateRestore(): void {
  restoreDepth += 1
}

/** 结束工作台状态恢复事务。 */
export function endWorkspaceStateRestore(): void {
  restoreDepth = Math.max(0, restoreDepth - 1)
  if (!restoreDepth && pendingStrip !== undefined) {
    const snapshot = pendingStrip
    pendingStrip = undefined
    persistWorkspaceSection('projectStrip', snapshot, null, null)
  }
}

export function isWorkspaceStateRestoring(): boolean {
  return restoreDepth > 0
}

function assertWorkspaceWritable(workspaceKey: string | null, ownerKey: string | null) {
  if (workspaceRestoreBlocked(workspaceKey, ownerKey))
    throw Error('原工作台状态未恢复，请重新打开该项目后再保存')
}

/** 渐进式把 renderer 状态镜像到 main process；失败不影响 UI 当前会话。 */
export function persistWorkspaceSection(
  section: WorkspaceStateSection,
  value: unknown,
  workspaceKey?: string | null,
  ownerKey?: string | null,
  options?: WorkspaceStateSetSectionOptions,
): void {
  void persistWorkspaceSectionNow(section, value, workspaceKey, ownerKey, options).catch(() => {})
}

/** 立即提交写入，并等待此前与本次主进程写入确认。 */
export function persistWorkspaceSectionNow(
  section: 'agentConversations',
  value: unknown,
  workspaceKey?: string | null,
  ownerKey?: string | null,
  options?: WorkspaceStateSetSectionOptions,
): Promise<SavedConversationVersion[] | void>
export function persistWorkspaceSectionNow(
  section: WorkspaceStateSection,
  value: unknown,
  workspaceKey?: string | null,
  ownerKey?: string | null,
  options?: WorkspaceStateSetSectionOptions,
): Promise<void>
export function persistWorkspaceSectionNow(
  section: WorkspaceStateSection,
  value: unknown,
  workspaceKey?: string | null,
  ownerKey?: string | null,
  options?: WorkspaceStateSetSectionOptions,
): Promise<SavedConversationVersion[] | void> {
  try {
    if (isWorkspaceStateRestoring()) {
      if (section === 'projectStrip') pendingStrip = value
      return Promise.resolve()
    }
    if (typeof window === 'undefined' || !window.cclinkStudio?.workspaceState) {
      return Promise.resolve()
    }
    const targetWorkspaceKey = workspaceKey === undefined ? activeWorkspaceKey : workspaceKey
    const targetOwnerKey = ownerKey === undefined ? activeOwnerKey : ownerKey
    assertWorkspaceWritable(targetWorkspaceKey, targetOwnerKey)
    const queueKey = workspaceSectionPersistenceKey(section, targetWorkspaceKey, targetOwnerKey)
    const queue = sectionWriteQueues.get(queueKey) ?? {
      running: false,
      pending: [],
      idleWaiters: [],
    }
    sectionWriteQueues.set(queueKey, queue)
    reportSectionPersistence(queueKey, {
      status: 'saving',
      error: useWorkspacePersistenceStore.getState().sections[queueKey]?.error ?? null,
    })

    const completion = new Promise<SavedConversationVersion[] | void>((resolve, reject) => {
      const latest = queue.pending.at(-1)
      if (
        latest &&
        !latest.options?.conversationHistoryMutation &&
        !options?.conversationHistoryMutation
      ) {
        // 普通快照仍只保留最新值；显式删除/清空是不可合并的边界，必须单独确认。
        // 否则自动保存会吞掉用户授权，主进程历史保护又会把已删除内容补回来。
        latest.value =
          section === 'agentConversations'
            ? mergeQueuedConversationValues(latest.value, value)
            : value
        latest.options = options
        latest.waiters.push({ resolve, reject })
        return
      }
      queue.pending.push({
        workspaceKey: targetWorkspaceKey,
        ownerKey: targetOwnerKey,
        section,
        value,
        options,
        waiters: [{ resolve, reject }],
      })
    })

    if (!queue.running) void drainSectionWriteQueue(queueKey, queue)
    return completion
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(`保存 ${section} 失败`))
  }
}

function* transferParts(transfer: ConversationTransfer) {
  if (!transfer.frames) return yield* conversationJsonParts(transfer.batch)
  for (const frame of transfer.frames) yield* conversationJsonParts(frame.value)
}

function* encodeConversation(transfer: ConversationTransfer): Generator<Uint8Array> {
  const encoder = new TextEncoder()
  let block = new Uint8Array(CONVERSATION_CHUNK_BYTES)
  let used = 0
  for (const piece of transferParts(transfer)) {
    const input = encoder.encode(piece)
    for (let i = 0; i < input.length; ) {
      const count = Math.min(input.length - i, block.length - used)
      block.set(input.subarray(i, i + count), used)
      i += count
      used += count
      if (used === block.length) {
        yield block
        block = new Uint8Array(CONVERSATION_CHUNK_BYTES)
        used = 0
      }
    }
  }
  if (used) yield block.slice(0, used)
}

const rejectedHistories = new WeakMap<
  object,
  {
    bytes: number
    nodes: number
    result: WorkspaceStateSetSectionResult
  }
>()

async function saveConversationBatch(
  request: SectionWriteRequest,
  transfer: ConversationTransfer,
  options?: WorkspaceStateSetSectionOptions,
): Promise<WorkspaceStateSetSectionResult> {
  const { workspaceKey, ownerKey, section } = request
  assertWorkspaceWritable(workspaceKey, ownerKey)
  const api = window.cclinkStudio.workspaceState
  const start = performance.now()
  const { batch, count, nodes, bytes: totalBytes } = transfer
  const frames = transfer.frames ?? [transfer]
  const structureLimit =
    frames.length > MAX_CONVERSATION_FRAMES ||
    frames.some((frame) => frame.nodes > MAX_CONVERSATION_TRANSFER_NODES)
  if (structureLimit || frames.some((frame) => frame.bytes > MAX_CONVERSATION_TRANSFER_BYTES)) {
    return {
      success: false,
      rejectionReason: structureLimit ? 'structure' : 'size',
      errorCode: 'agent_conversations_too_large',
      error:
        frames.length > MAX_CONVERSATION_FRAMES
          ? '会话保存批次数超出上限，未写入磁盘'
          : structureLimit
            ? '单批会话超过 100 万节点，未写入磁盘'
            : '单批会话超过 1 GiB，未写入磁盘',
    }
  }
  if (
    count === 1 &&
    nodes <= MAX_CONVERSATION_SAVE_BATCH_NODES &&
    totalBytes <= CONVERSATION_IPC_BYTES
  ) {
    const normalized = normalizeWorkspaceStateValue(batch, section)
    recordConversationTransfer(count, totalBytes)
    return options
      ? api.setSection(workspaceKey, section, normalized, ownerKey, options)
      : api.setSection(workspaceKey, section, normalized, ownerKey)
  }
  const entry = Object.values(batch.conversations)[0]
  const revision =
    entry && !entry.messageDelta && !options ? conversationRevision(entry) : undefined
  if (revision) {
    const rejected = rejectedHistories.get(revision)
    if (rejected && rejected.bytes === totalBytes && rejected.nodes === nodes)
      return rejected.result
    for (const frame of transfer.frames ?? []) {
      const prior = frame.isolatedMessage && rejectedHistories.get(frame.isolatedMessage)
      if (prior && prior.bytes === frame.bytes && prior.nodes === frame.nodes) return prior.result
    }
  }
  recordConversationTransfer(count, totalBytes)
  recordRendererWork(
    `${RENDERER_WORK_SECTION_SERIALIZE_PREFIX}${section}`,
    performance.now() - start,
    totalBytes / 1024,
  )
  const transferId = crypto.randomUUID()
  let offset = 0
  for (const data of encodeConversation(transfer)) {
    const end = offset + data.length
    const last = end === totalBytes
    assertWorkspaceWritable(workspaceKey, ownerKey)
    const reply = await api.saveConversationChunk(
      workspaceKey,
      ownerKey,
      {
        transferId,
        offset,
        totalBytes,
        data,
        ...(offset === 0 && transfer.frames
          ? { frameBytes: transfer.frames.map((frame) => frame.bytes) }
          : {}),
      },
      last ? options : undefined,
    )
    if ('receivedBytes' in reply) {
      if (!last && reply.receivedBytes === end) {
        offset = end
        continue
      }
    } else if (!reply.success || last) {
      if (
        revision &&
        !reply.success &&
        reply.errorCode === 'agent_conversations_too_large' &&
        (reply.rejectionReason === 'size' || reply.rejectionReason === 'structure')
      ) {
        const failed = transfer.frames?.[reply.rejectedFrameIndex ?? -1]
        if (failed?.isolatedMessage)
          rejectedHistories.set(failed.isolatedMessage, {
            bytes: failed.bytes,
            nodes: failed.nodes,
            result: reply,
          })
        else rejectedHistories.set(revision, { bytes: totalBytes, nodes, result: reply })
      }
      return reply
    }
    throw Error('会话分块确认不完整')
  }
  throw Error('会话分块未完成')
}

async function executeAgentConversationBatches(
  request: SectionWriteRequest,
  allowDelta = true,
): Promise<SavedConversationVersion[]> {
  if (!isBatchableConversationSnapshot(request.value)) {
    const normalizedValue = normalizeWorkspaceStateValue(request.value, request.section)
    const result = request.options
      ? await window.cclinkStudio.workspaceState.setSection(
          request.workspaceKey,
          request.section,
          normalizedValue,
          request.ownerKey,
          request.options,
        )
      : await window.cclinkStudio.workspaceState.setSection(
          request.workspaceKey,
          request.section,
          normalizedValue,
          request.ownerKey,
        )
    if (!result.success) {
      throw new WorkspaceStatePersistenceError(
        result.errorCode ?? 'workspace_flush_failed',
        result.error || `保存 ${request.section} 失败`,
      )
    }
    return result.conversationVersions ?? []
  }
  const versions: SavedConversationVersion[] = []

  const plan = planConversationSave(
    request.value,
    conversationBatchLimitsOverride,
    allowDelta && !request.options,
    (reason) => recordFullSave(allowDelta ? reason : 'missing-base'),
  )
  let step = plan.next()
  while (!step.done) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    assertWorkspaceWritable(request.workspaceKey, request.ownerKey)
    step = plan.next()
  }
  const { transfers } = step.value
  const mutation = request.options?.conversationHistoryMutation
  let mutationBatchIndex = -1
  if (mutation) {
    if (mutation.type === 'delete-conversation') {
      mutationBatchIndex = 0
    } else {
      const found = transfers.findIndex(({ batch }) =>
        Object.prototype.hasOwnProperty.call(batch.conversations, mutation.conversationId),
      )
      mutationBatchIndex = found >= 0 ? found : 0
    }
  }

  const failedConversationIds = new Set<string>()
  let firstErrorMessage: string | null = null
  let failureCode: WorkspaceStatePersistenceFailureCode = 'workspace_flush_failed'

  for (let index = 0; index < transfers.length; index += 1) {
    const transfer = transfers[index]!
    const { batch } = transfer
    const includeClearActive =
      index === 0 && request.options?.clearActiveConversationId !== undefined
    const includeMutation = index === mutationBatchIndex && mutation !== undefined
    const batchOptions: WorkspaceStateSetSectionOptions | undefined =
      includeClearActive || includeMutation
        ? {
            ...(includeClearActive
              ? { clearActiveConversationId: request.options!.clearActiveConversationId }
              : {}),
            ...(includeMutation ? { conversationHistoryMutation: mutation } : {}),
          }
        : undefined

    try {
      const result = await saveConversationBatch(request, transfer, batchOptions)
      if (!result.success)
        recordRejectedSave(
          result.retryFullConversationSnapshot
            ? 'missing-base'
            : (result.rejectionReason ??
                (result.errorCode === 'agent_conversations_too_large' ? 'size' : 'storage')),
        )
      if (
        !result.success &&
        allowDelta &&
        !request.options &&
        Object.values(batch.conversations).some((c) => c.messageDelta) &&
        result.retryFullConversationSnapshot
      ) {
        // Retry only the rejected group once. Previously committed conversations
        // keep their versions and later groups still get a chance to save.
        const original = request.value.conversations
        const conversations = Object.fromEntries(
          Object.keys(batch.conversations).map((id) => [id, original[id]!]),
        )
        versions.push(
          ...(await executeAgentConversationBatches(
            { ...request, value: { ...request.value, conversations } },
            false,
          )),
        )
        continue
      }
      if (!result.success) {
        throw new WorkspaceStatePersistenceError(
          result.errorCode ?? 'workspace_flush_failed',
          result.error || `保存 ${request.section} 失败`,
        )
      }
      // One conversation may span batches. Only its final file version matches.
      versions.push(...(result.conversationVersions ?? []))
    } catch (batchError) {
      if (!(batchError instanceof WorkspaceStatePersistenceError)) recordRejectedSave('ipc')
      if (
        batchError instanceof WorkspaceStatePersistenceError &&
        batchError.code === 'agent_conversations_too_large'
      ) {
        failureCode = 'agent_conversations_too_large'
      }
      if (firstErrorMessage === null) {
        firstErrorMessage =
          batchError instanceof Error ? batchError.message : `保存 ${request.section} 失败`
      }
      for (const id of Object.keys(batch.conversations)) {
        if (
          !(batchError instanceof WorkspaceStatePersistenceError) ||
          !batchError.failedConversationIds.length ||
          batchError.failedConversationIds.includes(id)
        )
          failedConversationIds.add(id)
      }
      if (includeMutation) {
        for (let rest = index + 1; rest < transfers.length; rest += 1) {
          for (const id of Object.keys(transfers[rest]!.batch.conversations)) {
            failedConversationIds.add(id)
          }
        }
        break
      }
    }
  }

  if (firstErrorMessage !== null) {
    throw new WorkspaceStatePersistenceError(
      failureCode,
      firstErrorMessage,
      Array.from(failedConversationIds),
    )
  }
  return versions
}

async function drainSectionWriteQueue(queueKey: string, queue: SectionWriteQueue): Promise<void> {
  queue.running = true
  try {
    while (queue.pending.length) {
      const request = queue.pending.shift()!
      queue.current = request
      let versions: SavedConversationVersion[] | undefined
      try {
        assertWorkspaceWritable(request.workspaceKey, request.ownerKey)
        if (request.section === 'agentConversations') {
          versions = await executeAgentConversationBatches(request)
        } else {
          const normalizedValue = normalizeWorkspaceStateValue(request.value, request.section)
          const result = request.options
            ? await window.cclinkStudio.workspaceState.setSection(
                request.workspaceKey,
                request.section,
                normalizedValue,
                request.ownerKey,
                request.options,
              )
            : await window.cclinkStudio.workspaceState.setSection(
                request.workspaceKey,
                request.section,
                normalizedValue,
                request.ownerKey,
              )
          if (!result.success) {
            throw new WorkspaceStatePersistenceError(
              result.errorCode ?? 'workspace_flush_failed',
              result.error || `保存 ${request.section} 失败`,
            )
          }
        }
        if (request.section === 'editorDrafts') failedDraftWrites.delete(queueKey)
        reportSectionPersistence(queueKey, {
          status: queue.pending.length ? 'saving' : 'saved',
          error: null,
        })
        for (const waiter of request.waiters)
          waiter.resolve(versions?.length ? versions : undefined)
      } catch (error) {
        const normalizedError =
          error instanceof Error ? error : new Error(`保存 ${request.section} 失败`)
        if (request.section === 'editorDrafts')
          failedDraftWrites.set(queueKey, { ...request, waiters: [] })
        reportSectionPersistence(queueKey, { status: 'error', error: normalizedError })
        for (const waiter of request.waiters) waiter.reject(normalizedError)
      }
      queue.current = undefined
      // Let AgentStore apply this acknowledgement (including partial failures)
      // before computing the next queued message delta.
      if (queue.pending.length && request.section === 'agentConversations') await Promise.resolve()
    }
  } finally {
    queue.running = false
    if (queue.pending.length) {
      void drainSectionWriteQueue(queueKey, queue)
    } else if (sectionWriteQueues.get(queueKey) === queue) {
      sectionWriteQueues.delete(queueKey)
      for (const resolve of queue.idleWaiters.splice(0)) resolve()
    }
  }
}

/** Return retained IDs only when every queued snapshot is covered by the live store. */
export async function flushPendingWorkspaceSectionWrites(
  section: WorkspaceStateSection,
  workspaceKey: string | null,
  ownerKey: string | null,
  live?: ReadonlySet<string>,
): Promise<string[] | undefined> {
  const queueKey = JSON.stringify([ownerKey, workspaceKey, section])
  if (section === 'agentConversations') {
    // 后台流可能一直续写。恢复时 AgentStore 会合并运行中或更新的内存会话。
    // 跟随已入队的最后一次写入（含合并与重试），失败仍由原调用方和持久化状态处理。
    const queue = sectionWriteQueues.get(queueKey)
    const tail = queue?.pending.at(-1) ?? queue?.current
    if (
      queue &&
      tail &&
      live?.size &&
      live.size <= 1024 &&
      [queue.current, ...queue.pending].every(
        (entry) =>
          !entry ||
          (!entry.options &&
            isBatchableConversationSnapshot(entry.value) &&
            entry.value.conversationOrder.every((id) => live.has(id)) &&
            Object.keys(entry.value.conversations).every((id) => live.has(id))),
      )
    )
      return [...live]
    if (tail) {
      await new Promise<void>((resolve) => {
        tail.waiters.push({ resolve: () => resolve(), reject: () => resolve() })
      })
    }
    return
  }
  for (;;) {
    const queue = sectionWriteQueues.get(queueKey)
    if (!queue) return
    await new Promise<void>((resolve) => {
      if (!queue.running && !queue.pending.length) resolve()
      else queue.idleWaiters.push(resolve)
    })
  }
}

async function waitForSectionWrites(): Promise<void> {
  while (sectionWriteQueues.size > 0) {
    await Promise.all(
      Array.from(sectionWriteQueues.values()).map(
        (queue) =>
          new Promise<void>((resolve) => {
            if (!queue.running && !queue.pending.length) resolve()
            else queue.idleWaiters.push(resolve)
          }),
      ),
    )
  }
}

/** 等待 renderer 内所有尚未送达 main process 的工作空间快照完成写盘。 */
export async function flushPendingWorkspaceStateWrites(): Promise<void> {
  await waitForSectionWrites()
  const { sections } = useWorkspacePersistenceStore.getState()
  for (const key of failedDraftWrites.keys())
    if (!sections[key]?.error) failedDraftWrites.delete(key)
  if (failedDraftWrites.size) {
    await Promise.allSettled(
      [...failedDraftWrites.values()].map(({ section, value, workspaceKey, ownerKey, options }) =>
        persistWorkspaceSectionNow(section, value, workspaceKey, ownerKey, options),
      ),
    )
    await waitForSectionWrites()
  }
  // An empty queue does not mean the last draft was written successfully.
  const draftFailure = Object.entries(useWorkspacePersistenceStore.getState().sections).find(
    ([key, value]) => JSON.parse(key)[2] === 'editorDrafts' && value.error,
  )
  if (draftFailure?.[1].error) throw draftFailure[1].error
}
