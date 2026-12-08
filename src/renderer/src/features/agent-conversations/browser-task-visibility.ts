import { useSyncExternalStore } from 'react'
import type { BrowserDownloadRecord, BrowserTaskRun, BrowserTaskStatus } from '@shared/ipc/browser'
import type { AgentConversationState } from './conversation-state'

export type BrowserTaskConversationSnapshot = Pick<
  AgentConversationState,
  'id' | 'activeRunId' | 'lastRunId' | 'lastRunStartedAt'
>

export type BrowserDownloadActionId = 'open' | 'reveal' | 'keep' | 'save-as' | 'discard' | 'cancel'

export interface BrowserDownloadActionDescriptor {
  id: BrowserDownloadActionId
  label: string
  tone?: 'default' | 'danger'
}

export type BrowserTaskCardActionId = 'pause' | 'resume' | 'cancel'

export interface BrowserTaskCardActionDescriptor {
  id: BrowserTaskCardActionId
  label: string
  tone?: 'default' | 'danger'
}

/**
 * 模块级瞬时关闭集合（参考 agent-workspace.tsx 的模块级缓存惯例）。
 * 仅驻留当前渲染进程内存，不落盘、不进 zustand 持久化：
 * 切会话、收起/展开 Agent 面板、居中/右侧布局切换均共享同一集合，
 * 同一会话后续产生的新任务因 task.id 不同仍正常显示。
 */
let dismissedBrowserTaskIdsSnapshot: ReadonlySet<string> = new Set<string>()
const dismissedListeners = new Set<() => void>()

export function dismissBrowserTask(taskId: string): void {
  if (!taskId || dismissedBrowserTaskIdsSnapshot.has(taskId)) return
  const next = new Set(dismissedBrowserTaskIdsSnapshot)
  next.add(taskId)
  dismissedBrowserTaskIdsSnapshot = next
  for (const listener of dismissedListeners) {
    listener()
  }
}

export function resetDismissedBrowserTasksForTests(): void {
  if (dismissedBrowserTaskIdsSnapshot.size === 0) return
  dismissedBrowserTaskIdsSnapshot = new Set<string>()
  for (const listener of dismissedListeners) {
    listener()
  }
}

export function getDismissedBrowserTaskIds(): ReadonlySet<string> {
  return dismissedBrowserTaskIdsSnapshot
}

export function subscribeDismissedBrowserTasks(listener: () => void): () => void {
  dismissedListeners.add(listener)
  return () => {
    dismissedListeners.delete(listener)
  }
}

export function useDismissedBrowserTaskIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeDismissedBrowserTasks,
    getDismissedBrowserTaskIds,
    getDismissedBrowserTaskIds,
  )
}

export function isFinalBrowserTaskStatus(status: BrowserTaskStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

export function isUnsettledBrowserDownload(
  download: BrowserDownloadRecord | null | undefined,
): boolean {
  if (!download || download.retention === 'discarded') return false
  return (
    download.status === 'downloading' ||
    download.status === 'pending' ||
    (download.status === 'completed' && download.retention === 'temporary' && !download.fileMissing)
  )
}

/**
 * 扫描任务完整 downloadIds（不使用 UI 截断后的数组），判断是否存在未结下载。
 */
export function hasUnsettledDownload(
  task: Pick<BrowserTaskRun, 'downloadIds'>,
  downloadsById: Readonly<Record<string, BrowserDownloadRecord | undefined>>,
): boolean {
  return task.downloadIds.some((downloadId) =>
    isUnsettledBrowserDownload(downloadsById[downloadId]),
  )
}

/**
 * 为卡片展示选择下载行：默认展示最近 3 条；若更早的下载仍处于未结状态，
 * 优先保留所有未结下载并补足最近已结下载，避免超过 3 条时早期未结下载无法在卡片上处理。
 */
export function selectDisplayedBrowserTaskDownloads(
  task: Pick<BrowserTaskRun, 'downloadIds'>,
  downloadsById: Readonly<Record<string, BrowserDownloadRecord | undefined>>,
  maxRows = 3,
): BrowserDownloadRecord[] {
  const all = task.downloadIds
    .map((downloadId) => downloadsById[downloadId])
    .filter((download): download is BrowserDownloadRecord => Boolean(download))
  if (all.length <= maxRows) return all

  const tail = all.slice(-maxRows)
  const unsettled = all.filter((download) => isUnsettledBrowserDownload(download))
  if (unsettled.length === 0) return tail

  const tailIds = new Set(tail.map((download) => download.id))
  if (unsettled.every((download) => tailIds.has(download.id))) return tail

  const unsettledIds = new Set(unsettled.map((download) => download.id))
  const settledBudget = Math.max(0, maxRows - unsettled.length)
  const recentSettledIds = new Set(
    all
      .filter((download) => !unsettledIds.has(download.id))
      .slice(-settledBudget)
      .map((download) => download.id),
  )
  return all.filter(
    (download) => unsettledIds.has(download.id) || recentSettledIds.has(download.id),
  )
}

/**
 * 判断终态浏览器任务是否已被同一会话后续轮次取代。
 * `compact-` 开头的手动压缩 runId 会覆盖 conversation.lastRunId / lastRunStartedAt；
 * 将其视为后续轮次可保证已收起的旧卡片在后续执行 /compact 时不会弹回，同时仍受终态与未结下载保护。
 */
export function isBrowserTaskSuperseded(
  task: BrowserTaskRun,
  conversation: BrowserTaskConversationSnapshot | null | undefined,
): boolean {
  if (!conversation) return false
  if (!isFinalBrowserTaskStatus(task.status)) return false
  if (!task.correlation?.conversationId || task.correlation.conversationId !== conversation.id) {
    return false
  }

  if (task.correlation.agentRunId) {
    const latestRunId = conversation.activeRunId ?? conversation.lastRunId ?? null
    if (!latestRunId || latestRunId === task.correlation.agentRunId) return false
    if (
      typeof conversation.lastRunStartedAt === 'number' &&
      conversation.lastRunStartedAt < task.startedAt
    ) {
      return false
    }
    return true
  }

  if (typeof conversation.lastRunStartedAt !== 'number') return false
  return conversation.lastRunStartedAt > (task.endedAt ?? task.startedAt)
}

export function canDismissBrowserTask(
  task: BrowserTaskRun,
  downloadsById: Readonly<Record<string, BrowserDownloadRecord | undefined>>,
): boolean {
  return isFinalBrowserTaskStatus(task.status) && !hasUnsettledDownload(task, downloadsById)
}

export function shouldShowBrowserTask(input: {
  task: BrowserTaskRun | null | undefined
  conversation: BrowserTaskConversationSnapshot | null | undefined
  activeConversationId: string
  downloadsById: Readonly<Record<string, BrowserDownloadRecord | undefined>>
  dismissedTaskIds?: ReadonlySet<string>
}): boolean {
  const {
    task,
    conversation,
    activeConversationId,
    downloadsById,
    dismissedTaskIds = dismissedBrowserTaskIdsSnapshot,
  } = input
  if (!task) return false
  if (!isFinalBrowserTaskStatus(task.status)) return true
  if (
    task.correlation?.conversationId &&
    task.correlation.conversationId !== activeConversationId
  ) {
    return false
  }
  if (hasUnsettledDownload(task, downloadsById)) return true
  if (dismissedTaskIds.has(task.id)) return false
  if (isBrowserTaskSuperseded(task, conversation)) return false
  return true
}

export function selectVisibleBrowserTask(input: {
  tasks: BrowserTaskRun[]
  activeBrowserTabId: string | null
  activeConversationBrowserTask: BrowserTaskRun | null
  activeConversationId: string
  conversation: BrowserTaskConversationSnapshot | null | undefined
  downloadsById: Readonly<Record<string, BrowserDownloadRecord | undefined>>
  dismissedTaskIds?: ReadonlySet<string>
}): BrowserTaskRun | null {
  const candidate = input.activeBrowserTabId
    ? (() => {
        const tabTasks = input.tasks
          .filter((task) => task.tabId === input.activeBrowserTabId)
          .sort((left, right) => right.startedAt - left.startedAt)
        return (
          tabTasks.find((task) => !isFinalBrowserTaskStatus(task.status)) ?? tabTasks[0] ?? null
        )
      })()
    : input.activeConversationBrowserTask

  if (!candidate) return null
  return shouldShowBrowserTask({
    task: candidate,
    conversation: input.conversation,
    activeConversationId: input.activeConversationId,
    downloadsById: input.downloadsById,
    dismissedTaskIds: input.dismissedTaskIds,
  })
    ? candidate
    : null
}

export function downloadStatusLabel(download: BrowserDownloadRecord): string {
  if (download.retention === 'discarded') return '已丢弃'
  switch (download.status) {
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
    case 'pending':
      return '等待中'
    case 'downloading':
      return '下载中'
    case 'completed':
      if (download.fileMissing) return '文件已丢失'
      return download.retention === 'kept' ? '已保留' : '临时'
  }
}

export function getBrowserDownloadActions(
  download: BrowserDownloadRecord,
): BrowserDownloadActionDescriptor[] {
  if (download.retention === 'discarded') return []
  if (download.status === 'downloading') {
    return download.cancellable ? [{ id: 'cancel', label: '取消' }] : []
  }
  if (download.status !== 'completed' || download.fileMissing) return []
  if (download.retention === 'temporary') {
    return [
      { id: 'open', label: '打开' },
      { id: 'reveal', label: '定位' },
      { id: 'keep', label: '保留' },
      { id: 'save-as', label: '另存为' },
      { id: 'discard', label: '丢弃', tone: 'danger' },
    ]
  }
  return [
    { id: 'open', label: '打开' },
    { id: 'reveal', label: '定位' },
    { id: 'save-as', label: '另存为' },
  ]
}

export function getBrowserTaskCardActions(
  task: Pick<BrowserTaskRun, 'status' | 'correlation'>,
): BrowserTaskCardActionDescriptor[] {
  const actions: BrowserTaskCardActionDescriptor[] = []
  if (task.status === 'running') {
    actions.push({ id: 'pause', label: '暂停' })
  }
  if (task.status === 'paused' && !task.correlation?.affairId) {
    actions.push({ id: 'resume', label: '继续' })
  }
  if (task.status === 'running' || task.status === 'paused') {
    actions.push({ id: 'cancel', label: '终止', tone: 'danger' })
  }
  return actions
}
