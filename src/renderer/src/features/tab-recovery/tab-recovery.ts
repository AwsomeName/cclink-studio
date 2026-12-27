import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { openLocalFile } from '../local-browse/open-local-path'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { tabMatchesWorkspace } from '@shared/tab-workspace'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { createBrowserTabView } from '../browser/create-browser-tab-view'
import { useBrowserStore } from '../../stores/browser-store'
import { belongsToWorkspace, generateTabId, useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { reconcileTerminalRuntimeStatuses } from '../../utils/workspace-runtime'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { draftHasOpenTab, referencedDrafts, releaseUnusedDrafts } from './deferred-draft-cleanup'
import {
  captureClosedTabEntry,
  isLocalFileBatch,
  closedEntryKind,
  describeClosedEntries,
  findClosedTabBatch,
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
  restoring: ReadonlySet<string>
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
    restoring: useRecentlyClosedStore.getState().restoring,
    skipped,
  }
}

function isStillOpen(tabId: string): boolean {
  return useTabStore.getState().tabs.some((tab) => tab.id === tabId)
}

/** 关闭流程结束后写入最近关闭；批量关闭写诊断并给出撤销提示。 */
export function recordClosedTabs(capture: TabCloseCapture, requestedCount: number): boolean {
  // 关闭创建中的空壳也要保留登录环境，但应只保留原记录，避免多一次撤销。
  const closed = [...capture.entries.values()].filter(
    (entry) => !capture.restoring.has(entry.id) && !isStillOpen(entry.id),
  )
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
  if (closed.length === 0) return false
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
  current: () => boolean
  workspaceRef: WorkspaceRef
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

function currentWorkspace(workspaceRef: WorkspaceRef): boolean {
  return (
    useTabStore.getState().tabScope === undefined &&
    workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) ===
      workspaceRefKey(workspaceRef)
  )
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
    localExternal: entry.localExternal,
    filePath: entry.filePath,
    workspaceRef: context.workspaceRef,
  }
  const draftId = entry.webResourceDraftRef?.draftId
  const accountId = entry.webResourceRef?.accountId
  if (draftId || accountId) {
    // A closed entry is a historical reference. Its draft may have been promoted
    // in another tab, even across a restart. Never replace it with the site default.
    if (!entry.browserProfile || (draftId && accountId)) throw Error('原网页登录环境记录不完整')
    const workspaceRef = context.workspaceRef
    const api = window.cclinkStudio.webResources
    let savedId = accountId
    if (draftId) {
      const result = await api.resolveSiteLogin({ workspaceRef, restoreDraftId: draftId })
      if (!result.success) throw Error(result.error.message || '无法核验原网页登录环境')
      if (result.data.kind === 'choose' || result.data.browserProfileId !== entry.browserProfile)
        throw Error('原网页登录环境不匹配')
      if (result.data.kind === 'account') savedId = result.data.accountId
      else if (result.data.draftId !== draftId) throw Error('原网页登录环境不匹配')
    } else if (accountId) {
      const result = await api.resolveLaunch({ workspaceRef, accountId })
      if (!result.success) throw Error(result.error.message || '无法核验原网页登录环境')
      if (
        result.data.browserProfileId !== entry.browserProfile ||
        result.data.webResourceRef.accountId !== accountId
      )
        throw Error('登记账号或登录环境不匹配')
    }
    if (!context.current() || !entry.url) return null
    const id = generateTabId()
    const accepted = tabStore.adoptBrowserRuntimeTab({
      id,
      title: entry.title,
      initialUrl: entry.url,
      workspaceRef,
      activate: false,
      browserProfile: entry.browserProfile,
      ...(savedId
        ? { webResourceRef: { accountId: savedId } }
        : { webResourceDraftRef: { draftId: draftId! } }),
    })
    return accepted ? id : null
  }
  if (!entry.filePath) {
    const result = await openDefaultBrowserTab(context.workspaceRef, {
      initialUrl: entry.url,
      title: entry.title,
      reuseSiteLogin: true,
      background: true,
    })
    if (!result.tabId && result.error) throw Error(result.error)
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
  const isCurrent = context.current
  if (
    !isCurrent() ||
    !tabMatchesWorkspace(
      {
        ...entry.snapshot,
        workspaceRef: context.workspaceRef,
        type: entry.tabType,
        localExternal: entry.localExternal ?? entry.snapshot?.localExternal,
        filePath: entry.filePath ?? entry.snapshot?.filePath,
      },
      key,
    )
  )
    return null
  // Reapply canonical matching and format checks. A closed preview may have changed on disk.
  if (entry.localExternal && entry.filePath)
    return (
      (await openLocalFile(entry.filePath, {
        restoreHtmlView:
          entry.tabType === 'editor' || entry.tabType === 'browser' ? entry.tabType : undefined,
      })) ?? null
    )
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
    localExternal: entry.localExternal,
    filePath: entry.filePath,
    workspaceRef: context.workspaceRef,
  })
  return activeTabId()
}

export interface RestoreResult {
  restored: number
  missing: number
  /** 单条恢复成功时返回新 ID，调用方不能从当前选中项反推。 */
  tabId?: string
}

export function canRestoreBatch(
  batch: ClosedTabBatch | null | undefined,
  workspaceRef: WorkspaceRef,
  historyKey: string | null,
  scope?: string,
): batch is ClosedTabBatch {
  return (
    !!batch &&
    scope === undefined &&
    workspaceRefKey(workspaceRef) === historyKey &&
    (workspaceRef.kind === 'local' || isLocalFileBatch(batch))
  )
}

function markRestoring(ids: string[], busy: boolean): void {
  useRecentlyClosedStore.setState((state) => {
    const restoring = new Set(state.restoring)
    for (const id of ids) {
      if (busy) restoring.add(id)
      else restoring.delete(id)
    }
    return { restoring }
  })
}

/** 恢复整批（或其中若干条），按原位置插回并回到关闭前的 Tab。 */
export async function restoreClosedBatch(
  batchId: string,
  entryIds?: string[],
  shouldFocus: () => boolean = () => true,
): Promise<RestoreResult> {
  const store = useRecentlyClosedStore.getState()
  const batch = store.batches.find((candidate) => candidate.id === batchId)
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  if (!canRestoreBatch(batch, workspaceRef, store.workspaceKey, useTabStore.getState().tabScope)) {
    return { restored: 0, missing: 0 }
  }
  const wanted = entryIds ? new Set(entryIds) : null
  const entries = batch.entries.filter(
    (entry) => (!wanted || wanted.has(entry.id)) && !store.restoring.has(entry.id),
  )
  if (entries.length === 0) return { restored: 0, missing: 0 }
  // 连点时不重复恢复；记录在 Tab 打开后才移除，期间登录环境一直被记录保留着。
  const ids = entries.map((entry) => entry.id)
  markRestoring(ids, true)
  // Retain failed browser references for retry. Removing the last reference
  // would otherwise trigger cleanup during a transient service outage.
  const target = captureActiveWorkspaceTarget()
  const owner = getWorkspaceStateOwnerKey()
  const context = {
    workspaceRef,
    current: () =>
      isWorkspaceTargetCurrent(target) &&
      owner === getWorkspaceStateOwnerKey() &&
      currentWorkspace(workspaceRef),
  }
  const consumed = new Set<string>()
  try {
    return await restoreEntries(batch, entries, context, consumed, shouldFocus)
  } finally {
    if (
      context.current() &&
      consumed.size &&
      useRecentlyClosedStore.getState().workspaceKey === store.workspaceKey
    )
      useRecentlyClosedStore.getState().remove(batch.id, [...consumed])
    markRestoring(ids, false)
  }
}

// 只为这次要显示的网页创建原生视图。其他网页在首次激活时由工作台创建。
async function prepareRestoredView(tabId: string, context: RestoreContext): Promise<void> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId)
  if (!tab) throw Error('恢复中的网页已关闭')
  if (tab.type !== 'browser' || useBrowserStore.getState().tabs[tabId]?.ready) return
  const key = workspaceRefKey(context.workspaceRef)
  const check = () => {
    if (!context.current()) throw Error('恢复期间项目已切换')
    if (!isStillOpen(tabId)) throw Error('恢复中的网页已关闭')
  }
  let timer: ReturnType<typeof setTimeout>
  const abort = new AbortController()
  const cancelIfStale = () => {
    if (!context.current() || !isStillOpen(tabId)) abort.abort()
  }
  markRestoring([tabId], true)
  const offWorkspace = useWorkspaceStore.subscribe(cancelIfStale)
  const offTab = useTabStore.subscribe(cancelIfStale)
  const cancelled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error('创建网页视图超时，请重试')), 10000)
    abort.signal.onabort = () => reject(Error('恢复期间项目已切换或网页已关闭'))
  })
  try {
    await Promise.race([
      createBrowserTabView(tab, useWorkspaceStore.getState().generation, key).then(() => {
        // 取消或超时后，主进程可能才创建好视图，早先的 reconcile 已经错过了它。
        if (!isStillOpen(tabId)) return window.cclinkStudio.browser.destroyView(tabId)
      }),
      cancelled,
    ])
    check()
    const identity = await Promise.race([
      window.cclinkStudio.browser.getRuntimeIdentity(tabId),
      cancelled,
    ])
    check()
    if (identity?.tabId !== tabId || identity.workspaceKey !== key)
      throw Error('未能创建原网页视图')
    useBrowserStore.getState().setReady(tabId)
  } finally {
    clearTimeout(timer!)
    offWorkspace()
    offTab()
    markRestoring([tabId], false)
  }
}

async function restoreEntries(
  batch: ClosedTabBatch,
  entries: ClosedTabEntry[],
  context: RestoreContext,
  consumed: Set<string>,
  shouldFocus: () => boolean,
): Promise<RestoreResult> {
  const reopened = new Map<string, string>()
  const reasons = new Set<string>()
  let missing = 0
  for (const entry of entries) {
    if (!context.current()) break
    try {
      const tabId = await openEntry(entry, context)
      if (!context.current()) return { restored: reopened.size, missing }
      if (!tabId) {
        missing += 1
        continue
      }
      consumed.add(entry.id)
      reopened.set(entry.id, tabId)
      const tabStore = useTabStore.getState()
      if (entry.pinned) tabStore.setTabPinned(tabId, true)
      // 还留在同批历史里的左侧标签没有占位。之后逐条找回时会自然向右推移。
      const absent = batch.entries.filter(
        (other) => other.index < entry.index && !consumed.has(other.id),
      )
      tabStore.placeTabAt(tabId, entry.index - absent.length)
    } catch (error) {
      missing += 1
      if (error instanceof Error) reasons.add(error.message)
      recordRendererDiagnosticLog('warn', [
        '[TabClose] 恢复单个 Tab 失败',
        { tabType: entry.tabType, message: error instanceof Error ? error.message : String(error) },
      ])
    }
  }
  if (!context.current()) return { restored: reopened.size, missing }
  const selected =
    batch.activeTabIdBefore && reopened.has(batch.activeTabIdBefore)
      ? batch.activeTabIdBefore
      : [...reopened.keys()].at(-1)
  const focus = selected && reopened.get(selected)
  if (selected && focus && shouldFocus()) {
    try {
      await prepareRestoredView(focus, context)
      if (context.current() && shouldFocus()) useTabStore.getState().activateTab(focus)
    } catch (error) {
      reopened.delete(selected)
      consumed.delete(selected)
      missing++
      reasons.add(error instanceof Error ? error.message : String(error))
      if (isStillOpen(focus)) useTabStore.getState().closeTab(focus)
      useBrowserStore.getState().removeTab(focus)
    }
  }
  if (!context.current()) return { restored: 0, missing: 0 }
  recordRendererDiagnosticLog('info', [
    '[TabClose] restore',
    { reason: batch.reason, requested: entries.length, restored: reopened.size, missing },
  ])
  if (missing > 0) {
    useToastStore
      .getState()
      .show(
        `已恢复 ${reopened.size} 个 Tab，${missing} 个无法恢复（${[...reasons].join('；') || '文件已不存在或打开失败'}）`,
        'error',
      )
  }
  return {
    restored: reopened.size,
    missing,
    ...(entries.length === 1 && reopened.size ? { tabId: focus || undefined } : {}),
  }
}

/** ⌘⇧T：恢复最近一次关闭（整批或单个）。 */
export async function reopenLastClosedTabs(): Promise<RestoreResult> {
  const latest = useRecentlyClosedStore.getState().batches[0]
  if (!latest) return { restored: 0, missing: 0 }
  return restoreClosedBatch(latest.id)
}

/** 按关闭前的 Tab ID 单独恢复一个 Tab，不影响同批关闭的其他 Tab。 */
export async function restoreClosedTab(
  tabId: string,
  shouldFocus?: () => boolean,
): Promise<RestoreResult> {
  const batch = findClosedTabBatch(useRecentlyClosedStore.getState().batches, tabId)
  if (!batch) return { restored: 0, missing: 0 }
  return restoreClosedBatch(batch.id, [tabId], shouldFocus)
}

export function hasRecentlyClosedTabs(): boolean {
  const store = useRecentlyClosedStore.getState()
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  return (
    useTabStore.getState().tabScope === undefined &&
    store.batches.length > 0 &&
    workspaceRefKey(workspaceRef) === store.workspaceKey
  )
}
