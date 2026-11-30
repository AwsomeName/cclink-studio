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
import {
  IconArrowLeft,
  IconArrowRight,
  IconChevronDown,
  IconClose,
  IconFile,
  IconGlobe,
  IconTerminal,
  IconMonitor,
} from '../common/Icons'
import { useBrowserStore } from '../../stores/browser-store'
import { getBrowserDisplayTitle } from '../sidebar/browser-sidebar-view-model'
import { isContextMenuKeyboardEvent } from '../../features/context-actions/context-menu-trigger'
import { hasExceededTabDragThreshold, shouldRequestTabDetach } from './tab-detach-drag'
import { RemoteDesktopTabControls } from '../../features/remote-desktop/desktop-controls'
import type { BrowserAddressBarMode } from '../../features/browser/browser-address-bar-store'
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

function WorkbenchTabIcon({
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
  /** 当前浏览器标签的地址栏状态；收起时在标签上提示箭头、HTTP 和加载进度。 */
  browserAddressBar?: BrowserAddressBarIndicator | null
  /** 再次点击当前浏览器标签：显示或收起地址栏。 */
  onToggleBrowserAddressBar?: (tabId: string) => void
}

export interface BrowserAddressBarIndicator {
  tabId: string
  mode: BrowserAddressBarMode
  plainHttp: boolean
  loading: boolean
}

/** 当前浏览器标签的地址栏提示文字；非当前浏览器标签返回 null。 */
export function getBrowserAddressBarTabHint(
  indicator: BrowserAddressBarIndicator | null | undefined,
  tabId: string,
): string | null {
  if (!indicator || indicator.tabId !== tabId || indicator.mode === 'pinned') return null
  return indicator.mode === 'revealed' ? '点击收起地址栏' : '点击显示地址栏'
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
  browserAddressBar = null,
  onToggleBrowserAddressBar,
}: TabBarProps): React.ReactElement {
  const setAgentMode = useUIStore((state) => state.setAgentPanelMode)
  const layout = tabs.find((tab) => tab.id === activeTabId)?.workbenchLayout
  useEffect(() => {
    if (layout === 'focus' || layout === 'standard')
      setAgentMode(layout === 'focus' ? 'hidden' : 'right', 'user')
  }, [activeTabId, layout, setAgentMode])
  const browserTabs = useBrowserStore((state) => state.tabs)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState({ before: false, after: false })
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
  // Keep one ordinary tab and its scroll controls reachable in a narrow workbench.
  const slots = Math.max(1, Math.floor((shellWidth - (ordinary.length ? 148 : 0)) / 40))
  // A live remote desktop pin is wider (status dot and view-mode button): count it as two slots.
  const pinUnits = pinned.reduce((sum, tab) => sum + (isLiveDesktop(tab) ? 2 : 1), 0)
  const visiblePins =
    pinUnits > slots ? takePins(pinned, Math.max(1, slots - 1), isLiveDesktop) : pinned
  const extraPins = pinned.slice(visiblePins.length)
  const activeExtraPin = extraPins.find((tab) => tab.id === activeTabId)
  const tabOrderKey = JSON.stringify(ordinary.map((tab) => tab.id))

  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const update = (): void => {
      const before = strip.scrollLeft > 1
      const after = strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1
      setOverflow((current) =>
        current.before === before && current.after === after ? current : { before, after },
      )
    }
    const revealActive = (): void => {
      const active = Array.from(
        strip.querySelectorAll<HTMLElement>('[data-workbench-tab-id]'),
      ).find((element) => element.dataset.workbenchTabId === activeTabId)
      if (active) {
        const tabBounds = active.getBoundingClientRect()
        const stripBounds = strip.getBoundingClientRect()
        if (tabBounds.left < stripBounds.left) strip.scrollLeft -= stripBounds.left - tabBounds.left
        else if (tabBounds.right > stripBounds.right)
          strip.scrollLeft += tabBounds.right - stripBounds.right
      }
    }
    revealActive()
    update()
    const observer = new ResizeObserver(() => {
      revealActive()
      update()
    })
    observer.observe(strip)
    for (const child of strip.children) observer.observe(child)
    strip.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      strip.removeEventListener('scroll', update)
    }
  }, [activeTabId, tabOrderKey])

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
    },
    [onDetachDragStart],
  )

  const finishPointerDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, pointerCancelled: boolean): void => {
      const drag = pointerDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const wasDragging = drag.dragging
      const cancelled = drag.cancelled || pointerCancelled
      const dropTabId = getPointerDropTabId(event.clientX, event.clientY)
      const barBounds = tabBarRef.current?.getBoundingClientRect()
      const releasedInsideTabBar = Boolean(
        barBounds &&
        event.clientX >= barBounds.left &&
        event.clientX <= barBounds.right &&
        event.clientY >= barBounds.top &&
        event.clientY <= barBounds.bottom,
      )
      if (wasDragging) {
        suppressClickTabIdRef.current = drag.tab.id
        if (drag.tab.type === 'browser' && (cancelled || releasedInsideTabBar)) {
          onDetachDragCancel(drag.tab.id)
        }
        if (!cancelled && dropTabId && dropTabId !== drag.tab.id) {
          onReorder(drag.tab.id, dropTabId)
        }
        if (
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
    [onDetach, onDetachDragCancel, onReorder, resetPointerDrag, tabBarRef],
  )

  useEffect(() => {
    const handleDragCancel = (event: KeyboardEvent): void => {
      const drag = pointerDragRef.current
      if (event.key !== 'Escape' || !drag?.dragging) return
      drag.cancelled = true
      suppressClickTabIdRef.current = drag.tab.id
      if (drag.tab.type === 'browser') onDetachDragCancel(drag.tab.id)
      if (drag.captureElement.hasPointerCapture(drag.pointerId)) {
        drag.captureElement.releasePointerCapture(drag.pointerId)
      }
      resetPointerDrag()
    }
    window.addEventListener('keydown', handleDragCancel, true)
    return () => window.removeEventListener('keydown', handleDragCancel, true)
  }, [onDetachDragCancel, resetPointerDrag])

  function renderTab(tab: Tab): React.ReactElement {
    const title =
      tab.type === 'browser'
        ? getBrowserDisplayTitle(tab.title, browserTabs[tab.id]?.title)
        : tab.title
    const addressBarHint = onToggleBrowserAddressBar
      ? getBrowserAddressBarTabHint(browserAddressBar, tab.id)
      : null
    const addressBar = addressBarHint ? browserAddressBar : null
    const addressBarHidden = addressBar?.mode === 'hidden'
    const label = `${title}${tab.pinned ? '（已固定）' : ''}${tab.dirty ? '（未保存）' : ''}`
    const httpNote = addressBarHidden && addressBar?.plainHttp ? ' · HTTP 未加密' : ''
    const tooltip = addressBarHint ? `${label}${httpNote}\n${addressBarHint}` : label
    return (
      <div
        key={tab.id}
        data-workbench-tab-id={tab.id}
        data-home-tab={tab.type === 'workspace-home' || undefined}
        className={`tab ${tab.pinned ? 'pinned' : ''} ${isLiveDesktop(tab) ? 'remote-desktop-live' : ''} ${activeTabId === tab.id ? 'active' : ''} ${draggingId === tab.id ? 'dragging' : ''} ${dragOverId === tab.id ? 'drop-target' : ''}${addressBar ? ' has-address-toggle' : ''}`}
        role="tab"
        title={tab.type === 'workspace-home' ? '项目首页' : tooltip}
        aria-label={
          tab.type === 'workspace-home'
            ? '项目首页'
            : addressBarHint
              ? `${label}${httpNote}，${addressBarHint}`
              : label
        }
        aria-expanded={addressBar ? addressBar.mode === 'revealed' : undefined}
        tabIndex={activeTabId === tab.id ? 0 : -1}
        aria-selected={activeTabId === tab.id}
        onPointerDown={(event) => handlePointerDown(event, tab)}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishPointerDrag(event, false)}
        onPointerCancel={(event) => finishPointerDrag(event, true)}
        onClick={(event) => {
          if (suppressClickTabIdRef.current === tab.id) {
            suppressClickTabIdRef.current = null
            event.preventDefault()
            return
          }
          if (addressBar && onToggleBrowserAddressBar) {
            onToggleBrowserAddressBar(tab.id)
            return
          }
          onActivate(tab.id)
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          onShowMenu(tab.id, event.clientX, event.clientY, event.currentTarget)
        }}
        onKeyDown={(event) => {
          if (
            addressBar &&
            onToggleBrowserAddressBar &&
            (event.key === 'Enter' || event.key === ' ')
          ) {
            event.preventDefault()
            onToggleBrowserAddressBar(tab.id)
            return
          }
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
          {addressBarHidden && addressBar?.plainHttp && (
            <span className="tab-address-http-dot" aria-hidden="true" />
          )}
        </span>
        {addressBar && (
          <span
            className={`tab-address-chevron${addressBar.mode === 'revealed' ? ' open' : ''}`}
            aria-hidden="true"
          >
            <IconChevronDown size={10} />
          </span>
        )}
        {addressBarHidden && addressBar?.loading && (
          <span className="tab-address-loading" aria-hidden="true" />
        )}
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
      className={`tab-bar ${conversationDropActive ? 'conversation-drop-target' : ''}${folded ? ' tab-bar-folded' : ''}`}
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
        <div className="tab-strip" ref={stripRef}>
          {ordinary.map(renderTab)}
        </div>
        {(overflow.before || overflow.after) && (
          <div className="tab-scroll-actions" aria-label="滚动标签">
            <button
              type="button"
              aria-label="向前滚动标签"
              title="向前滚动标签"
              disabled={!overflow.before}
              onClick={() => stripRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}
            >
              <IconArrowLeft size={13} />
            </button>
            <button
              type="button"
              aria-label="向后滚动标签"
              title="向后滚动标签"
              disabled={!overflow.after}
              onClick={() => stripRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}
            >
              <IconArrowRight size={13} />
            </button>
          </div>
        )}
      </div>
      <TabCreateActions
        onNewBrowser={onNewBrowser}
        onNewDocument={onNewDocument}
        onNewTerminal={onNewTerminal}
        onNewDesktop={onNewDesktop}
      />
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
