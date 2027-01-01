import type { Tab } from '../../types'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { toLocalFileUrl } from '../../utils/html-files'
import { captureClosedBrowserTask } from '../agent-conversations/restored-browser-task'
import { restoreAttempt } from './restore-attempt'
import { restorablePublishingTab } from '../article-publishing/article-publishing-tab'
import { openLocalFile } from '../local-browse/open-local-path'
import { tabMatchesWorkspace } from '@shared/tab-workspace'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { createBrowserTabView } from '../browser/create-browser-tab-view'
import {
  revealCurrentWorkspaceWorkbench,
  useAppPageStore,
  waitForSettingsNavigationIdle,
} from '../../stores/app-page-store'
import { isSettingsWorkspace } from '../workspace-open/fixed-spaces-store'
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
  hostingBrowserFields,
  isNonLocalBatchAllowed,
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
  background: (id: string, created: boolean) => void
  openedId?: string
  reused?: boolean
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
  const initialUrl = entry.url || (entry.filePath ? toLocalFileUrl(entry.filePath) : undefined)
  const common = {
    type: 'browser' as const,
    title: entry.title,
    icon: entry.icon,
    initialUrl,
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
    if (!context.current() || !initialUrl) return null
    const id = generateTabId()
    const accepted = tabStore.adoptBrowserRuntimeTab({
      id,
      ...common,
      initialUrl,
      activate: false,
      browserProfile: entry.browserProfile,
      ...(savedId
        ? { webResourceRef: { accountId: savedId } }
        : { webResourceDraftRef: { draftId: draftId! } }),
    })
    return accepted ? id : null
  }
  if (!entry.filePath) {
    const key = workspaceRefKey(context.workspaceRef)
    // resolveSiteLogin 也会复用旧草稿。切走后不能用新项目的引用判断旧项目的草稿。
    const protectedIds = referencedDrafts(useRecentlyClosedStore.getState().batches)
    for (const tab of tabStore.tabs)
      if (tab.webResourceDraftRef) protectedIds.set(tab.webResourceDraftRef.draftId, tab.id)
    const result = await openDefaultBrowserTab(context.workspaceRef, {
      initialUrl,
      title: entry.title,
      reuseSiteLogin: true,
      background: true,
      current: context.current,
      releaseUnopened(draftId) {
        const history = useRecentlyClosedStore.getState()
        releaseUnusedDrafts(
          new Map([[draftId, 'unopened-' + draftId]]),
          history.workspaceKey === key ? referencedDrafts(history.batches) : protectedIds,
          key,
        )
      },
    })
    if (!result.tabId && result.error) throw Error(result.error)
    return result.tabId
  }
  tabStore.openTab({ ...common, background: context.background })
  return context.openedId ?? null
}

/**
 * 按关闭时的引用字段重新打开；同一会话、事务或任务已经开着时，复用 openTab 的去重结果。
 * 会话消息、Terminal 进程、事务进度等事实仍由各自的所有者提供，这里只恢复 Tab 本身。
 */
function openSnapshotEntry(entry: ClosedTabEntry, context: RestoreContext): string | null {
  const snapshot = entry.snapshot
  if (!snapshot) return null
  const tabStore = useTabStore.getState()
  const tab = {
    ...snapshot,
    background: context.background,
    type: entry.tabType,
    title: entry.title,
    icon: entry.icon,
    workspaceRef: context.workspaceRef,
  }
  if (!restorablePublishingTab({ ...tab, id: entry.id })) return null
  tabStore.openTab(tab)
  const tabId = context.openedId ?? null
  if (tabId && !context.reused) useTabStore.getState().restoreTabFields(tabId, snapshot)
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
        current: isCurrent,
        background: context.background,
        restoreHtmlView:
          entry.tabType === 'editor' || entry.tabType === 'browser' ? entry.tabType : undefined,
      })) ??
      context.openedId ??
      null
    )
  if (entry.snapshot) {
    // A remote project view revalidates through its project source on mount.
    if (
      context.workspaceRef.kind !== 'remote' &&
      entry.snapshot.filePath &&
      !(await fileExists(entry.snapshot.filePath))
    )
      return null
    if (!isCurrent()) return null
    const tabId = openSnapshotEntry(entry, context)
    if (tabId && entry.tabType === 'terminal') void reconcileTerminalRuntimeStatuses()
    return tabId
  }
  if (entry.tabType === 'browser') return openBrowserEntry(entry, context)
  if (!entry.filePath || !(await fileExists(entry.filePath)) || !isCurrent()) return null
  useTabStore.getState().openTab({
    background: context.background,
    type: entry.tabType,
    title: entry.title,
    icon: entry.icon,
    localExternal: entry.localExternal,
    filePath: entry.filePath,
    workspaceRef: context.workspaceRef,
  })
  return context.openedId ?? null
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
    (workspaceRef.kind === 'local' || isNonLocalBatchAllowed(batch, workspaceRef.kind === 'remote'))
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

// 同一项目内，后续操作须看到上一条已结算的历史和位置。
const queues = new Map<string | null, Promise<RestoreResult>>()

export async function restoreClosedBatch(
  batchId: string,
  entryIds?: string[],
  background = false,
): Promise<RestoreResult> {
  const store = useRecentlyClosedStore.getState()
  const batch = store.batches.find((b) => b.id === batchId)
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  const key = store.workspaceKey
  const empty = { restored: 0, missing: 0 }
  if (!canRestoreBatch(batch, workspaceRef, key, useTabStore.getState().tabScope)) return empty
  const entries = batch.entries.filter(
    (e) => (!entryIds || entryIds.includes(e.id)) && !store.restoring.has(e.id),
  )
  if (!entries.length) return empty
  const ids = entries.map((e) => e.id)
  const intent = captureWorkbenchIntent(workspaceRef)
  const tasks = new Map(
    entries.map((e) => [
      e.id,
      e.tabType === 'browser' ? captureClosedBrowserTask(e.id, key) : undefined,
    ]),
  )
  const current = () =>
    intent.workspaceCurrent() &&
    useTabStore.getState().tabScope === undefined &&
    useRecentlyClosedStore.getState().workspaceKey === key
  const liveBatch = () => useRecentlyClosedStore.getState().batches.find((b) => b.id === batchId)
  const { page, settingsIntent } = useAppPageStore.getState()
  const shouldFocus = () => {
    const app = useAppPageStore.getState()
    return (
      !background && intent.current() && app.page === page && app.settingsIntent === settingsIntent
    )
  }
  const focus = entries.find((e) => e.id === batch.activeTabIdBefore) ?? entries[entries.length - 1]
  // 最后处理焦点页。其余标签不用等它的原生视图就能结算。
  const ordered = [...entries.filter((e) => e !== focus), focus]

  const run = async (): Promise<RestoreResult> => {
    const reasons = new Set<string>()
    let restored = 0,
      missing = 0
    let singleId: string | undefined
    for (const entry of ordered) {
      if (!current()) break
      const live = liveBatch()
      if (!live?.entries.some((e) => e.id === entry.id)) continue
      const attempt = restoreAttempt(current, entry.tabType === 'browser')
      const context: RestoreContext = {
        workspaceRef,
        current: attempt.current,
        background(id, isNew) {
          context.openedId = id
          context.reused = !isNew
        },
      }
      const task = tasks.get(entry.id)
      let shell: Tab | undefined
      try {
        const id = await attempt.wait(openEntry(entry, context))
        if (!current()) break
        const tabs = useTabStore.getState()
        const tab = tabs.tabs.find((t) => t.id === id)
        if (!tab) {
          missing++
          continue
        }
        if (
          entry.tabType === 'browser' &&
          (entry.hostingEntryId || entry.hostingNarrow !== undefined)
        )
          tabs.setHostingBrowser(tab.id, hostingBrowserFields(entry))
        if (entry.pinned) tabs.setTabPinned(tab.id, true)
        const absent = live.entries.filter((e) => e.index < entry.index).length
        tabs.placeTabAt(tab.id, entry.index - absent)

        const needsPage = task?.canMount()
        if (
          tab.type === 'browser' &&
          ((entry === focus && shouldFocus()) || needsPage) &&
          !useBrowserStore.getState().tabs[tab.id]?.ready
        ) {
          if (!context.reused) {
            shell = tab
            markRestoring([tab.id], true)
          }
          attempt.watch(tab.id)
          await attempt.wait(createBrowserTabView(tab, intent.target.generation, key, !!shell))
          if (!attempt.current()) throw Error('恢复期间项目已切换')
        }
        if (!current()) break
        if (!isStillOpen(tab.id)) throw Error('恢复中的网页已关闭')
        useRecentlyClosedStore.getState().remove(batchId, [entry.id])
        restored++
        singleId = tab.id
        if (shell) markRestoring([shell.id], false)
        // 与 prepareAgentView 共用主进程导航，不创建任务或迁移授权。网页自身加载失败可刷新。
        if (
          shell &&
          needsPage &&
          tab.initialUrl &&
          /^https?:\/\//i.test(tab.initialUrl) &&
          activeTabId() !== tab.id
        ) {
          await attempt
            .wait(window.cclinkStudio.browser.navigate(tab.id, tab.initialUrl))
            .catch(() => {})
        }
        if (!current() || !isStillOpen(tab.id)) continue
        task?.complete(tab)
        // 若同项目已有后续恢复在排队，只让最后一次操作决定激活项。
        if (entry === focus && queues.get(key) === pending && shouldFocus()) {
          if (page === 'settings' || settingsIntent === 'settings') {
            await waitForSettingsNavigationIdle()
            if (!shouldFocus() || queues.get(key) !== pending || !isStillOpen(tab.id)) continue
          }
          // 历史属于当前工作空间。设置空间的记录在该空间的工作台打开，保留返回项目。
          revealCurrentWorkspaceWorkbench(isSettingsWorkspace(workspaceRef))
          if (useAppPageStore.getState().page === 'workbench' && current()) tabs.activateTab(tab.id)
        }
      } catch (error) {
        if (shell && !useBrowserStore.getState().tabs[shell.id]?.ready) {
          const liveTab = useTabStore.getState().tabs.find((t) => t.id === shell?.id)
          const draftId = (liveTab ?? shell).webResourceDraftRef?.draftId
          if (liveTab) useTabStore.getState().closeTab(shell.id)
          useBrowserStore.getState().removeTab(shell.id)
          if (draftId && useRecentlyClosedStore.getState().workspaceKey === key)
            releaseUnusedDrafts(
              new Map([[draftId, shell.id]]),
              referencedDrafts(useRecentlyClosedStore.getState().batches),
              key,
            )
        }
        if (!current()) break
        missing++
        const message = error instanceof Error ? error.message : String(error)
        reasons.add(message)
        recordRendererDiagnosticLog('warn', [
          '[TabClose] 恢复单个 Tab 失败',
          { tabType: entry.tabType, message },
        ])
      } finally {
        attempt.dispose()
        if (shell && useRecentlyClosedStore.getState().restoring.has(shell.id))
          markRestoring([shell.id], false)
      }
    }
    recordRendererDiagnosticLog('info', [
      '[TabClose] restore',
      { reason: batch.reason, requested: entries.length, restored, missing },
    ])
    if (current() && missing)
      useToastStore
        .getState()
        .show(
          `已恢复 ${restored} 个 Tab，${missing} 个无法恢复（${[...reasons].join('；') || '文件已不存在或打开失败'}）`,
          'error',
        )
    return { restored, missing, ...(entries.length === 1 && singleId ? { tabId: singleId } : {}) }
  }
  markRestoring(ids, true)
  const pending: Promise<RestoreResult> = (queues.get(key) ?? Promise.resolve()).then(run, run)
  queues.set(key, pending)
  try {
    return await pending
  } finally {
    if (queues.get(key) === pending) queues.delete(key)
    markRestoring(ids, false)
  }
}

/** ⌘⇧T：恢复最近一次关闭（整批或单个）。 */
export async function reopenLastClosedTabs(): Promise<RestoreResult> {
  const latest = useRecentlyClosedStore.getState().batches[0]
  if (!latest) return { restored: 0, missing: 0 }
  return restoreClosedBatch(latest.id)
}

/** 按关闭前的 Tab ID 单独恢复一个 Tab，不影响同批关闭的其他 Tab。 */
export async function restoreClosedTab(tabId: string, background = false): Promise<RestoreResult> {
  const batch = findClosedTabBatch(useRecentlyClosedStore.getState().batches, tabId)
  if (!batch) return { restored: 0, missing: 0 }
  return restoreClosedBatch(batch.id, [tabId], background)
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
