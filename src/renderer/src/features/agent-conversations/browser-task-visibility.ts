import { useSyncExternalStore } from 'react'
import type { BrowserDownloadRecord, BrowserTaskRun, BrowserTaskStatus } from '@shared/ipc/browser'
import type { BrowserDownloadsById } from '../../stores/browser-download-store'
import type { AgentConversationState } from './conversation-state'

export type BrowserTaskConversationSnapshot = Pick<
  AgentConversationState,
  'id' | 'activeRunId' | 'lastRunId' | 'lastRunStartedAt'
>

export type BrowserTaskCardActionId = 'pause' | 'resume' | 'cancel'

export interface BrowserTaskCardActionDescriptor {
  id: BrowserTaskCardActionId
  label: string
  tone?: 'default' | 'danger'
}

const dismissalKey = 'cclink.browser.dismissedTasks'
const sessionTaskLimit = 200

export function readSessionTaskIds(key: string): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? '[]')
    if (Array.isArray(ids))
      return new Set(ids.filter((id) => typeof id === 'string').slice(-sessionTaskLimit))
  } catch {
    // 存储不可访问或数据损坏时，仍支持当前窗口内手动关闭。
  }
  return new Set()
}

let dismissedBrowserTaskIdsSnapshot = readSessionTaskIds(dismissalKey)
const dismissedListeners = new Set<() => void>()

export function rememberSessionTask(
  key: string,
  ids: ReadonlySet<string>,
  taskId: string,
): ReadonlySet<string> {
  const next = new Set(ids)
  next.add(taskId)
  if (next.size > sessionTaskLimit) next.delete(next.values().next().value!)
  try {
    window.sessionStorage.setItem(key, JSON.stringify([...next]))
  } catch {
    // sessionStorage 不可写时保留内存快照。
  }
  return next
}

export function dismissBrowserTask(taskId: string): void {
  if (!taskId || dismissedBrowserTaskIdsSnapshot.has(taskId)) return
  const next = rememberSessionTask(dismissalKey, dismissedBrowserTaskIdsSnapshot, taskId)
  dismissedBrowserTaskIdsSnapshot = next
  for (const listener of dismissedListeners) {
    listener()
  }
}

export function resetDismissedBrowserTasksForTests(): void {
  if (typeof window !== 'undefined') window.sessionStorage?.removeItem(dismissalKey)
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
  if (download === undefined) return true
  if (!download || download.retention === 'discarded') return false
  return (
    download.status === 'downloading' ||
    download.status === 'pending' ||
    (download.status === 'completed' && download.retention === 'temporary' && !download.fileMissing)
  )
}

/**
 * 下载仍在进行或主进程尚未回报记录（undefined）时为"进行中"。
 * 已完成的临时文件不算：它们可在工具栏下载菜单里保留/另存/丢弃，7 天后自动清理，
 * 不能因此把已结束的任务卡锁在会话里、也不能挡住关闭按钮。
 */
export function isInFlightBrowserDownload(
  download: BrowserDownloadRecord | null | undefined,
): boolean {
  if (download === undefined) return true
  if (!download || download.retention === 'discarded') return false
  return download.status === 'downloading' || download.status === 'pending'
}

/** 扫描任务完整 downloadIds，判断是否仍有下载在进行或未回报。 */
export function hasInFlightDownload(
  task: Pick<BrowserTaskRun, 'downloadIds'>,
  downloadsById: BrowserDownloadsById,
): boolean {
  return task.downloadIds.some((downloadId) => isInFlightBrowserDownload(downloadsById[downloadId]))
}

/**
 * 扫描任务完整 downloadIds（不使用 UI 截断后的数组），判断是否存在未结下载。
 */
export function hasUnsettledDownload(
  task: Pick<BrowserTaskRun, 'downloadIds'>,
  downloadsById: BrowserDownloadsById,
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
  downloadsById: BrowserDownloadsById,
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
  downloadsById: BrowserDownloadsById,
): boolean {
  return isFinalBrowserTaskStatus(task.status) && !hasInFlightDownload(task, downloadsById)
}

export function shouldShowBrowserTask(input: {
  task: BrowserTaskRun | null | undefined
  conversation: BrowserTaskConversationSnapshot | null | undefined
  activeConversationId: string
  downloadsById: BrowserDownloadsById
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
  // 卡片属于会话时间线：属于其他会话的任务（含运行中）一律不在当前会话显示，
  // 运行状态在对应会话和浏览器 Tab 本身可见。
  if (
    task.correlation?.conversationId &&
    task.correlation.conversationId !== activeConversationId
  ) {
    return false
  }
  if (!isFinalBrowserTaskStatus(task.status)) return true
  if (dismissedTaskIds.has(task.id)) {
    // Reloading the projection must not flash an explicitly closed card. A download that
    // is actually still running takes precedence as soon as its record arrives.
    return task.downloadIds.some((id) => {
      const download = downloadsById[id]
      return download != null && isInFlightBrowserDownload(download)
    })
  }
  if (hasInFlightDownload(task, downloadsById)) return true
  if (isBrowserTaskSuperseded(task, conversation)) return false
  const stoppedByUser = task.status === 'cancelled' && task.failureReason === 'user_interrupted'
  if ((task.status === 'completed' || stoppedByUser) && task.correlation?.conversationId) {
    return task.downloadIds.some((id) => downloadsById[id]?.status === 'failed')
  }
  return true
}

export function selectVisibleBrowserTask(input: {
  tasks: BrowserTaskRun[]
  activeBrowserTabId: string | null
  activeConversationBrowserTask: BrowserTaskRun | null
  activeConversationId: string
  conversation: BrowserTaskConversationSnapshot | null | undefined
  downloadsById: BrowserDownloadsById
  dismissedTaskIds?: ReadonlySet<string>
}): BrowserTaskRun | null {
  const candidate =
    input.activeConversationBrowserTask ??
    (input.activeBrowserTabId
      ? (() => {
          const tabTasks = input.tasks
            .filter(
              (task) =>
                task.tabId === input.activeBrowserTabId &&
                (!task.correlation?.conversationId ||
                  task.correlation.conversationId === input.activeConversationId),
            )
            .sort((left, right) => right.startedAt - left.startedAt)
          return (
            tabTasks.find((task) => !isFinalBrowserTaskStatus(task.status)) ?? tabTasks[0] ?? null
          )
        })()
      : null)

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
