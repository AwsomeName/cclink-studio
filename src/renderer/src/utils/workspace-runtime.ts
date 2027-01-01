import { traceSwitchSyncStep } from './workspace-switch-trace'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import { isTerminalFinalStatus, sameTerminalRuntime } from '@shared/terminal'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import { persistConversationWorkspaceByKey, useAgentStore } from '../stores/agent-store'
import { openBrowserTabIds } from '../features/agent-conversations/tab-mounts'
import { persistedBrowserTab, useBrowserStore } from '../stores/browser-store'
import { persistEditorDrafts, useEditorStore } from '../stores/editor-store'
import {
  belongsToWorkspace,
  normalizePersistedTab,
  useTabStore,
  workspaceSelection,
} from '../stores/tab-store'
import { applyWorkspaceRestore, prepareWorkspaceRestore } from './workspace-restore'
import { hydrateRecentlyClosedTabs } from '../features/tab-recovery/recently-closed-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import { useUIStore } from '../stores/ui-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../stores/workbench-window-store'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  persistWorkspaceSectionNow,
} from './workspace-state'
import { scopeWorkspaceEditorDraftSnapshot, workspaceRefFromKey } from './conversation-workspace'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { syncWorkbenchTabProjectionNow } from './workbench-tab-model'
import { syncWorkbenchBookmarksNow, syncWorkbenchBrowserStateNow } from './workbench-browser-state'
import { workContextFromTab } from '../bootstrap/use-agent-work-context'
import { applyAgentRunStatusToStore } from '../bootstrap/use-agent-stream-events'
import {
  useDesktopKeepAliveStore,
  parkLiveDesktopTabs,
  unparkDesktopTabs,
} from '../features/remote-desktop/desktop-keep-alive'

function isWorkspaceTab(tab: ReturnType<typeof useTabStore.getState>['tabs'][number]): boolean {
  return (
    tab.type !== 'settings' ||
    tab.settingsSection === 'workspace' ||
    tab.settingsSection === 'personalization'
  )
}

/** Tabs have already been restored at both startup and workspace switch. */
export function hydrateWorkspaceConversations(
  value: unknown,
  options?: Parameters<ReturnType<typeof useAgentStore.getState>['hydrateFromWorkspaceState']>[1],
): void {
  const agent = useAgentStore.getState()
  agent.hydrateFromWorkspaceState(value, options)
  if (!options?.workspaceRef) return
  const key = workspaceRefKey(options.workspaceRef)
  const open = openBrowserTabIds(useTabStore.getState().tabs, key)
  agent.pruneBrowserMounts(key, (id) => !open.has(id))
}

const OPTIONAL_RUNTIME_RECONCILIATION_TIMEOUT_MS = 1_500

export async function waitForOptionalRuntime<T>(
  label: 'Browser' | 'Terminal' | 'Agent',
  operation: Promise<T>,
): Promise<T | null> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  try {
    const result = await Promise.race([
      operation,
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => {
          timedOut = true
          resolve(null)
        }, OPTIONAL_RUNTIME_RECONCILIATION_TIMEOUT_MS)
      }),
    ])
    if (timedOut) {
      console.warn(`[WorkspaceTransition] ${label} runtime reconciliation timed out`)
    }
    return result
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

export function hydrateRuntimeSections(
  snapshot: WorkspaceStateSnapshot | null,
  workspaceRefOverride?: WorkspaceRef,
  options: {
    plan?: ReturnType<typeof prepareWorkspaceRestore>
    restoreLayout?: boolean
    restoreDrafts?: boolean
  } = {},
): void {
  const workspaceRef =
    workspaceRefOverride ?? workspaceRefFromKey(snapshot?.workspaceKey ?? snapshot?.workspacePath)
  const plan =
    options.plan ??
    traceSwitchSyncStep('整理目标项目会话快照', () =>
      prepareWorkspaceRestore(snapshot, workspaceRef),
    )
  const placements = useWorkbenchWindowStore.getState().placements
  const tabsBefore = useTabStore.getState().tabs
  const preserveTabIds = tabsBefore
    .filter((tab) => {
      const placement = placements[tab.id]
      return (
        isDetachedFromMain(placement) &&
        tab.workspaceRef &&
        workspaceRefKey(tab.workspaceRef) === placement.workspaceKey
      )
    })
    .map((tab) => tab.id)
  applyWorkspaceRestore(plan, {
    beginRestore: beginWorkspaceStateRestore,
    endRestore: endWorkspaceStateRestore,
    hydrateLayout(value) {
      if (options.restoreLayout !== false)
        traceSwitchSyncStep('恢复布局', () =>
          useUIStore.getState().hydrateFromWorkspaceState(value),
        )
    },
    hydrateBrowserTabs(incoming) {
      traceSwitchSyncStep('恢复浏览器标签', () => {
        const browser = useBrowserStore.getState()
        for (const tab of tabsBefore) {
          if (
            (tab.tabScope !== undefined || preserveTabIds.includes(tab.id)) &&
            tab.type === 'browser' &&
            browser.tabs[tab.id]
          )
            incoming.tabs[tab.id] = browser.tabs[tab.id]
        }
        browser.hydrateFromWorkspaceState(incoming)
      })
    },
    hydrateTabs(value) {
      traceSwitchSyncStep('恢复标签页', () =>
        useTabStore.getState().hydrateFromWorkspaceState(value, { preserveTabIds, workspaceRef }),
      )
      traceSwitchSyncStep('保留/恢复远程桌面连接', () => {
        const after = new Set(useTabStore.getState().tabs.map((tab) => tab.id))
        parkLiveDesktopTabs(tabsBefore.filter((tab) => !after.has(tab.id)))
        // A new project's default center layout unmounts the Workbench before
        // useAgentWorkContext can put it back. Resolve that same system layout
        // during restore so live canvases survive the very first switch too.
        if (
          options.restoreLayout !== false &&
          Object.keys(useDesktopKeepAliveStore.getState().parked).length
        ) {
          const active = useTabStore.getState().getActiveTab()
          if (active) useUIStore.getState().applySystemWorkContext(workContextFromTab(active))
        }
        const { tabs, tabScope } = useTabStore.getState()
        unparkDesktopTabs(
          tabs
            .filter((tab) => belongsToWorkspace(tab, workspaceRefKey(workspaceRef), tabScope))
            .map((tab) => tab.id),
        )
      })
    },
    hydrateRecentlyClosedTabs,
    hydrateEditorDrafts(value) {
      if (options.restoreDrafts !== false)
        traceSwitchSyncStep('恢复编辑器草稿', () =>
          useEditorStore.getState().hydrateFromWorkspaceState(value),
        )
    },
    hydrateAgentConversations(value, settings) {
      traceSwitchSyncStep('恢复 Agent 会话', () => hydrateWorkspaceConversations(value, settings))
    },
  })
}

export interface WorkspaceRuntimePersistenceFailure {
  section: 'tabs' | 'browserTabs' | 'browserBookmarks' | 'editorDrafts' | 'agentConversations'
  message: string
}

export interface WorkspaceRuntimePersistenceResult {
  success: boolean
  failures: WorkspaceRuntimePersistenceFailure[]
}

export async function persistRuntimeSections(
  workspaceKey?: string | null,
  workspaceRefOverride?: WorkspaceRef,
  options: { skipDrafts?: boolean } = {},
): Promise<WorkspaceRuntimePersistenceResult> {
  const targetWorkspaceKey = workspaceKey === undefined ? getWorkspaceStateKey() : workspaceKey
  const activeWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  const targetWorkspaceRef =
    workspaceRefOverride ??
    (workspaceRefKey(activeWorkspaceRef) === targetWorkspaceKey
      ? activeWorkspaceRef
      : workspaceRefFromKey(targetWorkspaceKey))
  const tabState = useTabStore.getState()
  const workspaceTabs = tabState.tabs.filter(
    (tab) =>
      isWorkspaceTab(tab) &&
      Boolean(tab.workspaceRef) &&
      belongsToWorkspace(tab, targetWorkspaceKey),
  )
  const browserTabIds = new Set(
    workspaceTabs.flatMap((tab) => (tab.type === 'browser' ? [tab.id] : [])),
  )
  const browserTabs = Object.fromEntries(
    Object.entries(useBrowserStore.getState().tabs)
      .filter(([tabId]) => browserTabIds.has(tabId))
      .map(([id, tab]) => [id, persistedBrowserTab(tab)]),
  )
  const browserBookmarks = useBrowserStore.getState().bookmarks
  const selected = workspaceSelection(tabState)
  const activeTabId =
    selected && workspaceTabs.some((tab) => tab.id === selected)
      ? selected
      : (workspaceTabs[0]?.id ?? null)

  const writes = [
    {
      section: 'tabs' as const,
      promise: syncWorkbenchTabProjectionNow({
        workspaceKey: targetWorkspaceKey,
        ownerKey: getWorkspaceStateOwnerKey(),
        tabs: workspaceTabs.map(normalizePersistedTab),
        activeTabId,
      }),
    },
    {
      section: 'browserTabs' as const,
      promise: syncWorkbenchBrowserStateNow({
        workspaceKey: targetWorkspaceKey,
        ownerKey: getWorkspaceStateOwnerKey(),
        tabs: browserTabs,
      }),
    },
    {
      section: 'browserBookmarks' as const,
      promise: syncWorkbenchBookmarksNow({
        workspaceKey: targetWorkspaceKey,
        ownerKey: getWorkspaceStateOwnerKey(),
        bookmarks: browserBookmarks,
      }),
    },
    ...(options.skipDrafts
      ? []
      : [
          {
            section: 'editorDrafts' as const,
            promise:
              targetWorkspaceKey === getWorkspaceStateKey()
                ? persistEditorDrafts()
                : persistWorkspaceSectionNow(
                    'editorDrafts',
                    scopeWorkspaceEditorDraftSnapshot(
                      {
                        files: useEditorStore.getState().files,
                        markdownViewStates: useEditorStore.getState().markdownViewStates,
                      },
                      targetWorkspaceRef,
                    ),
                    targetWorkspaceKey,
                  ),
          },
        ]),
    ...(targetWorkspaceRef?.kind === 'remote'
      ? []
      : [
          {
            section: 'agentConversations' as const,
            promise: persistConversationWorkspaceByKey(targetWorkspaceKey),
          },
        ]),
  ]
  const settled = await Promise.allSettled(writes.map((write) => write.promise))
  const failures = settled.flatMap((result, index): WorkspaceRuntimePersistenceFailure[] => {
    if (result.status === 'fulfilled') return []
    const failure = {
      section: writes[index]!.section,
      message: result.reason instanceof Error ? result.reason.message : String(result.reason),
    }
    console.error('[WorkspaceRuntime] 工作台状态分区保存失败，项目切换继续:', {
      workspaceKey: targetWorkspaceKey,
      ...failure,
    })
    return [failure]
  })
  return { success: failures.length === 0, failures }
}

export async function reconcileAgentRuntimeStatuses(
  workspaceKey: string | null = getWorkspaceStateKey(),
): Promise<void> {
  if (useWorkspaceStore.getState().activeWorkspaceRef?.kind === 'remote') return
  const generation = useWorkspaceStore.getState().generation
  const owner = getWorkspaceStateOwnerKey()
  const getStatus = window.cclinkStudio?.agent?.getStatus
  const getRunStatus = window.cclinkStudio?.agent?.getRunStatus

  const state = useAgentStore.getState()
  const conversationIds = state.conversationOrder.filter((conversationId) => {
    const conversation = state.conversations[conversationId]
    if (!conversation || conversation.archivedAt) return false
    const conversationWorkspaceKey = conversation.runtime.workspaceRef
      ? workspaceRefKey(conversation.runtime.workspaceRef)
      : workspaceKey
    return conversationWorkspaceKey === workspaceKey
  })
  const statuses = getStatus
    ? await Promise.allSettled(
        conversationIds.map(async (conversationId) => {
          const conversation = state.conversations[conversationId]
          return {
            status: await getStatus(conversationId),
            run:
              conversation?.activeRunId && getRunStatus
                ? await getRunStatus(conversationId, conversation.activeRunId).catch(() => null)
                : null,
          }
        }),
      )
    : conversationIds.map(() => ({ status: 'rejected' as const, reason: 'Agent IPC unavailable' }))
  if (
    generation !== useWorkspaceStore.getState().generation ||
    owner !== getWorkspaceStateOwnerKey() ||
    getWorkspaceStateKey() !== workspaceKey
  )
    return

  for (const [index, result] of statuses.entries()) {
    const conversationId = conversationIds[index]
    const observed = state.conversations[conversationId]
    const current = useAgentStore.getState().conversations[conversationId]
    if (
      !current ||
      current.activeRunId !== observed.activeRunId ||
      current.lastRunEventAt !== observed.lastRunEventAt
    )
      continue
    if (result.status === 'fulfilled') {
      if (result.value.run) {
        applyAgentRunStatusToStore(result.value.run)
        if (
          result.value.run.status === 'succeeded' ||
          result.value.run.status === 'failed' ||
          result.value.run.status === 'cancelled'
        ) {
          continue
        }
      }
      useAgentStore.getState().reconcileRuntimeStatus(result.value.status, conversationId)
      continue
    }
    const conversation = useAgentStore.getState().conversations[conversationId]
    useAgentStore.getState().reconcileRuntimeStatus(
      {
        connected: false,
        busy: false,
        runId: null,
        sessionId: conversation?.sessionId ?? null,
        ready: false,
      },
      conversationId,
    )
  }
}

export async function reconcileTerminalRuntimeStatuses(
  workspaceKey: string | null = getWorkspaceStateKey(),
): Promise<void> {
  const generation = useWorkspaceStore.getState().generation
  const owner = getWorkspaceStateOwnerKey()
  const sessions = await readTerminalRuntimeStatuses()
  if (
    !sessions ||
    generation !== useWorkspaceStore.getState().generation ||
    owner !== getWorkspaceStateOwnerKey()
  )
    return
  applyTerminalRuntimeStatuses(sessions, workspaceKey)
}

export async function readTerminalRuntimeStatuses(): Promise<TerminalSessionSnapshot[] | null> {
  const listSessions = window.cclinkStudio?.terminal?.listSessions
  if (!listSessions) return null

  try {
    return await listSessions()
  } catch (error) {
    console.warn('[WorkspaceRuntime] Terminal session reconciliation failed:', error)
    return null
  }
}

export function applyTerminalRuntimeStatuses(
  sessions: TerminalSessionSnapshot[],
  workspaceKey: string | null = getWorkspaceStateKey(),
): void {
  if (getWorkspaceStateKey() !== workspaceKey) return

  const sessionsById = new Map(sessions.map((session) => [session.sessionId, session]))
  const tabStore = useTabStore.getState()
  for (const tab of tabStore.tabs) {
    if (
      tab.type !== 'terminal' ||
      !tab.terminal?.sessionId ||
      !tab.workspaceRef ||
      workspaceRefKey(tab.workspaceRef) !== workspaceKey
    ) {
      continue
    }
    const session = sessionsById.get(tab.terminal.sessionId)
    if (
      session?.runtime.workspaceRef &&
      sameWorkspaceIdentity(session.runtime.workspaceRef, tab.workspaceRef) &&
      sameTerminalRuntime(session.runtime, tab.terminal.runtime) &&
      (!isTerminalFinalStatus(tab.terminal.status) || isTerminalFinalStatus(session.status)) &&
      (session.workspaceKey === undefined || session.workspaceKey === workspaceKey)
    )
      tabStore.reconcileTerminalSession(session)
  }
}
