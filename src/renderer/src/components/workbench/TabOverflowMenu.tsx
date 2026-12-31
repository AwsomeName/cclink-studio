import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { Fragment, useEffect, useRef, useState, type RefObject } from 'react'
import type { Tab } from '../../types'
import type { BrowserTabState } from '../../stores/browser-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useBrowserAddressBarStore } from '../../features/browser/browser-address-bar-store'
import { isBrowserNewTabUrl } from '../../features/browser/browser-new-tab'
import {
  isDesktopSessionLive,
  useDesktopSessionStore,
} from '../../features/remote-desktop/desktop-session-store'
import {
  BrowserIdentityIcon,
  DesktopIdentityIcon,
  TabTypeIcon,
  accountBadgeFor,
} from '../../features/tab-identity/TabIdentityIcon'
import { browserMonogram, desktopIdentity } from '../../features/tab-identity/tab-identity'
import { FloatingSurface } from '../common/FloatingSurface'
import type { BrowserAudioTab } from '@shared/ipc/browser'
import { TabMuteButton } from '../../features/browser-audio/BrowserAudio'
import { IconChevronDown, IconClose, IconPageAudio } from '../common/Icons'

export function WorkbenchTabIcon({
  tab,
  live,
  accountLabels = {},
}: {
  tab: Tab
  live?: boolean
  accountLabels?: Record<string, string>
}): React.ReactElement {
  const browserTab = useBrowserStore((state) =>
    tab.type === 'browser' ? state.tabs[tab.id] : undefined,
  )
  const browserLoading = useBrowserAddressBarStore((state) =>
    tab.type === 'browser' ? Boolean(state.pages[tab.id]?.loading) : false,
  )
  const desktopLive = useDesktopSessionStore((state) =>
    tab.type === 'remote-desktop' ? isDesktopSessionLive(state.sessions[tab.id]) : false,
  )
  if (tab.type === 'remote-desktop') {
    return (
      <DesktopIdentityIcon
        live={live ?? desktopLive}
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
    if (browserLoading || browserTab?.navigation?.status === 'loading') {
      return <span className="tab-loading-spinner" aria-hidden="true" />
    }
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

export function filterOverflowTabs(
  tabs: readonly Tab[],
  query: string,
  titleFor: (tab: Tab) => string,
  browserTabs: Partial<
    Record<string, Pick<BrowserTabState, 'url'> & Partial<Pick<BrowserTabState, 'title'>>>
  >,
): Tab[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return [...tabs]
  return tabs.filter((tab) => {
    if (titleFor(tab).toLowerCase().includes(normalized)) return true
    if (
      [tab.filePath, tab.remoteFile?.path].some((path) => path?.toLowerCase().includes(normalized))
    )
      return true
    if (tab.title.toLowerCase().includes(normalized)) return true
    if (tab.type === 'browser') {
      const url = (browserTabs[tab.id]?.url ?? tab.initialUrl ?? '').toLowerCase()
      if (
        url.includes(normalized) ||
        browserTabs[tab.id]?.title?.toLowerCase().includes(normalized)
      )
        return true
    }
    return false
  })
}

export function TabOverflowMenu({
  detachedTabs = [],
  buttonRef,
  count,
  tabs,
  activeTabId,
  titleFor,
  accountLabels,
  audioByTab,
  hiddenAudio = [],
  onActivate,
  onClose,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>
  detachedTabs?: Tab[]
  count: number
  tabs: Tab[]
  activeTabId: string | null
  titleFor: (tab: Tab) => string
  accountLabels?: Record<string, string>
  audioByTab?: Map<string, BrowserAudioTab>
  /** 未显示在标签栏中的发声网页。 */
  hiddenAudio?: BrowserAudioTab[]
  onActivate: (id: string) => void
  onClose?: (id: string) => void
}): React.ReactElement | null {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const initialFocus = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const browserTabs = useBrowserStore((state) => state.tabs)

  const all = [...tabs, ...detachedTabs]
  const showSearch = detachedTabs.length > 0 || tabs.length > 8 || (open && query.length > 0)
  const filteredTabs = showSearch ? filterOverflowTabs(all, query, titleFor, browserTabs) : all
  const safeHighlightedIndex =
    filteredTabs.length === 0 ? -1 : Math.min(highlightedIndex, filteredTabs.length - 1)

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const activeIdx = tabs.findIndex((tab) => tab.id === activeTabId)
    setHighlightedIndex(activeIdx >= 0 ? activeIdx : 0)
  }, [open])

  if (count <= 0 && !detachedTabs.length && !open) return null

  const close = (): void => {
    setOpen(false)
    setQuery('')
    buttonRef.current?.focus({ preventScroll: true })
  }

  const scrollRowIntoView = (index: number): void => {
    const row = listRef.current?.querySelectorAll<HTMLElement>('.tab-overflow-row')[index]
    row?.scrollIntoView({ block: 'nearest' })
  }

  const activate = (id: string): void => {
    if (detachedTabs.some((tab) => tab.id === id)) void activateOrFocusTab(id)
    else onActivate(id)
  }
  const label = `全部标签（${count} 个未完整显示${detachedTabs.length ? `，独立窗口 ${detachedTabs.length}` : ''}${hiddenAudio.length ? `，${hiddenAudio.length} 个网页有声音或已静音` : ''}）`
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tab-overflow-trigger"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        {hiddenAudio.length > 0 && (
          <IconPageAudio muted={hiddenAudio.every((tab) => tab.muted)} size={12} />
        )}
        <span className="tab-overflow-label">
          {count ? '+' + count : '独立窗口 ' + detachedTabs.length}
        </span>
        {detachedTabs.length > 0 && (
          <span aria-hidden="true" className="detached-trigger-measure">
            独立窗口 {detachedTabs.length}
          </span>
        )}
        <IconChevronDown size={11} />
      </button>
      <FloatingSurface
        open={open}
        anchorRef={buttonRef}
        initialFocusRef={showSearch ? searchInputRef : initialFocus}
        placement="bottom-end"
        className="tab-overflow-popover"
        style={{ maxHeight: 'min(360px, calc(100vh - 16px))' }}
        onRequestClose={close}
      >
        {showSearch && (
          <div className="tab-overflow-search-wrap">
            <input
              ref={searchInputRef}
              type="search"
              className="tab-overflow-search"
              value={query}
              placeholder="搜索已打开的标签"
              aria-label="搜索已打开的标签"
              onChange={(event) => {
                setQuery(event.target.value)
                setHighlightedIndex(0)
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Tab') {
                  close()
                  return
                }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  if (!filteredTabs.length) return
                  const delta = event.key === 'ArrowDown' ? 1 : -1
                  const base = safeHighlightedIndex < 0 ? 0 : safeHighlightedIndex
                  const next = (base + delta + filteredTabs.length) % filteredTabs.length
                  setHighlightedIndex(next)
                  scrollRowIntoView(next)
                  return
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  const target =
                    safeHighlightedIndex >= 0 ? filteredTabs[safeHighlightedIndex] : undefined
                  if (target) {
                    close()
                    activate(target.id)
                  }
                }
              }}
            />
          </div>
        )}
        <div
          ref={listRef}
          role="menu"
          aria-label="全部标签"
          className="tab-overflow-list"
          onKeyDown={(event) => {
            if (event.key === 'Tab') {
              close()
              return
            }
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                'button[role="menuitemradio"]',
              ),
            )
            if (!items.length) return
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            items[
              (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            ]?.focus()
          }}
        >
          {filteredTabs.length === 0 ? (
            <div className="tab-overflow-empty">没有匹配的标签</div>
          ) : (
            filteredTabs.map((tab, index) => {
              const selected = tab.id === activeTabId
              const title = titleFor(tab)
              const audio = audioByTab?.get(tab.id)
              const closable =
                !detachedTabs.includes(tab) &&
                Boolean(onClose) &&
                !tab.pinned &&
                tab.type !== 'workspace-home'
              return (
                <Fragment key={tab.id}>
                  {detachedTabs.includes(tab) &&
                    !detachedTabs.includes(filteredTabs[index - 1]) && (
                      <div className="detached-heading">独立窗口</div>
                    )}
                  <div
                    className={`tab-overflow-row${showSearch && index === safeHighlightedIndex ? ' highlighted' : ''}`}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      className="tab-overflow-item"
                      role="menuitemradio"
                      ref={selected || (!activeTabId && index === 0) ? initialFocus : undefined}
                      aria-checked={selected}
                      title={title}
                      aria-label={title}
                      onClick={() => {
                        close()
                        activate(tab.id)
                      }}
                    >
                      <WorkbenchTabIcon tab={tab} accountLabels={accountLabels} />
                      <span>{title}</span>
                    </button>
                    {audio && <TabMuteButton tab={audio} title={title} />}
                    {closable && (
                      <button
                        type="button"
                        tabIndex={-1}
                        className="tab-overflow-close"
                        title={`关闭 ${title}`}
                        aria-label={`关闭 ${title}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          onClose?.(tab.id)
                        }}
                      >
                        <IconClose size={12} />
                      </button>
                    )}
                  </div>
                </Fragment>
              )
            })
          )}
        </div>
      </FloatingSurface>
    </>
  )
}
