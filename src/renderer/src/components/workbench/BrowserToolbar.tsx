import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { resolveAndOpenWebResourceTab } from '../../features/web-resources/web-resource-tab'
import { BrowserTaskControls, usePageTask } from './BrowserTaskControls'
import { BrowserAccountMenu } from './BrowserAccountMenu'
import { usePageScreenshot } from './use-page-screenshot'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserTabState } from '../../stores/browser-store'
import type { Tab } from '../../types'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { notifyWebResourcesChanged } from '../../features/web-resources/web-resource-events'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  IconCheck,
  IconDownload,
  IconLink,
  IconBrowserBack,
  IconBookmark,
  IconChevronDown,
  IconClose,
  IconEraser,
  IconError,
  IconGlobe,
  IconHistory,
  IconLock,
  IconUser,
  IconBrowserForward,
  IconFitWidth,
  IconMobile,
  IconMonitor,
  IconPin,
  IconRefresh,
  IconSearch,
  IconZoomIn,
  IconZoomOut,
} from '../common/Icons'
import { BrowserNightModeButton } from './BrowserNightModeButton'
import { BrowserHistoryMenu } from './BrowserHistoryMenu'
import { BrowserDownloadsMenu } from './BrowserDownloadsMenu'
import { FloatingSurface } from '../common/FloatingSurface'
import { useBrowserStore } from '../../stores/browser-store'
import {
  buildBrowserAddressSuggestions,
  type BrowserAddressSuggestion,
} from '../../features/browser/browser-address-suggestions'
import { useBrowserHistory } from '../../features/browser/use-browser-history'
import { BrowserOpenAs } from './ContentPresentationBar'
import { PageBar } from './PageBar'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import { useToastStore } from '../common/Toast'
import {
  closeBrowserFind,
  runBrowserFind,
  stopBrowserFindSelection,
} from '../../features/browser/browser-find-controller'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { getBrowserTabMode } from '../../features/browser/browser-tab-mode'
import {
  getBrowserSiteLabel,
  useBrowserAddressBarStore,
} from '../../features/browser/browser-address-bar-store'
import { useSettingsStore } from '../../stores/settings-store'
import './browser-toolbar.css'

interface BrowserToolbarProps {
  tabId: string
  tab: Tab
  browserState: BrowserTabState | undefined
  autoFocusAddress?: boolean
  onAddressFocusHandled?: (tabId: string) => void
  onUrlInputChange: (tabId: string, value: string) => void
  onNavigate: (value: string) => void
  onOpenUrl: (url: string) => void
  /**
   * 紧凑模式：后退 / 前进 / 刷新、网站名和操作按钮渲染进标签行挂载点（stripSlot），
   * 这里只保留展开面板。挂载点尚未就绪时不渲染导航，避免闪出独立一行。
   */
  compact?: boolean
  stripSlot?: HTMLElement | null
  /** 紧凑模式下网站名已原地变成网址输入框。 */
  editingAddress?: boolean
  onStartEditingAddress?: () => void
  /** 回车、Esc、失焦后回到网站名。 */
  onStopEditingAddress?: () => void
}

export function usesTwoRowBrowserToolbar(autoHide: boolean, split: boolean): boolean {
  return !autoHide || split
}

export function shouldNavigateBrowserAddress(input: {
  key: string
  nativeIsComposing: boolean
  compositionActive: boolean
}): boolean {
  return input.key === 'Enter' && !input.nativeIsComposing && !input.compositionActive
}

export function shouldQueueBrowserAddressNavigation(input: {
  key: string
  nativeIsComposing: boolean
  compositionActive: boolean
}): boolean {
  return input.key === 'Enter' && (input.nativeIsComposing || input.compositionActive)
}

const MIN_BROWSER_ZOOM_PERCENT = 30
const MAX_BROWSER_ZOOM_PERCENT = 300

export function normalizeBrowserZoomPercent(value: string): number | null {
  const normalized = value.trim().replace(/%$/, '').trim()
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null
  const percent = Number(normalized)
  if (!Number.isFinite(percent)) return null
  return Math.min(MAX_BROWSER_ZOOM_PERCENT, Math.max(MIN_BROWSER_ZOOM_PERCENT, Math.round(percent)))
}

export function inferWebResourceDisplayName(
  browserState: Pick<BrowserTabState, 'title' | 'url' | 'urlInput'> | undefined,
): string {
  const title = browserState?.title?.trim()
  if (title && title !== '浏览器' && title !== '新标签页') return title.slice(0, 160)
  for (const candidate of [browserState?.url, browserState?.urlInput]) {
    if (!candidate?.trim()) continue
    try {
      const url = new URL(candidate)
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return url.hostname.replace(/^www\./, '').slice(0, 160)
      }
    } catch {
      // 地址尚未形成有效网页时不猜测名称。
    }
  }
  return ''
}

export function getBrowserEnvironmentLabel(
  tab: Pick<Tab, 'title' | 'browserProfile' | 'webResourceRef' | 'webResourceDraftRef'>,
  accountLabel?: string | null,
): string {
  const mode = getBrowserTabMode(tab)
  if (mode === 'ordinary') return '当前页面暂不可保存账号'
  if (mode === 'account-draft') return '普通浏览器 · 登录可保存'
  if (mode === 'account') return `账号 · ${accountLabel?.trim() || tab.title}`
  return '环境异常'
}

function BrowserMoreIcon(): React.ReactElement {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="3.25" cy="8" r="1.35" fill="currentColor" />
      <circle cx="8" cy="8" r="1.35" fill="currentColor" />
      <circle cx="12.75" cy="8" r="1.35" fill="currentColor" />
    </svg>
  )
}

export function BrowserToolbar({
  tabId,
  tab,
  browserState,
  autoFocusAddress = false,
  onAddressFocusHandled,
  onUrlInputChange,
  onNavigate,
  onOpenUrl,
  compact = false,
  stripSlot = null,
  editingAddress = false,
  onStartEditingAddress,
  onStopEditingAddress,
}: BrowserToolbarProps): React.ReactElement {
  const addressKey = useCommandShortcutLabel('browser.navigate')
  const findKey = useCommandShortcutLabel('workbench.find')
  const backKey = useCommandShortcutLabel('browser.back')
  const forwardKey = useCommandShortcutLabel('browser.forward')
  const reloadKey = useCommandShortcutLabel('browser.reload')
  const [expandedPanel, setExpandedPanel] = useState<
    'save' | 'options' | 'account' | 'capture' | 'display' | 'history' | 'downloads' | null
  >(null)
  const panelTriggerRef = useRef<HTMLButtonElement | null>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const [pane, setPane] = useState(1024)
  const [copied, setCopied] = useState(false)
  const task = usePageTask(tabId)
  const shot = usePageScreenshot(tabId, browserState?.url, moreButtonRef)
  const space = compact ? pane * 0.67 : pane
  const room = space - (task ? 156 : 0)
  const foldedAccount = task && space <= 500 && !tab.webResourceDraftRef
  const signals = useBrowserAddressBarStore((state) => state.pages[tabId])
  const back = signals?.canGoBack ?? (browserState?.historyIndex ?? 0) > 0
  const forward =
    signals?.canGoForward ??
    (!!browserState && browserState.historyIndex < browserState.history.length - 1)
  useEffect(() => {
    const el = shellRef.current?.parentElement
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setPane(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])
  const menuRef = useRef<HTMLElement>(null)
  const zoomInputRef = useRef<HTMLInputElement>(null)
  const [displayName, setDisplayName] = useState('')
  const [saving, setSaving] = useState(false)
  const [clearingCache, setClearingCache] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [duplicateAccountId, setDuplicateAccountId] = useState<string | null>(null)
  const [accountLabel, setAccountLabel] = useState<string | null>(null)
  const zoomPercent = Math.round((browserState?.zoomFactor ?? 1) * 100)
  const [zoomDraft, setZoomDraft] = useState(String(zoomPercent))
  const [editingZoom, setEditingZoom] = useState(false)
  const findSession = useBrowserFindStore((state) => state.sessions[tabId])
  const setFindQuery = useBrowserFindStore((state) => state.setQuery)
  const showToast = useToastStore((state) => state.show)
  const findInputRef = useRef<HTMLInputElement>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const urlCompositionActiveRef = useRef(false)
  const navigateAfterCompositionRef = useRef(false)
  const cancelZoomCommitRef = useRef(false)
  const zoomEditedRef = useRef(false)
  const draftId = tab.webResourceDraftRef?.draftId
  const browserNightMode = useSettingsStore((state) => state.settings.browserNightMode)
  const compactSetting = useSettingsStore((state) => state.settings.browserAddressBarAutoHide)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const pageLoading = useBrowserAddressBarStore((state) => Boolean(state.pages[tabId]?.loading))
  const isLoading = pageLoading || browserState?.navigation?.status === 'loading'
  const searchEngine = useSettingsStore((state) => state.settings.browserSearchEngine) ?? 'bing'
  const bookmarks = useBrowserStore((state) => state.bookmarks)
  const addBookmark = useBrowserStore((state) => state.addBookmark)
  const removeBookmark = useBrowserStore((state) => state.removeBookmark)
  const addressFieldRef = useRef<HTMLDivElement>(null)
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [highlightedSuggestion, setHighlightedSuggestion] = useState(0)
  const { history } = useBrowserHistory(500, suggestionsOpen)
  const environmentLabel = tab.browserSaveError
    ? '暂不可保存账号，' + tab.browserSaveError
    : getBrowserEnvironmentLabel(tab, accountLabel)

  const closePanel = (): void => {
    if (saving) return
    setExpandedPanel(null)
    const trigger = panelTriggerRef.current
    const visibleTrigger = trigger?.getClientRects().length ? trigger : moreButtonRef.current
    visibleTrigger?.focus({ preventScroll: true })
  }
  useEscapeDismiss(expandedPanel === 'save', closePanel)
  const dismissOptions = () => {
    // Escape dismisses the expansion before the input receives its own key event.
    // Discard an unsubmitted percentage before restoring focus triggers blur.
    cancelZoomCommitRef.current = true
    setZoomDraft(String(zoomPercent))
    setEditingZoom(false)
    closePanel()
  }

  const toggleOptions = (trigger: HTMLButtonElement, focusZoom = false): void => {
    if (saving) return
    panelTriggerRef.current = trigger
    setExpandedPanel((current) => (current === 'options' ? null : 'options'))
    if (focusZoom && expandedPanel !== 'options') {
      requestAnimationFrame(() => {
        zoomInputRef.current?.focus()
        zoomInputRef.current?.select()
      })
    }
  }
  useEffect(() => {
    if (!expandedPanel) return
    const frame = requestAnimationFrame(() => {
      if (menuRef.current && !menuRef.current.contains(document.activeElement))
        menuRef.current
          .querySelector<HTMLButtonElement>('button:enabled')
          ?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [expandedPanel])
  const addressProtocol = /^https:/i.test(browserState?.url ?? '')
    ? 'HTTPS'
    : /^http:/i.test(browserState?.url ?? '')
      ? 'HTTP'
      : null

  const startEditingRef = useRef(onStartEditingAddress)
  startEditingRef.current = onStartEditingAddress
  const siteLabel =
    getBrowserSiteLabel(browserState?.url) ??
    getBrowserSiteLabel(browserState?.navigation?.targetUrl)

  // 网站名展开成输入框时：从当前网址开始编辑（打开失败时保留刚输入的地址以便重试），并聚焦全选。
  useEffect(() => {
    if (!compact || !editingAddress) return
    const state = browserState
    if (state?.url && state.navigation?.status !== 'failed') {
      const current = getBrowserSiteLabel(state.url) ? state.url : ''
      if (current && current !== state.urlInput) onUrlInputChange(tabId, current)
    }
    const frame = requestAnimationFrame(() => {
      urlInputRef.current?.focus()
      urlInputRef.current?.select()
    })
    return () => cancelAnimationFrame(frame)
    // 只在进入编辑的那一刻同步；编辑中不随网址变化覆盖用户输入。
  }, [compact, editingAddress, tabId])

  useEffect(() => {
    setExpandedPanel(null)
    setDisplayName('')
    setSaveError(null)
    setDuplicateAccountId(null)
  }, [tabId])

  useEffect(() => {
    const accountId = tab.webResourceRef?.accountId
    if (!accountId || !tab.workspaceRef) {
      setAccountLabel(null)
      return
    }
    let cancelled = false
    void window.cclinkStudio.webResources
      .getSnapshot({ workspaceRef: tab.workspaceRef })
      .then((result) => {
        if (cancelled) return
        setAccountLabel(
          result.success
            ? (result.data.accounts.find((account) => account.id === accountId)?.label ?? null)
            : null,
        )
      })
      .catch(() => {
        if (!cancelled) setAccountLabel(null)
      })
    return () => {
      cancelled = true
    }
  }, [tab.webResourceRef?.accountId, tab.workspaceRef])

  useEffect(() => {
    if (!findSession?.open) return
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
    if (findSession.query.trim()) {
      void runBrowserFind(tabId, { forward: true, findNext: false }, findSession.query)
    }
  }, [findSession?.open])

  useEffect(() => {
    if (!autoFocusAddress || findSession?.open) return
    let cancelled = false
    let animationFrame = 0

    void window.cclinkStudio.window
      .focusRenderer()
      .catch((error) => {
        console.warn('[BrowserToolbar] 新标签页焦点切回工作台失败:', error)
      })
      .then(() => {
        if (cancelled) return
        if (compact) startEditingRef.current?.()
        animationFrame = requestAnimationFrame(() => {
          if (cancelled) return
          urlInputRef.current?.focus()
          urlInputRef.current?.select()
          if (browserState?.ready) onAddressFocusHandled?.(tabId)
        })
      })

    return () => {
      cancelled = true
      cancelAnimationFrame(animationFrame)
    }
  }, [
    autoFocusAddress,
    browserState?.ready,
    compact,
    findSession?.open,
    onAddressFocusHandled,
    tabId,
  ])

  useEffect(() => {
    if (!editingZoom) setZoomDraft(String(zoomPercent))
  }, [editingZoom, zoomPercent])

  const commitZoom = (): void => {
    const shouldCommit = zoomEditedRef.current && !cancelZoomCommitRef.current
    zoomEditedRef.current = false
    cancelZoomCommitRef.current = false
    setEditingZoom(false)
    if (!shouldCommit) {
      setZoomDraft(String(zoomPercent))
      return
    }
    const percent = normalizeBrowserZoomPercent(zoomDraft)
    if (percent === null) {
      setZoomDraft(String(zoomPercent))
      return
    }
    setZoomDraft(String(percent))
    void window.cclinkStudio.browser.setZoom(tabId, percent / 100)
  }

  const updateFindQuery = (value: string): void => {
    setFindQuery(tabId, value)
    if (value.trim()) void runBrowserFind(tabId, { forward: true, findNext: false }, value)
    else void stopBrowserFindSelection(tabId)
  }

  const saveDraft = async (duplicateResolution?: 'save-another'): Promise<void> => {
    if (!draftId || !tab.workspaceRef) return
    const normalizedDisplayName = displayName.trim()
    if (!normalizedDisplayName) {
      setSaveError('请输入账号显示名称')
      showToast('请输入账号显示名称后再保存', 'error')
      console.warn('[WebResources] 保存未开始：账号显示名称为空', { tabId })
      return
    }
    setSaving(true)
    setSaveError(null)
    setDuplicateAccountId(null)
    console.info('[WebResources] 开始保存网站账号', { tabId, duplicateResolution })
    try {
      const result = await window.cclinkStudio.webResources.saveDraft({
        workspaceRef: tab.workspaceRef,
        draftId,
        tabId,
        displayName: normalizedDisplayName,
        duplicateResolution,
      })
      if (!result.success) {
        setSaveError(result.error.message)
        setDuplicateAccountId(result.error.context?.existingAccountId ?? null)
        showToast(result.error.message, 'error')
        console.warn('[WebResources] 网站账号保存被拒绝', {
          tabId,
          code: result.error.code,
        })
        return
      }
      useTabStore.getState().bindWebResourceDraft(tabId, {
        title: result.data.website.name,
        initialUrl: result.data.website.entryUrl,
        browserProfile: result.data.account.browserProfileId,
        webResourceRef: { accountId: result.data.account.id },
      })
      setExpandedPanel(null)
      notifyWebResourcesChanged()
      showToast('已保存到全局网站与账号', 'success')
      console.info('[WebResources] 网站账号保存成功', {
        tabId,
        accountId: result.data.account.id,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setSaveError(message)
      showToast(message, 'error')
      console.error('[WebResources] 网站账号保存异常', { tabId, message })
    } finally {
      setSaving(false)
    }
  }

  const prepareSave = (): void => {
    if (!draftId || !tab.workspaceRef || tab.webResourceRef) return
    setDisplayName((current) => current || inferWebResourceDisplayName(browserState))
    setSaveError(null)
    setExpandedPanel('save')
  }

  const openExistingAccount = async (): Promise<void> => {
    if (!draftId || !duplicateAccountId || !tab.workspaceRef) return
    setSaving(true)
    setSaveError(null)
    try {
      // Another page can still own the draft and its unsaved form.
      await resolveAndOpenWebResourceTab(duplicateAccountId, tab.workspaceRef, { matchEntry: true })
      setExpandedPanel(null)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const [stopping, setStopping] = useState(false)
  const pageAction = async (action: 'copy-url' | 'stop' | 'print' | 'open-external') => {
    if (action === 'stop') {
      if (stopping) return
      setStopping(true)
    }
    const navigation = useBrowserStore.getState().tabs[tabId]?.navigation
    try {
      const done = await window.cclinkStudio.browser.pageAction(tabId, action)
      if (action === 'open-external' && done) showToast('已交给系统浏览器', 'success')
      if (action === 'copy-url') {
        setCopied(true)
        showToast('已复制当前网址', 'success')
      }
      const current = useBrowserStore.getState().tabs[tabId]
      if (
        action === 'stop' &&
        navigation &&
        (current?.navigation === navigation ||
          (!current?.navigation &&
            current?.urlInput === navigation.targetUrl &&
            !current.addressDraft))
      )
        useBrowserStore.getState().clearNavigation(tabId)
    } catch (error) {
      showToast(error instanceof Error ? error.message : '网页操作失败', 'error')
    } finally {
      if (action === 'stop') setStopping(false)
    }
  }
  const copyButton = addressProtocol && !task && (
    <button
      className="browser-copy-url"
      type="button"
      title="复制当前网址"
      aria-label="复制当前网址"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void pageAction('copy-url')}
    >
      {copied ? (
        <IconCheck size={14} />
      ) : (
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <rect x="6" y="6" width="8" height="9" rx="1" />
          <path d="M10 4V1H2v9h2" />
        </svg>
      )}
    </button>
  )
  const taskControls = task && (
    <BrowserTaskControls key={task.id} task={task} url={browserState?.url ?? ''} />
  )
  const navButtons = (
    <>
      {tab.fromGlobalSearch && (
        <button
          type="button"
          className="page-bar-button browser-search-return"
          title="返回搜索"
          aria-label="返回搜索"
          onClick={() =>
            void useCommandStore
              .getState()
              .executeCommand('workbench.globalSearch', { source: 'toolbar' })
          }
        >
          <IconSearch size={15} />
          {room > 720 && <span>返回搜索</span>}
        </button>
      )}
      <button
        disabled={!back}
        type="button"
        className="page-bar-button browser-back-button"
        onClick={() => void window.cclinkStudio.browser.goBack(tabId)}
        title={backKey ? `后退（${backKey}）` : '后退'}
        aria-label="后退"
      >
        <IconBrowserBack size={16} />
      </button>
      {room > 500 && (
        <button
          disabled={!forward}
          type="button"
          className="page-bar-button browser-forward-button"
          onClick={() => void window.cclinkStudio.browser.goForward(tabId)}
          title={forwardKey ? `前进（${forwardKey}）` : '前进'}
          aria-label="前进"
        >
          <IconBrowserForward size={16} />
        </button>
      )}
      <button
        type="button"
        disabled={stopping}
        className="page-bar-button browser-reload-button"
        onClick={() =>
          isLoading ? void pageAction('stop') : void window.cclinkStudio.browser.reload(tabId)
        }
        title={isLoading ? '停止加载网页' : reloadKey ? `刷新（${reloadKey}）` : '刷新'}
        aria-label={isLoading ? '停止加载网页' : '刷新'}
      >
        {isLoading ? <IconClose size={16} /> : <IconRefresh size={16} />}
      </button>
    </>
  )
  const statusHost =
    findSession?.open && space <= 376 && task && draftId && typeof document !== 'undefined'
      ? document.querySelector('.status-bar-left')
      : null
  const findBar = findSession?.open ? (
    <div className="browser-find-bar" role="search">
      <input
        ref={findInputRef}
        value={findSession.query}
        onChange={(event) => updateFindQuery(event.target.value)}
        onFocus={() => void window.cclinkStudio.window.focusRenderer()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            void runBrowserFind(
              tabId,
              {
                forward: !event.shiftKey,
                findNext: findSession.matches > 0,
              },
              event.currentTarget.value,
            )
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            void closeBrowserFind(tabId)
          }
        }}
        placeholder="在网页中查找"
        aria-label="在网页中查找"
      />
      {statusHost &&
        createPortal(
          <span className="status-bar-item" aria-live="polite">
            {findSession.error || `${findSession.activeMatchOrdinal}/${findSession.matches}`}
          </span>,
          statusHost,
        )}
      {!statusHost && (
        <span className={findSession.error ? 'browser-find-error' : 'browser-find-count'}>
          {findSession.error
            ? findSession.error
            : findSession.query
              ? `${findSession.activeMatchOrdinal}/${findSession.matches}`
              : '0/0'}
        </span>
      )}
      <button
        type="button"
        className="browser-find-text-button"
        disabled={!findSession.matches}
        title="上一个匹配项"
        aria-label="上一个匹配项"
        onClick={() => void runBrowserFind(tabId, { forward: false, findNext: true })}
      >
        ↑
      </button>
      <button
        type="button"
        className="browser-find-text-button"
        disabled={!findSession.matches}
        title="下一个匹配项"
        aria-label="下一个匹配项"
        onClick={() => void runBrowserFind(tabId, { forward: true, findNext: true })}
      >
        ↓
      </button>
      <button
        type="button"
        className="browser-find-text-button"
        title="关闭查找"
        aria-label="关闭查找"
        onClick={() => void closeBrowserFind(tabId)}
      >
        ×
      </button>
    </div>
  ) : null

  const suggestions = useMemo<BrowserAddressSuggestion[]>(
    () =>
      suggestionsOpen
        ? buildBrowserAddressSuggestions({
            query: browserState?.urlInput ?? '',
            engine: searchEngine,
            currentUrl: browserState?.url,
            bookmarks: bookmarks.map((bookmark) => ({
              url: bookmark.url,
              title: bookmark.title,
              at: bookmark.createdAt,
            })),
            history: history.map((entry) => ({
              url: entry.url,
              title: entry.title,
              at: entry.visitedAt,
            })),
          })
        : [],
    [bookmarks, browserState?.url, browserState?.urlInput, history, searchEngine, suggestionsOpen],
  )
  const closeSuggestions = (): void => {
    setSuggestionsOpen(false)
    setHighlightedSuggestion(0)
  }
  const chooseSuggestion = (suggestion: BrowserAddressSuggestion): void => {
    closeSuggestions()
    onUrlInputChange(tabId, suggestion.url)
    onNavigate(suggestion.url)
  }
  useEffect(() => {
    closeSuggestions()
  }, [tabId])

  const currentPageUrl = browserState?.url ?? ''
  const bookmarkable = /^https?:\/\//i.test(currentPageUrl)
  const currentBookmark = bookmarkable
    ? bookmarks.find((bookmark) => bookmark.url === currentPageUrl)
    : undefined
  const toggleBookmark = (): void => {
    if (!bookmarkable) return
    if (currentBookmark) {
      removeBookmark(currentBookmark.id)
      showToast('已取消收藏', 'info')
      return
    }
    addBookmark({
      url: currentPageUrl,
      title: browserState?.title || getBrowserSiteLabel(currentPageUrl) || currentPageUrl,
      faviconUrl: browserState?.faviconUrl ?? null,
    })
    showToast('已收藏到当前项目', 'success')
  }

  const addressField = (
    <div className="browser-address-field" ref={addressFieldRef}>
      <IconGlobe size={15} />
      {addressProtocol && (
        <span
          className={`browser-address-protocol ${addressProtocol === 'HTTP' ? 'plain-http' : ''}`}
          title={addressProtocol === 'HTTP' ? 'HTTP 连接（未加密）' : 'HTTPS 连接'}
        >
          {addressProtocol}
        </span>
      )}
      <input
        ref={urlInputRef}
        className="url-input"
        value={browserState?.urlInput ?? ''}
        onChange={(event) => {
          onUrlInputChange(tabId, event.target.value)
          setHighlightedSuggestion(0)
          setSuggestionsOpen(Boolean(event.target.value.trim()))
        }}
        onCompositionStart={() => {
          urlCompositionActiveRef.current = true
          navigateAfterCompositionRef.current = false
        }}
        onCompositionEnd={(event) => {
          urlCompositionActiveRef.current = false
          if (!navigateAfterCompositionRef.current) return
          navigateAfterCompositionRef.current = false
          onNavigate(event.currentTarget.value)
        }}
        onFocus={() => {
          void window.cclinkStudio.window.focusRenderer()
        }}
        onBlur={(event) => {
          closeSuggestions()
          // 紧凑模式：焦点离开输入框（点网页、点别处、切走应用）即回到网站名。
          if (!compact) return
          const next = event.relatedTarget
          if (next instanceof Node && event.currentTarget.form?.contains(next)) return
          onStopEditingAddress?.()
        }}
        onKeyDown={(event) => {
          const primaryModifier = event.metaKey || event.ctrlKey
          const key = event.key.toLowerCase()

          if (
            shouldQueueBrowserAddressNavigation({
              key: event.key,
              nativeIsComposing: event.nativeEvent.isComposing,
              compositionActive: urlCompositionActiveRef.current,
            })
          ) {
            navigateAfterCompositionRef.current = true
            return
          }

          if (
            suggestionsOpen &&
            suggestions.length > 0 &&
            (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            setHighlightedSuggestion(
              (current) => (current + step + suggestions.length) % suggestions.length,
            )
            return
          }

          if (primaryModifier && !event.altKey && !event.shiftKey && key === 'a') {
            event.preventDefault()
            event.currentTarget.select()
            return
          }

          if (primaryModifier && !event.altKey && !event.shiftKey && key === 'c') {
            const input = event.currentTarget
            const start = input.selectionStart ?? 0
            const end = input.selectionEnd ?? start
            if (end > start) {
              event.preventDefault()
              const selectedText = input.value.slice(start, end)
              void copyTextToClipboard(selectedText).catch((error) => {
                console.error('[BrowserToolbar] 地址复制失败:', error)
              })
            }
            return
          }

          if (
            shouldNavigateBrowserAddress({
              key: event.key,
              nativeIsComposing: event.nativeEvent.isComposing,
              compositionActive: urlCompositionActiveRef.current,
            })
          ) {
            event.preventDefault()
            const highlighted = suggestionsOpen ? suggestions[highlightedSuggestion] : undefined
            closeSuggestions()
            if (highlighted && highlightedSuggestion > 0) {
              chooseSuggestion(highlighted)
              return
            }
            onNavigate(event.currentTarget.value)
            return
          }

          if (
            event.key === 'Escape' &&
            !event.nativeEvent.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            !urlCompositionActiveRef.current
          ) {
            event.preventDefault()
            onUrlInputChange(tabId, browserState?.url ?? event.currentTarget.value)
            event.currentTarget.blur()
            onStopEditingAddress?.()
          }
        }}
        placeholder="搜索或输入网址"
        aria-label="浏览器地址"
        aria-autocomplete="list"
        aria-expanded={suggestionsOpen && suggestions.length > 0}
        aria-controls={`browser-address-suggestions-${tabId}`}
      />
      {copyButton}
      <FloatingSurface
        anchorRef={addressFieldRef}
        open={suggestionsOpen && suggestions.length > 0}
        placement="bottom-start"
        gap={4}
        matchAnchorWidth
        role="listbox"
        className="browser-address-suggestions"
        style={{ maxHeight: 'min(360px, calc(100vh - 16px))' }}
        onRequestClose={closeSuggestions}
      >
        <div id={`browser-address-suggestions-${tabId}`}>
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.id}
              type="button"
              role="option"
              aria-selected={index === highlightedSuggestion}
              className={`browser-address-suggestion kind-${suggestion.kind}${
                index === highlightedSuggestion ? ' highlighted' : ''
              }`}
              // 保持输入框焦点，避免紧凑模式失焦收起地址栏。
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlightedSuggestion(index)}
              onClick={() => chooseSuggestion(suggestion)}
              title={suggestion.url}
              aria-label={`${suggestion.title} ${suggestion.detail}`}
            >
              {suggestion.kind === 'search' ? (
                <IconSearch size={13} />
              ) : suggestion.kind === 'bookmark' ? (
                <IconBookmark size={13} />
              ) : suggestion.kind === 'history' ? (
                <IconHistory size={13} />
              ) : (
                <IconGlobe size={13} />
              )}
              <span className="browser-address-suggestion-title">{suggestion.title}</span>
              <span className="browser-address-suggestion-detail">{suggestion.detail}</span>
            </button>
          ))}
        </div>
      </FloatingSurface>
    </div>
  )

  const plainHttp = /^http:/i.test(browserState?.url ?? '')
  const secure = /^https:/i.test(browserState?.url ?? '')
  const siteChip = (
    <button
      type="button"
      className={`browser-site-chip${plainHttp ? ' plain-http' : ''}${pageLoading ? ' loading' : ''}`}
      title={`${browserState?.url || '搜索或输入网址'}\n点击编辑网址${addressKey ? '（' + addressKey + '）' : ''}`}
      aria-label={
        siteLabel
          ? `当前网站 ${siteLabel}${plainHttp ? '，HTTP 未加密' : ''}，点击编辑网址`
          : '搜索或输入网址'
      }
      onClick={() => onStartEditingAddress?.()}
    >
      {secure ? (
        <IconLock size={12} className="browser-site-chip-lock" />
      ) : plainHttp ? (
        <IconError size={12} className="browser-site-chip-warning" />
      ) : (
        <IconGlobe size={13} />
      )}
      <span className={`browser-site-chip-host${siteLabel ? '' : ' placeholder'}`}>
        {siteLabel ?? '搜索或输入网址'}
      </span>
      {plainHttp && <span className="browser-site-chip-note">不安全</span>}
    </button>
  )

  const bookmarkButton = bookmarkable && (
    <button
      type="button"
      className={`page-bar-button browser-bookmark-button${currentBookmark ? ' active' : ''}`}
      title={currentBookmark ? '取消收藏' : '收藏到当前项目'}
      aria-label={currentBookmark ? '取消收藏' : '收藏到当前项目'}
      aria-pressed={Boolean(currentBookmark)}
      onClick={toggleBookmark}
    >
      <IconBookmark size={15} />
    </button>
  )

  const clearCache = async (): Promise<void> => {
    if (clearingCache) return
    setClearingCache(true)
    try {
      await window.cclinkStudio.browser.clearCacheAndReload(tabId)
      showToast('已清理缓存并重新加载，登录状态已保留', 'success')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      showToast(`清理缓存失败：${message}`, 'error')
    } finally {
      setClearingCache(false)
    }
  }

  const renderClearCacheButton = (): React.ReactNode =>
    bookmarkable && (
      <button
        type="button"
        className="page-bar-button browser-clear-cache-button"
        title="清理缓存并重新加载（保留登录状态）"
        aria-label="清理缓存并重新加载"
        aria-busy={clearingCache}
        disabled={clearingCache}
        onClick={() => {
          closePanel()
          void clearCache()
        }}
      >
        <IconEraser size={15} />
        <span>清理缓存并重新加载</span>
      </button>
    )

  const zoomSummaryButton = (
    <button
      type="button"
      className="page-bar-button browser-zoom-summary"
      title="网页缩放与显示选项"
      aria-label="网页缩放与显示选项"
      aria-expanded={expandedPanel === 'options'}
      aria-controls={`browser-options-${tabId}`}
      onClick={(event) => toggleOptions(event.currentTarget, true)}
    >
      {browserState?.zoomMode === 'fit' && <span className="zoom-mode-label">自动</span>}
      <span>{zoomPercent}%</span>
      <IconChevronDown size={12} />
    </button>
  )

  const accountButton = (
    <button
      type="button"
      className="page-bar-button bordered browser-account-button"
      data-mode={getBrowserTabMode(tab)}
      title={draftId ? '保存账号和登录状态' : `当前登录环境：${environmentLabel}`}
      aria-label={draftId ? '保存账号和登录状态' : `当前登录环境：${environmentLabel}`}
      aria-expanded={draftId ? expandedPanel === 'save' : expandedPanel === 'account'}
      aria-controls={draftId ? `browser-save-${tabId}` : `browser-options-${tabId}`}
      disabled={saving}
      onClick={(event) => {
        panelTriggerRef.current = event.currentTarget
        if (draftId) {
          if (expandedPanel === 'save') closePanel()
          else prepareSave()
        } else setExpandedPanel((current) => (current === 'account' ? null : 'account'))
      }}
    >
      <IconUser size={16} />
      <span>
        {draftId ? '保存账号' : tab.webResourceRef ? accountLabel || tab.title : '暂不可保存'}
      </span>
    </button>
  )

  const toggleNightMode = (): void => {
    void updateSettings({ browserNightMode: !browserNightMode })
  }
  const nightModeMenuItem = (
    <BrowserNightModeButton menu enabled={browserNightMode} onToggle={toggleNightMode} />
  )

  const moreButton = (
    <button
      type="button"
      ref={moreButtonRef}
      className="page-bar-button browser-more-button"
      title="更多浏览器操作"
      aria-label="更多浏览器操作"
      aria-expanded={expandedPanel === 'options'}
      aria-controls={`browser-options-${tabId}`}
      disabled={saving}
      onClick={(event) => toggleOptions(event.currentTarget)}
    >
      <BrowserMoreIcon />
    </button>
  )

  const pageBarRight = (
    <>
      {taskControls}
      <BrowserOpenAs tab={tab} />
      {zoomPercent !== 100 && room > 740 && zoomSummaryButton}
      {room > 580 && bookmarkButton}
      {room > 660 && <BrowserDownloadsMenu />}
      {!foldedAccount && accountButton}
      {room > 540 && (
        <BrowserNightModeButton enabled={browserNightMode} onToggle={toggleNightMode} />
      )}
      {moreButton}
    </>
  )

  const stripControls =
    compact && stripSlot
      ? createPortal(
          <div
            className={`browser-strip-controls${editingAddress ? ' editing' : ''}${findBar ? ' finding' : ''}${zoomPercent === 100 ? ' zoom-default' : ''}`}
            role="toolbar"
            aria-label="浏览器工具栏"
          >
            <div className="browser-unified-capsule">
              {navButtons}
              <span className="capsule-divider" aria-hidden="true" />
              {findBar ??
                (editingAddress ? (
                  <form
                    className="browser-strip-address"
                    onSubmit={(event) => event.preventDefault()}
                  >
                    {addressField}
                  </form>
                ) : (
                  <>
                    {siteChip}
                    {copyButton}
                  </>
                ))}
            </div>
            {pageBarRight}
          </div>,
          stripSlot,
        )
      : null

  return (
    <div
      ref={shellRef}
      onKeyDown={(event) => {
        if (
          isLoading &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          !expandedPanel &&
          !findBar &&
          event.target instanceof HTMLButtonElement
        ) {
          event.preventDefault()
          void pageAction('stop')
        }
      }}
      className={`browser-toolbar-shell${compact ? ' compact' : ''}`}
    >
      {stripControls}
      {!compact && (
        <PageBar
          className={`browser-page-bar${isLoading ? ' is-loading' : ''}`}
          left={navButtons}
          right={pageBarRight}
        >
          {findBar ?? addressField}
        </PageBar>
      )}

      {expandedPanel === 'save' && draftId && (
        <section
          className="browser-toolbar-expansion browser-resource-save"
          id={`browser-save-${tabId}`}
          aria-label="保存当前登录环境"
        >
          <div className="browser-expansion-heading">
            <div>
              <strong>保存当前登录环境</strong>
              <p>登录完成后，为这个账号命名。当前页面和登录状态会保留。</p>
            </div>
            <button
              type="button"
              title="关闭保存账号"
              aria-label="关闭保存账号"
              disabled={saving}
              onClick={closePanel}
            >
              <IconClose size={14} />
            </button>
          </div>
          <div className="browser-resource-save-fields">
            <input
              autoFocus
              maxLength={160}
              value={displayName}
              disabled={saving}
              onFocus={() => void window.cclinkStudio.window.focusRenderer()}
              onChange={(event) => {
                setDisplayName(event.target.value)
                if (saveError) setSaveError(null)
              }}
              aria-required="true"
              aria-invalid={Boolean(saveError)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void saveDraft()
                }
              }}
              placeholder="手机号或平台用户名（用于区分账号）"
              aria-label="账号手机号或平台用户名"
            />
            <div className="browser-resource-save-actions">
              <button
                type="button"
                title="取消保存账号"
                aria-label="取消保存账号"
                disabled={saving}
                onClick={closePanel}
              >
                取消
              </button>
              {duplicateAccountId ? (
                <>
                  <button
                    type="button"
                    title="打开已有账号"
                    aria-label="打开已有账号"
                    disabled={saving}
                    onClick={() => void openExistingAccount()}
                  >
                    打开已有账号
                  </button>
                  <button
                    type="button"
                    className="primary"
                    title="作为另一个账号保存"
                    aria-label="作为另一个账号保存"
                    disabled={saving}
                    onClick={() => void saveDraft('save-another')}
                  >
                    作为另一个账号保存
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="primary"
                  title={saving ? '正在保存账号' : '保存账号'}
                  disabled={saving}
                  onClick={() => void saveDraft()}
                >
                  {saving ? '保存中…' : '保存'}
                </button>
              )}
            </div>
          </div>
          {saveError && (
            <p className="browser-resource-save-error" role="alert">
              {saveError}
            </p>
          )}
        </section>
      )}

      {shot.surface}
      {expandedPanel === 'history' && (
        <BrowserHistoryMenu
          anchor={moreButtonRef}
          onBack={() => setExpandedPanel('options')}
          onClose={closePanel}
          onOpenUrl={onOpenUrl}
        />
      )}
      {expandedPanel === 'downloads' && (
        <BrowserDownloadsMenu
          anchor={moreButtonRef}
          onBack={() => setExpandedPanel('options')}
          onClose={closePanel}
        />
      )}
      {expandedPanel && !['save', 'history', 'downloads'].includes(expandedPanel) && (
        <FloatingSurface
          open
          anchorRef={panelTriggerRef.current?.isConnected ? panelTriggerRef : moreButtonRef}
          placement="bottom-end"
          role="dialog"
          gap={4}
          className="browser-action-panel"
          onEscape={
            expandedPanel === 'capture' ||
            expandedPanel === 'display' ||
            (expandedPanel === 'account' && foldedAccount)
              ? () => setExpandedPanel('options')
              : dismissOptions
          }
          onRequestClose={closePanel}
        >
          <section
            ref={menuRef}
            id={`browser-options-${tabId}`}
            className="browser-options-panel"
            aria-label="浏览器显示与操作"
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
              const buttons = Array.from(
                e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
              )
              const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
              e.preventDefault()
              buttons[
                (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
              ]?.focus()
            }}
          >
            {expandedPanel === 'account' ? (
              <BrowserAccountMenu tab={tab} close={closePanel} />
            ) : expandedPanel === 'capture' ? (
              <>
                <button onClick={() => setExpandedPanel('options')}>← 返回更多操作</button>
                <hr />
                <button
                  onClick={() => {
                    closePanel()
                    void shot.capture('visible')
                  }}
                >
                  截取可见区域
                </button>
                <button
                  onClick={() => {
                    closePanel()
                    void shot.capture('full')
                  }}
                >
                  整页长截图
                </button>
                <p>只截取当前网页，不包含 Studio 工具栏和侧栏。</p>
              </>
            ) : expandedPanel === 'display' ? (
              <>
                <button onClick={() => setExpandedPanel('options')}>← 返回更多操作</button>
                <hr />
                <div className="browser-segmented" role="group" aria-label="网页设备模式">
                  <button
                    type="button"
                    className={browserState?.viewMode === 'desktop' ? 'active' : ''}
                    onClick={() => window.cclinkStudio.browser.setDeviceMode(tabId, 'desktop')}
                    title="桌面版"
                    aria-label="桌面版"
                    aria-pressed={browserState?.viewMode === 'desktop'}
                  >
                    <IconMonitor size={15} />
                    <span>桌面</span>
                  </button>
                  <button
                    type="button"
                    className={browserState?.viewMode === 'mobile' ? 'active' : ''}
                    onClick={() => window.cclinkStudio.browser.setDeviceMode(tabId, 'mobile')}
                    title="移动版"
                    aria-label="移动版"
                    aria-pressed={browserState?.viewMode === 'mobile'}
                  >
                    <IconMobile size={15} />
                    <span>移动</span>
                  </button>
                </div>

                <button
                  type="button"
                  className={compactSetting ? 'active' : ''}
                  aria-pressed={Boolean(compactSetting)}
                  title={
                    compactSetting
                      ? '已并入标签行：点击恢复为标签下方独立本页栏'
                      : '并入标签行：单屏时将网页导航和网站名并入切页栏'
                  }
                  aria-label="并入标签行"
                  onClick={() =>
                    void updateSettings({ browserAddressBarAutoHide: !compactSetting })
                  }
                >
                  <IconPin size={15} />
                  <span>并入标签行</span>
                </button>

                <p>空间不足时自动使用两行，保留网址与任务控制。</p>
                {nightModeMenuItem}
              </>
            ) : (
              <>
                {findSession?.open && space <= 500 && (
                  <button
                    disabled={!back}
                    onClick={() => {
                      closePanel()
                      void window.cclinkStudio.browser.goBack(tabId)
                    }}
                  >
                    <IconBrowserBack size={15} />
                    后退
                  </button>
                )}
                {room <= 500 && (
                  <button
                    disabled={!forward}
                    onClick={() => {
                      closePanel()
                      void window.cclinkStudio.browser.goForward(tabId)
                    }}
                  >
                    <IconBrowserForward size={15} />
                    前进
                  </button>
                )}
                {foldedAccount && (
                  <button onClick={() => setExpandedPanel('account')}>
                    <IconUser size={15} />
                    当前账号 · {accountLabel || environmentLabel}
                  </button>
                )}
                {room <= 540 && nightModeMenuItem}
                {room <= 580 && bookmarkable && (
                  <button
                    onClick={() => {
                      toggleBookmark()
                      closePanel()
                    }}
                  >
                    <IconBookmark size={15} />
                    {currentBookmark ? '取消收藏' : '收藏到当前项目'}
                  </button>
                )}
                {room <= 660 && (
                  <>
                    <button onClick={() => setExpandedPanel('downloads')}>
                      <IconDownload size={15} />
                      下载
                    </button>
                    <hr />
                  </>
                )}
                <button
                  disabled={!addressProtocol}
                  onClick={() => {
                    closePanel()
                    void pageAction('copy-url')
                  }}
                >
                  <IconLink size={15} />
                  复制当前网址
                </button>
                <button
                  disabled={!addressProtocol}
                  onClick={() => {
                    closePanel()
                    void pageAction('open-external')
                  }}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="15"
                    height="15"
                    stroke="currentColor"
                    fill="none"
                    aria-hidden
                  >
                    <path d="M7 3H2v11h11V9M9 2h5v5M14 2 6 10" />
                  </svg>
                  在系统浏览器中打开
                </button>
                <hr />
                <button
                  disabled={!browserState?.url || browserState.url === 'about:blank'}
                  onClick={() => {
                    closePanel()
                    useBrowserFindStore.getState().open(tabId)
                  }}
                >
                  <IconSearch size={15} />
                  在网页中查找{findKey && <small>{findKey}</small>}
                </button>
                <button
                  disabled={!browserState?.url || browserState.url === 'about:blank'}
                  onClick={() => {
                    closePanel()
                    void pageAction('print')
                  }}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="15"
                    height="15"
                    stroke="currentColor"
                    fill="none"
                    aria-hidden
                  >
                    <path d="M4 5V2h8v3M4 11H1V5h14v6h-3M4 9h8v5H4zM11 7h2" />
                  </svg>
                  打印…
                </button>
                <button
                  disabled={shot.busy || !browserState?.url || browserState.url === 'about:blank'}
                  onClick={() => setExpandedPanel('capture')}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="15"
                    height="15"
                    stroke="currentColor"
                    fill="none"
                    aria-hidden
                  >
                    <path d="M1 5h3l2-2h4l2 2h3v9H1z" />
                    <circle cx="8" cy="9" r="3" />
                  </svg>
                  {shot.busy ? '正在截图…' : '网页截图'}
                  <small>›</small>
                </button>
                <hr />
                <div className="browser-action-zoom">
                  <div className="browser-segmented" role="group" aria-label="网页缩放">
                    <button
                      type="button"
                      onClick={() => window.cclinkStudio.browser.zoomOut(tabId)}
                      title="缩小"
                      aria-label="缩小"
                    >
                      <IconZoomOut size={15} />
                    </button>
                    <span
                      className="browser-zoom-value"
                      title={
                        browserState?.zoomMode === 'fit'
                          ? '当前为适应宽度自动缩放；输入百分比可切换为手动缩放'
                          : '输入 30–300 之间的百分比'
                      }
                    >
                      <input
                        ref={zoomInputRef}
                        className="zoom-percent-input"
                        value={zoomDraft}
                        inputMode="decimal"
                        aria-label="浏览器缩放百分比"
                        onFocus={(event) => {
                          cancelZoomCommitRef.current = false
                          zoomEditedRef.current = false
                          setEditingZoom(true)
                          event.currentTarget.select()
                          void window.cclinkStudio.window.focusRenderer()
                        }}
                        onChange={(event) => {
                          zoomEditedRef.current = true
                          setZoomDraft(event.target.value)
                        }}
                        onBlur={commitZoom}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            event.currentTarget.blur()
                          }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            cancelZoomCommitRef.current = true
                            event.currentTarget.blur()
                          }
                        }}
                      />
                      <span className="zoom-percent-suffix">%</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => window.cclinkStudio.browser.zoomIn(tabId)}
                      title="放大"
                      aria-label="放大"
                    >
                      <IconZoomIn size={15} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className={
                      browserState?.zoomMode === 'fit' && browserState?.viewMode === 'desktop'
                        ? 'active'
                        : ''
                    }
                    onClick={() => window.cclinkStudio.browser.fitWidth(tabId)}
                    title="适应宽度（自动缩放以显示整页）"
                    aria-label="适应宽度"
                    aria-pressed={
                      browserState?.zoomMode === 'fit' && browserState?.viewMode === 'desktop'
                    }
                  >
                    <IconFitWidth size={15} />
                    <span>适应宽度</span>
                  </button>
                </div>
                <button onClick={() => setExpandedPanel('display')}>
                  <IconMonitor size={15} />
                  显示与设备<small>›</small>
                </button>
                <button onClick={() => setExpandedPanel('history')}>
                  <IconHistory size={15} />
                  浏览历史
                </button>
                {renderClearCacheButton()}
                <button
                  className="browser-options-close"
                  aria-label="关闭浏览器选项"
                  title="关闭浏览器选项"
                  onClick={closePanel}
                >
                  <IconClose size={15} />
                  关闭菜单<small>Esc</small>
                </button>
              </>
            )}
          </section>
        </FloatingSurface>
      )}
    </div>
  )
}
