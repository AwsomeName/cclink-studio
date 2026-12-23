import { workspaceRestoreBlocked } from './workspace-state'
import { isHtmlFilePath } from './html-files'
import type { Tab } from '../types'
import type {
  WorkbenchTabDescriptor,
  WorkbenchTabProjection,
} from '@shared/ipc/workbench-tab-model'

interface TabProjectionSnapshotInput {
  workspaceKey: string | null
  ownerKey: string | null
  tabs: unknown[]
  activeTabId: string | null
}

interface TabProjectionSnapshot {
  workspaceKey: string | null
  ownerKey: string | null
  tabs: WorkbenchTabDescriptor[]
  activeTabId: string | null
}

interface PendingSync {
  workspaceKey: string | null
  ownerKey: string | null
  snapshot?: TabProjectionSnapshot
  additions: WorkbenchTabDescriptor[]
  removals: Set<string>
  waiters: Array<{ resolve: () => void; reject: (error: Error) => void }>
}

interface ProjectionQueue {
  running: boolean
  projection: WorkbenchTabProjection | null
  pending: PendingSync | null
  idleWaiters: Array<() => void>
}

const queues = new Map<string, ProjectionQueue>()

export function syncWorkbenchTabProjection(snapshot: TabProjectionSnapshotInput): void {
  void syncWorkbenchTabProjectionNow(snapshot).catch(() => undefined)
}

export function syncWorkbenchTabProjectionNow(snapshot: TabProjectionSnapshotInput): Promise<void> {
  if (!window.cclinkStudio?.workbenchTabs) return Promise.resolve()
  if (workspaceRestoreBlocked(snapshot.workspaceKey, snapshot.ownerKey))
    return Promise.reject(Error('原工作台状态未恢复，暂停写回'))
  return enqueue(snapshot.workspaceKey, snapshot.ownerKey, normalizeSnapshot(snapshot))
}

// An incoming workspace may already have been read when a background file arrives.
const backgroundRevisions = new Map<string, number>()
export function backgroundTabRevision(
  workspaceKey: string | null,
  ownerKey: string | null,
): number {
  return backgroundRevisions.get(queueKey(workspaceKey, ownerKey)) ?? 0
}

export function appendBackgroundFileTab(tab: Tab, ownerKey: string | null): Promise<void> {
  if (tab.workspaceRef?.kind !== 'local' || !tab.filePath || !window.cclinkStudio?.workbenchTabs)
    return Promise.reject(new Error('后台文件标签缺少工作空间或工作台服务'))
  noteBackgroundWrite(tab.workspaceRef.path, ownerKey)
  return enqueue(tab.workspaceRef.path, ownerKey, undefined, JSON.parse(JSON.stringify(tab)))
}

export function noteBackgroundWrite(workspaceKey: string, ownerKey: string | null) {
  const key = queueKey(workspaceKey, ownerKey)
  backgroundRevisions.set(key, (backgroundRevisions.get(key) ?? 0) + 1)
}

export function changeBackgroundBrowserTab(
  workspaceKey: string,
  ownerKey: string,
  tab: Tab | string,
) {
  if (workspaceRestoreBlocked(workspaceKey, ownerKey))
    return Promise.reject(Error('原工作台未恢复'))
  noteBackgroundWrite(workspaceKey, ownerKey)
  return typeof tab === 'string'
    ? enqueue(workspaceKey, ownerKey, undefined, undefined, tab)
    : enqueue(workspaceKey, ownerKey, undefined, JSON.parse(JSON.stringify(tab)))
}

function enqueue(
  workspaceKey: string | null,
  ownerKey: string | null,
  snapshot?: TabProjectionSnapshot,
  addition?: WorkbenchTabDescriptor,
  removal?: string,
): Promise<void> {
  const key = queueKey(workspaceKey, ownerKey)
  const queue = queues.get(key) ?? {
    running: false,
    projection: null,
    pending: null,
    idleWaiters: [],
  }
  queues.set(key, queue)
  const completion = new Promise<void>((resolve, reject) => {
    const pending = (queue.pending ??= {
      workspaceKey,
      ownerKey,
      additions: [],
      removals: new Set<string>(),
      waiters: [],
    })
    if (snapshot) pending.snapshot = snapshot
    if (addition) pending.additions.push(addition)
    if (removal) pending.removals.add(removal)
    pending.waiters.push({ resolve, reject })
  })
  if (!queue.running) void drainQueue(key, queue)
  return completion
}

export async function flushPendingWorkbenchTabWrites(target?: {
  workspaceKey: string | null
  ownerKey: string | null
}): Promise<void> {
  const selected = () =>
    target
      ? [queues.get(queueKey(target.workspaceKey, target.ownerKey))].filter(
          (q): q is ProjectionQueue => !!q,
        )
      : [...queues.values()]
  while (selected().some((queue) => queue.running || queue.pending)) {
    await Promise.all(
      selected().map(
        (queue) =>
          new Promise<void>((resolve) => {
            if (!queue.running && !queue.pending) resolve()
            else queue.idleWaiters.push(resolve)
          }),
      ),
    )
  }
}

async function drainQueue(key: string, queue: ProjectionQueue): Promise<void> {
  queue.running = true
  try {
    while (queue.pending) {
      const pending = queue.pending
      queue.pending = null
      try {
        queue.projection ??= await window.cclinkStudio.workbenchTabs.getProjection({
          workspaceKey: pending.workspaceKey,
          ownerKey: pending.ownerKey,
        })
        let result = await applySnapshot(queue.projection, pending)
        if (!result.success && result.error.code === 'stale-revision') {
          queue.projection = await window.cclinkStudio.workbenchTabs.getProjection({
            workspaceKey: pending.workspaceKey,
            ownerKey: pending.ownerKey,
          })
          result = await applySnapshot(queue.projection, pending)
        }
        if (!result.success) throw new Error(result.error.message)
        queue.projection = result.projection
        for (const waiter of pending.waiters) waiter.resolve()
      } catch (error) {
        const normalizedError = error instanceof Error ? error : new Error('TabModel 同步失败')
        for (const waiter of pending.waiters) waiter.reject(normalizedError)
      }
    }
  } finally {
    queue.running = false
    if (queue.pending) {
      void drainQueue(key, queue)
    } else {
      if (queues.get(key) === queue) queues.delete(key)
      for (const resolve of queue.idleWaiters.splice(0)) resolve()
    }
  }
}

function applySnapshot(projection: WorkbenchTabProjection, pending: PendingSync) {
  // Merge against the latest acknowledged projection, including on a stale-revision retry.
  const base = pending.snapshot ?? projection
  const snapshot = { ...base, tabs: [...base.tabs] }
  for (const tab of pending.additions) {
    if (tab.type === 'browser') {
      const prior = snapshot.tabs.find((item) => item.id === tab.id)
      if (!prior) snapshot.tabs.push(tab)
      else if (prior.type !== 'browser' || prior.browserProfile !== tab.browserProfile)
        throw Error('后台网页标签冲突')
      continue
    }
    const existing = snapshot.tabs.find(
      (t) =>
        t.filePath === tab.filePath &&
        (!isHtmlFilePath(String(tab.filePath)) || t.type === tab.type),
    )
    if (!existing) snapshot.tabs.push(tab)
    snapshot.activeTabId = String((existing ?? tab).id)
  }
  if (pending.removals.size) {
    snapshot.tabs = snapshot.tabs.filter(
      (t) => t.type !== 'browser' || !pending.removals.has(String(t.id)),
    )
    if (snapshot.activeTabId && !snapshot.tabs.some((t) => t.id === snapshot.activeTabId))
      snapshot.activeTabId = snapshot.tabs.length ? String(snapshot.tabs[0].id) : null
  }
  const currentById = new Map(projection.tabs.map((tab) => [String(tab.id), tab]))
  const nextById = new Map(snapshot.tabs.map((tab) => [String(tab.id), tab]))
  const upserts = snapshot.tabs.filter((tab) => {
    const current = currentById.get(String(tab.id))
    return !current || JSON.stringify(current) !== JSON.stringify(tab)
  })
  const removedTabIds = projection.tabs
    .map((tab) => String(tab.id))
    .filter((tabId) => !nextById.has(tabId))
  const orderedTabIds = snapshot.tabs.map((tab) => String(tab.id))
  if (
    upserts.length === 0 &&
    removedTabIds.length === 0 &&
    orderedTabIds.join('\0') === projection.tabs.map((tab) => String(tab.id)).join('\0') &&
    snapshot.activeTabId === projection.activeTabId
  ) {
    return Promise.resolve({ success: true as const, projection })
  }
  return window.cclinkStudio.workbenchTabs.applyDelta({
    workspaceKey: snapshot.workspaceKey,
    ownerKey: snapshot.ownerKey,
    expectedRevision: projection.revision,
    upserts,
    removedTabIds,
    orderedTabIds,
    activeTabId: snapshot.activeTabId,
  })
}

function normalizeSnapshot(snapshot: TabProjectionSnapshotInput): TabProjectionSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as TabProjectionSnapshot
}

function queueKey(workspaceKey: string | null, ownerKey: string | null): string {
  return JSON.stringify([ownerKey, workspaceKey])
}
