import {
  changeBackgroundBrowserTab,
  flushPendingWorkbenchTabWrites,
} from '../utils/workbench-tab-model'
import { patchBackgroundBrowser } from '../utils/workbench-browser-state'
import { getWorkspaceStateOwnerKey, workspaceRestoreBlocked } from '../utils/workspace-state'
import type { Tab } from '../types'
import { captureWorkbenchIntent } from '../utils/workbench-intent'
import { useEffect } from 'react'
import type {
  BrowserContextAgentRequest,
  BrowserOpenTabRequest,
  BrowserPopupCreatedPayload,
  BrowserRuntimeTabClosedPayload,
} from '@shared/ipc/browser'
import { localWorkspaceRef, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../stores/tab-store'
import { afterWorkspaceCommit, useWorkspaceStore } from '../stores/workspace-store'
import { captureProjectOpening, useOpenProjectsStore } from '../stores/open-projects-store'
import { insertLocalSelection } from '../features/agent-composer/local-selection'
import { insertCurrentReference } from '../features/agent-composer/current-reference'
import { useAgentStore } from '../stores/agent-store'
import { useUIStore } from '../stores/ui-store'
import { useContextMenuStore } from '../features/context-actions/context-menu-store'
import { focusAgentComposer } from '../features/markdown/markdown-navigation'
import { useToastStore } from '../components/common/Toast'
import { openDefaultBrowserTab } from '../features/web-resources/open-default-browser-tab'
import { openWorkspaceRef } from '../features/workspace-open/workspace-open-controller'
import { getBrowserTabMode } from '../features/browser/browser-tab-mode'
import { captureTabsBeforeClose, recordClosedTabs } from '../features/tab-recovery/tab-recovery'
import { recordRendererDiagnosticLog } from '../features/diagnostics/renderer-diagnostic-log'

function requestedWorkspaceRef(workspaceKey: string | null): WorkspaceRef | null {
  if (!workspaceKey) return null
  const remoteRef = useOpenProjectsStore
    .getState()
    .openRemoteWorkspaceRefs.find((ref) => workspaceRefKey(ref) === workspaceKey)
  if (remoteRef) return remoteRef
  if (/^(?:cclink|codexhost):\/\//u.test(workspaceKey)) return null
  const projects = useOpenProjectsStore.getState()
  if (
    Object.hasOwn(projects.closedAt, workspaceKey) ||
    (projects.hydrated && !projects.openProjectPaths.includes(workspaceKey))
  )
    return null
  return localWorkspaceRef(workspaceKey)
}

async function activateBrowserRequestWorkspace(
  workspaceKey: string | null,
): Promise<WorkspaceRef | null> {
  const activeWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspaceRefKey(activeWorkspaceRef) === workspaceKey) return activeWorkspaceRef

  const targetWorkspaceRef = requestedWorkspaceRef(workspaceKey)
  if (!targetWorkspaceRef) {
    useToastStore.getState().show('未打开新页面：找不到来源项目，当前项目保持不变', 'error')
    return null
  }

  try {
    await openWorkspaceRef(targetWorkspaceRef, {
      confirmedRemote: targetWorkspaceRef.kind === 'remote',
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    useToastStore
      .getState()
      .show(`未打开新页面：无法切换到来源项目（${message}），当前项目保持不变`, 'error')
    return null
  }

  const activatedWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspaceRefKey(activatedWorkspaceRef) !== workspaceKey) {
    useToastStore.getState().show('未打开新页面：来源项目切换未完成，当前项目保持不变', 'error')
    return null
  }
  return activatedWorkspaceRef
}

async function adoptProjectPage(request: BrowserOpenTabRequest, popup = false): Promise<boolean> {
  const { workspaceKey, projectOwner: ownerKey, newTabId: id, sourceTabId, profileId } = request
  if (
    !workspaceKey ||
    !id ||
    (!workspaceKey.startsWith('/') && !/^[A-Za-z]:[\\/]/u.test(workspaceKey))
  )
    return false
  const active = () =>
    workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) === workspaceKey
  const valid = () =>
    ownerKey
      ? ownerKey === getWorkspaceStateOwnerKey() && !workspaceRestoreBlocked(workspaceKey, ownerKey)
      : active()
  while (useWorkspaceStore.getState().committing) await afterWorkspaceCommit()
  if (!valid()) return false
  let source: Tab | undefined
  if (sourceTabId && ownerKey && !active()) {
    const target = { workspaceKey, ownerKey }
    await flushPendingWorkbenchTabWrites(target)
    const snapshot = await window.cclinkStudio.workbenchTabs.getProjection(target)
    source = snapshot.tabs.find((t) => t.id === sourceTabId) as unknown as Tab | undefined
    while (useWorkspaceStore.getState().committing) await afterWorkspaceCommit()
    if (!valid()) return false
  }
  const state = useTabStore.getState()
  if (sourceTabId) {
    if (active()) source = state.tabs.find((t) => t.id === sourceTabId)
    if (
      !source ||
      source.type !== 'browser' ||
      source.workspaceRef?.kind !== 'local' ||
      source.workspaceRef.path !== workspaceKey ||
      (source.browserProfile ?? null) !== profileId ||
      (!active() && source.tabScope !== undefined) ||
      getBrowserTabMode(source) === 'invalid' ||
      (!popup && source.webResourceRef?.accountId !== request.accountId)
    )
      return false
  } else if (!profileId || Boolean(request.accountId) === Boolean(request.draftId)) return false
  const tab = {
    id,
    title: '浏览器',
    initialUrl: request.initialUrl ?? 'about:blank',
    browserProfile: profileId ?? null,
    workspaceRef: localWorkspaceRef(workspaceKey),
    tabScope: source?.tabScope,
    browserSaveError: source?.browserSaveError,
    webResourceRef:
      source?.webResourceRef ?? (request.accountId ? { accountId: request.accountId } : undefined),
    webResourceDraftRef:
      source?.webResourceDraftRef ?? (request.draftId ? { draftId: request.draftId } : undefined),
  }
  if (getBrowserTabMode(tab) === 'invalid') return false
  if (active()) return state.adoptBrowserRuntimeTab({ ...tab, activate: false })
  if (!ownerKey) return false
  await changeBackgroundBrowserTab(workspaceKey, ownerKey, { ...tab, type: 'browser', icon: '🌐' })
  return valid()
}

export async function openRequestedBrowserTab(request: BrowserOpenTabRequest): Promise<void> {
  if (request.newTabId && request.profileId) {
    if (!(await adoptProjectPage(request)))
      recordRendererDiagnosticLog('warn', ['[Browser] 项目或来源页已改变'])
    return
  }
  // Only a user opening a link from a detached browser may bring its workspace forward.
  if (
    !(request.forceNew && request.sourceTabId && !request.newTabId) &&
    workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !== request.workspaceKey
  )
    return
  const activeWorkspaceRef = await activateBrowserRequestWorkspace(request.workspaceKey)
  if (!activeWorkspaceRef) return
  const tabState = useTabStore.getState()
  const activeWorkspaceKey = workspaceRefKey(activeWorkspaceRef)
  const sourceTab = tabState.tabs.find((tab) => tab.id === request.sourceTabId)
  if (sourceTab && sourceTab.tabScope !== tabState.tabScope && !request.newTabId) return
  const hasRequestedProfile = request.profileId !== null && request.profileId !== undefined
  if (hasRequestedProfile && !request.profileId?.trim()) {
    useToastStore.getState().show('未打开新页面：登录环境标识无效', 'error')
    return
  }
  const isReusableRequestTarget = (tab: (typeof tabState.tabs)[number]): boolean => {
    if (
      tab.tabScope !== tabState.tabScope ||
      tab.type !== 'browser' ||
      !tab.workspaceRef ||
      workspaceRefKey(tab.workspaceRef) !== activeWorkspaceKey
    ) {
      return false
    }
    const mode = getBrowserTabMode(tab)
    if (!hasRequestedProfile) {
      return mode === 'account-draft'
    }
    if (
      tab.browserProfile !== request.profileId ||
      (mode !== 'account' && mode !== 'account-draft')
    ) {
      return false
    }
    return !request.accountId || tab.webResourceRef?.accountId === request.accountId
  }

  const activeTab = tabState.tabs.find((tab) => tab.id === tabState.activeTabId)
  const preferredBrowserTab =
    !request.forceNew && request.sourceTabId
      ? tabState.tabs.find((tab) => tab.id === request.sourceTabId && isReusableRequestTarget(tab))
      : undefined
  if (preferredBrowserTab) {
    if (activeTab?.id !== preferredBrowserTab.id) tabState.activateTab(preferredBrowserTab.id)
    return
  }

  if (!request.forceNew && activeTab && isReusableRequestTarget(activeTab)) {
    return
  }

  const existingBrowserTab = !request.forceNew
    ? tabState.tabs.find(isReusableRequestTarget)
    : undefined
  if (existingBrowserTab) {
    tabState.activateTab(existingBrowserTab.id)
    return
  }

  if (hasRequestedProfile && request.profileId) {
    if (request.accountId) {
      tabState.openTab({
        type: 'browser',
        title: '浏览器',
        icon: '🌐',
        initialUrl: request.initialUrl,
        browserProfile: request.profileId,
        webResourceRef: { accountId: request.accountId },
        workspaceRef: activeWorkspaceRef,
        forceNew: true,
      })
      return
    }
    const sourceBindingIsValid =
      sourceTab?.type === 'browser' &&
      sourceTab.workspaceRef !== undefined &&
      workspaceRefKey(sourceTab.workspaceRef) === activeWorkspaceKey &&
      sourceTab.browserProfile === request.profileId &&
      Number(Boolean(sourceTab.webResourceRef)) + Number(Boolean(sourceTab.webResourceDraftRef)) ===
        1
    if (!sourceBindingIsValid) {
      useToastStore
        .getState()
        .show('未打开新页面：来源账号归属不完整，已阻止创建仅有登录 Profile 的 Tab', 'error')
      return
    }
    const derived = {
      title: '浏览器',
      initialUrl: request.initialUrl ?? 'about:blank',
      browserProfile: request.profileId,
      webResourceRef: sourceTab.webResourceRef,
      webResourceDraftRef: sourceTab.webResourceDraftRef,
      workspaceRef: activeWorkspaceRef,
    }
    tabState.openTab({ ...derived, type: 'browser', icon: '🌐', forceNew: true })
    return
  }

  await openDefaultBrowserTab(activeWorkspaceRef, {
    initialUrl: request.initialUrl,
    newTabId: request.newTabId,
    reuseSiteLogin: false,
  })
}

export async function adoptRequestedBrowserPopup(
  payload: BrowserPopupCreatedPayload,
): Promise<boolean> {
  const intent = captureWorkbenchIntent()
  const sourceOpen =
    payload.workspaceKey &&
    payload.workspaceKey !== workspaceRefKey(intent.target.ref) &&
    useOpenProjectsStore.getState().hydrated
      ? captureProjectOpening(payload.workspaceKey)
      : undefined
  const sourceScope = useTabStore
    .getState()
    .tabs.find((tab) => tab.id === payload.sourceTabId)?.tabScope
  try {
    // 10 秒只限制 renderer 是否开始处理，不能限制后续真实的跨项目切换。
    await window.cclinkStudio.browser.beginPopupAdoption(payload.tabId)
  } catch {
    useToastStore.getState().show('新页面已超时或失效，未切换项目', 'error')
    return false
  }

  if (payload.projectOwner && !payload.activate) {
    try {
      if (
        !(await adoptProjectPage(
          { ...payload, newTabId: payload.tabId, initialUrl: payload.url },
          true,
        ))
      )
        throw Error('后台子页来源已变化')
      await window.cclinkStudio.browser.acceptPopup(payload.tabId)
      return true
    } catch {
      await window.cclinkStudio.browser.rejectPopup(payload.tabId).catch(() => undefined)
      closeRuntimeBrowserTab({ ...payload, reason: 'adoption-failed' })
      return false
    }
  }

  if (
    !intent.workspaceCurrent() ||
    (sourceOpen && !sourceOpen()) ||
    ((!payload.activate || sourceScope !== undefined) &&
      workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !== payload.workspaceKey)
  ) {
    await window.cclinkStudio.browser.rejectPopup(payload.tabId).catch(() => undefined)
    return false
  }
  const activeWorkspaceRef = await activateBrowserRequestWorkspace(payload.workspaceKey)
  if (!activeWorkspaceRef) {
    await window.cclinkStudio.browser.rejectPopup(payload.tabId).catch(() => undefined)
    return false
  }

  const tabState = useTabStore.getState()
  const sourceTab = tabState.tabs.find((tab) => tab.id === payload.sourceTabId)
  const inheritsWebResource =
    sourceTab?.type === 'browser' &&
    sourceTab.workspaceRef !== undefined &&
    workspaceRefKey(sourceTab.workspaceRef) === payload.workspaceKey &&
    (sourceTab.browserProfile ?? null) === payload.profileId

  if ((!payload.activate || sourceScope !== undefined) && !inheritsWebResource) {
    await window.cclinkStudio.browser.rejectPopup(payload.tabId).catch(() => undefined)
    return false
  }
  const accepted = tabState.adoptBrowserRuntimeTab({
    id: payload.tabId,
    title: '浏览器',
    initialUrl: payload.url,
    browserProfile: payload.profileId,
    ...(inheritsWebResource
      ? {
          tabScope: sourceTab.tabScope,
          browserSaveError: sourceTab.browserSaveError,
          webResourceRef: sourceTab.webResourceRef,
          webResourceDraftRef: sourceTab.webResourceDraftRef,
        }
      : {}),
    workspaceRef: activeWorkspaceRef,
    activate: payload.activate,
  })
  if (!accepted) {
    await window.cclinkStudio.browser.rejectPopup(payload.tabId).catch(() => undefined)
    useToastStore.getState().show('新页面与现有 Tab 冲突，已安全关闭', 'error')
    return false
  }

  try {
    await window.cclinkStudio.browser.acceptPopup(payload.tabId)
  } catch {
    const tab = useTabStore.getState().tabs.find((item) => item.id === payload.tabId)
    if (tab?.type === 'browser') useTabStore.getState().closeTab(payload.tabId)
    await window.cclinkStudio.browser.rejectPopup(payload.tabId).catch(() => undefined)
    useToastStore.getState().show('新页面接纳失败，已关闭', 'error')
    return false
  }
  return true
}

export function closeRuntimeBrowserTab(payload: BrowserRuntimeTabClosedPayload): void {
  const { workspaceKey, projectOwner, tabId } = payload
  if (projectOwner && workspaceKey) {
    if (projectOwner !== getWorkspaceStateOwnerKey()) return
    if (useWorkspaceStore.getState().committing) {
      void afterWorkspaceCommit().then(() => closeRuntimeBrowserTab(payload))
      return
    }
    if (workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !== workspaceKey) {
      patchBackgroundBrowser(workspaceKey, projectOwner, tabId, null)
      void changeBackgroundBrowserTab(workspaceKey, projectOwner, tabId).catch(() =>
        recordRendererDiagnosticLog('warn', ['[Browser] 后台网页关闭未保存']),
      )
      return
    }
  }
  const tab = useTabStore.getState().tabs.find((item) => item.id === payload.tabId)
  if (
    tab?.type !== 'browser' ||
    !tab.workspaceRef ||
    workspaceRefKey(tab.workspaceRef) !== payload.workspaceKey
  ) {
    return
  }
  // 运行时已消失，必须在移除工作台标签前取到最后的网址和账号引用。
  const capture =
    payload.reason === 'unexpected-destroy' ? captureTabsBeforeClose([tab.id], 'close') : null
  useTabStore.getState().closeTab(tab.id)
  const recorded = capture ? recordClosedTabs(capture, 1) : false
  recordRendererDiagnosticLog('info', ['[TabClose] runtime', { reason: payload.reason, recorded }])
}

export function mountBrowserContextToAgent(request: BrowserContextAgentRequest): void {
  const activeWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  const activeWorkspaceKey = workspaceRefKey(activeWorkspaceRef)
  const { tabs, tabScope } = useTabStore.getState()
  const tab = tabs.find((item) => item.id === request.tabId)
  if (
    request.workspaceKey !== activeWorkspaceKey ||
    tab?.type !== 'browser' ||
    tab.tabScope !== tabScope ||
    !tab.workspaceRef ||
    workspaceRefKey(tab.workspaceRef) !== request.workspaceKey ||
    (tab.browserProfile ?? null) !== request.profileId
  ) {
    useToastStore.getState().show('网页目标已切换，未挂到 Agent', 'error')
    return
  }
  const agentStore = useAgentStore.getState()
  const conversation = agentStore.conversations[agentStore.activeConversationId]
  if (request.source === 'selection') {
    if (!request.text?.trim()) return
    try {
      const resource = {
        id: crypto.randomUUID(),
        kind: 'file-range' as const,
        label: '网页选区',
        ref: {
          type: 'file-range' as const,
          workspaceKey: request.workspaceKey,
          selectedText: request.text,
          sourceSnapshot: request.text,
        },
      }
      if (activeWorkspaceRef.kind === 'remote') insertCurrentReference(resource)
      else {
        if (
          !conversation ||
          conversation.archivedAt ||
          conversation.runtime.location !== 'local' ||
          (conversation.runtime.workspaceRef
            ? workspaceRefKey(conversation.runtime.workspaceRef)
            : null) !== request.workspaceKey
        )
          throw Error('当前 Agent 会话属于其他项目')
        insertLocalSelection(conversation, resource)
      }
      useUIStore.getState().setAgentPanelMode('right', 'user')
    } catch (error) {
      useToastStore.getState().show((error as Error).message, 'error')
    }
    return
  }
  const conversationWorkspaceKey = conversation?.runtime.workspaceRef
    ? workspaceRefKey(conversation.runtime.workspaceRef)
    : null
  if (!conversation || conversationWorkspaceKey !== request.workspaceKey) {
    useToastStore.getState().show('当前 Agent 会话属于其他项目', 'error')
    return
  }

  const sourceUrl = request.url ?? request.pageUrl
  const labelBySource = {
    link: '网页链接',
    image: '网页图片',
    page: '网页页面',
  } as const
  agentStore.addMountedResource(
    {
      id: `browser-context:${request.tabId}:${request.source}:${Date.now()}`,
      kind: 'browser',
      label: labelBySource[request.source],
      detail: sourceUrl,
      ref: {
        type: 'browser',
        tabId: request.tabId,
        workspaceKey: request.workspaceKey,
        sourceUrl,
        selectedText: request.text,
      },
    },
    agentStore.activeConversationId,
  )
  useUIStore.getState().setAgentPanelMode('right', 'user')
  useToastStore.getState().show('已挂到当前 Agent，会在你确认发送后使用', 'success')
  const intent = captureWorkbenchIntent()
  requestAnimationFrame(() => {
    if (intent.current()) focusAgentComposer()
  })
}

export function useBrowserOpenRequests(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const offOpen = window.cclinkStudio.browser.onRequestOpenTab((request) => {
      void openRequestedBrowserTab(request).catch(() =>
        recordRendererDiagnosticLog('warn', ['[Browser] 未接纳项目网页']),
      )
    })
    const offPopup = window.cclinkStudio.browser.onPopupCreated((payload) => {
      void adoptRequestedBrowserPopup(payload)
    })
    const offRuntimeClosed = window.cclinkStudio.browser.onRuntimeTabClosed(closeRuntimeBrowserTab)
    const offNativeMenu = window.cclinkStudio.browser.onNativeContextMenuOpened(() => {
      useContextMenuStore.getState().hide('native-browser-menu')
    })
    const offAgent = window.cclinkStudio.browser.onContextAgentRequest(mountBrowserContextToAgent)
    return () => {
      offOpen()
      offPopup()
      offRuntimeClosed()
      offNativeMenu()
      offAgent()
    }
  }, [enabled])
}
