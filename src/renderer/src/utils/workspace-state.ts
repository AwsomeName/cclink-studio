import type {
  WorkspaceStatePersistenceFailureCode,
  WorkspaceStateSection,
  WorkspaceStateSetSectionOptions,
} from '@shared/ipc/workspace-state'
import type { WorkspaceRef } from '../../../shared/workspace-ref'
import { workspaceRefKey } from '../../../shared/workspace-ref'
import { create } from 'zustand'
import { RENDERER_WORK_SECTION_SERIALIZE_PREFIX } from '@shared/runtime-lag'
import { recordRendererWork } from '../features/diagnostics/renderer-work-stats'

let activeWorkspaceKey: string | null = null
let activeOwnerKey: string | null = null
let restoreDepth = 0

interface SectionWriteRequest {
  workspaceKey: string | null
  ownerKey: string | null
  section: WorkspaceStateSection
  value: unknown
  options?: WorkspaceStateSetSectionOptions
  waiters: Array<{
    resolve: () => void
    reject: (error: Error) => void
  }>
}

interface SectionWriteQueue {
  running: boolean
  pending: SectionWriteRequest[]
  idleWaiters: Array<() => void>
}

const sectionWriteQueues = new Map<string, SectionWriteQueue>()

interface SectionPersistenceStatus {
  status: 'saving' | 'saved' | 'error'
  error: Error | null
}

/** Projection of acknowledged writes; document content remains in EditorStore/WorkspaceState. */
export const useWorkspacePersistenceStore = create<{
  sections: Record<string, SectionPersistenceStatus>
}>(() => ({ sections: {} }))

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
  ) {
    super(message)
    this.name = 'WorkspaceStatePersistenceError'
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
  activeOwnerKey = ownerKey || null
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
}

export function isWorkspaceStateRestoring(): boolean {
  return restoreDepth > 0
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
  section: WorkspaceStateSection,
  value: unknown,
  workspaceKey?: string | null,
  ownerKey?: string | null,
  options?: WorkspaceStateSetSectionOptions,
): Promise<void> {
  try {
    if (isWorkspaceStateRestoring()) return Promise.resolve()
    if (typeof window === 'undefined' || !window.cclinkStudio?.workspaceState) {
      return Promise.resolve()
    }
    const targetWorkspaceKey = workspaceKey === undefined ? activeWorkspaceKey : workspaceKey
    const targetOwnerKey = ownerKey === undefined ? activeOwnerKey : ownerKey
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

    const completion = new Promise<void>((resolve, reject) => {
      const latest = queue.pending.at(-1)
      if (
        latest &&
        !latest.options?.conversationHistoryMutation &&
        !options?.conversationHistoryMutation
      ) {
        // 普通快照仍只保留最新值；显式删除/清空是不可合并的边界，必须单独确认。
        // 否则自动保存会吞掉用户授权，主进程历史保护又会把已删除内容补回来。
        latest.value = value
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
  } catch {
    return Promise.reject(new Error(`保存 ${section} 失败`))
  }
}

async function drainSectionWriteQueue(queueKey: string, queue: SectionWriteQueue): Promise<void> {
  queue.running = true
  try {
    while (queue.pending.length) {
      const request = queue.pending.shift()!
      try {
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
        reportSectionPersistence(queueKey, {
          status: queue.pending.length ? 'saving' : 'saved',
          error: null,
        })
        for (const waiter of request.waiters) waiter.resolve()
      } catch (error) {
        const normalizedError =
          error instanceof Error ? error : new Error(`保存 ${request.section} 失败`)
        reportSectionPersistence(queueKey, { status: 'error', error: normalizedError })
        for (const waiter of request.waiters) waiter.reject(normalizedError)
      }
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

/** 读取某分区前等待捕获目标的队列排空；不等待其他 workspace、owner 或分区。 */
export async function flushPendingWorkspaceSectionWrites(
  section: WorkspaceStateSection,
  workspaceKey: string | null,
  ownerKey: string | null,
): Promise<void> {
  const queueKey = JSON.stringify([ownerKey, workspaceKey, section])
  for (;;) {
    const queue = sectionWriteQueues.get(queueKey)
    if (!queue) return
    await new Promise<void>((resolve) => {
      if (!queue.running && !queue.pending.length) resolve()
      else queue.idleWaiters.push(resolve)
    })
  }
}

/** 等待 renderer 内所有尚未送达 main process 的工作空间快照完成写盘。 */
export async function flushPendingWorkspaceStateWrites(): Promise<void> {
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
  // An empty queue does not mean the last draft was written successfully.
  const draftFailure = Object.entries(useWorkspacePersistenceStore.getState().sections).find(
    ([key, value]) => JSON.parse(key)[2] === 'editorDrafts' && value.error,
  )
  if (draftFailure?.[1].error) throw draftFailure[1].error
}
