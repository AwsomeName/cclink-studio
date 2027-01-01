import { companyProductId } from '@shared/backend-hosting'
import { ProductDot } from '../../features/company-workspace/ProductDot'
import { supportsLocalCapture } from '../../features/remote-desktop/desktop-mode'
import { LocalDesktopLaunchButton } from '../../features/remote-desktop/DesktopLaunchButton'
import { hasLocalFileDrag } from '../../features/local-browse/local-file-drag'
import { create } from 'zustand'
import { useUIStore } from '../../stores/ui-store'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { Tab } from '../../types'
import { hostIdFromScope } from '@shared/hosts'
import { HostTabActions } from '../../features/hosts/HostTabActions'
import { IconClose, IconPageAudio } from '../common/Icons'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import { isContextMenuKeyboardEvent } from '../../features/context-actions/context-menu-trigger'
import { hasExceededTabDragThreshold, shouldRequestTabDetach } from './tab-detach-drag'
import { projectDesktopTarget } from '../../features/remote-desktop/open-host-desktop'
import { RemoteDesktopLaunchButton } from '../../features/remote-desktop/RemoteDesktopLaunchButton'
import { RemoteDesktopTabControls } from '../../features/remote-desktop/desktop-controls'
import { useWebAccountLabels } from '../../features/tab-identity/TabIdentityIcon'
import {
  isDesktopSessionLive,
  useDesktopSessionStore,
} from '../../features/remote-desktop/desktop-session-store'
import { TabOverflowMenu, WorkbenchTabIcon } from './TabOverflowMenu'
import { measureTabOverflow, scrollTabsOnWheel, shouldKeepActiveTab } from './tab-strip-overflow'
import { TabCreateMenu, type TabCreateHandlers } from './TabCreateMenu'
import { buildTabDisplayLabels } from './tab-labels'
import { useAgentStore } from '../../stores/agent-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCodexHostSessionStore } from '../../features/codexhost-workspace/codexhost-session-store'
import { hostTabMounts } from '../../features/codexhost-workspace/codexhost-terminal-target'
import { TabMuteButton } from '../../features/browser-audio/BrowserAudio'
import { playingTabs, useBrowserAudioStore } from '../../features/browser-audio/browser-audio-store'
import { tabMounts } from '../../features/agent-conversations/tab-mounts'

function getPointerDropTabId(clientX: number, clientY: number): string | null {
  if (clientX < 0 || clientY < 0 || clientX >= window.innerWidth || clientY >= window.innerHeight) {
    return null
  }
  const tab = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>('[data-workbench-tab-id]')
  return tab?.dataset.homeTab ? null : (tab?.dataset.workbenchTabId ?? null)
}

/** 项目管理的两个入口页：固定后也要显示文字，否则首页和项目只剩图标。 */
function hubEntryLabel(tab: Tab): string | null {
  if (tab.type === 'workspace-home' && hostIdFromScope(tab.tabScope) !== undefined) return tab.title
  const route = tab.hubPath?.at(-1)
  if (tab.type === 'workspace-home' && route === 'home') return '首页'
  if (tab.type === 'project-hub' && route === 'journal') return '项目'
  return null
}

/** 固定标签中需要显示文字的宽度；null 表示只显示图标。 */
function pinnedLabelWidth(tab: Tab): number | null {
  if (companyProductId(tab.hostingTarget) || tab.dashboard) return 120
  if (tab.type === 'project-document') return 120
  if (hostIdFromScope(tab.tabScope) !== undefined && tab.type === 'workspace-home') return 160
  return hubEntryLabel(tab) ? 72 : null
}

interface TabBarProps {
  tabBarRef: RefObject<HTMLDivElement | null>
  detachedTabs?: Tab[]
  tabs: Tab[]
  activeTabId: string | null
  onActivate: (tabId: string) => void
  onClose: (tabId: string) => void
  onReorder: (fromId: string, toId: string) => void
  onDetachDragStart: (tabId: string) => void
  onDetachDragCancel: (tabId: string) => void
  onDetach: (tabId: string) => void
  onNewDocument: () => void
  onNewBrowser: () => void
  onNewDesktop: () => void
  onOpenLocalFile: () => void
  onBrowseLocalFolder: () => void
  onNewTerminal: () => void
  onShowMenu: (tabId: string, x: number, y: number, focusReturn: HTMLElement) => void
  conversationDropActive: boolean
  /** Only My Space's home tab is open: the strip folds away (its buttons move to the page). */
  folded?: boolean
  /** 紧凑浏览器工具栏挂载点：当前浏览器标签的后退 / 刷新 / 网站名由 BrowserToolbar 渲染进来。 */
  browserControlsSlotRef?: (element: HTMLDivElement | null) => void
  /** 正在标签行内编辑网址：挂载点加宽，标签区让出空间。 */
  browserControlsEditing?: boolean
  /** 分栏时仅最右侧显示常驻桌面入口，两侧的「＋」菜单都按工作空间选择模式。 */
  desktopEntry?: 'local' | 'remote' | null
  /** 是否在切页栏显示「＋」新建按钮（分栏时每组都显示）。 */
  showCreateActions?: boolean
  /** 点击该组「＋」前先聚焦该组，确保新标签落在本组。 */
  onFocusGroup?: () => void
  /** 右侧分栏 / 合并分栏按钮。 */
  groupActions?: React.ReactNode
  /** Split view: this group does not have focus; its current Tab is shown but not highlighted. */
  inactive?: boolean
  /** A Tab being dragged is over (x, y); null when the drag ends. */
  onDragPoint?: (tabId: string, x: number, y: number) => void
  onDragEnd?: () => void
  /** A Tab was released outside every Tab; return true when the drop was used (no detach). */
  onDropOutsideTabs?: (tabId: string, x: number, y: number) => boolean
}

import { useDriveStatus } from '../../features/cloud-storage/cloud-storage-store'
function DriveCount() {
  const count = useDriveStatus()?.activeCount
  return count ? ' · ' + count : null
}
export function TabBar({
  detachedTabs = [],
  tabBarRef,
  tabs,
  activeTabId,
  onActivate,
  onClose,
  onReorder,
  onDetachDragStart,
  onDetachDragCancel,
  onDetach,
  onNewDocument,
  onNewBrowser,
  onNewDesktop,
  onOpenLocalFile,
  onBrowseLocalFolder,
  onNewTerminal,
  onShowMenu,
  conversationDropActive,
  folded,
  browserControlsSlotRef,
  browserControlsEditing = false,
  desktopEntry,
  showCreateActions = true,
  onFocusGroup,
  groupActions,
  inactive = false,
  onDragPoint,
  onDragEnd,
  onDropOutsideTabs,
}: TabBarProps): React.ReactElement {
  const setAgentMode = useUIStore((state) => state.setAgentPanelMode)
  const tabScope = useTabStore((state) => state.tabScope)
  const hostId = hostIdFromScope(tabScope)
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const layout = inactive ? undefined : activeTab?.workbenchLayout
  useEffect(() => {
    if (layout === 'focus' || layout === 'standard')
      setAgentMode(layout === 'focus' ? 'hidden' : 'right', 'user')
  }, [activeTabId, layout, setAgentMode])
  const browserTasks = useBrowserTaskStore((state) => state.tasks)
  const taskByTab = useMemo(
    () =>
      new Map(
        Object.values(browserTasks)
          .filter((task) => task.status === 'running' || task.status === 'paused')
          .map((task) => [task.tabId, task]),
      ),
    [browserTasks],
  )
  const browserTabs = useBrowserStore((state) => state.tabs)
  const audioTabs = useBrowserAudioStore((state) => state.tabs)
  const audioByTab = useMemo(
    () => new Map(playingTabs(audioTabs).map((tab) => [tab.tabId, tab])),
    [audioTabs],
  )
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [widthLock, setWidthLock] = useState<{
    widthsById: Record<string, number>
    fallbackWidth: number
  } | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const overflowButtonRef = useRef<HTMLButtonElement>(null)
  const [overflow, setOverflow] = useState({ count: 0, after: false, hiddenIds: '' })
  const hasOverflow = overflow.count > 0
  const pinned = tabs.filter((tab) => tab.pinned)
  const desktopSessions = useDesktopSessionStore((state) => state.sessions)
  const accountLabels = useWebAccountLabels(tabs)
  const isLiveDesktop = (tab: Tab): boolean =>
    tab.type === 'remote-desktop' && isDesktopSessionLive(desktopSessions[tab.id])
  const ordinary = tabs.filter((tab) => !tab.pinned)
  const shellRef = useRef<HTMLDivElement>(null)
  const [detachedButtonWidth, setDetachedButtonWidth] = useState(0)
  const [shellWidth, setShellWidth] = useState(Infinity)

  const companyHome = useWorkspaceStore((s) => s.settingsSnapshot?.settings.type === 'company')
  const displayLabels = useMemo(
    () => buildTabDisplayLabels([...tabs, ...detachedTabs], browserTabs),
    [tabs, detachedTabs, browserTabs],
  )
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  // A string keeps the strip from re-rendering while a conversation streams.
  const hostRef =
    workspaceRef.kind === 'remote' && workspaceRef.transport === 'codexhost' ? workspaceRef : null
  const mountTitles = (getMounts: (tab: Tab) => { title: string }[]) =>
    JSON.stringify(
      tabs.flatMap((tab) => {
        const titles = getMounts(tab).map((item) => item.title)
        return titles.length ? [[tab.id, titles]] : []
      }),
    )
  const localMountKey = useAgentStore((state) =>
    hostRef
      ? null
      : mountTitles((tab) =>
          tabMounts(
            tab,
            state.conversations,
            workspaceRef,
            state.conversations[state.activeConversationId]?.hubSource,
          ),
        ),
  )
  const hostMountKey = useCodexHostSessionStore((state) =>
    hostRef ? mountTitles((tab) => hostTabMounts(state, tab, hostRef)) : null,
  )
  const mountKey = localMountKey ?? hostMountKey ?? '[]'
  const mountedIn = useMemo(() => new Map<string, string[]>(JSON.parse(mountKey)), [mountKey])
  const tabTitle = useCallback(
    (tab: Tab): string =>
      companyHome && tab.type === 'workspace-home'
        ? '总览'
        : (hubEntryLabel(tab) ?? displayLabels[tab.id] ?? tab.title),
    [displayLabels, companyHome],
  )

  useEffect(() => {
    if (ordinary.length === 0 && widthLock) {
      setWidthLock(null)
    }
  }, [ordinary.length, widthLock])

  const captureWidthLock = useCallback((): void => {
    const strip = stripRef.current
    if (!strip) return
    const widthsById: Record<string, number> = {}
    let inactiveSample: number | null = null
    let anySample: number | null = null
    for (const child of Array.from(strip.children)) {
      if (!(child instanceof HTMLElement)) continue
      const id = child.dataset.workbenchTabId
      if (!id) continue
      const width = Math.round(child.getBoundingClientRect().width)
      if (width <= 0) continue
      widthsById[id] = width
      if (anySample === null) anySample = width
      if (inactiveSample === null && !child.classList.contains('active')) {
        inactiveSample = width
      }
    }
    if (anySample === null) return
    setWidthLock((current) => ({
      widthsById: current ? { ...widthsById, ...current.widthsById } : widthsById,
      fallbackWidth: current?.fallbackWidth ?? inactiveSample ?? anySample,
    }))
  }, [])

  const closeFromStrip = useCallback(
    (tabId: string): void => {
      captureWidthLock()
      onClose(tabId)
    },
    [captureWidthLock, onClose],
  )

  useLayoutEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const measure = (): void => {
      setShellWidth(shell.clientWidth)
      setDetachedButtonWidth(overflowButtonRef.current?.offsetWidth ?? 0)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(shell)
    if (overflowButtonRef.current) observer.observe(overflowButtonRef.current)
    return () => observer.disconnect()
  }, [detachedTabs.length])
  // Reserve space for an ordinary tab, the + create button, and the overflow menu in a narrow group.
  const compactDesktop = shellWidth < 560
  const slots = Math.max(
    1,
    Math.floor(
      (shellWidth -
        (hostId && showCreateActions ? (compactDesktop ? 76 : 420) : 0) -
        (desktopEntry ? (compactDesktop ? 32 : desktopEntry === 'local' ? 64 : 92) : 0) -
        (detachedTabs.length ? detachedButtonWidth : 0) -
        (ordinary.length ? 170 : 36)) /
        40,
    ),
  )
  // On a pins-only strip both overflow controls share the pin budget.
  const visiblePinSlots = slots - (ordinary.length ? 1 : 2)
  // Work tabs and the project hub entries keep a visible name; each slot is 40px.
  const pinCost = (tab: Tab) => Math.ceil((pinnedLabelWidth(tab) ?? 40) / 40)
  let budget =
    pinned.reduce((n, t) => n + pinCost(t), 0) > slots ? Math.max(1, visiblePinSlots) : slots
  const visiblePins: Tab[] = []
  for (const pin of pinned) {
    if (visiblePins.length && budget < pinCost(pin)) break
    visiblePins.push(pin)
    budget -= pinCost(pin)
  }
  const extraPins = pinned.slice(visiblePins.length)
  const activeExtraPin = extraPins.find((tab) => tab.id === activeTabId)
  const tabOrderKey = JSON.stringify(ordinary.map((tab) => tab.id))

  // Overflow and pin layout changes can recreate the observer without changing tabs.
  const scrollState = useRef({ keepActive: true, left: 0 })
  useLayoutEffect(() => {
    scrollState.current = { keepActive: true, left: stripRef.current?.scrollLeft ?? 0 }
  }, [activeTabId, tabOrderKey])

  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const state = scrollState.current
    const activeVisible = (): boolean => {
      const box = strip.getBoundingClientRect()
      const active = strip.querySelector('.tab.active')?.getBoundingClientRect()
      return Boolean(active && active.left >= box.left - 1 && active.right <= box.right + 1)
    }
    const update = (): void => {
      const inactiveChild = Array.from(strip.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && !child.classList.contains('active'),
      )
      strip.classList.toggle(
        'tight',
        Boolean(inactiveChild && inactiveChild.getBoundingClientRect().width < 120),
      )
      strip.classList.toggle('fade-left', strip.scrollLeft > 1)
      const box = strip.getBoundingClientRect()
      const next = {
        ...measureTabOverflow(
          Array.from(strip.children, (tab) => tab.getBoundingClientRect()),
          box,
          detachedTabs.length ? 0 : (overflowButtonRef.current?.offsetWidth ?? 0),
          extraPins.length,
        ),
        hiddenIds: Array.from(strip.children)
          .filter((tab) => {
            const { left, right } = tab.getBoundingClientRect()
            return left < box.left - 1 || right > box.right + 1
          })
          .map((tab) => (tab as HTMLElement).dataset.workbenchTabId)
          .join('\n'),
      }
      setOverflow((current) =>
        current.count === next.count &&
        current.after === next.after &&
        current.hiddenIds === next.hiddenIds
          ? current
          : next,
      )
    }
    const revealActive = (): void => {
      const active = Array.from(
        strip.querySelectorAll<HTMLElement>('[data-workbench-tab-id]'),
      ).find((element) => element.dataset.workbenchTabId === activeTabId)
      if (active) {
        const tabBounds = active.getBoundingClientRect()
        const stripBounds = strip.getBoundingClientRect()
        if (
          tabBounds.left < stripBounds.left ||
          tabBounds.width > stripBounds.right - stripBounds.left
        ) {
          strip.scrollLeft += tabBounds.left - stripBounds.left
        } else if (tabBounds.right > stripBounds.right) {
          strip.scrollLeft += tabBounds.right - stripBounds.right
        }
      }
    }
    // Either callback can observe a user scroll first. Record our own reveal immediately.
    const trackScroll = (): void => {
      if (strip.scrollLeft === state.left) return
      state.keepActive = shouldKeepActiveTab(state.keepActive, state.left, strip, activeVisible())
      state.left = strip.scrollLeft
    }
    const restoreVisibility = (): void => {
      trackScroll()
      if (state.keepActive) revealActive()
      state.left = strip.scrollLeft
    }
    restoreVisibility()
    update()
    const bar = strip.closest('.tab-bar')
    let barWidth = bar?.clientWidth
    let stripWidth = strip.clientWidth
    const observer = new ResizeObserver(() => {
      const barResized = bar?.clientWidth !== barWidth
      if (barResized) {
        barWidth = bar?.clientWidth
        setWidthLock(null)
      }
      if (barResized || stripWidth !== strip.clientWidth) restoreVisibility()
      stripWidth = strip.clientWidth
      update()
    })
    if (bar) observer.observe(bar)
    observer.observe(strip)
    for (const child of strip.children) observer.observe(child)
    const handleWheel = (event: WheelEvent): void => scrollTabsOnWheel(strip, event)
    strip.addEventListener('wheel', handleWheel, { passive: false })
    const handleScroll = (): void => {
      trackScroll()
      update()
    }
    strip.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      observer.disconnect()
      strip.removeEventListener('scroll', handleScroll)
      strip.removeEventListener('wheel', handleWheel)
    }
  }, [activeTabId, tabOrderKey, extraPins.length, hasOverflow, detachedTabs.length])

  const pointerDragRef = useRef<{
    tab: Tab
    pointerId: number
    startX: number
    startY: number
    dragging: boolean
    cancelled: boolean
    captureElement: HTMLElement
  } | null>(null)
  const suppressClickTabIdRef = useRef<string | null>(null)

  const resetPointerDrag = useCallback((): void => {
    pointerDragRef.current = null
    setDraggingId(null)
    setDragOverId(null)
  }, [])

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, tab: Tab): void => {
      if (
        tab.type === 'workspace-home' ||
        event.button !== 0 ||
        (event.target as Element).closest('.tab-close, .page-audio-button')
      )
        return
      pointerDragRef.current = {
        tab,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        dragging: false,
        cancelled: false,
        captureElement: event.currentTarget,
      }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [],
  )

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const drag = pointerDragRef.current
      if (!drag || drag.pointerId !== event.pointerId || drag.cancelled) return
      if (
        !drag.dragging &&
        !hasExceededTabDragThreshold(
          { x: drag.startX, y: drag.startY },
          { x: event.clientX, y: event.clientY },
        )
      ) {
        return
      }
      if (!drag.dragging) {
        drag.dragging = true
        setDraggingId(drag.tab.id)
        if (drag.tab.type === 'browser') onDetachDragStart(drag.tab.id)
      }
      event.preventDefault()
      const dropTabId = getPointerDropTabId(event.clientX, event.clientY)
      setDragOverId(dropTabId && dropTabId !== drag.tab.id ? dropTabId : null)
      onDragPoint?.(drag.tab.id, event.clientX, event.clientY)
    },
    [onDetachDragStart, onDragPoint],
  )

  const finishPointerDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, pointerCancelled: boolean): void => {
      const drag = pointerDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const wasDragging = drag.dragging
      const cancelled = drag.cancelled || pointerCancelled
      const dropTabId = getPointerDropTabId(event.clientX, event.clientY)
      const barBounds = tabBarRef.current?.getBoundingClientRect()
      // Another group's strip counts as the Tab bar too (moving a Tab between groups).
      const releasedInsideTabBar =
        Boolean(
          barBounds &&
          event.clientX >= barBounds.left &&
          event.clientX <= barBounds.right &&
          event.clientY >= barBounds.top &&
          event.clientY <= barBounds.bottom,
        ) || Boolean(document.elementFromPoint(event.clientX, event.clientY)?.closest('.tab-bar'))
      if (wasDragging) {
        suppressClickTabIdRef.current = drag.tab.id
        onDragEnd?.()
        const usedOutside =
          !cancelled &&
          !(dropTabId && dropTabId !== drag.tab.id) &&
          Boolean(onDropOutsideTabs?.(drag.tab.id, event.clientX, event.clientY))
        if (drag.tab.type === 'browser' && (cancelled || releasedInsideTabBar || usedOutside)) {
          onDetachDragCancel(drag.tab.id)
        }
        if (!cancelled && dropTabId && dropTabId !== drag.tab.id) {
          onReorder(drag.tab.id, dropTabId)
        }
        if (
          !usedOutside &&
          shouldRequestTabDetach({
            tabType: drag.tab.type,
            releasedInsideTabBar,
            cancelled,
          })
        ) {
          onDetach(drag.tab.id)
        }
      }
      if (drag.captureElement.hasPointerCapture(drag.pointerId)) {
        drag.captureElement.releasePointerCapture(drag.pointerId)
      }
      resetPointerDrag()
    },
    [
      onDetach,
      onDetachDragCancel,
      onDragEnd,
      onDropOutsideTabs,
      onReorder,
      resetPointerDrag,
      tabBarRef,
    ],
  )

  useEffect(() => {
    const handleDragCancel = (event: KeyboardEvent): void => {
      const drag = pointerDragRef.current
      if (event.key !== 'Escape' || !drag?.dragging) return
      drag.cancelled = true
      suppressClickTabIdRef.current = drag.tab.id
      if (drag.tab.type === 'browser') onDetachDragCancel(drag.tab.id)
      onDragEnd?.()
      if (drag.captureElement.hasPointerCapture(drag.pointerId)) {
        drag.captureElement.releasePointerCapture(drag.pointerId)
      }
      resetPointerDrag()
    }
    window.addEventListener('keydown', handleDragCancel, true)
    return () => window.removeEventListener('keydown', handleDragCancel, true)
  }, [onDetachDragCancel, onDragEnd, resetPointerDrag])

  function renderTab(tab: Tab): React.ReactElement {
    const title = tabTitle(tab)
    const homeTitle = tab.type === 'workspace-home' ? title : null
    const pinnedWidth = tab.pinned ? pinnedLabelWidth(tab) : null
    const task = tab.type === 'browser' ? taskByTab.get(tab.id) : undefined
    const conversations = mountedIn.get(tab.id)
    const audio = audioByTab.get(tab.id)
    const label = `${title}${audio ? (audio.muted ? '（网页已静音）' : '（网页正在播放声音）') : ''}${tab.pinned ? '（已固定）' : ''}${tab.dirty ? '（未保存）' : ''}${conversations ? `（已挂到会话：${conversations.join('、')}）` : ''}`
    const lockedPx =
      !tab.pinned && widthLock
        ? (widthLock.widthsById[tab.id] ??
          (activeTabId === tab.id
            ? Math.max(160, widthLock.fallbackWidth)
            : Math.max(96, widthLock.fallbackWidth)))
        : null
    const lockedStyle: CSSProperties | undefined =
      lockedPx !== null
        ? {
            flex: `0 0 ${lockedPx}px`,
            width: `${lockedPx}px`,
            minWidth: `${lockedPx}px`,
            maxWidth: `${lockedPx}px`,
          }
        : undefined

    return (
      <div
        key={tab.id}
        data-workbench-tab-id={tab.id}
        data-home-tab={tab.type === 'workspace-home' || undefined}
        className={`tab ${tab.pinned ? 'pinned' : ''} ${tab.dirty ? 'dirty' : ''} ${isLiveDesktop(tab) ? 'remote-desktop-live' : ''} ${activeTabId === tab.id ? 'active' : ''} ${draggingId === tab.id ? 'dragging' : ''} ${dragOverId === tab.id ? 'drop-target' : ''}`}
        style={
          pinnedWidth !== null
            ? {
                flex: `0 0 ${pinnedWidth}px`,
                width: pinnedWidth,
                minWidth: pinnedWidth,
                maxWidth: pinnedWidth,
                gap: 5,
                padding: '0 8px',
              }
            : lockedStyle
        }
        role="tab"
        title={homeTitle ?? label}
        aria-label={homeTitle ?? label}
        tabIndex={activeTabId === tab.id ? 0 : -1}
        aria-selected={activeTabId === tab.id}
        onMouseDown={(event) => {
          if (event.button === 1) {
            event.preventDefault()
          }
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return
          event.preventDefault()
          event.stopPropagation()
          if (tab.pinned || tab.type === 'workspace-home') return
          closeFromStrip(tab.id)
        }}
        onDragEnter={(event) => {
          if (
            tab.type === 'editor' &&
            activeTabId !== tab.id &&
            hasLocalFileDrag(event.dataTransfer)
          )
            onActivate(tab.id)
        }}
        onPointerDown={(event) => handlePointerDown(event, tab)}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishPointerDrag(event, false)}
        onPointerCancel={(event) => finishPointerDrag(event, true)}
        onLostPointerCapture={(event) => {
          // Capture lost mid-drag (window switch, etc.): end the drag without dropping anything.
          const drag = pointerDragRef.current
          if (!drag || drag.pointerId !== event.pointerId) return
          if (drag.dragging) {
            suppressClickTabIdRef.current = drag.tab.id
            if (drag.tab.type === 'browser') onDetachDragCancel(drag.tab.id)
            onDragEnd?.()
          }
          resetPointerDrag()
        }}
        onClick={(event) => {
          if (suppressClickTabIdRef.current === tab.id) {
            suppressClickTabIdRef.current = null
            event.preventDefault()
            return
          }
          onActivate(tab.id)
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          onShowMenu(tab.id, event.clientX, event.clientY, event.currentTarget)
        }}
        onKeyDown={(event) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
            event.preventDefault()
            const index = tabs.findIndex((item) => item.id === tab.id)
            const nextIndex =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? tabs.length - 1
                  : event.key === 'ArrowLeft'
                    ? (index - 1 + tabs.length) % tabs.length
                    : event.key === 'ArrowRight'
                      ? (index + 1) % tabs.length
                      : index
            const next = tabs[nextIndex]
            if (next) {
              onActivate(next.id)
              const element = Array.from(
                tabBarRef.current?.querySelectorAll<HTMLElement>('[data-workbench-tab-id]') ?? [],
              ).find((child) => (child as HTMLElement).dataset.workbenchTabId === next.id)
              ;(
                element ??
                shellRef.current?.querySelector<HTMLSelectElement>('.tab-pin-overflow select')
              )?.focus({ preventScroll: true })
            }
            return
          }
          if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          onShowMenu(
            tab.id,
            rect.left + Math.min(24, rect.width / 2),
            rect.top + Math.min(24, rect.height),
            event.currentTarget,
          )
        }}
      >
        {companyProductId(tab.hostingTarget) && workspaceRef.kind === 'local' && (
          <ProductDot root={workspaceRef.path} id={companyProductId(tab.hostingTarget)!} />
        )}
        <span className={`tab-icon${conversations ? ' in-conversation' : ''}`}>
          <WorkbenchTabIcon tab={tab} live={isLiveDesktop(tab)} accountLabels={accountLabels} />
        </span>
        {(!tab.pinned || pinnedWidth !== null) && (
          <span className="tab-title">
            {title}
            {tab.type === 'cloud-storage' && <DriveCount />}
          </span>
        )}
        {(tab.localExternal || tab.type === 'folder-browser') && workspaceRef.kind !== 'global' && (
          <small className="local-tab-badge">
            {workspaceRef.kind === 'remote' ? '本机' : '外部'}
          </small>
        )}
        {tab.type === 'remote-desktop' && <RemoteDesktopTabControls tab={tab} />}
        {task && (
          <span
            className="tab-browser-task"
            data-paused={task.status === 'paused'}
            title={task.status === 'paused' ? 'Agent 已暂停' : 'Agent 正在操作网页'}
          >
            ●
          </span>
        )}
        {audio && <TabMuteButton tab={audio} title={title} size={tab.pinned ? 10 : 12} />}
        {tab.dirty && <span className="tab-dirty-dot" aria-hidden="true" />}
        {!tab.pinned && tab.type !== 'workspace-home' && (
          <button
            type="button"
            tabIndex={-1}
            className="tab-close"
            title={`关闭 ${title}`}
            aria-label={`关闭 ${title}`}
            onClick={(event) => {
              event.stopPropagation()
              closeFromStrip(tab.id)
            }}
          >
            <IconClose size={12} />
          </button>
        )}
      </div>
    )
  }

  return (
    <div
      ref={tabBarRef}
      className={`tab-bar ${conversationDropActive ? 'conversation-drop-target' : ''}${folded ? ' tab-bar-folded' : ''}${inactive ? ' tab-bar-group-inactive' : ''}`}
      onMouseLeave={() => {
        if (widthLock) setWidthLock(null)
      }}
    >
      <div className="tab-strip-shell" ref={shellRef} role="tablist" aria-label="切页栏">
        {visiblePins.map(renderTab)}
        {extraPins.length > 0 && (
          <label
            className={`tab-pin-overflow ${activeExtraPin ? 'active' : ''}`}
            title={activeExtraPin ? `更多固定标签 · ${tabTitle(activeExtraPin)}` : '更多固定标签'}
          >
            <span aria-hidden="true">
              {activeExtraPin ? (
                <WorkbenchTabIcon
                  tab={activeExtraPin}
                  live={isLiveDesktop(activeExtraPin)}
                  accountLabels={accountLabels}
                />
              ) : extraPins.some((tab) => audioByTab.has(tab.id)) ? (
                <IconPageAudio
                  muted={extraPins.every((tab) => audioByTab.get(tab.id)?.muted !== false)}
                  size={13}
                />
              ) : (
                '•••'
              )}
            </span>
            <select
              aria-label="更多固定标签"
              value={activeExtraPin?.id ?? ''}
              onContextMenu={(event) => {
                if (!activeExtraPin) return
                event.preventDefault()
                onShowMenu(activeExtraPin.id, event.clientX, event.clientY, event.currentTarget)
              }}
              onChange={(event) => onActivate(event.target.value)}
            >
              <option value="" disabled>
                更多固定标签
              </option>
              {extraPins.map((tab) => (
                <option key={tab.id} value={tab.id}>
                  {tabTitle(tab)}
                  {audioByTab.has(tab.id)
                    ? audioByTab.get(tab.id)?.muted
                      ? '（网页已静音）'
                      : '（网页正在播放声音）'
                    : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <div
          className="tab-strip-track"
          style={
            detachedTabs.length && detachedButtonWidth
              ? ({ '--tab-overflow-width': `${detachedButtonWidth}px` } as CSSProperties)
              : undefined
          }
        >
          <div
            className={`tab-strip${hasOverflow ? ' overflowing' : ''}${overflow.after ? ' fade-right' : ''}`}
            ref={stripRef}
          >
            {ordinary.map(renderTab)}
          </div>
          <div className="tab-strip-spacer" />
          <TabOverflowMenu
            buttonRef={overflowButtonRef}
            count={overflow.count}
            detachedTabs={detachedTabs}
            audioByTab={audioByTab}
            hiddenAudio={[
              ...overflow.hiddenIds.split('\n'),
              ...detachedTabs.map((tab) => tab.id),
            ].flatMap((id) => audioByTab.get(id) ?? [])}
            tabs={tabs}
            activeTabId={activeTabId}
            titleFor={tabTitle}
            accountLabels={accountLabels}
            onActivate={onActivate}
            onClose={onClose}
          />
          {desktopEntry === 'local' && (
            <LocalDesktopLaunchButton
              workspaceRef={workspaceRef}
              compact={compactDesktop}
              onFocusGroup={onFocusGroup}
            />
          )}
          {desktopEntry === 'remote' && workspaceRef.kind === 'remote' && (
            <RemoteDesktopLaunchButton
              key={workspaceRefKey(workspaceRef)}
              target={projectDesktopTarget(workspaceRef)}
              compact={compactDesktop}
              onFocusGroup={onFocusGroup}
            />
          )}
          {showCreateActions && hostId !== undefined && (
            <HostTabActions
              hostId={hostId}
              compact={compactDesktop}
              onNewTerminal={onNewTerminal}
              onFocusGroup={onFocusGroup}
            />
          )}
          {showCreateActions && hostId === undefined && (
            <div className="tab-strip-plus">
              <TabCreateMenu
                localDesktop={supportsLocalCapture({ workspaceRef, tabScope })}
                onNewBrowser={onNewBrowser}
                onNewDocument={onNewDocument}
                onOpenLocalFile={onOpenLocalFile}
                onBrowseLocalFolder={onBrowseLocalFolder}
                onNewTerminal={onNewTerminal}
                onNewDesktop={onNewDesktop}
                activeTabType={activeTab?.type}
                onFocusGroup={onFocusGroup}
              />
            </div>
          )}
        </div>
      </div>
      {browserControlsSlotRef && (
        <div
          ref={browserControlsSlotRef}
          className={`tab-browser-controls-slot${browserControlsEditing ? ' editing' : ''}`}
        />
      )}
      {groupActions}
      {conversationDropActive && (
        <div className="conversation-tab-drop-hint" aria-hidden="true">
          松开以在中间 Tab 打开会话
        </div>
      )}
    </div>
  )
}

/** Set by the workbench; a My Space page shows the create menu when the strip is folded. */
export const useFoldedTabStrip = create<{ folded: boolean; handlers: TabCreateHandlers | null }>(
  () => ({ folded: false, handlers: null }),
)

export function FoldedTabCreateActions(): React.ReactElement | null {
  const { folded, handlers } = useFoldedTabStrip()
  if (!folded || !handlers) return null
  return (
    <div className="tab-create-actions">
      <TabCreateMenu {...handlers} />
    </div>
  )
}
