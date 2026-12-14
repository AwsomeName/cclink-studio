import { create } from 'zustand'
import { useUIStore } from '../../stores/ui-store'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { Tab } from '../../types'
import { IconClose, IconFile, IconGlobe, IconTerminal, IconMonitor } from '../common/Icons'
import { useBrowserStore } from '../../stores/browser-store'
import { getBrowserDisplayTitle } from '../sidebar/browser-sidebar-view-model'
import { isContextMenuKeyboardEvent } from '../../features/context-actions/context-menu-trigger'
import { hasExceededTabDragThreshold, shouldRequestTabDetach } from './tab-detach-drag'
import { RemoteDesktopTabControls } from '../../features/remote-desktop/desktop-controls'
import {
  BrowserIdentityIcon,
  DesktopIdentityIcon,
  TabTypeIcon,
  accountBadgeFor,
  useWebAccountLabels,
} from '../../features/tab-identity/TabIdentityIcon'
import { browserMonogram, desktopIdentity } from '../../features/tab-identity/tab-identity'
import { isBrowserNewTabUrl } from '../../features/browser/browser-new-tab'
import {
  isDesktopSessionLive,
  useDesktopSessionStore,
} from '../../features/remote-desktop/desktop-session-store'
import { TabOverflowMenu } from './TabOverflowMenu'
import { measureTabOverflow, scrollTabsOnWheel } from './tab-strip-overflow'
import { RecentlyClosedMenu } from './RecentlyClosedMenu'

function getPointerDropTabId(clientX: number, clientY: number): string | null {
  if (clientX < 0 || clientY < 0 || clientX >= window.innerWidth || clientY >= window.innerHeight) {
    return null
  }
  const tab = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>('[data-workbench-tab-id]')
  return tab?.dataset.homeTab ? null : (tab?.dataset.workbenchTabId ?? null)
}

export function WorkbenchTabIcon({
  tab,
  live,
  accountLabels,
}: {
  tab: Tab
  live: boolean
  accountLabels: Record<string, string>
}): React.ReactElement {
  const browserTab = useBrowserStore((state) =>
    tab.type === 'browser' ? state.tabs[tab.id] : undefined,
  )
  if (tab.type === 'remote-desktop') {
    return (
      <DesktopIdentityIcon
        live={live}
        identity={desktopIdentity({
          tabId: tab.id,
          title: tab.title,
          target: tab.desktopTarget,
          override: tab.desktopIdentity,
        })}
      />
    )
  }
  if (tab.type === 'browser') {
    const url = browserTab?.url ?? tab.initialUrl
    const accountId = tab.webResourceRef?.accountId
    const accountLabel = accountId ? accountLabels[accountId] : undefined
    return (
      <BrowserIdentityIcon
        faviconUrl={browserTab?.faviconUrl}
        monogram={
          isBrowserNewTabUrl(url)
            ? null
            : browserMonogram({
                url,
                pageTitle: browserTab?.title,
                siteName: tab.webResourceRef ? tab.title : null,
              })
        }
        account={accountId && accountLabel ? accountBadgeFor(accountId, accountLabel) : null}
      />
    )
  }
  return <TabTypeIcon tab={tab} />
}

interface TabBarProps {
  tabBarRef: RefObject<HTMLDivElement | null>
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
  onNewTerminal: () => void
  onShowMenu: (tabId: string, x: number, y: number, focusReturn: HTMLElement) => void
  conversationDropActive: boolean
  /** Only My Space's home tab is open: the strip folds away (its buttons move to the page). */
  folded?: boolean
  /** 紧凑浏览器工具栏挂载点：当前浏览器标签的后退 / 刷新 / 网站名由 BrowserToolbar 渲染进来。 */
  browserControlsSlotRef?: (element: HTMLDivElement | null) => void
  /** 正在标签行内编辑网址：挂载点加宽，标签区让出空间。 */
  browserControlsEditing?: boolean
  /** Split view: only the rightmost group shows the create buttons. */
  showCreateActions?: boolean
  /** Split view: ◫ 向右拆分 and the group's ⋯ menu, before the create buttons. */
  groupActions?: React.ReactNode
  /** Split view: this group does not have focus; its current Tab is shown but not highlighted. */
  inactive?: boolean
  /** A Tab being dragged is over (x, y); null when the drag ends. */
  onDragPoint?: (tabId: string, x: number, y: number) => void
  onDragEnd?: () => void
  /** A Tab was released outside every Tab; return true when the drop was used (no detach). */
  onDropOutsideTabs?: (tabId: string, x: number, y: number) => boolean
}

export function TabBar({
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
  onNewTerminal,
  onShowMenu,
  conversationDropActive,
  folded,
  browserControlsSlotRef,
  browserControlsEditing = false,
  showCreateActions = true,
  groupActions,
  inactive = false,
  onDragPoint,
  onDragEnd,
  onDropOutsideTabs,
}: TabBarProps): React.ReactElement {
  const setAgentMode = useUIStore((state) => state.setAgentPanelMode)
  const layout = inactive ? undefined : tabs.find((tab) => tab.id === activeTabId)?.workbenchLayout
  useEffect(() => {
    if (layout === 'focus' || layout === 'standard')
      setAgentMode(layout === 'focus' ? 'hidden' : 'right', 'user')
  }, [activeTabId, layout, setAgentMode])
  const browserTabs = useBrowserStore((state) => state.tabs)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const overflowButtonRef = useRef<HTMLButtonElement>(null)
  const [overflow, setOverflow] = useState({ count: 0, after: false })
  const hasOverflow = overflow.count > 0
  const pinned = tabs.filter((tab) => tab.pinned)
  const desktopSessions = useDesktopSessionStore((state) => state.sessions)
  const accountLabels = useWebAccountLabels(tabs)
  const isLiveDesktop = (tab: Tab): boolean =>
    tab.type === 'remote-desktop' && isDesktopSessionLive(desktopSessions[tab.id])
  const ordinary = tabs.filter((tab) => !tab.pinned)
  const shellRef = useRef<HTMLDivElement>(null)
  const [shellWidth, setShellWidth] = useState(Infinity)
  useLayoutEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const measure = (): void => setShellWidth(shell.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [])
  // Reserve space for an ordinary tab and the overflow menu in a narrow group.
  const slots = Math.max(1, Math.floor((shellWidth - (ordinary.length ? 148 : 0)) / 40))
  // A live remote desktop pin is wider (status dot and view-mode button): count it as two slots.
  const pinUnits = pinned.reduce((sum, tab) => sum + (isLiveDesktop(tab) ? 2 : 1), 0)
  // On a pins-only strip both overflow controls share the pin budget.
  const visiblePinSlots = slots - (ordinary.length ? 1 : 2)
  const visiblePins =
    pinUnits > slots ? takePins(pinned, Math.max(1, visiblePinSlots), isLiveDesktop) : pinned
  const extraPins = pinned.slice(visiblePins.length)
  const activeExtraPin = extraPins.find((tab) => tab.id === activeTabId)
  const tabOrderKey = JSON.stringify(ordinary.map((tab) => tab.id))

  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const update = (): void => {
      const next = measureTabOverflow(
        Array.from(strip.children, (tab) => tab.getBoundingClientRect()),
        strip.getBoundingClientRect(),
        overflowButtonRef.current?.offsetWidth ?? 0,
        extraPins.length,
      )
      setOverflow((current) =>
        current.count === next.count && current.after === next.after ? current : next,
      )
    }
    const revealActive = (): void => {
      const active = Array.from(
        strip.querySelectorAll<HTMLElement>('[data-workbench-tab-id]'),
      ).find((element) => element.dataset.workbenchTabId === activeTabId)
      if (active) {
        const tabBounds = active.getBoundingClientRect()
        const stripBounds = strip.getBoundingClientRect()
        const right = stripBounds.right - (overflowButtonRef.current?.offsetWidth ?? 0)
        if (tabBounds.left < stripBounds.left || tabBounds.width > right - stripBounds.left) {
          strip.scrollLeft += tabBounds.left - stripBounds.left
        } else if (tabBounds.right > right) strip.scrollLeft += tabBounds.right - right
      }
    }
    revealActive()
    update()
    const bar = strip.closest('.tab-bar')
    let barWidth = bar?.clientWidth
    const observer = new ResizeObserver(() => {
      // A zoom badge or tab title can resize the strip after the user scrolled away.
      if (bar?.clientWidth !== barWidth) {
        barWidth = bar?.clientWidth
        revealActive()
      }
      update()
    })
    if (bar) observer.observe(bar)
    observer.observe(strip)
    for (const child of strip.children) observer.observe(child)
    const handleWheel = (event: WheelEvent): void => scrollTabsOnWheel(strip, event)
    strip.addEventListener('wheel', handleWheel, { passive: false })
    strip.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      strip.removeEventListener('scroll', update)
      strip.removeEventListener('wheel', handleWheel)
    }
  }, [activeTabId, tabOrderKey, extraPins.length, hasOverflow])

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
        (event.target as Element).closest('.tab-close')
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

  function tabTitle(tab: Tab): string {
    return tab.type === 'browser'
      ? getBrowserDisplayTitle(tab.title, browserTabs[tab.id]?.title)
      : tab.title
  }

  function renderTab(tab: Tab): React.ReactElement {
    const title = tabTitle(tab)
    const label = `${title}${tab.pinned ? '（已固定）' : ''}${tab.dirty ? '（未保存）' : ''}`
    return (
      <div
        key={tab.id}
        data-workbench-tab-id={tab.id}
        data-home-tab={tab.type === 'workspace-home' || undefined}
        className={`tab ${tab.pinned ? 'pinned' : ''} ${isLiveDesktop(tab) ? 'remote-desktop-live' : ''} ${activeTabId === tab.id ? 'active' : ''} ${draggingId === tab.id ? 'dragging' : ''} ${dragOverId === tab.id ? 'drop-target' : ''}`}
        role="tab"
        title={tab.type === 'workspace-home' ? '项目首页' : label}
        aria-label={tab.type === 'workspace-home' ? '项目首页' : label}
        tabIndex={activeTabId === tab.id ? 0 : -1}
        aria-selected={activeTabId === tab.id}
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
        <span className="tab-icon">
          <WorkbenchTabIcon tab={tab} live={isLiveDesktop(tab)} accountLabels={accountLabels} />
        </span>
        {!tab.pinned && <span className="tab-title">{title}</span>}
        {tab.type === 'remote-desktop' && <RemoteDesktopTabControls tab={tab} />}
        {tab.dirty && <span className="tab-dirty-dot" aria-hidden="true" />}
        {!tab.pinned && (
          <span
            className="tab-close"
            onClick={(event) => {
              event.stopPropagation()
              onClose(tab.id)
            }}
          >
            <IconClose size={12} />
          </span>
        )}
      </div>
    )
  }

  return (
    <div
      ref={tabBarRef}
      className={`tab-bar ${conversationDropActive ? 'conversation-drop-target' : ''}${folded ? ' tab-bar-folded' : ''}${inactive ? ' tab-bar-group-inactive' : ''}`}
    >
      <div className="tab-strip-shell" ref={shellRef} role="tablist" aria-label="工作台标签">
        {visiblePins.map(renderTab)}
        {extraPins.length > 0 && (
          <label
            className={`tab-pin-overflow ${activeExtraPin ? 'active' : ''}`}
            title={activeExtraPin ? `更多固定标签 · ${activeExtraPin.title}` : '更多固定标签'}
          >
            <span aria-hidden="true">
              {activeExtraPin ? (
                <WorkbenchTabIcon
                  tab={activeExtraPin}
                  live={isLiveDesktop(activeExtraPin)}
                  accountLabels={accountLabels}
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
                  {tab.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="tab-strip-track">
          <div
            className={`tab-strip${hasOverflow ? ' overflowing' : ''}${overflow.after ? ' fade-right' : ''}`}
            ref={stripRef}
          >
            {ordinary.map(renderTab)}
          </div>
          {hasOverflow && (
            <TabOverflowMenu
              buttonRef={overflowButtonRef}
              count={overflow.count}
              tabs={tabs}
              activeTabId={activeTabId}
              titleFor={tabTitle}
              onActivate={onActivate}
            />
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
      {showCreateActions && (
        <TabCreateActions
          onNewBrowser={onNewBrowser}
          onNewDocument={onNewDocument}
          onNewTerminal={onNewTerminal}
          onNewDesktop={onNewDesktop}
        />
      )}
      {conversationDropActive && (
        <div className="conversation-tab-drop-hint" aria-hidden="true">
          松开以在中间 Tab 打开会话
        </div>
      )}
    </div>
  )
}

function takePins(pins: Tab[], units: number, wide: (tab: Tab) => boolean): Tab[] {
  const visible: Tab[] = []
  let used = 0
  for (const tab of pins) {
    const cost = wide(tab) ? 2 : 1
    if (visible.length > 0 && used + cost > units) break
    visible.push(tab)
    used += cost
  }
  return visible
}

export interface TabCreateHandlers {
  onNewDocument: () => void
  onNewBrowser: () => void
  onNewDesktop: () => void
  onNewTerminal: () => void
}

/** 新建浏览器页 / Markdown / Terminal / 远程桌面，以及最近关闭/历史入口. Also shown in a My Space page toolbar when the
 * tab strip is folded away (only the home tab is open). */
export function TabCreateActions({
  onNewDocument,
  onNewBrowser,
  onNewDesktop,
  onNewTerminal,
}: TabCreateHandlers): React.ReactElement {
  return (
    <div className="tab-create-actions" role="group" aria-label="新建">
      {/* 按各图标的轮廓留白校准到约 13px 可见高度，保持视觉居中。 */}
      <button
        type="button"
        className="tab-create-button tab-new-browser-button"
        title="新建浏览器页"
        aria-label="新建浏览器页"
        onClick={onNewBrowser}
      >
        <IconGlobe size={16} />
      </button>
      <button
        type="button"
        className="tab-create-button"
        title="新建 Markdown 草稿"
        aria-label="新建 Markdown 草稿"
        onClick={onNewDocument}
      >
        <IconFile size={13} />
      </button>
      <button
        type="button"
        className="tab-create-button"
        title="新建 Terminal"
        aria-label="新建 Terminal"
        onClick={onNewTerminal}
      >
        <IconTerminal size={17} />
      </button>
      <button
        type="button"
        className="tab-create-button"
        title="新建远程桌面"
        aria-label="新建远程桌面"
        onClick={onNewDesktop}
      >
        <IconMonitor size={16} />
      </button>
      <RecentlyClosedMenu />
    </div>
  )
}

/** Set by the workbench; a My Space page shows the create buttons when the strip is folded. */
export const useFoldedTabStrip = create<{ folded: boolean; handlers: TabCreateHandlers | null }>(
  () => ({ folded: false, handlers: null }),
)

export function FoldedTabCreateActions(): React.ReactElement | null {
  const { folded, handlers } = useFoldedTabStrip()
  return folded && handlers ? <TabCreateActions {...handlers} /> : null
}
