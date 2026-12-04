import { isMarkdownPath } from '../../utils/content-presentation'
import { ContentPresentationBar } from './ContentPresentationBar'
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { useAgentStore, useBrowserStore, useTabStore, useWorkspaceStore } from '../../stores'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { CompanySidebar } from '../../features/company-workspace/CompanySidebar'
import { AndroidToolbar } from './AndroidToolbar'
import { BrowserToolbar } from './BrowserToolbar'
import { TabBar, useFoldedTabStrip } from './TabBar'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { WorkbenchContent } from './WorkbenchContent'
import { useBrowserEvents } from './use-browser-events'
import { useWorkbenchBounds } from './use-workbench-bounds'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../common/Toast'
import {
  hasConversationDragData,
  openRemoteConversationInWorkbench,
  readConversationDragData,
  readRemoteConversationDragData,
} from '../../features/agent-conversations/conversation-workbench'
import {
  findReusableDraftBinding,
  openDefaultBrowserTab,
  openWebAccountDraftTab,
} from '../../features/web-resources/open-default-browser-tab'
import { resolveAndOpenWebResourceTab } from '../../features/web-resources/web-resource-tab'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import {
  beginBrowserTabDetachDrag,
  cancelBrowserTabDetachDrag,
  moveBrowserTabFromPointerRelease,
  moveBrowserTabToNewWindow,
} from '../../utils/move-browser-tab-to-window'
import { isBrowserNewTabUrl } from '../../features/browser/browser-new-tab'
import { normalizeBrowserAddress } from '../../features/browser/browser-address'
import { ShortcutHelp, type ShortcutHelpContext } from '../../features/shortcuts/ShortcutHelp'
import { useBrowserAddressBarStore } from '../../features/browser/browser-address-bar-store'
import { useSettingsStore } from '../../stores/settings-store'

export function Workbench({
  shortcutHelp = null,
}: {
  shortcutHelp?: ShortcutHelpContext | null
}): React.ReactElement {
  const allTabs = useTabStore((s) => s.tabs)
  const placements = useWorkbenchWindowStore((s) => s.placements)
  const tabs = allTabs.filter((tab) => !isDetachedFromMain(placements[tab.id]))
  const activeTabId = useTabStore((s) => s.activeTabId)
  const activateTab = useTabStore((s) => s.activateTab)
  const reorderTabs = useTabStore((s) => s.reorderTabs)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const executeCommand = useCommandStore((s) => s.executeCommand)
  const showToast = useToastStore((s) => s.show)
  const browserTabs = useBrowserStore((s) => s.tabs)
  const setBrowserUrlInput = useBrowserStore((s) => s.setUrlInput)
  const beginBrowserNavigation = useBrowserStore((s) => s.beginNavigation)
  const completeBrowserNavigation = useBrowserStore((s) => s.completeNavigation)
  const failBrowserNavigation = useBrowserStore((s) => s.failNavigation)
  const clearBrowserNavigation = useBrowserStore((s) => s.clearNavigation)
  const contentRef = useRef<HTMLDivElement>(null)
  const tabBarRef = useRef<HTMLDivElement>(null)
  const personalPath = useFixedSpacesStore((state) => state.spaces?.personal?.workspacePath)
  // My Space with only its home tab: fold the strip; its buttons move to the page toolbar.
  const foldStrip =
    tabs.length === 1 &&
    tabs[0].type === 'workspace-home' &&
    activeWorkspaceRef.kind === 'local' &&
    activeWorkspaceRef.path === personalPath
  const [conversationDropActive, setConversationDropActive] = useState(false)
  const [addressFocusRequestTabId, setAddressFocusRequestTabId] = useState<string | null>(null)

  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const isBrowserTab = activeTab?.type === 'browser'
  const isAndroidTab = activeTab?.type === 'android'
  const activeBrowserState = activeTabId ? browserTabs[activeTabId] : undefined
  const showBrowserNewTab =
    isBrowserTab &&
    !activeBrowserState?.navigation &&
    isBrowserNewTabUrl(activeBrowserState?.url ?? activeTab?.initialUrl)

  // 设置项沿用旧键名：开启 = 紧凑工具栏（导航与网站名并入标签行），关闭 = 独立完整地址栏。
  const compactBrowserToolbar = useSettingsStore((s) => s.settings.browserAddressBarAutoHide)
  const editingAddressTabId = useBrowserAddressBarStore((s) => s.editingTabId)
  const stopEditingAddress = useBrowserAddressBarStore((s) => s.stopEditing)
  const [browserControlsSlot, setBrowserControlsSlot] = useState<HTMLDivElement | null>(null)
  const showBrowserControlsInStrip = Boolean(isBrowserTab && compactBrowserToolbar)
  const editingAddressInStrip =
    showBrowserControlsInStrip &&
    editingAddressTabId !== null &&
    editingAddressTabId === activeTabId

  // 切换或切回浏览器标签时结束网址编辑；编辑只对当前这一次查看有效。
  useEffect(() => {
    useBrowserAddressBarStore.getState().stopAllEditing()
  }, [activeTabId])

  useWorkbenchBounds(contentRef, tabBarRef)
  useBrowserEvents()

  useEffect(() => {
    const clearConversationDrop = (): void => setConversationDropActive(false)
    window.addEventListener('dragend', clearConversationDrop)
    window.addEventListener('drop', clearConversationDrop)
    return () => {
      window.removeEventListener('dragend', clearConversationDrop)
      window.removeEventListener('drop', clearConversationDrop)
    }
  }, [])

  const handleConversationDragOver = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!hasConversationDragData(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setConversationDropActive(true)
  }, [])

  const handleConversationDragLeave = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return
    setConversationDropActive(false)
  }, [])

  const handleConversationDrop = useCallback(
    async (event: DragEvent<HTMLDivElement>): Promise<void> => {
      if (!hasConversationDragData(event.dataTransfer)) return
      event.preventDefault()
      event.stopPropagation()
      setConversationDropActive(false)
      const remoteDrag = readRemoteConversationDragData(event.dataTransfer)
      if (remoteDrag) {
        const currentWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
        if (
          currentWorkspaceRef.kind !== 'remote' ||
          workspaceRefKey(currentWorkspaceRef) !== remoteDrag.workspaceKey ||
          !openRemoteConversationInWorkbench(remoteDrag.sessionId, currentWorkspaceRef)
        ) {
          showToast('远程会话已不存在或已切换工作空间', 'error')
        }
        return
      }
      const conversationId = readConversationDragData(event.dataTransfer)
      const conversation = conversationId
        ? useAgentStore.getState().conversations[conversationId]
        : null
      if (!conversationId || !conversation) {
        showToast('会话已不存在', 'error')
        return
      }
      const result = await executeCommand('agent.openConversationInWorkbench', {
        source: 'toolbar',
        target: {
          kind: 'thread',
          workspaceKey: conversation.runtime.workspaceRef
            ? workspaceRefKey(conversation.runtime.workspaceRef)
            : null,
          conversationId,
          activeRunId: conversation.activeRunId,
        },
      })
      if (!result.ok) showToast(result.message ?? '无法在中间 Tab 打开会话', 'error')
    },
    [executeCommand, showToast],
  )

  /**
   * 空白新标签页自己的登录环境是空的；同站已有登录现场时改在共享该现场的新 Tab 打开，
   * 再关掉这个空白页，避免“新开一个 Tab 就掉登录”。返回 true 表示已接管本次打开。
   */
  const switchBlankTabToSiteLogin = useCallback(
    (url: string): boolean => {
      if (!activeTabId || !showBrowserNewTab || activeTab?.type !== 'browser') return false
      const ownDraftId = activeTab.webResourceDraftRef?.draftId
      if (!ownDraftId) return false
      const reusable = findReusableDraftBinding(activeWorkspaceRef, url, activeTabId)
      if (!reusable || reusable.draftId === ownDraftId) return false
      const blankTabId = activeTabId
      void openDefaultBrowserTab(activeWorkspaceRef, { initialUrl: url, reuseSiteLogin: true })
        .then(() => closeTabWithDraftPolicy(blankTabId))
        .catch((error: unknown) =>
          showToast(error instanceof Error ? error.message : String(error), 'error'),
        )
      return true
    },
    [activeTab, activeTabId, activeWorkspaceRef, showBrowserNewTab, showToast],
  )

  const handleNavigate = useCallback(
    (value: string): void => {
      if (!activeTabId) return
      const url = normalizeBrowserAddress(
        value,
        useSettingsStore.getState().settings.browserSearchEngine ?? 'bing',
      )
      if (!url) return
      if (switchBlankTabToSiteLogin(url)) return
      beginBrowserNavigation(activeTabId, url)
      stopEditingAddress(activeTabId)
      void window.cclinkStudio.browser
        .navigate(activeTabId, url)
        .then(() => completeBrowserNavigation(activeTabId, url))
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error)
          failBrowserNavigation(activeTabId, url, message)
          showToast('网页打开失败，可在页面中重试', 'error')
        })
    },
    [
      activeTabId,
      beginBrowserNavigation,
      completeBrowserNavigation,
      failBrowserNavigation,
      showToast,
      stopEditingAddress,
      switchBlankTabToSiteLogin,
    ],
  )

  const createTab = useCallback(
    async (
      commandId: 'browser.newTab' | 'workbench.newTab' | 'terminal.newTab' | 'desktop.newTab',
    ): Promise<void> => {
      const result = await executeCommand(commandId, { source: 'toolbar' })
      if (!result.ok) {
        showToast(result.message ?? '新建失败，请重试', 'error')
        return
      }
      if (commandId === 'browser.newTab') {
        const active = useTabStore.getState().getActiveTab()
        if (active?.type === 'browser') setAddressFocusRequestTabId(active.id)
      }
    },
    [executeCommand, showToast],
  )
  useEffect(() => {
    useFoldedTabStrip.setState({
      folded: foldStrip,
      handlers: {
        onNewDocument: () => void createTab('workbench.newTab'),
        onNewBrowser: () => void createTab('browser.newTab'),
        onNewDesktop: () => void createTab('desktop.newTab'),
        onNewTerminal: () => void createTab('terminal.newTab'),
      },
    })
  }, [foldStrip, createTab])
  useEffect(() => () => useFoldedTabStrip.setState({ folded: false }), [])

  const handleAddressFocusHandled = useCallback((tabId: string): void => {
    setAddressFocusRequestTabId((requestedTabId) =>
      requestedTabId === tabId ? null : requestedTabId,
    )
  }, [])

  useEffect(() => {
    if (addressFocusRequestTabId && activeTabId !== addressFocusRequestTabId) {
      setAddressFocusRequestTabId(null)
    }
  }, [activeTabId, addressFocusRequestTabId])

  const handleCloseTab = useCallback((tabId: string): void => {
    void closeTabWithDraftPolicy(tabId)
  }, [])

  const handleDetachTab = useCallback(
    (tabId: string): void => {
      void moveBrowserTabFromPointerRelease(tabId).catch((error) => {
        showToast(error instanceof Error ? error.message : String(error), 'error')
      })
    },
    [showToast],
  )

  const handleDetachDragStart = useCallback(
    (tabId: string): void => {
      void beginBrowserTabDetachDrag(tabId).catch((error) => {
        showToast(error instanceof Error ? error.message : String(error), 'error')
      })
    },
    [showToast],
  )

  const handleDetachDragCancel = useCallback((tabId: string): void => {
    void cancelBrowserTabDetachDrag(tabId).catch((error) => {
      console.warn('[Workbench] 取消 Browser Tab 拖出会话失败:', error)
    })
  }, [])

  useEffect(
    () =>
      window.cclinkStudio.workbenchWindow.onTabDetachReleased(({ tabId, dropPoint }) => {
        void moveBrowserTabToNewWindow(tabId, dropPoint).catch((error) => {
          showToast(error instanceof Error ? error.message : String(error), 'error')
        })
      }),
    [showToast],
  )

  const handleShowTabMenu = useCallback(
    async (tabId: string, x: number, y: number, focusReturn: HTMLElement): Promise<void> => {
      let browserPreviewDataUrl: string | null = null
      if (activeTabId && isBrowserTab) {
        try {
          browserPreviewDataUrl = await window.cclinkStudio.browser.capturePage(activeTabId)
        } catch (error) {
          console.warn('[Workbench] 浏览器右键菜单快照失败:', error)
        }
      }
      const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
      if (!tab) return
      showContextMenu({
        target: {
          kind: 'tab',
          workspaceKey: workspaceRefKey(tab.workspaceRef ?? activeWorkspaceRef),
          tabId,
          tabType: tab.type,
        },
        x,
        y,
        focusReturn,
        browserPreviewDataUrl,
      })
    },
    [activeTabId, activeWorkspaceRef, isBrowserTab, showContextMenu],
  )

  const openBrowserUrl = useCallback(
    (url: string): void => {
      // 新标签页自身已经是统一入口创建的草稿时，直接在该草稿内导航；
      // 已保存账号、降级页或其他 Browser Tab 不得被“最近访问”改造成另一个网站。
      if (activeTabId && activeTab?.type === 'browser' && activeTab.webResourceDraftRef) {
        if (switchBlankTabToSiteLogin(url)) return
        window.cclinkStudio.browser.navigate(activeTabId, url)
        return
      }
      void openDefaultBrowserTab(activeWorkspaceRef, { initialUrl: url, reuseSiteLogin: true })
    },
    [activeTab, activeTabId, activeWorkspaceRef, switchBlankTabToSiteLogin],
  )

  const openBrowserAccount = useCallback(
    (accountId: string): void => {
      if (activeWorkspaceRef.kind !== 'local') {
        showToast('请先打开本地工作空间，再打开已保存账号', 'error')
        return
      }
      const blankTabId = showBrowserNewTab ? activeTabId : null
      void resolveAndOpenWebResourceTab(accountId, activeWorkspaceRef)
        .then(() => {
          if (blankTabId) void closeTabWithDraftPolicy(blankTabId)
        })
        .catch((error) =>
          showToast(error instanceof Error ? error.message : String(error), 'error'),
        )
    },
    [activeTabId, activeWorkspaceRef, showBrowserNewTab, showToast],
  )

  const addBrowserAccount = useCallback((): void => {
    if (activeWorkspaceRef.kind !== 'local') {
      showToast('请先打开本地工作空间，再添加账号', 'error')
      return
    }
    const blankTabId = showBrowserNewTab ? activeTabId : null
    void openWebAccountDraftTab(activeWorkspaceRef).then((result) => {
      if (!result.success) {
        showToast(result.error ?? '账号环境创建失败', 'error')
        return
      }
      if (blankTabId) void closeTabWithDraftPolicy(blankTabId)
    })
  }, [activeTabId, activeWorkspaceRef, showBrowserNewTab, showToast])

  return (
    <div
      className="workbench"
      onDragOver={handleConversationDragOver}
      onDragLeave={handleConversationDragLeave}
      onDrop={(event) => void handleConversationDrop(event)}
    >
      <TabBar
        tabBarRef={tabBarRef}
        tabs={tabs}
        activeTabId={activeTabId}
        onActivate={activateTab}
        onClose={handleCloseTab}
        onReorder={reorderTabs}
        onDetachDragStart={handleDetachDragStart}
        onDetachDragCancel={handleDetachDragCancel}
        onDetach={handleDetachTab}
        onNewDocument={() => void createTab('workbench.newTab')}
        onNewBrowser={() => void createTab('browser.newTab')}
        onNewDesktop={() => void createTab('desktop.newTab')}
        onNewTerminal={() => void createTab('terminal.newTab')}
        onShowMenu={(tabId, x, y, focusReturn) => void handleShowTabMenu(tabId, x, y, focusReturn)}
        conversationDropActive={conversationDropActive}
        folded={foldStrip}
        browserControlsSlotRef={showBrowserControlsInStrip ? setBrowserControlsSlot : undefined}
        browserControlsEditing={editingAddressInStrip}
      />

      {/* Markdown editors and browser tabs carry their open-as switch in their own toolbar. */}
      {!(activeTab?.type === 'editor' && isMarkdownPath(activeTab.filePath)) &&
        activeTab?.type !== 'browser' && <ContentPresentationBar tab={activeTab} />}

      {isBrowserTab && activeTabId && (
        <BrowserToolbar
          key={activeTabId}
          tabId={activeTabId}
          tab={activeTab}
          browserState={activeBrowserState}
          autoFocusAddress={addressFocusRequestTabId === activeTabId}
          onAddressFocusHandled={handleAddressFocusHandled}
          onUrlInputChange={setBrowserUrlInput}
          onNavigate={handleNavigate}
          onOpenUrl={openBrowserUrl}
          compact={showBrowserControlsInStrip}
          stripSlot={showBrowserControlsInStrip ? browserControlsSlot : null}
          editingAddress={editingAddressInStrip}
          onStartEditingAddress={() =>
            useBrowserAddressBarStore.getState().startEditing(activeTabId)
          }
          onStopEditingAddress={() => stopEditingAddress(activeTabId)}
        />
      )}

      {isBrowserTab && <ShortcutHelp context={shortcutHelp} inline />}

      {(activeTab?.type === 'company-workspace' || activeTab?.type === 'company-accounts') && (
        <CompanySidebar />
      )}

      {isAndroidTab && <AndroidToolbar />}

      <WorkbenchContent
        activeTab={activeTab}
        isBrowserTab={isBrowserTab}
        showBrowserNewTab={showBrowserNewTab}
        browserNavigation={activeBrowserState?.navigation ?? null}
        onOpenBrowserUrl={openBrowserUrl}
        onOpenBrowserAccount={openBrowserAccount}
        onAddBrowserAccount={addBrowserAccount}
        onRetryBrowserNavigation={handleNavigate}
        onCancelBrowserNavigation={() => {
          if (activeTabId) clearBrowserNavigation(activeTabId)
        }}
        contentRef={contentRef}
      />
    </div>
  )
}
