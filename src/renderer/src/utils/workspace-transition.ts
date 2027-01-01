import { prepareWorkspaceRestore, scopeFileTree, validateRestoreSource } from './workspace-restore'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../stores/workbench-window-store'
import {
  conversationWorkspaceKey,
  isInitialSeedConversation,
} from '../features/agent-conversations/conversation-workspace-state'
import { protectManagedDrafts } from '../features/personal-app/protect-managed-drafts'
import { useCustomNavigation } from '../features/personal-app/custom-navigation'
import { tabMatchesWorkspace } from '@shared/tab-workspace'
import { briefDrafts, protectBriefDraft } from '../features/workspace-open/workspace-brief-draft'
import type {
  WorkspaceActivationRequest,
  WorkspaceStateSnapshot,
} from '@shared/ipc/workspace-state'
import type { BrowserViewBinding } from '@shared/ipc/browser'
import type { WorkspaceRef } from '../../../shared/workspace-ref'
import { workspaceRefKey, sameWorkspaceIdentity } from '../../../shared/workspace-ref'
import {
  flushConversationsForSwitch,
  historyRevision,
  historyWritePending,
  readWorkspaceForSwitch,
  useAgentStore,
} from '../stores/agent-store'
import { useBrowserTaskStore } from '../stores/browser-task-store'
import { useTabStore } from '../stores/tab-store'
import { useAppPageStore } from '../stores/app-page-store'
import {
  isAnyFloatingSurfaceOpen,
  subscribeFloatingSurfaces,
} from '../components/common/floating-surface-registry'
import {
  cancelScheduledAgentComposerFocus,
  getScheduledComposerFocusToken,
  scheduleAgentComposerFocus,
} from '../features/markdown/markdown-navigation'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
  type WorkspaceTarget,
} from '../stores/workspace-store'
import {
  flushPendingWorkspaceSectionWrites,
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  getWorkspaceOwnerRevision,
  setWorkspaceRestoreBlocked,
} from './workspace-state'
import {
  applyTerminalRuntimeStatuses,
  hydrateRuntimeSections,
  persistRuntimeSections,
  waitForOptionalRuntime,
  readTerminalRuntimeStatuses,
  reconcileAgentRuntimeStatuses,
} from './workspace-runtime'
import { flushMountedMarkdownViewStates } from '../features/markdown/markdown-view-state-lifecycle'
import { captureWorkspaceLayout, persistCapturedWorkspaceLayout } from '../stores/ui-store'
import { cancelActivePanelResize } from './panel-layout-drag-lifecycle'
import { backgroundTabRevision, flushPendingWorkbenchTabWrites } from './workbench-tab-model'
import { flushPendingWorkbenchBrowserWrites } from './workbench-browser-state'
import { persistEditorDrafts, useEditorStore } from '../stores/editor-store'
import { flushMarkdownAutosaves } from '../features/markdown/markdown-autosave'
import { useToastStore } from '../components/common/Toast'
import {
  traceSwitchStep,
  traceSwitchSyncStep,
  WorkspaceSwitchStepTimeoutError,
} from './workspace-switch-trace'

async function isOutgoingLocalWorkspaceMissing(): Promise<boolean> {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind !== 'local') return false
  const inspect = window.cclinkStudio?.workspaceState?.inspectWorkspaceEntry
  if (!inspect) return false
  try {
    return (await inspect(active.path)) === null
  } catch {
    return false
  }
}

let abandonedMissingDrafts:
  | {
      generation: number
      files: ReturnType<typeof useEditorStore.getState>['files']
    }
  | undefined

async function protectEditorDraftsBeforeSwitch(label: string, generation: number): Promise<void> {
  await traceSwitchStep(`保存 Markdown 自动保存（${label}）`, () => flushMarkdownAutosaves())
  const currentFiles = useEditorStore.getState().files
  if (
    abandonedMissingDrafts &&
    abandonedMissingDrafts.generation === generation &&
    abandonedMissingDrafts.files === currentFiles
  ) {
    return
  }
  try {
    await traceSwitchStep(`保存编辑器草稿（${label}）`, () =>
      persistEditorDrafts({ switching: true }),
    )
  } catch (error) {
    if (error instanceof WorkspaceSwitchStepTimeoutError) throw error
    if (await isOutgoingLocalWorkspaceMissing()) {
      const filesAfter = useEditorStore.getState().files
      const hasUnsaved = Object.entries(filesAfter).some(
        ([key, file]) => key.startsWith('virtual:') || file.dirty,
      )
      if (!hasUnsaved) return
      const showMessageBox = window.cclinkStudio?.dialog?.showMessageBox
      if (showMessageBox) {
        const { response } = await showMessageBox({
          type: 'warning',
          title: '原项目目录已不存在',
          message:
            '原项目目录已不存在或已移动，无法将未保存草稿写回原目录。是否放弃未保存草稿并继续切换？',
          buttons: ['留在当前项目', '放弃并继续'],
          defaultId: 0,
          cancelId: 0,
        })
        if (response === 1) {
          abandonedMissingDrafts = { generation, files: useEditorStore.getState().files }
          return
        }
        throw new Error('已取消切换，保留当前草稿')
      }
      abandonedMissingDrafts = { generation, files: filesAfter }
      return
    }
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
  ownerKey?: string | null
  backgroundRevision?: number
  conversationRevision?: number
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
let transitionOwnerRevision = 0
// Preparation can be superseded. Once sent, a commit must finish projecting
// before any new preparation samples the outgoing workspace.
let committing: Promise<void> | undefined
let cancelPendingSwitchComposerFocus: (() => void) | null = null

function clearPendingWorkspaceSwitchComposerFocus(): void {
  cancelPendingSwitchComposerFocus?.()
  cancelPendingSwitchComposerFocus = null
}

function isOtherEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement
  if (!active || active === document.body || active === document.documentElement) return false
  if (active.matches('.agent-panel .agent-input')) return false
  return (
    active.tagName === 'INPUT' ||
    active.tagName === 'TEXTAREA' ||
    active.tagName === 'SELECT' ||
    (active instanceof HTMLElement && active.isContentEditable) ||
    Boolean(active.closest('[contenteditable="true"],[contenteditable=""]'))
  )
}

function canFocusComposerForWorkspaceSwitch(target: WorkspaceTarget): boolean {
  if (!isWorkspaceTargetCurrent(target)) return false
  const app = useAppPageStore.getState()
  if (
    app.page === 'settings' ||
    app.settingsIntent === 'settings' ||
    app.page === 'wechat' ||
    app.page === 'memory'
  ) {
    return false
  }
  if (isAnyFloatingSurfaceOpen()) return false
  return !isOtherEditableElementFocused()
}

function scheduleWorkspaceSwitchComposerFocus(target: WorkspaceTarget): void {
  clearPendingWorkspaceSwitchComposerFocus()
  if (typeof document === 'undefined') return
  const shouldFocus = () => canFocusComposerForWorkspaceSwitch(target)
  if (!isAnyFloatingSurfaceOpen()) {
    scheduleAgentComposerFocus({ shouldFocus })
    return
  }
  // Openers like WorkspaceOpenSurface and ProjectStrip history close right after
  // openWorkspaceRef resolves. Wait for the surface to unmount instead of stealing
  // focus behind it or dropping the focus request while it is still open.
  // Any subsequent user pointer/keyboard input while the surface stays open means
  // it is an unrelated persistent surface, so cancel the deferred focus.
  cancelScheduledAgentComposerFocus()
  const focusToken = getScheduledComposerFocusToken()
  const onChange = (): void => {
    if (!isWorkspaceTargetCurrent(target) || getScheduledComposerFocusToken() !== focusToken) {
      clearPendingWorkspaceSwitchComposerFocus()
      return
    }
    if (isAnyFloatingSurfaceOpen()) return
    clearPendingWorkspaceSwitchComposerFocus()
    scheduleAgentComposerFocus({ shouldFocus })
  }
  const onUserInput = (): void => {
    clearPendingWorkspaceSwitchComposerFocus()
  }
  const offSurface = subscribeFloatingSurfaces(onChange)
  const offWorkspace = useWorkspaceStore.subscribe(onChange)
  const hasWindowListeners =
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  if (hasWindowListeners) {
    window.addEventListener('pointerdown', onUserInput, true)
    window.addEventListener('keydown', onUserInput, true)
  }
  cancelPendingSwitchComposerFocus = () => {
    offSurface()
    offWorkspace()
    if (hasWindowListeners) {
      window.removeEventListener('pointerdown', onUserInput, true)
      window.removeEventListener('keydown', onUserInput, true)
    }
  }
}

export function beginWorkspaceRuntimeTransition(): number {
  clearPendingWorkspaceSwitchComposerFocus()
  cancelActivePanelResize()
  transitionOwnerRevision = getWorkspaceOwnerRevision()
  workspaceTransitionGeneration += 1
  return workspaceTransitionGeneration
}

export function isWorkspaceRuntimeTransitionCurrent(generation: number): boolean {
  return (
    generation === workspaceTransitionGeneration &&
    transitionOwnerRevision === getWorkspaceOwnerRevision()
  )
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
    const candidate = tab as {
      id?: unknown
      type?: unknown
      browserProfile?: unknown
      webResourceRef?: { accountId?: string }
    }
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
        accountId: candidate.webResourceRef?.accountId ?? null,
      },
    ]
  })
}

async function bindBrowserRuntimeToWorkspace(
  workspaceKey: string | null,
  snapshot: WorkspaceStateSnapshot | null,
  generation: number,
): Promise<void> {
  const reconcileViews = window.cclinkStudio?.browser?.reconcileViews
  if (!reconcileViews) return

  try {
    await reconcileViews({
      generation,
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
  options: { persistCurrent?: boolean; generation?: number; recoveringFrom?: string } = {},
): Promise<WorkspaceRuntimeTransition> {
  const generation = options.generation ?? beginWorkspaceRuntimeTransition()
  if (committing) await committing
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) throw Error('工作空间已发生变化，请重试')
  const key = workspaceRefKey(ref)
  const currentKey = getWorkspaceStateKey()
  const currentRef = useWorkspaceStore.getState().activeWorkspaceRef
  const outgoingOwnership = collectWorkspaceRuntimeResourceOwnership(currentKey)
  cancelActivePanelResize()

  if (options.persistCurrent !== false && key !== currentKey) {
    // Markdown 滚动位置在组件内防抖；项目切换前必须先采样 DOM，
    // 再由统一 WorkspaceState 所有者持久化出站快照。
    traceSwitchSyncStep('采样 Markdown 视图状态', () => flushMountedMarkdownViewStates())
    await protectEditorDraftsBeforeSwitch('切换前', generation)
    // Optional view snapshots may degrade; editor content is guarded separately above.
    if (!isWorkspaceRuntimeTransitionCurrent(generation))
      throw new Error('工作空间已发生变化，请重试')
    // After a move there is no destination for the old layout. Keep the normal
    // draft protection above and only skip optional writes to a verified missing path.
    const moved =
      options.recoveringFrom &&
      currentRef.kind === 'local' &&
      currentRef.path === options.recoveringFrom &&
      (await isOutgoingLocalWorkspaceMissing())
    if (!moved) {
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
  }

  const ownerKey = getWorkspaceStateOwnerKey()
  const backgroundRevision = backgroundTabRevision(key, ownerKey)
  let liveIds: string[] | undefined
  if (key !== currentKey) {
    const waits = await traceSwitchStep('等待目标项目待写状态', () =>
      Promise.all([
        flushPendingWorkspaceSectionWrites('layout', key, ownerKey),
        flushPendingWorkspaceSectionWrites('editorDrafts', key, ownerKey),
        flushConversationsForSwitch(key, ownerKey),
        flushPendingWorkbenchTabWrites({ workspaceKey: key, ownerKey }),
        flushPendingWorkbenchBrowserWrites({ workspaceKey: key, ownerKey }),
      ]),
    )
    liveIds = waits[2]
  }
  if (historyWritePending(key))
    liveIds = await traceSwitchStep('等待会话历史操作', () =>
      flushConversationsForSwitch(key, ownerKey),
    )
  const conversationRevision = historyRevision(key)
  const snapshot = await traceSwitchStep('读取目标项目快照', () =>
    readWorkspaceForSwitch(key, ownerKey, liveIds),
  )

  validateRestoreSource(snapshot, ref, ownerKey)
  if (ownerKey !== getWorkspaceStateOwnerKey()) throw Error('工作空间所有者已切换')
  if (snapshot.sections.fileTree)
    snapshot.sections.fileTree = scopeFileTree(snapshot.sections.fileTree, ref)
  return {
    ref,
    key,
    snapshot,
    generation,
    outgoingOwnership,
    backgroundRevision,
    conversationRevision,
    ownerKey,
  }
}

export async function applyWorkspaceRuntimeTransition(
  transition: WorkspaceRuntimeTransition,
  options: {
    hydrate?: boolean
    flush?: boolean
    commitProjection?: () => void
    companySwitch?: WorkspaceActivationRequest['companySwitch']
  } = {},
): Promise<boolean> {
  if (transition.ownerKey !== undefined && transition.ownerKey !== getWorkspaceStateOwnerKey())
    throw Error('工作空间所有者已切换')
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  const outgoing = useWorkspaceStore.getState().activeWorkspaceRef
  if (outgoing?.kind === 'local' && transition.key !== getWorkspaceStateKey())
    await protectManagedDrafts(useTabStore.getState().tabs, outgoing.path)
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  const terminalSessions = await traceSwitchStep(
    '同步终端',
    () => waitForOptionalRuntime('Terminal', readTerminalRuntimeStatuses()),
    { timeoutMs: null },
  )
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
  const discards: Array<{ discard: () => void; current: () => boolean }> = []
  const defer = (discard: () => void, current: () => boolean) => discards.push({ discard, current })
  if (transition.key !== getWorkspaceStateKey()) {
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
    const brief = outgoingKey ? briefDrafts.get(outgoingKey) : undefined
    await protectBriefDraft(outgoingKey, defer)
    if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
    const target = { workspaceKey: transition.key, ownerKey: getWorkspaceStateOwnerKey() }
    await protectEditorDraftsBeforeSwitch('提交前', transition.generation)
    // A late Agent open must survive the incoming snapshot and its immediate write-back.
    while (
      transition.backgroundRevision !== undefined &&
      transition.backgroundRevision !==
        backgroundTabRevision(target.workspaceKey, target.ownerKey) &&
      transition.ref.kind === 'local'
    ) {
      transition.backgroundRevision = backgroundTabRevision(target.workspaceKey, target.ownerKey)
      await Promise.all([
        flushPendingWorkbenchTabWrites(target),
        flushPendingWorkbenchBrowserWrites(target),
      ])
      const api = window.cclinkStudio.workbenchTabs
      const [{ tabs, activeTabId }, browser] = await Promise.all([
        api.getProjection(target),
        api.getBrowserProjection(target),
      ])
      if (!isWorkspaceRuntimeTransitionCurrent(transition.generation)) return false
      if (transition.snapshot) {
        transition.snapshot.sections.tabs = { tabs, activeTabId }
        transition.snapshot.sections.browserTabs = { tabs: browser.tabs }
      }
    }
    if (discards.some((action) => !action.current())) throw Error('草稿有新的修改，已取消切换')
    if (
      outgoingKey &&
      briefDrafts.get(outgoingKey)?.dirty &&
      briefDrafts.get(outgoingKey) !== brief
    )
      throw Error('项目说明有新的修改，已取消切换')

    if (useCustomNavigation.getState().current !== space) throw Error('空间表单已变化，请重试')
  }
  if (!isWorkspaceRuntimeTransitionCurrent(transition.generation) || committing) return false
  // Check before publishing the new activation, while the outgoing view is
  // still usable. Legacy default ids are scoped just as they are on restore.
  if (transition.ownerKey !== undefined && transition.ownerKey !== getWorkspaceStateOwnerKey())
    throw Error('工作空间所有者已切换')
  if (
    transition.conversationRevision !== undefined &&
    (historyWritePending(transition.key) ||
      transition.conversationRevision !== historyRevision(transition.key))
  )
    throw Error('切换期间会话历史已变化，请重试')
  const plan = prepareWorkspaceRestore(transition.snapshot, transition.ref, transition.ownerKey)
  const placements = useWorkbenchWindowStore.getState().placements
  const incomingIds = new Set(
    (plan.tabs as { tabs?: Array<{ id: string }> }).tabs?.map((tab) => tab.id),
  )
  for (const tab of useTabStore.getState().tabs) {
    if (!incomingIds.has(tab.id)) continue
    if (
      tab.tabScope !== undefined ||
      (isDetachedFromMain(placements[tab.id]) &&
        (!tab.workspaceRef ||
          !sameWorkspaceIdentity(tab.workspaceRef, transition.ref) ||
          placements[tab.id]?.workspaceKey !== transition.key))
    )
      throw Error('目标标签与其他窗口的页面冲突，已保留原窗口')
  }
  const committingConversationIds = new Set(plan.agent.conversationIdMap.values())
  const relocatedFrom = plan.relocatedFromPaths?.length ? new Set(plan.relocatedFromPaths) : null
  if (committingConversationIds.size) {
    const live = useAgentStore.getState().conversations
    for (const id of committingConversationIds) {
      const old = live[id]
      const oldKey = old ? conversationWorkspaceKey(old) : null
      if (old && !isInitialSeedConversation(old) && oldKey !== transition.key) {
        if (relocatedFrom && oldKey && relocatedFrom.has(oldKey)) {
          if (old.activeRunId || old.loading) {
            throw Error('原目录位置仍有正在运行的会话，请先停止该会话后再打开移动后的项目')
          }
          continue
        }
        throw Error('会话编号与其他工作空间冲突，已保留原记录')
      }
    }
  }
  // UI selection metadata never crosses the strict activation IPC boundary.
  const source = captureActiveWorkspaceTarget()
  const expected = { ref: source.ref, generation: source.generation }
  const requestId = crypto.randomUUID()
  const { ref } = transition
  const api = window.cclinkStudio.workspaceState
  let release!: () => void
  committing = new Promise<void>((resolve) => {
    release = resolve
  })
  let applied = false
  let switchedTarget: WorkspaceTarget | null = null
  const root = typeof document !== 'undefined' ? document.body : null
  const inert = root?.inert
  useWorkspaceStore.setState({ committing: true, committingConversationIds })
  if (root) root.inert = true
  try {
    let result
    try {
      result = await traceSwitchStep('主进程提交当前项目', () =>
        api.setActiveLocalWorkspace(
          ref.kind === 'local' ? ref.path : null,
          ref.kind === 'remote' ? 'remote' : 'selection',
          {
            requestId,
            expected,
            ...(options.companySwitch ? { companySwitch: options.companySwitch } : {}),
            ...(ref.kind === 'remote' ? { remote: ref } : {}),
          },
        ),
      )
    } catch (error) {
      // Settle, never send a compensating activation. The query also fences
      // a delayed main-process validation that has not yet committed.
      const actual = await traceSwitchStep('核对项目提交结果', () => api.getActivation(requestId))
      if (actual.requestId !== requestId || !sameWorkspaceIdentity(actual.ref, ref)) throw error
      result = {
        success: true,
        activeWorkspace: {
          generation: actual.generation,
          workspacePath: actual.ref.kind === 'local' ? actual.ref.path : null,
        },
      }
    }
    if (!result.success || !result.activeWorkspace) {
      if (options.companySwitch) throw Error(result.error || '公司目录切换失败')
      console.warn('[WorkspaceTransition] 主进程工作空间提交失败:', result.error)
      return false
    }
    const { generation } = result.activeWorkspace
    for (const action of discards) {
      try {
        if (action.current()) action.discard()
      } catch {
        console.warn('[WorkspaceTransition] 原项目草稿清理失败，保留草稿')
      }
    }
    if (result.preferencePending)
      useToastStore.getState().show('项目已切换，启动偏好仍在后台保存', 'warning')
    // A later intent may cancel its own preparation, never this committed projection.
    // 等待期间用户可能又开始拖拽；最终提交前同步释放，不能让 Browser 继续处于 resize 隐藏态。
    cancelActivePanelResize()
    // 同工作空间重开时，内存布局可能比读取的磁盘快照更新；保持用户最新布局，避免迟到写回旧宽度。
    const restoreLayout = transition.key !== getWorkspaceStateKey()
    // The tree setter publishes synchronously. A failing subscriber must not
    // prevent the workspace and its remaining views from following the receipt.
    let projectionFailed = false
    try {
      if (options.commitProjection) traceSwitchSyncStep('应用文件树', options.commitProjection)
    } catch (error) {
      projectionFailed = true
      console.warn('[WorkspaceTransition] 文件树更新异常', error)
    }
    traceSwitchSyncStep('切换当前项目', () =>
      useWorkspaceStore.getState().commitActiveWorkspace(transition.ref, generation),
    )

    void waitForOptionalRuntime(
      'Browser',
      bindBrowserRuntimeToWorkspace(
        transition.key,
        transition.snapshot ? { ...transition.snapshot, sections: { tabs: plan.tabs } } : null,
        generation,
      ),
    )
    if (options.hydrate !== false) {
      const owner = transition.ownerKey ?? getWorkspaceStateOwnerKey()
      try {
        hydrateRuntimeSections(transition.snapshot, transition.ref, {
          plan,
          restoreLayout,
          restoreDrafts: restoreLayout,
        })
        setWorkspaceRestoreBlocked(transition.key, owner, false)
      } catch (error) {
        setWorkspaceRestoreBlocked(transition.key, owner, true)
        useToastStore.getState().show('项目已切换，原工作台状态未能恢复，已暂停写回', 'error')
        throw error
      }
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

    if (projectionFailed) {
      useToastStore.getState().show('项目已切换，文件树更新异常，请刷新目录', 'warning')
    } else if (options.flush !== false) {
      void traceSwitchStep(
        '保存目标项目现场',
        () => persistRuntimeSections(transition.key, transition.ref, { skipDrafts: true }),
        {
          timeoutMs: null,
        },
      )
    }
    if (restoreLayout) switchedTarget = captureActiveWorkspaceTarget()
    applied = true
  } finally {
    if (root) root.inert = inert ?? false
    useWorkspaceStore.setState({ committing: false, committingConversationIds: undefined })
    committing = undefined
    release()
  }
  if (applied && switchedTarget) {
    scheduleWorkspaceSwitchComposerFocus(switchedTarget)
  }
  return applied
}
