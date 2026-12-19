import { tabMatchesWorkspace } from '@shared/tab-workspace'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { belongsToWorkspace, useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { reconcileTerminalRuntimeStatuses } from '../../utils/workspace-runtime'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { draftHasOpenTab, referencedDrafts, releaseUnusedDrafts } from './deferred-draft-cleanup'
import {
  captureClosedTabEntry,
  closedEntryKind,
  describeClosedEntries,
  type ClosedTabBatch,
  type ClosedTabEntry,
  type TabCloseReason,
} from './recently-closed-model'
import { useRecentlyClosedStore } from './recently-closed-store'

/** 批量关闭后状态栏“撤销”提示的显示时长。 */
export const TAB_CLOSE_UNDO_WINDOW_MS = 10_000

/** 登录环境仍可用：有 Tab 在用，或“最近关闭”里仍有记录保留着它。 */
export function isDraftAlive(draftId: string): boolean {
  return (
    draftHasOpenTab(draftId) ||
    referencedDrafts(useRecentlyClosedStore.getState().batches).has(draftId)
  )
}

export interface TabCloseCapture {
  reason: TabCloseReason
  workspaceKey: string | null
  activeTabIdBefore: string | null
  entries: Map<string, ClosedTabEntry>
  /** 不进入最近关闭的 Tab 类型计数，只用于诊断。 */
  skipped: number
}

let batchSequence = 0

function nextBatchId(): string {
  batchSequence += 1
  return `closed-${Date.now().toString(36)}-${batchSequence}`
}

/** 关闭前抓取 Tab 的位置、网址和登录环境；关闭后这些信息已不可得。 */
export function captureTabsBeforeClose(tabIds: string[], reason: TabCloseReason): TabCloseCapture {
  const { tabs, activeTabId } = useTabStore.getState()
  const browserTabs = useBrowserStore.getState().tabs
  const entries = new Map<string, ClosedTabEntry>()
  let skipped = 0
  for (const tabId of tabIds) {
    const index = tabs.findIndex((tab) => tab.id === tabId)
    if (index < 0) continue
    const tab = tabs[index]
    if (!belongsToWorkspace(tab, workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)))
      continue
    const browserState = browserTabs[tab.id]
    const entry = captureClosedTabEntry(
      tab,
      index,
      browserState?.url || undefined,
      browserState?.title,
    )
    if (entry) entries.set(tabId, entry)
    else if (tab.type !== 'workspace-home') skipped += 1
  }
  return {
    reason,
    workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
    activeTabIdBefore: activeTabId,
    entries,
    skipped,
  }
}

function isStillOpen(tabId: string): boolean {
  return useTabStore.getState().tabs.some((tab) => tab.id === tabId)
}

/** 关闭流程结束后写入最近关闭；批量关闭写诊断并给出撤销提示。 */
export function recordClosedTabs(capture: TabCloseCapture, requestedCount: number): boolean {
  const closed = [...capture.entries.values()].filter((entry) => !isStillOpen(entry.id))
  if (capture.reason !== 'close') {
    const count = (kind: ReturnType<typeof closedEntryKind>): number =>
      closed.filter((entry) => closedEntryKind(entry) === kind).length
    recordRendererDiagnosticLog('info', [
      '[TabClose] batch',
      {
        reason: capture.reason,
        requested: requestedCount,
        recorded: closed.length,
        browser: count('网页'),
        file: count('文件'),
        other: count('其他'),
        notRestorable: capture.skipped,
        keptActive: useTabStore.getState().activeTabId,
      },
    ])
  }
  if (!capture.workspaceKey || closed.length === 0) return false
  const batch: ClosedTabBatch = {
    id: nextBatchId(),
    reason: capture.reason,
    closedAt: Date.now(),
    activeTabIdBefore: capture.activeTabIdBefore,
    entries: closed.sort((a, b) => a.index - b.index),
  }
  if (!useRecentlyClosedStore.getState().record(batch, capture.workspaceKey)) {
    // 没能记下来就无从恢复，按原规则清理这些 Tab 留下的登录环境。
    releaseUnusedDrafts(referencedDrafts([batch]), new Map(), capture.workspaceKey)
    return false
  }
  if (closed.length >= 2) {
    useToastStore.getState().show(`已关闭 ${closed.length} 个 Tab`, 'info', {
      action: {
        label: '撤销',
        run: () => void restoreClosedBatch(batch.id),
        detail: `已关闭 ${describeClosedEntries(closed)}，点“撤销”按原位置恢复`,
      },
      durationMs: TAB_CLOSE_UNDO_WINDOW_MS,
    })
  }
  return true
}

interface RestoreContext {
  workspaceRef: WorkspaceRef
  /** 原登录环境已清理时，同一批里共享它的 Tab 改为共享同一个新环境。 */
  replacedDrafts: Map<string, { browserProfile: string; draftId: string }>
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await window.cclinkStudio.fs.stat(filePath)
    return true
  } catch {
    return false
  }
}

function activeTabId(): string | null {
  return useTabStore.getState().activeTabId
}

async function openBrowserEntry(
  entry: ClosedTabEntry,
  context: RestoreContext,
): Promise<string | null> {
  const tabStore = useTabStore.getState()
  const common = {
    type: 'browser' as const,
    title: entry.title,
    icon: entry.icon,
    initialUrl: entry.url,
    filePath: entry.filePath,
    workspaceRef: context.workspaceRef,
  }
  if (entry.webResourceRef) {
    tabStore.openTab({
      ...common,
      browserProfile: entry.browserProfile ?? null,
      webResourceRef: entry.webResourceRef,
      // 账号入口会复用同账号页面，恢复记录则必须打开这个标签自己的网址。
      forceNew: true,
    })
    return activeTabId()
  }
  const draftId = entry.webResourceDraftRef?.draftId
  if (draftId && entry.browserProfile) {
    if (isDraftAlive(draftId)) {
      tabStore.openTab({
        ...common,
        browserProfile: entry.browserProfile,
        webResourceDraftRef: { draftId },
        forceNew: true,
      })
      return activeTabId()
    }
    const replaced = context.replacedDrafts.get(draftId)
    if (replaced) {
      tabStore.openTab({
        ...common,
        browserProfile: replaced.browserProfile,
        webResourceDraftRef: { draftId: replaced.draftId },
        forceNew: true,
      })
      return activeTabId()
    }
    const result = await openDefaultBrowserTab(context.workspaceRef, {
      initialUrl: entry.url,
      title: entry.title,
      reuseSiteLogin: true,
    })
    const opened = useTabStore.getState().tabs.find((tab) => tab.id === result.tabId)
    if (opened?.webResourceDraftRef && opened.browserProfile) {
      context.replacedDrafts.set(draftId, {
        browserProfile: opened.browserProfile,
        draftId: opened.webResourceDraftRef.draftId,
      })
    }
    return result.tabId
  }
  if (!entry.filePath) {
    const result = await openDefaultBrowserTab(context.workspaceRef, {
      initialUrl: entry.url,
      title: entry.title,
      reuseSiteLogin: true,
    })
    return result.tabId
  }
  tabStore.openTab(common)
  return activeTabId()
}

/**
 * 按关闭时的引用字段重新打开；同一会话、事务或任务已经开着时，openTab 的去重会直接激活它。
 * 会话消息、Terminal 进程、事务进度等事实仍由各自的所有者提供，这里只恢复 Tab 本身。
 */
function openSnapshotEntry(entry: ClosedTabEntry, context: RestoreContext): string | null {
  const snapshot = entry.snapshot
  if (!snapshot) return null
  const tabStore = useTabStore.getState()
  const before = new Set(tabStore.tabs.map((tab) => tab.id))
  tabStore.openTab({
    ...snapshot,
    type: entry.tabType,
    title: entry.title,
    icon: entry.icon,
    workspaceRef: context.workspaceRef,
  })
  const tabId = activeTabId()
  if (tabId && !before.has(tabId)) useTabStore.getState().restoreTabFields(tabId, snapshot)
  return tabId
}

async function openEntry(entry: ClosedTabEntry, context: RestoreContext): Promise<string | null> {
  const key = workspaceRefKey(context.workspaceRef)
  const isCurrent = () => workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) === key
  if (
    !isCurrent() ||
    !tabMatchesWorkspace(
      {
        ...entry.snapshot,
        type: entry.tabType,
        filePath: entry.filePath ?? entry.snapshot?.filePath,
      },
      key,
    )
  )
    return null
  if (entry.snapshot) {
    if (entry.snapshot.filePath && !(await fileExists(entry.snapshot.filePath))) return null
    if (!isCurrent()) return null
    const tabId = openSnapshotEntry(entry, context)
    if (tabId && entry.tabType === 'terminal') void reconcileTerminalRuntimeStatuses()
    return tabId
  }
  if (entry.tabType === 'browser') return openBrowserEntry(entry, context)
  if (!entry.filePath || !(await fileExists(entry.filePath)) || !isCurrent()) return null
  useTabStore.getState().openTab({
    type: entry.tabType,
    title: entry.title,
    icon: entry.icon,
    filePath: entry.filePath,
    workspaceRef: context.workspaceRef,
  })
  const tabId = activeTabId()
  if (tabId && entry.tabType === 'editor' && entry.editorPresentation) {
    useTabStore.getState().setEditorPresentation(tabId, entry.editorPresentation)
  }
  return tabId
}

export interface RestoreResult {
  restored: number
  missing: number
}

/** 恢复整批（或其中若干条），按原位置插回并回到关闭前的 Tab。 */
export async function restoreClosedBatch(
  batchId: string,
  entryIds?: string[],
): Promise<RestoreResult> {
  const store = useRecentlyClosedStore.getState()
  const batch = store.batches.find((candidate) => candidate.id === batchId)
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    !batch ||
    workspaceRef.kind !== 'local' ||
    workspaceRefKey(workspaceRef) !== store.workspaceKey
  ) {
    return { restored: 0, missing: 0 }
  }
  const wanted = entryIds ? new Set(entryIds) : null
  const entries = batch.entries.filter(
    (entry) => (!wanted || wanted.has(entry.id)) && !restoring.has(`${batch.id}:${entry.id}`),
  )
  if (entries.length === 0) return { restored: 0, missing: 0 }
  // 连点时不重复恢复；记录在 Tab 打开后才移除，期间登录环境一直被记录保留着。
  for (const entry of entries) restoring.add(`${batch.id}:${entry.id}`)
  try {
    return await restoreEntries(batch, entries, workspaceRef)
  } finally {
    if (useRecentlyClosedStore.getState().workspaceKey === store.workspaceKey)
      useRecentlyClosedStore.getState().remove(
        batch.id,
        entries.map((entry) => entry.id),
      )
    for (const entry of entries) restoring.delete(`${batch.id}:${entry.id}`)
  }
}

const restoring = new Set<string>()

async function restoreEntries(
  batch: ClosedTabBatch,
  entries: ClosedTabEntry[],
  workspaceRef: WorkspaceRef,
): Promise<RestoreResult> {
  const context: RestoreContext = { workspaceRef, replacedDrafts: new Map() }
  const reopened = new Map<string, string>()
  let missing = 0
  for (const entry of entries) {
    try {
      const tabId = await openEntry(entry, context)
      if (
        workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !==
        workspaceRefKey(workspaceRef)
      )
        return { restored: reopened.size, missing }
      if (!tabId) {
        missing += 1
        continue
      }
      reopened.set(entry.id, tabId)
      const tabStore = useTabStore.getState()
      if (entry.pinned) tabStore.setTabPinned(tabId, true)
      tabStore.placeTabAt(tabId, entry.index)
    } catch (error) {
      missing += 1
      recordRendererDiagnosticLog('warn', [
        '[TabClose] 恢复单个 Tab 失败',
        { tabType: entry.tabType, message: error instanceof Error ? error.message : String(error) },
      ])
    }
  }
  const focus =
    (batch.activeTabIdBefore && reopened.get(batch.activeTabIdBefore)) ??
    [...reopened.values()].at(-1)
  if (focus) useTabStore.getState().activateTab(focus)
  recordRendererDiagnosticLog('info', [
    '[TabClose] restore',
    { reason: batch.reason, requested: entries.length, restored: reopened.size, missing },
  ])
  if (missing > 0) {
    useToastStore
      .getState()
      .show(
        `已恢复 ${reopened.size} 个 Tab，${missing} 个无法恢复（文件已不存在或打开失败）`,
        'error',
      )
  }
  return { restored: reopened.size, missing }
}

/** ⌘⇧T：恢复最近一次关闭（整批或单个）。 */
export async function reopenLastClosedTabs(): Promise<RestoreResult> {
  const latest = useRecentlyClosedStore.getState().batches[0]
  if (!latest) return { restored: 0, missing: 0 }
  return restoreClosedBatch(latest.id)
}

export function hasRecentlyClosedTabs(): boolean {
  const store = useRecentlyClosedStore.getState()
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  return store.batches.length > 0 && workspaceRefKey(workspaceRef) === store.workspaceKey
}
