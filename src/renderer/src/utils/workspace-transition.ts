import { protectManagedDrafts } from '../features/personal-app/protect-managed-drafts'
import { useCustomNavigation } from '../features/personal-app/custom-navigation'
import { tabMatchesWorkspace } from '@shared/tab-workspace'
import { confirmAgentRoleDraftExit } from '../features/agent-roles/agent-role-draft-policy'
import { briefDrafts, protectBriefDraft } from '../features/workspace-open/workspace-brief-draft'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import type { BrowserViewBinding } from '@shared/ipc/browser'
import type { WorkspaceRef } from '../../../shared/workspace-ref'
import { workspaceRefKey } from '../../../shared/workspace-ref'
import { readWorkspaceForSwitch, useAgentStore } from '../stores/agent-store'
import { useBrowserTaskStore } from '../stores/browser-task-store'
import { useTabStore } from '../stores/tab-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import {
  flushPendingWorkspaceSectionWrites,
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
} from './workspace-state'
import {
  applyTerminalRuntimeStatuses,
  hydrateRuntimeSections,
  persistRuntimeSections,
  readTerminalRuntimeStatuses,
  reconcileAgentRuntimeStatuses,
} from './workspace-runtime'
import { flushMountedMarkdownViewStates } from '../features/markdown/markdown-view-state-lifecycle'
import { captureWorkspaceLayout, persistCapturedWorkspaceLayout } from '../stores/ui-store'
import { cancelActivePanelResize } from './panel-layout-drag-lifecycle'
import { backgroundTabRevision, flushPendingWorkbenchTabWrites } from './workbench-tab-model'
import { flushPendingWorkbenchBrowserWrites } from './workbench-browser-state'
import { persistEditorDrafts } from '../stores/editor-store'
import { flushMarkdownAutosaves } from '../features/markdown/markdown-autosave'
import { useToastStore } from '../components/common/Toast'
import {
  traceSwitchStep,
  traceSwitchSyncStep,
  WorkspaceSwitchStepTimeoutError,
} from './workspace-switch-trace'

async function protectEditorDraftsBeforeSwitch(label: string): Promise<void> {
  await traceSwitchStep(`保存 Markdown 自动保存（${label}）`, () => flushMarkdownAutosaves())
  try {
    await traceSwitchStep(`保存编辑器草稿（${label}）`, () =>
      persistEditorDrafts({ switching: true }),
    )
  } catch (error) {
    if (error instanceof WorkspaceSwitchStepTimeoutError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    const message = `草稿未能保存，已保留当前工作空间。请重试保留草稿或先保存文件：${reason}`
    useToastStore.getState().show(message, 'error')
    throw new Error(message)
  }
}

export interface WorkspaceRuntimeTransition {
  ref: WorkspaceRef
  key: string | null
  snapshot: WorkspaceStateSnapshot | null
  generation: number
  backgroundRevision?: number
  outgoingOwnership: WorkspaceRuntimeResourceOwnership
}

export interface WorkspaceRuntimeResourceOwnership {
  workspaceKey: string | null
  browserTabIds: string[]
  browserTaskIds: string[]
  activeBrowserTabId: string | null
  agentConversationIds: string[]
  activeAgentConversationId: string | null
  terminalSessionIds: string[]
}

let workspaceTransitionGeneration = 0
const OPTIONAL_RUNTIME_RECONCILIATION_TIMEOUT_MS = 1_500

async function waitForOptionalRuntime<T>(
  label: 'Browser' | 'Browser rollback' | 'Terminal',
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

export function beginWorkspaceRuntimeTransition(): number {
  cancelActivePanelResize()
  workspaceTransitionGeneration += 1
  return workspaceTransitionGeneration
}

export function isWorkspaceRuntimeTransitionCurrent(generation: number): boolean {
  return generation === workspaceTransitionGeneration
}

export function cancelWorkspaceRuntimeTransition(generation: number): boolean {
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
  workspaceTransitionGeneration += 1
  return true
}

export function collectWorkspaceRuntimeResourceOwnership(
  workspaceKey: string | null,
): WorkspaceRuntimeResourceOwnership {
  const tabState = useTabStore.getState()
  const workspaceTabs = tabState.tabs.filter(
    (tab) => tab.workspaceRef && workspaceRefKey(tab.workspaceRef) === workspaceKey,
  )
  const browserTabIds = workspaceTabs.flatMap((tab) => (tab.type === 'browser' ? [tab.id] : []))
  const terminalSessionIds = workspaceTabs.flatMap((tab) =>
    tab.type === 'terminal' && tab.terminal?.sessionId ? [tab.terminal.sessionId] : [],
  )
  const browserTaskIds = Object.values(useBrowserTaskStore.getState().tasks)
    .filter((task) => browserTabIds.includes(task.tabId))
    .map((task) => task.id)
  const agentState = useAgentStore.getState()
  const agentConversationIds = agentState.conversationOrder.filter((conversationId) => {
    const workspaceRef = agentState.conversations[conversationId]?.runtime.workspaceRef
    return workspaceRef ? workspaceRefKey(workspaceRef) === workspaceKey : false
  })

  return {
    workspaceKey,
    browserTabIds,
    browserTaskIds,
    activeBrowserTabId:
      tabState.activeTabId && browserTabIds.includes(tabState.activeTabId)
        ? tabState.activeTabId
        : null,
    agentConversationIds,
    activeAgentConversationId: agentConversationIds.includes(agentState.activeConversationId)
      ? agentState.activeConversationId
      : null,
    terminalSessionIds,
  }
}

function getIncomingBrowserViews(
  snapshot: WorkspaceStateSnapshot | null,
  workspaceKey: string | null,
): BrowserViewBinding[] {
  const tabsSection = snapshot?.sections.tabs
  if (!tabsSection || typeof tabsSection !== 'object') return []
  const tabs = (tabsSection as { tabs?: unknown }).tabs
  if (!Array.isArray(tabs)) return []

  return tabs.flatMap((tab) => {
    if (!tab || typeof tab !== 'object') return []
    if (!tabMatchesWorkspace(tab, workspaceKey)) return []
    const candidate = tab as { id?: unknown; type?: unknown; browserProfile?: unknown }
    if (candidate.type !== 'browser' || typeof candidate.id !== 'string') return []
    if (
      candidate.browserProfile !== undefined &&
      candidate.browserProfile !== null &&
      typeof candidate.browserProfile !== 'string'
    ) {
      throw new Error(`浏览器 Tab ${candidate.id} 的 Profile 绑定无效`)
    }
    return [
      {
        tabId: candidate.id,
        profileId: candidate.browserProfile ?? null,
      },
    ]
  })
}

async function bindBrowserRuntimeToWorkspace(
  workspaceKey: string | null,
  snapshot: WorkspaceStateSnapshot | null,
): Promise<void> {
  const reconcileViews = window.cclinkStudio?.browser?.reconcileViews
  if (!reconcileViews) return

  try {
    await reconcileViews({
      workspaceKey,
      views: getIncomingBrowserViews(snapshot, workspaceKey),
      activeTabId: null,
    })
  } catch (error) {
    console.warn('[WorkspaceTransition] Browser runtime ownership update failed:', error)
  }
}

export async function prepareWorkspaceRuntimeTransition(
  ref: WorkspaceRef,
  options: { persistCurrent?: boolean; generation?: number } = {},
): Promise<WorkspaceRuntimeTransition> {
  const generation = options.generation ?? beginWorkspaceRuntimeTransition()
  const key = workspaceRefKey(ref)
  const currentKey = getWorkspaceStateKey()
  const currentRef = useWorkspaceStore.getState().activeWorkspaceRef
  const outgoingOwnership = collectWorkspaceRuntimeResourceOwnership(currentKey)
  if (isWorkspaceRuntimeTransitionCurrent(generation)) cancelActivePanelResize()

  if (key !== currentKey) {
    const role = useTabStore.getState().tabs.find((t) => t.type === 'agent-role' && t.dirty)
    if (role && !(await confirmAgentRoleDraftExit(role.id)))
      throw new Error('已取消切换，保留角色草稿')
  }
  if (options.persistCurrent !== false && key !== currentKey) {
    // Markdown 滚动位置在组件内防抖；项目切换前必须先采样 DOM，
    // 再由统一 WorkspaceState 所有者持久化出站快照。
    traceSwitchSyncStep('采样 Markdown 视图状态', () => flushMountedMarkdownViewStates())
    await protectBriefDraft(currentKey)
    await protectEditorDraftsBeforeSwitch('切换前')
    // Optional view snapshots may degrade; editor content is guarded separately above.
    if (!isWorkspaceRuntimeTransitionCurrent(generation))
      throw new Error('工作空间已发生变化，请重试')
    const layout = traceSwitchSyncStep('采样当前布局', () => captureWorkspaceLayout())
    // Each writer captures its own workspace and value before yielding. Leave its
    // acknowledgement in the existing queues for a rapid return and shutdown.
    void traceSwitchStep(
      '后台保存原项目现场',
      async () => {
        const [result] = await Promise.all([
          persistRuntimeSections(currentKey, currentRef, { skipDrafts: true }),
          persistCapturedWorkspaceLayout(layout),
        ])
        if (!result.success) throw new Error(result.failures.map((f) => f.section).join('、'))
      },
      { timeoutMs: null },
    ).catch((error: unknown) => {
      console.error('[WorkspaceSwitch] 原项目后台保存失败', error)
      useToastStore.getState().show('原项目部分状态保存失败，请检查磁盘空间并重试保存', 'error')
    })
  }

  const ownerKey = getWorkspaceStateOwnerKey()
  const backgroundRevision = backgroundTabRevision(key, ownerKey)
  if (key !== currentKey) {
    await traceSwitchStep('等待目标项目待写状态', () =>
      Promise.all([
        flushPendingWorkspaceSectionWrites('layout', key, ownerKey),
        flushPendingWorkspaceSectionWrites('editorDrafts', key, ownerKey),
        flushPendingWorkspaceSectionWrites('agentConversations', key, ownerKey),
        flushPendingWorkbenchTabWrites({ workspaceKey: key, ownerKey }),
        flushPendingWorkbenchBrowserWrites({ workspaceKey: key, ownerKey }),
      ]),
    )
  }
  const snapshot = await traceSwitchStep('读取目标项目快照', () =>
    readWorkspaceForSwitch(key, ownerKey),
  )

  return { ref, key, snapshot, generation, outgoingOwnership, backgroundRevision }
}

export async function applyWorkspaceRuntimeTransition(
  transition: WorkspaceRuntimeTransition,
  options: { hydrate?: boolean; flush?: boolean; commitProjection?: () => void } = {},
): Promise<boolean> {
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  const outgoing = useWorkspaceStore.getState().activeWorkspaceRef
  if (outgoing?.kind === 'local' && transition.key !== getWorkspaceStateKey())
    await protectManagedDrafts(useTabStore.getState().tabs, outgoing.path)
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  const [, terminalSessions] = await traceSwitchStep(
    '同步浏览器与终端',
    () =>
      Promise.all([
        waitForOptionalRuntime(
          'Browser',
          bindBrowserRuntimeToWorkspace(transition.key, transition.snapshot),
        ),
        waitForOptionalRuntime('Terminal', readTerminalRuntimeStatuses()),
      ]),
    // 两项各自已有 1.5 秒兜底。
    { timeoutMs: null },
  )
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  const activeLocalPath = transition.ref.kind === 'local' ? transition.ref.path : null
  let activeResult: Awaited<
    ReturnType<typeof window.cclinkStudio.workspaceState.setActiveLocalWorkspace>
  >
  try {
    activeResult = await traceSwitchStep('主进程提交当前项目', () =>
      transition.ref.kind === 'remote'
        ? window.cclinkStudio.workspaceState.setActiveLocalWorkspace(null, 'remote')
        : window.cclinkStudio.workspaceState.setActiveLocalWorkspace(activeLocalPath),
    )
  } catch (error) {
    if (error instanceof WorkspaceSwitchStepTimeoutError) {
      // 主进程稍后仍可能完成提交；排队一次恢复原项目，保证主进程最终与界面一致。
      const previous = useWorkspaceStore.getState().activeWorkspaceRef
      void window.cclinkStudio.workspaceState
        .setActiveLocalWorkspace(
          previous.kind === 'local' ? previous.path : null,
          previous.kind === 'remote' ? 'remote' : 'selection',
        )
        .catch(() => undefined)
    }
    throw error
  }
  if (!activeResult.success || !isWorkspaceRuntimeTransitionCurrent(transition.generation)) {
    console.warn('[WorkspaceTransition] 主进程工作空间提交失败:', activeResult.error)
    return false
  }
  // Include edits made while the target workspace and its optional runtimes were loading.
  if (transition.key !== getWorkspaceStateKey()) {
    try {
      const outgoingKey = getWorkspaceStateKey()
      const space = useCustomNavigation.getState().current
      if (space) {
        const { dirty } = await window.cclinkStudio.personalApp.workspace({
          action: 'check',
          instance: space.instance,
          workspacePath: space.root,
        })
        if (dirty) {
          const { response } = await window.cclinkStudio.dialog.showMessageBox({
            type: 'question',
            title: '未保存的空间表单',
            message: '切换工作空间会丢失当前表单中尚未保存的内容。',
            buttons: ['返回编辑', '放弃并切换'],
            defaultId: 0,
            cancelId: 0,
          })
          if (response !== 1) throw Error('已取消切换，保留空间表单')
        }
      }
      await protectBriefDraft(outgoingKey)
      if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
      await protectEditorDraftsBeforeSwitch('提交前')
      const target = { workspaceKey: transition.key, ownerKey: getWorkspaceStateOwnerKey() }
      // A late Agent open must survive the incoming snapshot and its immediate write-back.
      while (
        transition.backgroundRevision !== undefined &&
        transition.backgroundRevision !==
          backgroundTabRevision(target.workspaceKey, target.ownerKey) &&
        transition.ref.kind === 'local'
      ) {
        transition.backgroundRevision = backgroundTabRevision(target.workspaceKey, target.ownerKey)
        await flushPendingWorkbenchTabWrites(target)
        const { tabs, activeTabId } = await window.cclinkStudio.workbenchTabs.getProjection(target)
        if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
        if (transition.snapshot) transition.snapshot.sections.tabs = { tabs, activeTabId }
      }
      if (useTabStore.getState().tabs.some((tab) => tab.type === 'agent-role' && tab.dirty))
        throw new Error('角色草稿有新的修改，已取消切换')
      if (outgoingKey && briefDrafts.get(outgoingKey)?.dirty)
        throw Error('项目说明有新的修改，已取消切换')
    } catch (error) {
      const previous = useWorkspaceStore.getState().activeWorkspaceRef
      if (isWorkspaceRuntimeTransitionCurrent(transition.generation)) {
        const rollback = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(
          previous.kind === 'local' ? previous.path : null,
          previous.kind === 'remote' ? 'remote' : 'selection',
        )
        if (!rollback.success)
          console.warn('[WorkspaceTransition] 恢复原工作空间选择失败:', rollback.error)
        // The incoming reconciliation may already have hidden the outgoing browser views.
        // Restore their ownership/activation along with the workspace selection on abort.
        if (isWorkspaceRuntimeTransitionCurrent(transition.generation)) {
          const tabs = useTabStore.getState()
          const browserTabs = tabs.tabs.filter(
            (tab) =>
              tab.type === 'browser' &&
              tab.workspaceRef &&
              workspaceRefKey(tab.workspaceRef) === workspaceRefKey(previous),
          )
          const reconcile = window.cclinkStudio.browser?.reconcileViews
          if (reconcile)
            await waitForOptionalRuntime(
              'Browser rollback',
              reconcile({
                workspaceKey: workspaceRefKey(previous),
                views: browserTabs.map((tab) => ({
                  tabId: tab.id,
                  profileId: tab.browserProfile ?? null,
                })),
                activeTabId: browserTabs.some((tab) => tab.id === tabs.activeTabId)
                  ? tabs.activeTabId
                  : null,
              }).catch((reason: unknown) => {
                console.warn('[WorkspaceTransition] 恢复原浏览器绑定失败:', reason)
              }),
            )
        }
      }
      throw error
    }
    if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  }
  // 等待期间用户可能又开始拖拽；最终提交前同步释放，不能让 Browser 继续处于 resize 隐藏态。
  cancelActivePanelResize()
  // 同工作空间重开时，内存布局可能比读取的磁盘快照更新；保持用户最新布局，避免迟到写回旧宽度。
  const restoreLayout = transition.key !== getWorkspaceStateKey()
  if (options.commitProjection) traceSwitchSyncStep('应用文件树', options.commitProjection)
  traceSwitchSyncStep('切换当前项目', () =>
    useWorkspaceStore.getState().commitActiveWorkspace(transition.ref),
  )

  if (options.hydrate !== false) {
    hydrateRuntimeSections(transition.snapshot, transition.ref, {
      restoreLayout,
      restoreDrafts: restoreLayout,
    })
    if (terminalSessions) {
      traceSwitchSyncStep('恢复终端状态', () =>
        applyTerminalRuntimeStatuses(terminalSessions, transition.key),
      )
    }
    void traceSwitchStep(
      '核对 Agent 运行状态',
      () => reconcileAgentRuntimeStatuses(transition.key),
      {
        timeoutMs: null,
      },
    )
  }

  if (options.flush !== false) {
    void traceSwitchStep(
      '保存目标项目现场',
      () => persistRuntimeSections(transition.key, transition.ref, { skipDrafts: true }),
      {
        timeoutMs: null,
      },
    )
  }
  return true
}
