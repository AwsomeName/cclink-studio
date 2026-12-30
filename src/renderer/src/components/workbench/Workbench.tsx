import { supportsLocalCapture } from '../../features/remote-desktop/desktop-mode'
import { createPortal } from 'react-dom'
import { DesktopTab } from '../../features/remote-desktop/DesktopTab'
import {
  mountedDesktopTabs,
  useDesktopKeepAliveStore,
} from '../../features/remote-desktop/desktop-keep-alive'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { LocalFileBar } from '../../features/local-browse/LocalFileBar'
import { isRegisteredSite } from '@shared/registered-application'
import { belongsToWorkspace } from '../../stores/tab-store'
import { isMarkdownPath } from '../../utils/content-presentation'
import { ContentPresentationBar } from './ContentPresentationBar'
import { useAnyFloatingSurfaceOpen } from '../common/floating-surface-registry'
import {
  useMemo,
  useLayoutEffect,
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import { useAgentStore, useBrowserStore, useTabStore, useWorkspaceStore } from '../../stores'
import { showTabMenu as handleShowTabMenu } from './show-tab-menu'
import { workspaceRefKey } from '@shared/workspace-ref'
import { CompanySidebar } from '../../features/company-workspace/CompanySidebar'
import { AndroidToolbar } from './AndroidToolbar'
import { BrowserToolbar, usesTwoRowBrowserToolbar } from './BrowserToolbar'
import { revealAssetsChat } from '../../features/promotion/asset-library'
import { TabBar, useFoldedTabStrip } from './TabBar'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { WorkbenchContent } from './WorkbenchContent'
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
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useBrowserAddressBarStore } from '../../features/browser/browser-address-bar-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useFsStore } from '../../stores/fs-store'
import { findFileTreeNode } from '../../utils/workspace-tree'
import { openFileTreeNode } from '../sidebar/FileTree'
import type { Tab } from '../../types'
import {
  canLeaveLeftGroup,
  groupOf,
  resolveGroups,
  type GroupSide,
  type ResolvedGroup,
} from '../../features/editor-groups/editor-groups'
import {
  FILE_TREE_DRAG_TYPE,
  focusSide,
  moveTab,
  openToSide,
  resolveCurrentGroups,
  splitRight,
  useEditorGroupsStore,
} from '../../features/editor-groups/editor-groups-store'
import {
  BrowserSnapshot,
  DropOverlay,
  GroupActions,
  GroupSash,
  MIN_GROUP_WIDTH,
  captureForSnapshot,
  type DropZone,
} from '../../features/editor-groups/EditorGroupParts'

// WebContentsView is hidden while a DOM popover is open. Capture before the
// lifecycle effect detaches it, keeping the image local to this document.
function BrowserMenuBackdrop({ tabId }: { tabId: string }): React.ReactElement | null {
  const [image, setImage] = useState<string | null>(null)
  useLayoutEffect(() => {
    let disposed = false
    void window.cclinkStudio.browser
      .capturePage(tabId)
      .then((result) => {
        if (!disposed) setImage(result)
      })
      .catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [tabId])
  return image ? (
    <img src={image} className="browser-context-preview" alt="" draggable={false} />
  ) : null
}

/** Where a drag at (x, y) would land: the right half (split) or another group. */
function dropZoneAt(
  x: number,
  y: number,
  groups: ReturnType<typeof resolveGroups>,
  draggedTab?: Tab,
): DropZone | null {
  const content = document
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>('[data-group-side] .workbench-content')
  if (!content) return null
  const side = content.closest<HTMLElement>('[data-group-side]')?.dataset.groupSide as GroupSide
  const rect = content.getBoundingClientRect()
  if (!groups.split) {
    if (x < rect.left + rect.width / 2) return null
    if (draggedTab && !canLeaveLeftGroup(draggedTab)) return null
    return { kind: 'split', rect }
  }
  if (draggedTab) {
    if (groupOf(groups, draggedTab.id) === side) return null
    if (side === 'right' && !canLeaveLeftGroup(draggedTab)) return null
  }
  return { kind: 'group', side, rect }
}

/** Over another group's Tab strip (not on a Tab): the side of that group. */
function stripSideAt(x: number, y: number): GroupSide | null {
  const bar = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-group-side] .tab-bar')
  return (bar?.closest<HTMLElement>('[data-group-side]')?.dataset.groupSide as GroupSide) ?? null
}

// Keep the portal target stable across group changes. Moving the container preserves
// the noVNC canvas and socket even when the right group disappears during parking.
function DesktopMount({
  tab,
  active,
  destination,
  side,
  focused,
}: {
  tab: Tab
  active: boolean
  destination: React.RefObject<HTMLDivElement | null>
  side: GroupSide
  focused: boolean
}) {
  const [container] = useState(() => {
    const node = document.createElement('div')
    node.className = 'desktop-mount'
    return node
  })
  useLayoutEffect(() => {
    const parent = destination.current
    if (parent && container.parentElement !== parent) parent.appendChild(container)
  })
  useLayoutEffect(() => () => container.remove(), [container])
  return createPortal(
    <div
      style={{ display: 'contents' }}
      onPointerDownCapture={() => {
        if (!focused) focusSide(side)
      }}
    >
      <ErrorBoundary>
        <DesktopTab tab={tab} active={active} />
      </ErrorBoundary>
    </div>,
    container,
  )
}

export function Workbench({
  shortcutHelp = null,
}: {
  shortcutHelp?: ShortcutHelpContext | null
}): React.ReactElement {
  const tabScope = useTabStore((s) => s.tabScope)
  const parked = useDesktopKeepAliveStore((s) => s.parked)
  const allTabs = useTabStore((s) => s.tabs)
  const placements = useWorkbenchWindowStore((s) => s.placements)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const detachedTabs = allTabs.filter(
    (tab) =>
      belongsToWorkspace(tab, workspaceRefKey(activeWorkspaceRef), tabScope) &&
      isDetachedFromMain(placements[tab.id]) &&
      placements[tab.id]?.workspaceKey === workspaceRefKey(activeWorkspaceRef),
  )
  const tabs = allTabs.filter(
    (tab) =>
      belongsToWorkspace(tab, workspaceRefKey(activeWorkspaceRef), tabScope) &&
      !isDetachedFromMain(placements[tab.id]),
  )
  const activeTabId = useTabStore((s) => s.activeTabId)
  const activateTab = useTabStore((s) => s.activateTab)
  const reorderTabs = useTabStore((s) => s.reorderTabs)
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
    tabScope === undefined &&
    !detachedTabs.length &&
    tabs.length === 1 &&
    tabs[0].type === 'workspace-home' &&
    activeWorkspaceRef.kind === 'local' &&
    activeWorkspaceRef.path === personalPath
  const [conversationDropActive, setConversationDropActive] = useState(false)
  const workspaceKey = tabScope ?? workspaceRefKey(activeWorkspaceRef) ?? 'global'
  const groupLayout = useEditorGroupsStore((s) => s.layouts[workspaceKey])
  const groups = resolveGroups(tabs, activeTabId, groupLayout)
  const groupsRef = useRef<HTMLDivElement>(null)
  const otherContentRef = useRef<HTMLDivElement>(null)
  const otherTabBarRef = useRef<HTMLDivElement>(null)
  const [dropZone, setDropZone] = useState<DropZone | null>(null)
  const addressFocusRequestTabId = useTabStore((s) => s.addressFocusRequestTabId)
  const clearAddressFocusRequest = useTabStore((s) => s.clearAddressFocusRequest)

  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const isBrowserTab = activeTab?.type === 'browser'
  const isAndroidTab = activeTab?.type === 'android'
  const activeBrowserState = activeTabId ? browserTabs[activeTabId] : undefined
  const showBrowserNewTab =
    isBrowserTab &&
    !activeBrowserState?.navigation &&
    isBrowserNewTabUrl(activeBrowserState?.url ?? activeTab?.initialUrl)

  // 设置项沿用旧键名：开启 = 紧凑工具栏（导航与网站名并入标签行），关闭 = 独立完整地址栏。
  const settingsLoading = useSettingsStore((s) => s.loading)
  const browserAddressBarAutoHide = useSettingsStore((s) => s.settings.browserAddressBarAutoHide)
  const tabTwoRowsNoticePending = useSettingsStore((s) => s.settings.tabTwoRowsNoticePending)
  const updateSettings = useSettingsStore((s) => s.updateSettings)
  const tabTwoRowsNoticedRef = useRef(false)
  useEffect(() => {
    if (settingsLoading || !tabTwoRowsNoticePending || tabTwoRowsNoticedRef.current) return
    tabTwoRowsNoticedRef.current = true
    showToast('网址和网页按钮改为单独一行了，可在设置里改回', 'info', { durationMs: 10_000 })
    void updateSettings({ tabTwoRowsNoticePending: false })
  }, [settingsLoading, showToast, tabTwoRowsNoticePending, updateSettings])
  const editingAddressTabId = useBrowserAddressBarStore((s) => s.editingTabId)
  const stopEditingAddress = useBrowserAddressBarStore((s) => s.stopEditing)
  const [browserControlsSlot, setBrowserControlsSlot] = useState<HTMLDivElement | null>(null)
  const taskActive = useBrowserTaskStore(
    (state) =>
      activeTabId &&
      Object.values(state.tasks).some(
        (task) =>
          task.tabId === activeTabId && (task.status === 'running' || task.status === 'paused'),
      ),
  )
  const floatingOpen = useAnyFloatingSurfaceOpen()
  const [toolbarWidth, setToolbarWidth] = useState(0)
  useEffect(() => {
    const el = groupsRef.current
    if (!browserAddressBarAutoHide || !el) return
    const observer = new ResizeObserver(([entry]) => setToolbarWidth(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [browserAddressBarAutoHide])
  const twoRow =
    usesTwoRowBrowserToolbar(browserAddressBarAutoHide, groups.split) ||
    toolbarWidth < (taskActive ? 860 : 700)
  const showBrowserControlsInStrip = isBrowserTab && !twoRow
  const editingAddressInStrip =
    showBrowserControlsInStrip &&
    editingAddressTabId !== null &&
    editingAddressTabId === activeTabId

  // 切换或切回浏览器标签时结束网址编辑；编辑只对当前这一次查看有效。
  useEffect(() => {
    useBrowserAddressBarStore.getState().stopAllEditing()
  }, [activeTabId])

  useWorkbenchBounds(contentRef, tabBarRef, groups.split ? groups.focused : 'single')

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
      const dropSide = (event.target as Element | null)?.closest<HTMLElement>('[data-group-side]')
        ?.dataset.groupSide as GroupSide | undefined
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
      else if (dropSide && resolveCurrentGroups().split) {
        const opened = useTabStore.getState().activeTabId
        if (opened) moveTab(opened, dropSide)
      }
    },
    [executeCommand, showToast],
  )

  // Only an empty page may be replaced. Never move a live form or task to a different partition.
  const navigateBrowser = useCallback(
    async (url: string): Promise<void> => {
      if (!activeTabId) return
      if (showBrowserNewTab && activeTab?.webResourceDraftRef && /^https?:\/\//i.test(url)) {
        const opened = await openDefaultBrowserTab(activeWorkspaceRef, {
          initialUrl: url,
          blankTabId: activeTabId,
        })
        if (!opened.tabId) return
        if (opened.tabId !== activeTabId) {
          await closeTabWithDraftPolicy(activeTabId)
          return
        }
      }
      beginBrowserNavigation(activeTabId, url)
      const submitted = useBrowserStore.getState().tabs[activeTabId]?.navigation
      const current = () =>
        submitted && useBrowserStore.getState().tabs[activeTabId]?.navigation === submitted
      stopEditingAddress(activeTabId)
      void window.cclinkStudio.browser
        .navigate(activeTabId, url)
        .then(() => {
          if (current()) completeBrowserNavigation(activeTabId, url)
        })
        .catch((error) => {
          if (!current()) return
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
      showBrowserNewTab,
      activeTab,
      activeWorkspaceRef,
    ],
  )

  const handleNavigate = useCallback(
    (value: string): void => {
      const url = normalizeBrowserAddress(
        value,
        useSettingsStore.getState().settings.browserSearchEngine ?? 'bing',
      )
      if (url) void navigateBrowser(url)
    },
    [navigateBrowser],
  )

  const createTab = useCallback(
    async (
      commandId:
        | 'file.openLocal'
        | 'folder.browseLocal'
        | 'browser.newTab'
        | 'editor.newMarkdown'
        | 'workbench.newTab'
        | 'terminal.newTab'
        | 'desktop.newTab',
    ): Promise<void> => {
      const result = await executeCommand(commandId, { source: 'toolbar' })
      if (!result.ok) {
        showToast(result.message ?? '新建失败，请重试', 'error')
        return
      }
      if (commandId === 'browser.newTab') {
        const active = useTabStore.getState().getActiveTab()
        if (active?.type === 'browser') useTabStore.getState().requestAddressFocus(active.id)
      }
    },
    [executeCommand, showToast],
  )
  const createHandlers = useMemo(
    () => ({
      onOpenLocalFile: () => void createTab('file.openLocal'),
      onBrowseLocalFolder: () => void createTab('folder.browseLocal'),
      onNewDocument: () => void createTab('editor.newMarkdown'),
      onNewBrowser: () => void createTab('browser.newTab'),
      onNewDesktop: () => void createTab('desktop.newTab'),
      onNewTerminal: () => void createTab('terminal.newTab'),
    }),
    [createTab],
  )
  useEffect(() => {
    useFoldedTabStrip.setState({
      folded: foldStrip,
      handlers: createHandlers,
    })
  }, [foldStrip, createHandlers])
  useEffect(() => () => useFoldedTabStrip.setState({ folded: false }), [])

  const handleAddressFocusHandled = useCallback(
    (tabId: string): void => {
      clearAddressFocusRequest(tabId)
    },
    [clearAddressFocusRequest],
  )

  useEffect(() => {
    if (addressFocusRequestTabId && activeTabId !== addressFocusRequestTabId) {
      clearAddressFocusRequest(addressFocusRequestTabId)
    }
  }, [activeTabId, addressFocusRequestTabId, clearAddressFocusRequest])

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

  const openBrowserUrl = useCallback(
    (url: string): void => {
      // 仅空白页可接管导航，历史入口不改写现有页面的绑定。
      if (showBrowserNewTab && activeTab?.webResourceDraftRef) {
        void navigateBrowser(url)
        return
      }
      void openDefaultBrowserTab(activeWorkspaceRef, { initialUrl: url, reuseSiteLogin: true })
    },
    [activeTab, showBrowserNewTab, activeWorkspaceRef, navigateBrowser],
  )

  const openBrowserAccount = useCallback(
    (accountId: string): void => {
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
    const blankTabId = showBrowserNewTab ? activeTabId : null
    void openWebAccountDraftTab(activeWorkspaceRef).then((result) => {
      if (!result.success) {
        showToast(result.error ?? '账号环境创建失败', 'error')
        return
      }
      if (blankTabId) void closeTabWithDraftPolicy(blankTabId)
    })
  }, [activeTabId, activeWorkspaceRef, showBrowserNewTab, showToast])

  // ---- editor groups -------------------------------------------------------------

  const handleReorder = useCallback(
    (fromId: string, toId: string): void => {
      const current = resolveCurrentGroups()
      if (current.split) {
        const target = groupOf(current, toId)
        if (target && groupOf(current, fromId) !== target && !moveTab(fromId, target)) return
      }
      reorderTabs(fromId, toId)
    },
    [reorderTabs],
  )

  const handleTabDragPoint = useCallback((tabId: string, x: number, y: number): void => {
    const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
    setDropZone(dropZoneAt(x, y, resolveCurrentGroups(), tab))
  }, [])

  const handleTabDropOutside = useCallback((tabId: string, x: number, y: number): boolean => {
    const current = resolveCurrentGroups()
    const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
    if (!tab) return false
    const strip = stripSideAt(x, y)
    if (strip && current.split && groupOf(current, tabId) !== strip) return moveTab(tabId, strip)
    const zone = dropZoneAt(x, y, current, tab)
    if (!zone) return false
    return moveTab(tabId, zone.kind === 'split' ? 'right' : zone.side)
  }, [])

  // A file dragged into an editor or a text box keeps doing what it did (insert its path).
  const isFileDrag = (event: DragEvent<HTMLDivElement>): boolean =>
    event.dataTransfer.types.includes(FILE_TREE_DRAG_TYPE) &&
    !event.defaultPrevented &&
    !(
      event.target instanceof Element &&
      event.target.closest('[contenteditable="true"], textarea, input')
    )

  const handleFileDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropZone(dropZoneAt(event.clientX, event.clientY, resolveCurrentGroups()))
  }

  const handleFileDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    setDropZone(null)
    const path = event.dataTransfer.getData(FILE_TREE_DRAG_TYPE)
    const fs = useFsStore.getState()
    const node = path ? findFileTreeNode(fs.tree, path) : undefined
    if (!node) {
      showToast('文件已不存在', 'error')
      return
    }
    const open = () => openFileTreeNode(node, fs.workspacePath)
    const zone = dropZoneAt(event.clientX, event.clientY, resolveCurrentGroups())
    if (zone?.kind === 'split') return void openToSide(open)
    void open().then((opened) => {
      if (zone?.kind === 'group' && opened && useTabStore.getState().activeTabId === opened)
        moveTab(opened, zone.side)
    })
  }

  const renderGroup = (group: ResolvedGroup): React.ReactElement => {
    const focused = !groups.split || groups.focused === group.side
    const current = group.current
    const currentIsBrowser = current?.type === 'browser'
    const ensureGroupFocused = (): void => {
      if (!focused) focusSide(group.side)
    }
    // Reapply the drag minimum on resize without overwriting the preferred split ratio.
    const splitStyle = groups.split
      ? {
          flex: `${group.side === 'left' ? groups.ratio : 1 - groups.ratio} 1 0`,
          minWidth: `min(${MIN_GROUP_WIDTH}px, calc((100% - var(--group-sash-width)) / 2))`,
        }
      : undefined
    return (
      <div
        key={group.side}
        className={`editor-group${focused ? ' focused' : ''}`}
        data-group-side={group.side}
        data-testid={`editor-group-${group.side}`}
        style={splitStyle}
        onPointerDownCapture={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[data-agent-action="captureActiveTab"]')
          )
            return
          if (!focused) focusSide(group.side)
        }}
        onPointerEnter={() => {
          // About to leave a live web page for this group: keep a fresh picture of it.
          if (!focused && isBrowserTab && activeTabId) captureForSnapshot(activeTabId)
        }}
      >
        <TabBar
          tabBarRef={focused ? tabBarRef : otherTabBarRef}
          desktopEntry={
            tabScope !== undefined || (groups.split && group.side !== 'right')
              ? null
              : activeWorkspaceRef.kind === 'remote'
                ? 'remote'
                : supportsLocalCapture({ workspaceRef: activeWorkspaceRef, tabScope })
                  ? 'local'
                  : null
          }
          tabs={group.tabs}
          detachedTabs={group.side === 'left' ? detachedTabs : []}
          activeTabId={current?.id ?? null}
          onActivate={(id) => {
            activateTab(id)
            revealAssetsChat(id)
          }}
          onClose={handleCloseTab}
          onReorder={handleReorder}
          onDetachDragStart={handleDetachDragStart}
          onDetachDragCancel={handleDetachDragCancel}
          onDetach={handleDetachTab}
          {...createHandlers}
          onFocusGroup={ensureGroupFocused}
          onShowMenu={(tabId, x, y, focusReturn) =>
            void handleShowTabMenu(tabId, x, y, focusReturn)
          }
          conversationDropActive={conversationDropActive && focused}
          folded={!groups.split && foldStrip}
          browserControlsSlotRef={
            focused && showBrowserControlsInStrip ? setBrowserControlsSlot : undefined
          }
          browserControlsEditing={focused && editingAddressInStrip}
          inactive={!focused}
          groupActions={
            <GroupActions
              split={groups.split}
              canSplit={
                !groups.split &&
                group.side === 'left' &&
                Boolean(current && canLeaveLeftGroup(current))
              }
              disabledReason={!current ? '标签页已关闭' : '项目首页和固定标签不能拆分'}
              onSplit={() => {
                if (current) splitRight(current.id)
              }}
              onJoin={() => {
                void executeCommand('workbench.joinGroups', { source: 'toolbar' })
              }}
            />
          }
          onDragPoint={handleTabDragPoint}
          onDragEnd={() => setDropZone(null)}
          onDropOutsideTabs={handleTabDropOutside}
        />

        {/* Markdown editors and browser tabs carry their open-as switch in their own toolbar. */}
        {!(current?.type === 'editor' && isMarkdownPath(current.filePath)) &&
          !currentIsBrowser &&
          current?.type !== 'remote-file' && <ContentPresentationBar tab={current} />}

        {/* 分栏时未聚焦的一组也有本页栏；在它上面按下会先聚焦该组，再执行按钮。 */}
        {currentIsBrowser && current && !isRegisteredSite(current.initialUrl) && (
          <BrowserToolbar
            key={current.id}
            tabId={current.id}
            tab={current}
            browserState={browserTabs[current.id]}
            autoFocusAddress={focused && addressFocusRequestTabId === current.id}
            onAddressFocusHandled={handleAddressFocusHandled}
            onUrlInputChange={setBrowserUrlInput}
            onNavigate={handleNavigate}
            onOpenUrl={openBrowserUrl}
            compact={focused && showBrowserControlsInStrip}
            stripSlot={focused && showBrowserControlsInStrip ? browserControlsSlot : null}
            editingAddress={focused && editingAddressInStrip}
            onStartEditingAddress={() =>
              useBrowserAddressBarStore.getState().startEditing(current.id)
            }
            onStopEditingAddress={() => stopEditingAddress(current.id)}
          />
        )}

        {focused && isBrowserTab && <ShortcutHelp context={shortcutHelp} inline />}

        {focused &&
          (activeTab?.type === 'company-workspace' || activeTab?.type === 'company-accounts') && (
            <CompanySidebar />
          )}

        {focused && isAndroidTab && <AndroidToolbar />}

        {current?.localExternal && current.filePath && (
          <LocalFileBar
            key={`local-file:${current.id}`}
            path={current.filePath}
            matched={current.matchedLocalRoot}
            editable={current.type === 'editor'}
            remote={current.workspaceRef?.kind === 'remote'}
          />
        )}
        <WorkbenchContent
          activeTab={current}
          isBrowserTab={focused && isBrowserTab}
          showBrowserNewTab={focused && showBrowserNewTab}
          browserNavigation={focused ? (activeBrowserState?.navigation ?? null) : null}
          onOpenBrowserUrl={openBrowserUrl}
          onOpenBrowserAccount={openBrowserAccount}
          onAddBrowserAccount={addBrowserAccount}
          onRetryBrowserNavigation={handleNavigate}
          onCancelBrowserNavigation={() => {
            if (activeTabId) clearBrowserNavigation(activeTabId)
          }}
          contentRef={focused ? contentRef : otherContentRef}
          groupTabs={groups.split ? group.tabs : undefined}
          overlay={
            !focused && currentIsBrowser && current ? (
              <BrowserSnapshot tabId={current.id} title={current.title} />
            ) : focused &&
              currentIsBrowser &&
              current &&
              floatingOpen &&
              !showBrowserNewTab &&
              !activeBrowserState?.navigation ? (
              <BrowserMenuBackdrop key={current.id + activeBrowserState?.url} tabId={current.id} />
            ) : null
          }
        />
      </div>
    )
  }

  const groupList: ResolvedGroup[] = groups.split
    ? [groups.left, groups.right]
    : [{ side: 'left', tabs, current: activeTab }]

  return (
    <div
      className="workbench"
      onDragOver={(event) => {
        if (isFileDrag(event)) handleFileDragOver(event)
        else {
          if (event.dataTransfer.types.includes(FILE_TREE_DRAG_TYPE)) setDropZone(null)
          handleConversationDragOver(event)
        }
      }}
      onDragLeave={(event) => {
        if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget as Node))
          setDropZone(null)
        handleConversationDragLeave(event)
      }}
      onDrop={(event) => {
        if (isFileDrag(event)) handleFileDrop(event)
        else void handleConversationDrop(event)
      }}
    >
      <div
        ref={groupsRef}
        className={`editor-groups${groups.split ? ' split' : ' single'}`}
        data-testid="editor-groups"
      >
        {renderGroup(groupList[0])}
        {groups.split && <GroupSash containerRef={groupsRef} />}
        {groups.split && renderGroup(groupList[1])}
        {mountedDesktopTabs(tabs, parked).map((tab) => {
          const group =
            groupList.find((item) => item.tabs.some((candidate) => candidate.id === tab.id)) ??
            groupList[0]
          const focused = !groups.split || groups.focused === group.side
          return (
            <DesktopMount
              key={tab.id}
              tab={tab}
              active={group.current?.id === tab.id}
              side={group.side}
              focused={focused}
              destination={focused ? contentRef : otherContentRef}
            />
          )
        })}
        <DropOverlay zone={dropZone} hostRef={groupsRef} />
      </div>
    </div>
  )
}
