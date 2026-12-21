import { traceSwitchSyncStep } from './workspace-switch-trace'
import { restoreAffairSelection } from '../features/owner/owner-workbench'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import { persistConversationWorkspaceByKey, useAgentStore } from '../stores/agent-store'
import { openBrowserTabIds } from '../features/agent-conversations/tab-mounts'
import { useBrowserStore } from '../stores/browser-store'
import { persistEditorDrafts, useEditorStore } from '../stores/editor-store'
import { belongsToWorkspace, useTabStore, workspaceSelection } from '../stores/tab-store'
import { RECENTLY_CLOSED_SECTION } from '../features/tab-recovery/recently-closed-model'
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
import {
  scopeWorkspaceAgentSnapshot,
  scopeWorkspaceBrowserSnapshot,
  scopeWorkspaceEditorDraftSnapshot,
  scopeWorkspaceTabSnapshot,
  workspaceRefFromKey,
} from './conversation-workspace'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { syncWorkbenchTabProjectionNow } from './workbench-tab-model'
import { syncWorkbenchBookmarksNow, syncWorkbenchBrowserStateNow } from './workbench-browser-state'
import { applyAgentRunStatusToStore } from '../bootstrap/use-agent-stream-events'
import {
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

export function hydrateRuntimeSections(
  snapshot: WorkspaceStateSnapshot | null,
  workspaceRefOverride?: WorkspaceRef,
  options: { restoreLayout?: boolean; restoreDrafts?: boolean } = {},
): void {
  const sections = snapshot?.sections ?? {}
  const workspaceRef =
    workspaceRefOverride ?? workspaceRefFromKey(snapshot?.workspaceKey ?? snapshot?.workspacePath)
  const scopedAgentSnapshot = traceSwitchSyncStep('整理目标项目会话快照', () =>
    scopeWorkspaceAgentSnapshot(
      sections.agentConversations ?? {
        conversations: {},
        conversationOrder: [],
        activeConversationId: null,
      },
      workspaceRef,
    ),
  )
  const scopedTabsSnapshot = scopeWorkspaceTabSnapshot(
    sections.tabs ?? { tabs: [], activeTabId: null },
    scopedAgentSnapshot.conversationIdMap,
    workspaceRef,
  )
  beginWorkspaceStateRestore()
  try {
    if (options.restoreLayout !== false) {
      traceSwitchSyncStep('恢复布局', () =>
        useUIStore.getState().hydrateFromWorkspaceState(sections.layout),
      )
    }
    const browserTabsSection =
      sections.browserTabs && typeof sections.browserTabs === 'object'
        ? sections.browserTabs
        : { tabs: {} }
    const browserBookmarksSection =
      sections.browserBookmarks && typeof sections.browserBookmarks === 'object'
        ? sections.browserBookmarks
        : null
    traceSwitchSyncStep('恢复浏览器标签', () => {
      const incoming = scopeWorkspaceBrowserSnapshot(
        {
          ...browserTabsSection,
          ...(browserBookmarksSection ?? {}),
        },
        scopedTabsSnapshot,
      )
      const browser = useBrowserStore.getState()
      for (const tab of useTabStore.getState().tabs) {
        if (tab.tabScope !== undefined && tab.type === 'browser' && browser.tabs[tab.id])
          incoming.tabs[tab.id] = browser.tabs[tab.id]
      }
      browser.hydrateFromWorkspaceState(incoming)
    })
    const placements = useWorkbenchWindowStore.getState().placements
    const preserveTabIds = Object.values(placements)
      .filter(isDetachedFromMain)
      .map((placement) => placement.tabId)
    const tabsBefore = useTabStore.getState().tabs
    traceSwitchSyncStep('恢复标签页', () => {
      useTabStore
        .getState()
        .hydrateFromWorkspaceState(scopedTabsSnapshot, { preserveTabIds, workspaceRef })
      hydrateRecentlyClosedTabs(sections[RECENTLY_CLOSED_SECTION], workspaceRef)
    })
    // A connected remote desktop outlives a project switch for a while instead of dropping VNC.
    traceSwitchSyncStep('保留/恢复远程桌面连接', () => {
      const tabIdsAfter = new Set(useTabStore.getState().tabs.map((tab) => tab.id))
      parkLiveDesktopTabs(tabsBefore.filter((tab) => !tabIdsAfter.has(tab.id)))
      unparkDesktopTabs(tabIdsAfter)
    })
    if (options.restoreDrafts !== false)
      traceSwitchSyncStep('恢复编辑器草稿', () =>
        useEditorStore
          .getState()
          .hydrateFromWorkspaceState(
            scopeWorkspaceEditorDraftSnapshot(sections.editorDrafts ?? { files: {} }, workspaceRef),
          ),
      )
    if (workspaceRef?.kind !== 'remote') {
      traceSwitchSyncStep('恢复 Agent 会话', () =>
        hydrateWorkspaceConversations(scopedAgentSnapshot.value, {
          workspaceRef,
          merge: true,
          versions: snapshot?.conversationFiles?.versions,
        }),
      )
      restoreAffairSelection(
        (sections.agentConversations as { activeConversationId?: unknown })?.activeConversationId,
        workspaceRef,
      )
    }
  } finally {
    endWorkspaceStateRestore()
  }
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
    Object.entries(useBrowserStore.getState().tabs).filter(([tabId]) => browserTabIds.has(tabId)),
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
        tabs: workspaceTabs,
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
  if (getWorkspaceStateKey() !== workspaceKey) return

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
  const sessions = await readTerminalRuntimeStatuses()
  if (!sessions) return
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
    if (session) tabStore.reconcileTerminalSession(session)
  }
}
