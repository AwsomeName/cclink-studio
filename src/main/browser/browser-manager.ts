import { mountPageView } from '../workbench/native-overlay'
import type { BrowserNavigateOptions } from './navigation-options'
import { BrowserAudioActivity } from './browser-audio-activity'
import { BrowserNightMode } from './browser-night-mode'
import { keepViewRendering } from './browser-view-rendering'
import { chooseSiteAccount } from '../../shared/web-resources/choose-site-account'
import type { SiteLoginBinding } from '../../shared/web-resources/web-resource-types'
import { browserPostProtection, observeBrowserLoadIssues } from './browser-load-diagnostics'
import { PageScreenshots, sharePageAddress } from './browser-page-actions'
import type {
  BrowserPageAction,
  ScreenshotScope,
  ScreenshotPreview,
  ScreenshotOutput,
} from '../../shared/ipc/browser'
import { DocumentViews } from './document-views'
import { LocalSites } from './local-site'
import { networkProxyController } from '../network/network-proxy'
import {
  clipboard,
  dialog,
  BaseWindow,
  BrowserWindow,
  View,
  WebContentsView,
  session,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type HandlerDetails,
  type Input,
  type WebContents,
  type WindowOpenHandlerResponse,
} from 'electron'
import { saveBrowserImage } from './save-browser-image'
import { copyDocumentImage, isImageDocument, IMAGE_DOCUMENT_WORLD } from './browser-image-shortcuts'
import { saveImageRequestSchema } from '../../shared/ipc/browser-schema'
import type { SaveImageRequest, ImageSaveResult } from '../../shared/ipc/browser'
import { BrowserSessionDownloads } from './browser-session-downloads'
import type { BrowserDownloadStore } from './browser-download-store'
import type { BrowserTaskRuntime } from './browser-task-runtime'
import { browserWorkspaceError } from './browser-task-errors'
import { randomUUID } from 'node:crypto'
import { onDemandAutomation } from '../playwright/browser-automation-mode'
import type { PlaywrightBridge } from '../playwright/playwright-bridge'
import type { BrowserInstanceStore } from '../persistence/browser-instance-store'
import {
  browserIpcEvents,
  type BrowserAudioTab,
  type BrowserBounds,
  type BrowserPopupDisposition,
  type BrowserAccountWait,
  type BrowserRuntimeTabClosedPayload,
  type BrowserSessionDiagnosticSummary,
  type BrowserReconcileViewsOptions,
  type BrowserViewModeType,
  type BrowserViewState,
  type BrowserZoomModeType,
} from '../../shared/ipc/browser'
import { browserProfilePartition, normalizeBrowserProfileId } from '../../shared/browser-profile'
import { assertBrowserUrlAccess, isSupportedBrowserUrl } from './browser-url-access'
import { browserSpeechScript } from './browser-speech-text'
import { installBrowserCompatibilityHeaders, normalizeDesktopUserAgent } from './browser-stealth'
import {
  isAllowedBrowserAuthCookie,
  browserAuthCookieName,
  isBrowserAuthChildMessage,
  resolveBrowserAuthProvider,
  resolveBrowserAuthReturnUrl,
  sanitizeBrowserAuthMainUrl,
  type BrowserAuthCompleteMessage,
  type BrowserAuthRequest,
} from './browser-auth-contract'
import { BrowserLoginTrace, type LoginTraceOptions } from './browser-login-trace'
import { BrowserSessionDiagnostics } from './browser-session-diagnostics'
import { browserHttpAuthCredentialId } from './browser-http-auth-credentials'
import {
  resolveDraftAdoptionProfileId,
  shouldDestroyBrowserViewDuringReconcile,
  shouldRecreateBrowserViewForBinding,
} from './browser-view-reconciliation'
import { normalizeBrowserContext, showBrowserContextMenu } from './browser-context-menu'
import { installPlainTextLinkSupport } from './browser-plain-text-links'
import { installHorizontalPanSupport } from './browser-horizontal-pan'
import {
  clampBrowserBoundsBelowProtectedTop,
  rendererBoundsToWindowDip,
} from './browser-view-bounds'
import { resetVisualPageScale } from './browser-visual-page-scale'
import { keyChordId, normalizeKeyChord, type KeyChord } from '../../shared/keybindings'
import {
  createBrowserHttpAuthRequest,
  resolveBrowserHttpAuthOrigin,
  type BrowserHttpAuthDiagnosticSummary,
  type BrowserHttpAuthOutcome,
  type BrowserHttpAuthRequest,
} from '../../shared/ipc/browser-http-auth'
import type {
  BrowserFindRequest,
  BrowserFindRequestResult,
  BrowserFindShortcutSyncInput,
  BrowserFindShortcutSyncResult,
  BrowserFitWidthDiagnosticSample,
  BrowserFitWidthDiagnosticSummary,
  BrowserRuntimeIdentity,
  BrowserPageDiagnosticSummary,
  BrowserStopFindRequest,
} from '../../shared/ipc/browser'

/** 移动版模拟时的目标视口宽度（CSS px，约等于 iPhone Pro 逻辑宽度） */
const MOBILE_WIDTH = 414
/** 移动版 User-Agent（iOS Safari），让站点返回移动端布局 */
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
/** 缩放范围限制 */
const MIN_ZOOM = 0.3
const MAX_ZOOM = 3
const ZOOM_STEP = 0.1
/** 自动适宽低于 50% 时文字已不可用，改用 100% + 横向滑动兜底。 */
const MIN_TRUSTED_AUTO_FIT_ZOOM = 0.5
const FIT_RETRY_DELAYS_MS = [750, 1_500] as const
const FIT_SAMPLE_DELAYS_MS = [250, 500] as const
/** 与页面 main world 隔离的适宽测量上下文。 */
const FIT_WIDTH_MEASUREMENT_WORLD_ID = 10_139
/**
 * 页面只做单次同步快照；三次采样由主进程调度，避免后台 WebContents 内的
 * requestAnimationFrame / setTimeout 被 Chromium 节流后只返回一次假稳定值。
 */
export const FIT_WIDTH_MEASUREMENT_SCRIPT = String.raw`
(() => ({
  viewportWidth: document.documentElement
    ? document.documentElement.clientWidth
    : (globalThis.visualViewport ? globalThis.visualViewport.width : globalThis.innerWidth),
  rootWidth: document.documentElement ? document.documentElement.scrollWidth : 0,
  bodyWidth: document.body ? document.body.scrollWidth : 0,
}))()
`
/** 默认首页 */
const DEFAULT_URL = 'https://www.baidu.com'
/** renderer 必须在此时间内回应已开始接管，避免无主 WebContents 泄漏。 */
const POPUP_ADOPTION_START_TIMEOUT_MS = 10_000
/** 跨项目切换可能包含持久化、远程请求和运行态对账；已接管 popup 使用独立有界租约。 */
const POPUP_ADOPTION_COMPLETION_TIMEOUT_MS = 5 * 60_000

/** 设备模式：桌面 / 移动 */
export type ViewMode = BrowserViewModeType
/** 缩放模式：适应宽度（自动） / 手动 */
export type ZoomMode = BrowserZoomModeType
export type { BrowserViewState } from '../../shared/ipc/browser'

export interface BrowserPageRuntimeBindingIdentity {
  tabId: string
  browserViewRuntimeGeneration: number
  webContentsId: number
  playwrightConnectionGeneration: number
  playwrightPageBindingGeneration: number
}

type FitWidthTrigger = BrowserFitWidthDiagnosticSummary['trigger']

interface FitWidthMeasurement {
  contentWidth: number
  paneWidth: number
  documentGeneration: number
  samples: BrowserFitWidthDiagnosticSample[]
}

function stableFitWidthMeasurement(
  value: unknown,
  paneWidth: number,
  documentGeneration: number,
):
  | { measurement: FitWidthMeasurement; rejectionReason?: never }
  | {
      measurement: null
      rejectionReason: NonNullable<BrowserFitWidthDiagnosticSummary['rejectionReason']>
      samples: BrowserFitWidthDiagnosticSample[]
    } {
  const samples: BrowserFitWidthDiagnosticSample[] =
    typeof value === 'number'
      ? [0, 250, 750].map((offsetMs) => ({
          offsetMs,
          viewportWidth: paneWidth,
          rootWidth: value,
          bodyWidth: value,
        }))
      : Array.isArray(value)
        ? value
            .map((sample) => {
              if (!sample || typeof sample !== 'object') return null
              const candidate = sample as Partial<BrowserFitWidthDiagnosticSample>
              if (
                !Number.isFinite(candidate.offsetMs) ||
                !Number.isFinite(candidate.viewportWidth) ||
                !Number.isFinite(candidate.rootWidth) ||
                !Number.isFinite(candidate.bodyWidth)
              ) {
                return null
              }
              return {
                offsetMs: candidate.offsetMs!,
                viewportWidth: candidate.viewportWidth!,
                rootWidth: candidate.rootWidth!,
                bodyWidth: candidate.bodyWidth!,
              }
            })
            .filter((sample): sample is BrowserFitWidthDiagnosticSample => sample !== null)
        : []

  if (samples.length < 3) {
    return { measurement: null, rejectionReason: 'insufficient-samples', samples }
  }
  const tail = samples.slice(-2)
  const viewportTolerance = Math.max(4, paneWidth * 0.02)
  if (tail.some((sample) => Math.abs(sample.viewportWidth - paneWidth) > viewportTolerance)) {
    return { measurement: null, rejectionReason: 'viewport-mismatch', samples }
  }
  const widths = tail.map((sample) => Math.max(sample.rootWidth, sample.bodyWidth))
  const contentTolerance = Math.max(8, paneWidth * 0.02)
  if (Math.abs(widths[0] - widths[1]) > contentTolerance) {
    return { measurement: null, rejectionReason: 'unstable-content-width', samples }
  }
  return {
    measurement: {
      contentWidth: Math.max(...widths),
      paneWidth,
      documentGeneration,
      samples,
    },
  }
}

/**
 * 单个浏览器视图的运行时状态
 *
 * 每个 Tab 对应一个独立的 WebContentsView，各自维护导航历史、缩放、设备模式。
 * 每个窗口同一时刻只有一个视图 attach（由该 host 的 activeViewId 标记），其余保持 warm。
 */
interface ViewEntry {
  nightMode: BrowserNightMode
  observations?: Pick<BrowserPageDiagnosticSummary, 'consoleErrors' | 'networkIssues'>
  navigationRequest?: number
  localSite?: ReturnType<LocalSites['take']>
  releaseObservations?: () => void
  releaseDownloads?: () => void
  faviconUrl?: string | null
  /** 用户静音；停播后再播放仍然有效，关闭标签后失效。 */
  muted?: boolean
  view: WebContentsView
  /** 当前 native host；移动时只改 owner，不重建 View/WebContents。 */
  ownerWindowId: string
  /** 同 tabId 重建时变化，用于拒绝旧 renderer 请求。 */
  runtimeGeneration: number
  activeFind: {
    requestToken: string
    nativeRequestId: number
    query: string
    matches: number
    activeMatchOrdinal: number
    nativeResultReceived: boolean
    fallbackTimer: ReturnType<typeof setTimeout> | null
  } | null
  /** 是否已收到真实 bounds（首次加载用） */
  boundsReceived: boolean
  /** 设备模式：桌面 / 移动 */
  viewMode: ViewMode
  /** 缩放模式：适应宽度 / 手动 */
  zoomMode: ZoomMode
  /** 手动缩放系数 */
  manualZoom: number
  /** 当前实际生效的缩放系数 */
  effectiveZoom: number
  /** 页面是否在加载；只用于地址栏收起时的进度提示，不参与缩放。 */
  loading: boolean
  /** 用户在网页内按下鼠标的次数；renderer 据此收起临时展开的地址栏。 */
  pagePointerSequence: number
  /** 缩放重算代次；用于阻止旧的异步适宽结果覆盖新操作。 */
  zoomRequestGeneration: number
  /** 当前主框架代次内，在 100% 下连续稳定采样后得到的适宽测量。 */
  fitWidthMeasurement: FitWidthMeasurement | null
  /** 当前顶层导航允许响应的 HTTP auth origin；页面稳定后立即清空。 */
  httpAuthNavigationOrigin: string | null
  httpAuthRequestId?: string
  fitDocumentGeneration: number
  fitRetryCount: number
  fitRetryTimer: ReturnType<typeof setTimeout> | null
  lastFitDiagnostic: BrowserFitWidthDiagnosticSummary | null
  /** 桌面版原始 UA（切回桌面时还原） */
  desktopUA: string
  /** 适应宽度重算的防抖定时器 */
  fitDebounce: ReturnType<typeof setTimeout> | null
  /** 首次激活时加载的 URL */
  pendingUrl: string
  /** 当前 URL */
  url: string
  /** CCLink Studio 维护的导航栈（用于重启恢复和原生栈不可用时兜底） */
  history: string[]
  historyIndex: number
  pendingHistoryDirection: 'back' | 'forward' | null
  /** Browser Profile；普通可保存草稿和已登记账号均可非空，为空时使用降级默认 Session。 */
  profileId: string | null
  /** renderer 投影声明的已登记账号；main 用它阻止同 Profile 下的账号串线。 */
  accountId: string | null
  /** 创建该视图的工作区；用于阻断相同 tabId 的跨项目复用。 */
  workspaceKey: string | null
  /** 最近一次原生网页菜单 token；新菜单或 View 销毁后旧回调不可执行。 */
  contextMenuToken: string | null
  /** 首次加载早于 BrowserTask 建立，期间也避免弹窗和认证窗口置前。 */
  agentOpening?: boolean
  projectOwner?: string
  projectTaskId?: string
  /** 只记录原生 View 的创建来源，操作授权仍查询 BrowserTaskRuntime。 */
  agentCreatorTaskId?: string | null
  /** Only an untouched, site-less blank created by this task can be replaced on first navigation. */
  agentBlankDraftId?: string
  /** Routing hint for a blank child. Never use this as the current page or as an authorization. */
  agentBlankSourceOrigin?: string
  deferredHttpAuth?: boolean
  ownsBackgroundViewport?: boolean
  clearTaskViewport?: () => void
  backgroundFrameGeneration?: number
  releaseActionFrames?: () => void
  deferredAuthUrl?: string
  /** 仅 popup View 存在；普通工作台 View 为 null。 */
  popup: {
    sourceTabId: string
    sourceRuntimeGeneration: number
    sourceDocumentGeneration: number
    adoptionState: 'pending' | 'adopting' | 'adopted'
    disposition: BrowserPopupDisposition
    adoptionTimer: ReturnType<typeof setTimeout> | null
  } | null
}

interface BrowserViewHost {
  windowId: string
  nativeWindow: BaseWindow
  /** Recovery Host intentionally has no renderer or preload. */
  rendererWindow: BrowserWindow | null
  workspaceKey: string | null
  activeViewId: string | null
  currentBounds: BrowserBounds
  currentRendererBounds: BrowserBounds
  protectedTop: number
  nativeProtectedTop: number
}

export const MAIN_BROWSER_HOST_ID = 'main'

function browserInputToKeyChord(input: Input): KeyChord | null {
  if (!input.code) return null
  const mac = process.platform === 'darwin'
  const modifiers: KeyChord['modifiers'] = []
  if (mac ? input.meta : input.control) modifiers.push('primary')
  if (mac && input.control) modifiers.push('control')
  if (input.alt) modifiers.push('alt')
  if (input.shift) modifiers.push('shift')
  return normalizeKeyChord({ code: input.code, modifiers })
}

function acceleratorKeyCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  const named: Record<string, string> = {
    Enter: 'Enter',
    BracketLeft: '[',
    BracketRight: ']',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    Minus: '-',
    Equal: '=',
  }
  return named[code] ?? null
}

/**
 * 内嵌浏览器管理器（多视图）
 *
 * 使用 WebContentsView（Electron 30+）。相比单视图版本，按 tabId 维护一个视图注册表，
 * 让每个浏览器 Tab 成为独立网页。缩放/设备模式说明见 applyZoom 注释。
 */
export class BrowserManager {
  readonly localSites = new LocalSites()
  readonly documents = new DocumentViews()
  private readonly audio = new BrowserAudioActivity(() => this.emitAudioTabs())
  /** tabId → 视图运行时状态 */
  private views = new Map<string, ViewEntry>()
  // 核对工作台最近声明的归属，确保新页已经接纳且没有被关闭。
  private projection: BrowserReconcileViewsOptions | null = null
  private taskRuntime?: BrowserTaskRuntime

  attachTaskRuntime(tasks: BrowserTaskRuntime): void {
    this.taskRuntime = tasks
  }
  /** windowId → 明确的 native host；不存在“最后一个窗口”隐式回退。 */
  private readonly hosts = new Map<string, BrowserViewHost>()
  /** 新建视图的默认状态（从设置继承） */
  private nightMode = false

  get browserNightMode(): boolean {
    return this.nightMode
  }

  setBrowserNightMode(enabled: boolean): void {
    if (this.nightMode === enabled) return
    this.nightMode = enabled
    for (const entry of this.views.values()) entry.nightMode.setEnabled(enabled)
  }

  private defaultViewMode: ViewMode = 'desktop'
  private defaultZoomMode: ZoomMode = 'fit'
  /** 自动化 runtime 晚绑定。按需路径只接收显式授权，不跟随可见页。 */
  private playwrightBridge: PlaywrightBridge | null = null
  private detachPlaywrightReconnectListener: (() => void) | null = null
  /** view 被销毁时回调（tabId）—— AgentBridge / TaskRuntime 等据此清理状态 */
  private readonly popupObservers = new Set<(tabId: string, entry: ViewEntry) => void>()
  private readonly viewDestroyedCallbacks = new Set<(tabId: string) => void>()
  /** claim 完成后的 main-owned Page 身份；运行任务据此收敛 CDP 重连后的 owner。 */
  private readonly pageRuntimeBoundCallbacks = new Set<
    (identity: BrowserPageRuntimeBindingIdentity) => void
  >()
  private readonly mainWorkspaceChangedCallbacks = new Set<(workspaceKey: string | null) => void>()
  /** 浏览历史存储（晚绑定）。项目浏览器现场由 WorkspaceState 负责。 */
  private instanceStore: BrowserInstanceStore | null = null
  private readonly lastClaimByTab = new Map<
    string,
    {
      status: 'succeeded' | 'failed'
      timestamp: number
      expectedUrl: string
      errorMessage?: string
    }
  >()
  private sessionDownloads?: BrowserSessionDownloads
  private readonly screenshots = new PageScreenshots()
  private downloadStore?: BrowserDownloadStore
  attachDownloads(store: BrowserDownloadStore, tasks: BrowserTaskRuntime): void {
    this.downloadStore = store
    this.sessionDownloads = new BrowserSessionDownloads(store, tasks)
  }

  private readonly sessionDiagnostics = new BrowserSessionDiagnostics()
  private readonly loginTrace?: BrowserLoginTrace

  async browserLoginReport(): Promise<string[]> {
    return (
      this.loginTrace?.report(
        [...this.views.values()]
          .filter((e) => !e.localSite)
          .map((entry) => ({
            wc: entry.view.webContents,
            binding: entry,
          })),
      ) ?? ['- 登录环境诊断未启用']
    )
  }

  async flushLoginTrace(): Promise<void> {
    await this.loginTrace?.flush()
  }
  private browserAuthRequestHandler: ((request: BrowserAuthRequest) => void) | null = null
  private readonly browserAuthRequests = new Map<string, BrowserAuthRequest>()
  private browserHttpAuthRequestHandler:
    | ((
        request: BrowserHttpAuthRequest,
        callback: (username?: string, password?: string) => void,
      ) => void)
    | null = null
  private readonly lastHttpAuthByTab = new Map<string, BrowserHttpAuthDiagnosticSummary>()
  private readonly imageDialogQueues = new WeakMap<BrowserWindow, Promise<unknown>>()
  private nextRuntimeGeneration = 1
  private findShortcutConfig: BrowserFindShortcutSyncInput = {
    configVersion: 0,
    bindings: [],
  }
  private findShortcutTriggerSequence = 0

  private readonly projectTabs?: {
    owner(): string | null
    verify(key: string, owner: string): Promise<string>
    binding(
      key: string,
      owner: string,
      id: string,
    ):
      | { tabId: string; profileId: string | null; accountId: string | null; draftId?: string }
      | undefined
  }

  bindProjectTask(tabId: string, taskId: string, workspaceKey: string): void {
    const entry = this.views.get(tabId)
    const owner = this.projectTabs?.owner()
    if (!owner || !entry || entry.workspaceKey !== workspaceKey) return
    if (entry.projectOwner && entry.projectOwner !== owner) throw Error('原项目身份已变化')
    entry.projectOwner = owner
    entry.projectTaskId = taskId
  }

  constructor(
    mainWindow: BrowserWindow,
    defaults?: {
      zoomMode?: ZoomMode
      viewMode?: ViewMode
      loginTrace?: LoginTraceOptions
      projectTabs?: BrowserManager['projectTabs']
    },
  ) {
    this.projectTabs = defaults?.projectTabs
    if (defaults?.loginTrace)
      this.loginTrace = new BrowserLoginTrace(defaults.loginTrace, this.sessionDiagnostics)
    this.registerHost(MAIN_BROWSER_HOST_ID, mainWindow, null)
    if (defaults?.zoomMode) this.defaultZoomMode = defaults.zoomMode
    if (defaults?.viewMode) this.defaultViewMode = defaults.viewMode
  }

  /** Smoke-only native input path; rejected outside an isolated test userData process. */
  dispatchFindShortcutForSmoke(
    tabId: string,
    commandId: 'workbench.find' | 'workbench.newTab' = 'workbench.find',
  ): void {
    if (!process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH) {
      throw new Error('Browser 快捷键 smoke 输入只允许隔离测试环境')
    }
    const entry = this.requireActiveView(tabId)
    const binding =
      commandId === 'workbench.find'
        ? this.findShortcutConfig.bindings[0]
        : this.findShortcutConfig.newTabBindings?.[0]
    if (!binding) throw new Error('Browser 快捷键尚未同步')
    const keyCode = acceleratorKeyCode(binding.code)
    if (!keyCode) return
    const modifiers: NonNullable<Electron.InputEvent['modifiers']> = []
    for (const modifier of binding.modifiers) {
      if (modifier === 'primary') {
        modifiers.push(process.platform === 'darwin' ? 'command' : 'control')
      } else if (modifier === 'control') {
        modifiers.push('control')
      } else {
        modifiers.push(modifier)
      }
    }
    entry.view.webContents.focus()
    entry.view.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    entry.view.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }

  private requireActiveView(tabId: string): ViewEntry {
    const entry = this.views.get(tabId)
    const host = entry ? this.hosts.get(entry.ownerWindowId) : null
    if (!entry || host?.activeViewId !== tabId || entry.workspaceKey !== host.workspaceKey) {
      throw new Error('Browser smoke 目标已失效')
    }
    return entry
  }

  /** 安全获取主窗口（已销毁则返回 null） */
  private win(): BrowserWindow | null {
    const window = this.hosts.get(MAIN_BROWSER_HOST_ID)?.rendererWindow
    return !window || window.isDestroyed() ? null : window
  }

  private resolveRendererBounds(
    bounds: BrowserBounds,
    windowId = MAIN_BROWSER_HOST_ID,
  ): BrowserBounds {
    const win = this.hosts.get(windowId)?.rendererWindow
    if (!win) return rendererBoundsToWindowDip(bounds, 1)
    try {
      const contentBounds = win.getContentBounds()
      return rendererBoundsToWindowDip(bounds, win.webContents.getZoomFactor(), {
        width: contentBounds.width,
        height: contentBounds.height,
      })
    } catch {
      return rendererBoundsToWindowDip(bounds, 1)
    }
  }

  private resolveRendererY(value: number, windowId = MAIN_BROWSER_HOST_ID): number {
    return this.resolveRendererBounds({ x: 0, y: value, width: 0, height: 0 }, windowId).y
  }

  registerHost(windowId: string, browserWindow: BrowserWindow, workspaceKey: string | null): void {
    const existing = this.hosts.get(windowId)
    if (existing && existing.nativeWindow !== browserWindow) {
      throw new Error(`Browser host 已注册: ${windowId}`)
    }
    this.hosts.set(windowId, {
      windowId,
      nativeWindow: browserWindow,
      rendererWindow: browserWindow,
      workspaceKey,
      activeViewId: existing?.activeViewId ?? null,
      currentBounds: existing?.currentBounds ?? { x: 0, y: 0, width: 0, height: 0 },
      currentRendererBounds: existing?.currentRendererBounds ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      },
      protectedTop: existing?.protectedTop ?? 0,
      nativeProtectedTop: existing?.nativeProtectedTop ?? 0,
    })
  }

  registerRecoveryHost(
    windowId: string,
    nativeWindow: BaseWindow,
    workspaceKey: string | null,
  ): void {
    const existing = this.hosts.get(windowId)
    if (existing && existing.nativeWindow !== nativeWindow) {
      throw new Error(`Browser recovery host 已注册: ${windowId}`)
    }
    this.hosts.set(windowId, {
      windowId,
      nativeWindow,
      rendererWindow: null,
      workspaceKey,
      activeViewId: existing?.activeViewId ?? null,
      currentBounds: existing?.currentBounds ?? { x: 0, y: 0, width: 1, height: 1 },
      currentRendererBounds: existing?.currentRendererBounds ?? {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
      },
      protectedTop: existing?.protectedTop ?? 0,
      nativeProtectedTop: existing?.nativeProtectedTop ?? 0,
    })
  }

  /** Only numeric identifiers cross the diagnostic boundary. Hidden warm views still use CPU. */
  diagnosticViews(
    position: (tabId: string, workspace: string | null, host: string) => number | null,
  ) {
    return [...this.views].flatMap(([tabId, entry]) => {
      try {
        const host = this.hosts.get(entry.ownerWindowId)
        const contents = entry.view.webContents
        if (!host || contents.isDestroyed()) return []
        const pid = contents.getOSProcessId()
        if (pid <= 0) return []
        return [
          {
            pid,
            tab: {
              view: contents.id,
              navigation: entry.fitDocumentGeneration,
              window: host.nativeWindow.id,
              main: entry.ownerWindowId === MAIN_BROWSER_HOST_ID,
              otherWorkspace: host.workspaceKey !== entry.workspaceKey,
              active: host.workspaceKey === entry.workspaceKey && host.activeViewId === tabId,
              position: position(tabId, entry.workspaceKey, entry.ownerWindowId),
            },
          },
        ]
      } catch {
        // A disappearing view must not invalidate the rest of a sample.
        return []
      }
    })
  }

  unregisterHost(windowId: string): string[] {
    if (windowId === MAIN_BROWSER_HOST_ID && this.hosts.size > 1) {
      // 主窗口重建由 WindowService 协调；这里仍精确移除，绝不把 aux 当 main。
    }
    const host = this.hosts.get(windowId)
    if (!host) return []
    const ownedTabIds = [...this.views]
      .filter(([, entry]) => entry.ownerWindowId === windowId)
      .map(([tabId]) => tabId)
    for (const tabId of ownedTabIds) {
      const entry = this.views.get(tabId)
      if (!entry) continue
      try {
        host.nativeWindow.contentView.removeChildView(entry.view)
      } catch {
        // host 可能已销毁；返回 ownedTabIds 交给 WindowService 进入恢复路径。
      }
    }
    this.hosts.delete(windowId)
    return ownedTabIds
  }

  private hostWindow(windowId: string): BaseWindow | null {
    const window = this.hosts.get(windowId)?.nativeWindow
    return !window || window.isDestroyed() ? null : window
  }

  private hostForEntry(entry: ViewEntry): BrowserViewHost | null {
    const host = this.hosts.get(entry.ownerWindowId)
    return host && !host.nativeWindow.isDestroyed() ? host : null
  }

  private sendToOwner(entry: ViewEntry, channel: string, payload: unknown): void {
    const host = this.hostForEntry(entry)
    const webContents = host?.rendererWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return
    webContents.send(channel, payload)
  }

  sendToTabOwner(tabId: string, channel: string, payload: unknown): boolean {
    const entry = this.views.get(tabId)
    if (!entry) return false
    const host = this.hostForEntry(entry)
    const webContents = host?.rendererWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return false
    webContents.send(channel, payload)
    return true
  }

  focusTabOwner(tabId: string): boolean {
    const entry = this.views.get(tabId)
    const window = entry ? this.hostForEntry(entry)?.rendererWindow : null
    if (!window || window.isDestroyed()) return false
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return true
  }

  /** Existing main-renderer IPC aliases; auxiliary paths always address an explicit host. */
  private get activeViewId(): string | null {
    return this.hosts.get(MAIN_BROWSER_HOST_ID)?.activeViewId ?? null
  }

  private set activeViewId(tabId: string | null) {
    const host = this.hosts.get(MAIN_BROWSER_HOST_ID)
    if (host) host.activeViewId = tabId
  }

  private get currentWorkspaceKey(): string | null {
    return this.hosts.get(MAIN_BROWSER_HOST_ID)?.workspaceKey ?? null
  }

  private set currentWorkspaceKey(workspaceKey: string | null) {
    const host = this.hosts.get(MAIN_BROWSER_HOST_ID)
    if (!host || host.workspaceKey === workspaceKey) return
    host.workspaceKey = workspaceKey
    for (const callback of this.mainWorkspaceChangedCallbacks) callback(workspaceKey)
  }

  onMainWorkspaceChanged(callback: (workspaceKey: string | null) => void): () => void {
    this.mainWorkspaceChangedCallbacks.add(callback)
    callback(this.currentWorkspaceKey)
    return () => this.mainWorkspaceChangedCallbacks.delete(callback)
  }

  private speechSelectionHandler: ((tabId: string, text: string) => void) | null = null

  setSpeechSelectionHandler(handler: (tabId: string, text: string) => void): () => void {
    this.speechSelectionHandler = handler
    return () => {
      if (this.speechSelectionHandler === handler) this.speechSelectionHandler = null
    }
  }

  async readSpeechText(
    tabId: string,
    workspaceKey: string | null,
    selection: boolean,
  ): Promise<string> {
    const entry = this.views.get(tabId)
    if (
      !entry ||
      entry.ownerWindowId !== MAIN_BROWSER_HOST_ID ||
      entry.workspaceKey !== workspaceKey ||
      this.getHostWorkspaceKey(MAIN_BROWSER_HOST_ID) !== workspaceKey ||
      this.getActiveViewId() !== tabId ||
      entry.view.webContents.isDestroyed()
    )
      throw new Error('网页已切换，请重新选择朗读内容')
    const generation = entry.fitDocumentGeneration
    const result: unknown = await entry.view.webContents.executeJavaScriptInIsolatedWorld(1997, [
      { code: browserSpeechScript(selection) },
    ])
    if (
      this.views.get(tabId) !== entry ||
      entry.fitDocumentGeneration !== generation ||
      this.getActiveViewId() !== tabId ||
      this.getHostWorkspaceKey(MAIN_BROWSER_HOST_ID) !== workspaceKey
    )
      throw new Error('网页已导航或切换，请重新朗读')
    const value = result as { text?: unknown; tooLarge?: unknown } | null
    if (value?.tooLarge) throw new Error('网页内容过长，请选中一部分后朗读')
    if (typeof value?.text !== 'string' || !value.text.trim() || value.text.length > 120_000)
      throw new Error(selection ? '请先选中网页文字' : '未找到可朗读正文，请选中文字后朗读')
    return value.text
  }

  private get currentBounds(): BrowserBounds {
    return (
      this.hosts.get(MAIN_BROWSER_HOST_ID)?.currentBounds ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      }
    )
  }

  private set currentBounds(bounds: BrowserBounds) {
    const host = this.hosts.get(MAIN_BROWSER_HOST_ID)
    if (host) host.currentBounds = bounds
  }

  private get currentRendererBounds(): BrowserBounds {
    return (
      this.hosts.get(MAIN_BROWSER_HOST_ID)?.currentRendererBounds ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      }
    )
  }

  private set currentRendererBounds(bounds: BrowserBounds) {
    const host = this.hosts.get(MAIN_BROWSER_HOST_ID)
    if (host) host.currentRendererBounds = bounds
  }

  private get automaticPlaywright(): PlaywrightBridge | null {
    return this.playwrightBridge?.onDemand ? null : this.playwrightBridge
  }

  detachPlaywright(bridge: PlaywrightBridge): void {
    if (this.playwrightBridge !== bridge) return
    this.detachPlaywrightReconnectListener?.()
    this.detachPlaywrightReconnectListener = null
    this.playwrightBridge = null
    if (bridge.onDemand) {
      for (const tabId of this.views.keys()) bridge.unregisterPage(tabId)
    }
  }

  attachPlaywright(bridge: PlaywrightBridge): void {
    if (this.playwrightBridge) this.detachPlaywright(this.playwrightBridge)
    this.playwrightBridge = bridge
    if (bridge.onDemand) return
    this.detachPlaywrightReconnectListener = bridge.onReconnected((generation) => {
      void this.reclaimPlaywrightPages(generation)
    })
    // Playwright 连接后，为已存在的项目浏览器视图补做显式 claim。
    for (const [tabId, entry] of this.views) {
      // 不 await：claim 失败仅记录日志，不阻塞 UI
      void this.claimViewPage(tabId, entry).catch((err) =>
        console.warn(`[BrowserManager] 补 claim 失败 tabId=${tabId}:`, (err as Error).message),
      )
    }
    console.log(`[BrowserManager] PlaywrightBridge 已绑定，补 claim ${this.views.size} 个视图`)
  }

  private async reclaimPlaywrightPages(generation: number): Promise<void> {
    const bridge = this.automaticPlaywright
    if (!bridge || bridge.getConnectionGeneration() !== generation) return
    const claims = [...this.views].map(async ([tabId, entry]) => {
      try {
        await this.claimViewPage(tabId, entry, false)
      } catch (error) {
        console.warn(
          `[BrowserManager] Playwright 重连后 claim 失败 generation=${generation} tabId=${tabId}:`,
          formatError(error),
        )
      }
    })
    await Promise.all(claims)
  }

  /** 注册 view 销毁回调（AgentBridge 据此把失效的 browser scope 降级） */
  onViewDestroyed(cb: (tabId: string) => void): void {
    this.viewDestroyedCallbacks.add(cb)
  }

  /** 只在 View 与 Page 的当前身份完成核对后发布，不暴露 Playwright Page 对象。 */
  onPageRuntimeBound(callback: (identity: BrowserPageRuntimeBindingIdentity) => void): () => void {
    this.pageRuntimeBoundCallbacks.add(callback)
    return () => this.pageRuntimeBoundCallbacks.delete(callback)
  }

  /** 绑定浏览历史存储。 */
  attachInstanceStore(store: BrowserInstanceStore): void {
    this.instanceStore = store
  }

  attachBrowserAuthRequestHandler(handler: (request: BrowserAuthRequest) => void): void {
    this.browserAuthRequestHandler = handler
  }

  attachBrowserHttpAuthRequestHandler(
    handler: (
      request: BrowserHttpAuthRequest,
      callback: (username?: string, password?: string) => void,
    ) => void,
  ): void {
    this.browserHttpAuthRequestHandler = handler
  }

  isBrowserHttpAuthCurrent(request: BrowserHttpAuthRequest): boolean {
    const entry = this.views.get(request.tabId)
    return Boolean(
      entry &&
      entry.runtimeGeneration === request.runtimeGeneration &&
      entry.httpAuthNavigationOrigin === request.origin &&
      entry.httpAuthRequestId === request.requestId,
    )
  }

  /**
   * 把某 view 的 webContents claim 为 Playwright Page，绑定到 tabId。
   * 期望在页面加载完成后调用（URL 匹配更稳）。失败抛错由调用方处理。
   */
  private async claimViewPage(
    tabId: string,
    entry: ViewEntry,
    allowEmptyContextReconnect = true,
  ): Promise<void> {
    const bridge = this.automaticPlaywright
    if (!bridge || entry.localSite) return
    const url = entry.view.webContents.getURL() || entry.pendingUrl
    try {
      const claimedPage = await bridge.claimPageForView(
        tabId,
        entry.view.webContents,
        url,
        allowEmptyContextReconnect,
      )
      const claimedBinding = bridge.getPageBindingIdentity(tabId)
      if (this.automaticPlaywright !== bridge || this.views.get(tabId) !== entry) {
        if (claimedBinding?.page === claimedPage) {
          bridge.unregisterPageIfMatches(tabId, claimedBinding)
        }
        throw new Error(`浏览器 View 已在 claim 期间销毁: ${tabId}`)
      }
      if (this.hostForEntry(entry)?.activeViewId === tabId) {
        await bridge.switchToPage(tabId)
      }
      if (
        this.automaticPlaywright !== bridge ||
        this.views.get(tabId) !== entry ||
        !claimedBinding ||
        claimedBinding.page !== claimedPage ||
        claimedBinding.webContentsId !== entry.view.webContents.id
      ) {
        throw new Error(`浏览器 View 的 Playwright Page 身份在 claim 后发生变化: ${tabId}`)
      }
      this.lastClaimByTab.set(tabId, {
        status: 'succeeded',
        timestamp: Date.now(),
        expectedUrl: url,
      })
      const identity: BrowserPageRuntimeBindingIdentity = {
        tabId,
        browserViewRuntimeGeneration: entry.runtimeGeneration,
        webContentsId: entry.view.webContents.id,
        playwrightConnectionGeneration: claimedBinding.connectionGeneration,
        playwrightPageBindingGeneration: claimedBinding.generation,
      }
      for (const callback of this.pageRuntimeBoundCallbacks) {
        try {
          callback(identity)
        } catch (error) {
          console.warn(
            `[BrowserManager] Page Runtime 绑定观察者失败 tabId=${tabId}:`,
            formatError(error),
          )
        }
      }
    } catch (error) {
      if (this.automaticPlaywright !== bridge || this.views.get(tabId) !== entry) throw error
      this.lastClaimByTab.set(tabId, {
        status: 'failed',
        timestamp: Date.now(),
        expectedUrl: url,
        errorMessage: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  }

  /**
   * 创建一个浏览器视图（已存在则忽略）
   * 视图以零尺寸创建但不 attach；首次 setActive 时才会 attach 并按 pendingUrl 加载。
   *
   * @param opts.restore 恢复态：从快照重建时传入，覆盖默认 viewMode/zoom（实现「不是只恢复 URL」）
   */
  async createView(
    tabId: string,
    initialUrl?: string,
    opts?: {
      restore?: {
        viewMode: ViewMode
        zoomMode: ZoomMode
        manualZoom: number
        history?: string[]
        historyIndex?: number
      }
      profileId?: string | null
      workspaceKey?: string | null
    },
    current?: () => boolean,
    approvedLocalHtml?: string,
  ): Promise<void> {
    const requestedProfileId = normalizeBrowserProfileId(opts?.profileId)
    if (requestedProfileId) {
      // 独立 Profile 的 Session 首次创建时，先等 Studio 网络代理设置落到该 Session。
      await networkProxyController.whenSessionReady(
        session.fromPartition(browserProfilePartition(requestedProfileId)),
      )
    }
    const safeInitialUrl = initialUrl
      ? sanitizeBrowserAuthMainUrl(requestedProfileId, initialUrl)
      : undefined
    const workspaceKey = opts?.workspaceKey ?? null
    if (safeInitialUrl)
      await assertBrowserUrlAccess(safeInitialUrl, workspaceKey, approvedLocalHtml)
    if (opts?.restore?.history) {
      await Promise.all(
        opts.restore.history.map((url) =>
          assertBrowserUrlAccess(
            sanitizeBrowserAuthMainUrl(requestedProfileId, url),
            workspaceKey,
            approvedLocalHtml,
          ),
        ),
      )
    }
    // A host may have changed while proxy / URL permissions were being checked.
    if (current && !current()) return
    let existing = this.views.get(tabId)
    if (
      existing &&
      shouldRecreateBrowserViewForBinding({
        currentWorkspaceKey: existing.workspaceKey,
        currentProfileId: existing.profileId,
        requestedWorkspaceKey: workspaceKey,
        requestedProfileId,
      })
    ) {
      this.destroyView(tabId)
      existing = undefined
    }
    if (existing) {
      if (opts?.restore && existing.agentCreatorTaskId === undefined) {
        existing.viewMode = opts.restore.viewMode
        existing.zoomMode = opts.restore.zoomMode
        existing.manualZoom = opts.restore.manualZoom
        if (opts.restore.history?.length) {
          existing.history = opts.restore.history.map((url) =>
            sanitizeBrowserAuthMainUrl(existing.profileId, url),
          )
          existing.historyIndex =
            typeof opts.restore.historyIndex === 'number'
              ? Math.min(Math.max(opts.restore.historyIndex, 0), opts.restore.history.length - 1)
              : opts.restore.history.length - 1
        }
        existing.view.webContents.setUserAgent(
          existing.viewMode === 'mobile' ? MOBILE_UA : existing.desktopUA,
        )
      }
      if (safeInitialUrl && safeInitialUrl !== existing.url && existing.url === DEFAULT_URL) {
        existing.pendingUrl = safeInitialUrl
        existing.url = safeInitialUrl
        if (existing.boundsReceived) {
          void existing.view.webContents.loadURL(safeInitialUrl)
        }
      }
      return
    }
    if (!this.win()) return

    const profileId = requestedProfileId
    const localSite = this.localSites.take(safeInitialUrl, workspaceKey)
    const viewSession =
      localSite?.session ??
      (profileId ? session.fromPartition(browserProfilePartition(profileId)) : undefined)
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        // 导航可能来自 Agent，不能让 Chromium 把键盘焦点从工作台转给网页。
        focusOnNavigation: false,
        ...(viewSession ? { session: viewSession } : {}),
      },
    })
    // Newly created runtime pages start hidden; only the renderer projection may reveal them.
    view.setVisible(false)
    if (!localSite) {
      installBrowserCompatibilityHeaders(view.webContents.session)
      this.sessionDiagnostics.observe(view.webContents.session, profileId)
    }

    // 去掉 Electron/CCLink Studio 标识，让 UA 看起来像真实 Chrome
    const desktopUA = normalizeDesktopUserAgent(view.webContents.getUserAgent())
    // 恢复态：按快照设置 UA（移动/桌面）以拿到对应布局
    const initViewMode = opts?.restore?.viewMode ?? this.defaultViewMode
    if (initViewMode === 'mobile') {
      view.webContents.setUserAgent(MOBILE_UA)
    } else {
      view.webContents.setUserAgent(desktopUA)
    }

    const entry: ViewEntry = {
      nightMode: new BrowserNightMode(view),
      localSite,
      view,
      ownerWindowId: MAIN_BROWSER_HOST_ID,
      runtimeGeneration: this.nextRuntimeGeneration++,
      activeFind: null,
      boundsReceived: false,
      viewMode: initViewMode,
      zoomMode: opts?.restore?.zoomMode ?? this.defaultZoomMode,
      manualZoom: opts?.restore?.manualZoom ?? 1,
      effectiveZoom: 1,
      loading: false,
      pagePointerSequence: 0,
      zoomRequestGeneration: 0,
      fitWidthMeasurement: null,
      httpAuthNavigationOrigin: null,
      fitDocumentGeneration: 0,
      fitRetryCount: 0,
      fitRetryTimer: null,
      lastFitDiagnostic: null,
      desktopUA,
      fitDebounce: null,
      pendingUrl: safeInitialUrl ?? DEFAULT_URL,
      url: safeInitialUrl ?? DEFAULT_URL,
      history: opts?.restore?.history?.length
        ? opts.restore.history.map((url) => sanitizeBrowserAuthMainUrl(profileId, url))
        : [safeInitialUrl ?? DEFAULT_URL],
      historyIndex:
        typeof opts?.restore?.historyIndex === 'number'
          ? Math.min(
              Math.max(opts.restore.historyIndex, 0),
              Math.max((opts.restore.history?.length ?? 1) - 1, 0),
            )
          : 0,
      pendingHistoryDirection: null,
      profileId,
      accountId: null,
      workspaceKey,
      contextMenuToken: null,
      popup: null,
    }

    this.installViewListeners(tabId, entry)
    localSite?.attach(view.webContents)
    this.views.set(tabId, entry)

    // 若该视图已是活跃视图，立即尝试加载（bounds 已就绪时）
    if (this.activeViewId === tabId) {
      this.ensureLoaded(tabId)
    }
  }

  /** 普通工作台 View 与网页 popup 共用同一套安全、导航和自动化监听。 */
  private installViewListeners(tabId: string, entry: ViewEntry): void {
    entry.nightMode.setEnabled(this.nightMode)
    const wc = entry.view.webContents
    if (onDemandAutomation && !entry.localSite) {
      const observations: NonNullable<ViewEntry['observations']> = {
        consoleErrors: [],
        networkIssues: [],
      }
      entry.observations = observations
      wc.on('console-message', ({ level }) => {
        if (level !== 'warning' && level !== 'error') return
        observations.consoleErrors.push({
          type: level === 'warning' ? 'warn' : 'error',
          text: '网页控制台消息（正文未采集）',
          timestamp: Date.now(),
        })
        if (observations.consoleErrors.length > 20) observations.consoleErrors.shift()
      })
      const issue = (
        url: string,
        status: number,
        method = 'navigation',
        resourceType = 'document',
      ) => {
        const safe = passivePageUrl(url)
        if (!safe) return
        observations.networkIssues.push({
          method,
          url: safe,
          status,
          resourceType,
          failed: status === 0,
          timestamp: Date.now(),
        })
        if (observations.networkIssues.length > 20) observations.networkIssues.shift()
      }
      entry.releaseObservations = observeBrowserLoadIssues(wc.session, wc.id, (details) => {
        if (
          this.views.get(tabId) !== entry ||
          wc.isDestroyed() ||
          entry.deferredAuthUrl ||
          entry.deferredHttpAuth ||
          entry.httpAuthRequestId ||
          this.browserAuthRequests.has(tabId)
        )
          return
        if ('statusCode' in details && (details.statusCode === 401 || details.statusCode === 403)) {
          this.loginTrace?.record(wc, entry, '请求被拒', undefined, details.statusCode, details.url)
        }
        issue(
          details.url,
          'statusCode' in details ? details.statusCode : 0,
          details.method,
          details.resourceType,
        )
      })
      wc.on('did-start-navigation', (_event, _url, inPlace, main) => {
        if (!main || inPlace) return
        observations.consoleErrors.length = 0
        observations.networkIssues.length = 0
      })
      wc.on('did-fail-load', (_event, code, _message, url, main) => {
        if (main && code !== -3) issue(url, 0)
      })
      wc.on('did-navigate', (_event, url, status) => {
        if (status >= 400) issue(url, status)
      })
    }
    if (this.sessionDownloads) {
      const tabSession = wc.session
      this.sessionDownloads.bind(wc, { tabId, workspaceKey: entry.workspaceKey })
      entry.releaseDownloads = () => this.sessionDownloads?.release(wc, tabSession)
    }
    let imageDocumentUrl: string | undefined
    let imageNavigation = 0
    wc.on('dom-ready', () => {
      entry.nightMode.sync()
      const url = wc.getURL()
      const generation = imageNavigation
      void isImageDocument(wc)
        .then((image) => {
          if (image && generation === imageNavigation && !wc.isDestroyed() && wc.getURL() === url)
            imageDocumentUrl = url
        })
        .catch(() => undefined)
    })
    const sendShortcutHelpInput = (phase: 'start' | 'cancel' | 'release'): void => {
      const host = this.hostForEntry(entry)
      if (
        process.platform !== 'darwin' ||
        this.views.get(tabId) !== entry ||
        host?.activeViewId !== tabId ||
        host.workspaceKey !== entry.workspaceKey
      )
        return
      this.sendToOwner(entry, browserIpcEvents.shortcutHelpInput, {
        phase,
        tabId,
        workspaceKey: entry.workspaceKey,
        runtimeGeneration: entry.runtimeGeneration,
      })
    }
    wc.on('blur', () => sendShortcutHelpInput('release'))
    wc.on('input-event', (_event, input) => {
      if (input.type !== 'mouseDown') return
      sendShortcutHelpInput('cancel')
      if (this.views.get(tabId) !== entry) return
      entry.pagePointerSequence += 1
      this.emitState(tabId)
    })
    wc.on('did-start-loading', () => this.setEntryLoading(tabId, entry, true))
    wc.on('did-stop-loading', () => this.setEntryLoading(tabId, entry, false))
    // Pinch-out below 1 expands Chromium layout viewport independently of the visible pane.
    // Keep shrinking in Electron page zoom; visual zoom only magnifies, and is reset by main.
    void wc
      .setVisualZoomLevelLimits(1, MAX_ZOOM)
      .catch((error) =>
        console.warn(
          `[BrowserManager] 触控板缩放降级 tabId=${tabId}:`,
          error instanceof Error ? error.message : 'unknown',
        ),
      )
    wc.on('zoom-changed', (_event, zoomDirection) => {
      const ownerHost = this.hostForEntry(entry)
      if (
        this.views.get(tabId) !== entry ||
        ownerHost?.activeViewId !== tabId ||
        ownerHost.workspaceKey !== entry.workspaceKey
      ) {
        return
      }
      // Chromium can apply wheel/trackpad zoom outside BrowserManager, leaving the toolbar and
      // fixed-position dialogs on different effective scales. Convert the native request into the
      // manager-owned manual zoom path; applyZoom also serially clears independent visual scale.
      if (zoomDirection === 'in') this.zoomIn(tabId)
      else if (zoomDirection === 'out') this.zoomOut(tabId)
    })
    wc.on('before-input-event', (event, input) => {
      const commandKey =
        input.code === 'MetaLeft' || input.code === 'MetaRight' || input.key === 'Meta'
      if (commandKey && input.type === 'keyUp') sendShortcutHelpInput('release')
      else if (input.type === 'keyDown' && !input.isAutoRepeat && (input.meta || commandKey)) {
        sendShortcutHelpInput(
          commandKey && !input.isComposing && !input.control && !input.alt && !input.shift
            ? 'start'
            : 'cancel',
        )
      }
      const ownerHost = this.hostForEntry(entry)
      if (
        input.type !== 'keyDown' ||
        input.isAutoRepeat ||
        input.isComposing ||
        this.views.get(tabId) !== entry ||
        ownerHost?.activeViewId !== tabId ||
        ownerHost.workspaceKey !== entry.workspaceKey
      ) {
        return
      }
      if (
        imageDocumentUrl &&
        imageDocumentUrl === wc.getURL() &&
        input.code === 'KeyC' &&
        (input.meta || input.control) &&
        !input.shift
      ) {
        const generation = imageNavigation
        event.preventDefault()
        const valid = () =>
          generation === imageNavigation &&
          this.views.get(tabId) === entry &&
          this.hostForEntry(entry)?.activeViewId === tabId &&
          wc.isFocused()
        void copyDocumentImage(
          wc,
          valid,
          input.alt
            ? () =>
                this.downloadStore?.findSavedImage(wc.getURL(), entry.workspaceKey)?.savedPath ??
                wc.getURL()
            : undefined,
        )
          .then((kind) => {
            if (kind) this.win()?.webContents.send(browserIpcEvents.imageCopied, kind)
          })
          .catch(() => undefined)
        return
      }
      const chord = browserInputToKeyChord(input)
      if (!chord) return
      const matches = (bindings: KeyChord[] | undefined): boolean =>
        Boolean(bindings?.some((binding) => keyChordId(binding) === keyChordId(chord)))
      const mainHost = ownerHost.rendererWindow === this.win()
      const commandId = matches(this.findShortcutConfig.bindings)
        ? 'workbench.find'
        : !mainHost
          ? null
          : matches(this.findShortcutConfig.newTabBindings)
            ? 'workbench.newTab'
            : this.findShortcutConfig.pageBindings?.find((item) => matches(item.bindings))
                ?.commandId
      if (!commandId || !wc.isFocused()) return
      event.preventDefault()
      console.log(
        `[BrowserShortcut] 触发 ${commandId} config=${this.findShortcutConfig.configVersion} tab=${tabId} generation=${entry.runtimeGeneration}`,
      )
      this.sendToOwner(entry, browserIpcEvents.findShortcutTriggered, {
        commandId,
        configVersion: this.findShortcutConfig.configVersion,
        triggerSequence: ++this.findShortcutTriggerSequence,
        tabId,
        workspaceKey: entry.workspaceKey,
        runtimeGeneration: entry.runtimeGeneration,
      })
    })
    wc.on('found-in-page', (_event, result) => {
      if (
        this.views.get(tabId) !== entry ||
        !entry.activeFind ||
        (entry.activeFind.nativeRequestId !== 0 &&
          entry.activeFind.nativeRequestId !== result.requestId)
      ) {
        return
      }
      console.log(
        `[BrowserFind] 结果 tab=${tabId} generation=${entry.runtimeGeneration} matches=${result.matches} active=${result.activeMatchOrdinal}`,
      )
      if (entry.activeFind.fallbackTimer) clearTimeout(entry.activeFind.fallbackTimer)
      entry.activeFind.fallbackTimer = null
      entry.activeFind.nativeResultReceived = true
      entry.activeFind.matches = result.matches
      entry.activeFind.activeMatchOrdinal = result.activeMatchOrdinal
      this.sendToOwner(entry, browserIpcEvents.findResult, {
        tabId,
        workspaceKey: entry.workspaceKey,
        runtimeGeneration: entry.runtimeGeneration,
        requestToken: entry.activeFind.requestToken,
        matches: result.matches,
        activeMatchOrdinal: result.activeMatchOrdinal,
        finalUpdate: result.finalUpdate,
      })
    })
    wc.on('login', (event, details, authInfo, callback) => {
      if (this.isAutomated(tabId, entry)) {
        event.preventDefault()
        entry.deferredHttpAuth = true
        this.pauseForAuth(tabId)
        callback()
        return
      }
      entry.deferredHttpAuth = false
      const request = createBrowserHttpAuthRequest({
        requestId: randomUUID(),
        tabId,
        runtimeGeneration: entry.runtimeGeneration,
        url: details.url,
        scheme: authInfo.scheme,
        isProxy: authInfo.isProxy,
        realm: authInfo.realm,
      })
      if (
        !request ||
        !this.browserHttpAuthRequestHandler ||
        this.views.get(tabId) !== entry ||
        entry.httpAuthNavigationOrigin !== request.origin
      ) {
        return
      }

      event.preventDefault()
      request.credentialId = browserHttpAuthCredentialId(
        entry.profileId,
        request.origin,
        authInfo.realm,
      )
      entry.httpAuthRequestId = request.requestId
      let settled = false
      const complete = (username?: string, password?: string): void => {
        if (settled) return
        settled = true
        const current = this.views.get(tabId)
        if (
          current !== entry ||
          current.runtimeGeneration !== request.runtimeGeneration ||
          current.httpAuthNavigationOrigin !== request.origin ||
          current.httpAuthRequestId !== request.requestId
        ) {
          callback()
          return
        }
        callback(username, password)
      }
      try {
        this.browserHttpAuthRequestHandler(request, complete)
      } catch (error) {
        this.recordHttpAuthOutcome(request, 'cancelled', 1, 'handler-failed')
        complete()
        console.error('[BrowserHttpAuth] 认证请求处理失败:', error)
      }
    })
    wc.on('will-navigate', (event, url) => {
      if (this.routeBrowserAuth(tabId, entry, url)) {
        event.preventDefault()
        return
      }
      if (!isSupportedBrowserUrl(url)) {
        event.preventDefault()
        return
      }
      if (new URL(url).protocol === 'file:') {
        event.preventDefault()
        void this.navigate(tabId, url).catch((error) =>
          console.warn(`[BrowserManager] 已拒绝本地文件导航 tabId=${tabId}:`, error),
        )
      }
    })
    wc.on('will-redirect', (event, url) => {
      if (this.routeBrowserAuth(tabId, entry, url) || !isSupportedBrowserUrl(url)) {
        event.preventDefault()
        return
      }
      if (new URL(url).protocol === 'file:') event.preventDefault()
    })
    wc.setWindowOpenHandler((details) => this.handleWindowOpen(tabId, entry, details))
    wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return
      if (!entry.localSite) this.loginTrace?.record(wc, entry, '导航开始', url)
      if (url !== 'about:blank') entry.agentBlankDraftId = undefined
      this.screenshots.clear(tabId)
      imageDocumentUrl = undefined
      imageNavigation++
      entry.httpAuthNavigationOrigin = resolveBrowserHttpAuthOrigin(url)
      entry.httpAuthRequestId = undefined
      this.beginFitNavigation(tabId, entry)
    })
    let documentStatus: number | undefined
    wc.on('did-navigate', (_event, url, httpResponseCode) => {
      entry.nightMode.sync(true)
      if (url !== 'about:blank') entry.agentBlankSourceOrigin = undefined
      documentStatus = httpResponseCode
      const completedOrigin = resolveBrowserHttpAuthOrigin(url)
      entry.httpAuthNavigationOrigin = null
      this.markHttpAuthAuthenticated(tabId, entry, completedOrigin, httpResponseCode)
      this.onNavigate(tabId, url)
    })
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      entry.nightMode.sync()
      this.screenshots.clear(tabId)
      this.onNavigate(tabId, url)
      this.beginFitNavigation(tabId, entry)
      if (!entry.localSite) this.loginTrace?.record(wc, entry, '页内导航', url)
      void this.applyZoom(tabId, 'did-navigate-in-page')
    })
    wc.on('page-title-updated', (_event, title) => {
      this.emitPageMeta(tabId, { title })
    })
    wc.on('page-favicon-updated', (_event, favicons) => {
      entry.faviconUrl = favicons[0] ?? null
      this.emitPageMeta(tabId, { faviconUrl: entry.faviconUrl })
    })
    // 静音只关输出，Chromium 仍会上报播放状态。
    wc.on('audio-state-changed', ({ audible }) => this.audio.update(tabId, audible))
    wc.on('context-menu', (_event, params) => this.openContextMenu(tabId, entry, params))
    // Electron 43 的 window.close() 先触发 close，来源页级联销毁则只有 destroyed。
    // close 未在 WebContents 的类型声明中列出，仅观察原生事件，不拦截网页请求。
    let closeRequested = false
    const lifecycle: NodeJS.EventEmitter = wc
    lifecycle.once('close', () => {
      closeRequested = true
    })
    wc.once('destroyed', () => this.handleWebContentsDestroyed(tabId, entry, closeRequested))
    // 每次页面加载完成后，按当前模式重新计算并应用缩放
    wc.on('did-finish-load', () => {
      entry.nightMode.sync()
      if (!entry.localSite)
        this.loginTrace?.record(wc, entry, '加载完成', undefined, documentStatus)
      entry.httpAuthNavigationOrigin = null
      this.clearFitTimers(entry)
      entry.fitWidthMeasurement = null
      entry.fitRetryCount = 0
      void installHorizontalPanSupport(wc).catch((error) =>
        console.warn(
          `[BrowserManager] 横向滑动增强降级 tabId=${tabId}:`,
          error instanceof Error ? error.message : 'unknown',
        ),
      )
      void installPlainTextLinkSupport(wc).catch((error) =>
        console.warn(
          `[BrowserManager] 纯文本 URL 增强降级 tabId=${tabId}:`,
          error instanceof Error ? error.message : 'unknown',
        ),
      )
      void this.applyZoom(tabId, 'did-finish-load')
      // 页面加载完成 → 把该 view claim 为 Playwright Page（绑定 tabId）。
      // 仅在绑定了 PlaywrightBridge 后生效；幂等（claimPageForView 跳过已绑定的 key）。
      // 失败仅记录日志，不阻塞 UI——Agent 寻址在下次 did-finish-load 重试。
      const entry2 = this.views.get(tabId)
      if (entry2 === entry && this.automaticPlaywright) {
        void this.claimViewPage(tabId, entry2).catch((err) =>
          console.warn(`[BrowserManager] claim 失败 tabId=${tabId}:`, (err as Error).message),
        )
      }
    })
  }

  private handleWindowOpen(
    sourceTabId: string,
    sourceEntry: ViewEntry,
    details: HandlerDetails,
  ): WindowOpenHandlerResponse {
    if (
      this.views.get(sourceTabId) !== sourceEntry ||
      !this.hostForEntry(sourceEntry) ||
      this.routeBrowserAuth(sourceTabId, sourceEntry, details.url) ||
      !isSupportedBrowserUrl(details.url)
    ) {
      return { action: 'deny' }
    }
    if (details.url !== 'about:blank' && new URL(details.url).protocol === 'file:') {
      return { action: 'deny' }
    }

    return {
      action: 'allow',
      // 新页面是独立的工作台 Tab。保留 window.opener 通信，但禁止 Electron 随来源页级联销毁。
      outlivesOpener: true,
      overrideBrowserWindowOptions: {
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          focusOnNavigation: false,
        },
      },
      createWindow: (options) => this.createPopupView(sourceTabId, sourceEntry, details, options),
    }
  }

  /**
   * 让 Chromium 创建的 popup WebContents 直接进入 BrowserManager，而不是生成 BrowserWindow。
   * createWindow 是同步回调，因此先建立 pending runtime，再通过 IPC 让 renderer 接纳投影。
   */
  private createPopupView(
    sourceTabId: string,
    sourceEntry: ViewEntry,
    details: HandlerDetails,
    options: BrowserWindowConstructorOptions,
  ): WebContents {
    if (this.views.get(sourceTabId) !== sourceEntry || !this.hostForEntry(sourceEntry)) {
      throw new Error('来源浏览器 Tab 已失效，无法创建 popup')
    }

    // Electron 的 createWindow 运行时会为非 background disposition 附带预建 WebContents，
    // 但 BrowserWindowConstructorOptions 类型尚未声明该字段。
    const suppliedWebContents = (
      options as BrowserWindowConstructorOptions & { webContents?: WebContents }
    ).webContents
    const view = suppliedWebContents
      ? new WebContentsView({ webContents: suppliedWebContents })
      : new WebContentsView({
          webPreferences: {
            ...options.webPreferences,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            focusOnNavigation: false,
            session: sourceEntry.view.webContents.session,
          },
        })
    const tabId = `browser-popup-${randomUUID()}`
    const silent =
      this.isAutomated(sourceTabId, sourceEntry) ||
      (sourceEntry.popup?.disposition === 'background-tab' && !this.isViewVisible(sourceTabId))
    const disposition = silent ? 'background-tab' : details.disposition
    const popupUrl = details.url || 'about:blank'
    const desktopUA = sourceEntry.desktopUA
    // M1 auxiliary windows are single-tab. A child popup becomes a normal main-host Tab
    // while retaining the source Session/opener relationship and stable Browser runtime.
    const popupOwnerWindowId =
      sourceEntry.ownerWindowId !== MAIN_BROWSER_HOST_ID && this.hostWindow(MAIN_BROWSER_HOST_ID)
        ? MAIN_BROWSER_HOST_ID
        : sourceEntry.ownerWindowId
    if (view.webContents.session !== sourceEntry.view.webContents.session) {
      view.webContents.close()
      throw new Error('popup Session 未继承来源 Profile，已拒绝创建')
    }
    view.webContents.setUserAgent(
      sourceEntry.viewMode === 'mobile' ? MOBILE_UA : normalizeDesktopUserAgent(desktopUA),
    )
    view.setBounds({ x: 0, y: 0, width: 1, height: 1 })

    installBrowserCompatibilityHeaders(view.webContents.session)
    this.sessionDiagnostics.observe(view.webContents.session, sourceEntry.profileId)

    const entry: ViewEntry = {
      nightMode: new BrowserNightMode(view),
      view,
      ownerWindowId: popupOwnerWindowId,
      runtimeGeneration: this.nextRuntimeGeneration++,
      activeFind: null,
      // Chromium 已拥有此次 popup 导航；不能由 ensureLoaded 再次 loadURL。
      boundsReceived: true,
      viewMode: sourceEntry.viewMode,
      zoomMode: sourceEntry.zoomMode,
      manualZoom: sourceEntry.manualZoom,
      effectiveZoom: sourceEntry.effectiveZoom,
      loading: sourceEntry.loading,
      pagePointerSequence: 0,
      zoomRequestGeneration: 0,
      fitWidthMeasurement: null,
      httpAuthNavigationOrigin: null,
      fitDocumentGeneration: 0,
      fitRetryCount: 0,
      fitRetryTimer: null,
      lastFitDiagnostic: null,
      desktopUA,
      fitDebounce: null,
      pendingUrl: popupUrl,
      url: popupUrl,
      history: [popupUrl],
      historyIndex: 0,
      pendingHistoryDirection: null,
      profileId: sourceEntry.profileId,
      accountId: sourceEntry.accountId,
      agentCreatorTaskId: silent
        ? (this.taskRuntime?.getActiveTaskForTab(sourceTabId)?.id ?? sourceEntry.agentCreatorTaskId)
        : undefined,
      workspaceKey: sourceEntry.workspaceKey,
      projectOwner:
        silent &&
        (sourceEntry.agentOpening ||
          (sourceEntry.projectTaskId &&
            sourceEntry.projectTaskId === this.taskRuntime?.getActiveTaskForTab(sourceTabId)?.id))
          ? sourceEntry.projectOwner
          : undefined,
      contextMenuToken: null,
      popup: {
        sourceTabId,
        sourceRuntimeGeneration: sourceEntry.runtimeGeneration,
        sourceDocumentGeneration: sourceEntry.fitDocumentGeneration,
        adoptionState: 'pending',
        disposition,
        adoptionTimer: null,
      },
    }

    this.installViewListeners(tabId, entry)
    this.views.set(tabId, entry)
    if (this.automaticPlaywright) {
      // An attachment response starts a download without committing a document.
      // Wait for a real navigation before looking for a Page. Script-written blank
      // windows can stay on their initial document and have no navigation event.
      const claimPopup = (): void => {
        if (this.views.get(tabId) !== entry) return
        void this.claimViewPage(tabId, entry).catch((error) => {
          if (this.views.get(tabId) === entry)
            console.warn(`[BrowserManager] popup 提前 claim 失败 tabId=${tabId}:`, error)
        })
      }
      if (popupUrl === 'about:blank') claimPopup()
      else view.webContents.once('did-navigate', claimPopup)
    }

    const popup = entry.popup!
    popup.adoptionTimer = setTimeout(() => {
      const current = this.views.get(tabId)
      if (current !== entry || current.popup?.adoptionState !== 'pending') return
      console.warn(`[BrowserManager] popup 未开始接管，已超时清理 tabId=${tabId}`)
      this.destroyView(tabId)
      this.emitRuntimeTabClosed(tabId, entry, 'adoption-failed')
    }, POPUP_ADOPTION_START_TIMEOUT_MS)

    this.sendToOwner(entry, browserIpcEvents.popupCreated, {
      tabId,
      sourceTabId,
      url: popupUrl,
      workspaceKey: entry.workspaceKey,
      profileId: entry.profileId,
      disposition,
      activate: disposition !== 'background-tab',
      projectOwner: entry.projectOwner,
    })

    // Electron 对 background-tab 可能延迟创建 WebContents；此分支需主动保留请求语义。
    if (!suppliedWebContents && details.disposition === 'background-tab') {
      const contentType = details.postBody
        ? `${details.postBody.contentType}${details.postBody.boundary ? `; boundary=${details.postBody.boundary}` : ''}`
        : null
      void view.webContents
        .loadURL(popupUrl, {
          httpReferrer: details.referrer,
          ...(details.postBody ? { postData: details.postBody.data } : {}),
          ...(contentType ? { extraHeaders: `Content-Type: ${contentType}\n` } : {}),
        })
        .catch((error) =>
          console.warn(`[BrowserManager] background popup 加载失败 tabId=${tabId}:`, error),
        )
    }

    return view.webContents
  }

  private imageDocumentViews(url: string, workspaceKey: string | null): ViewEntry[] {
    return [...this.views.values()].filter(
      (entry) =>
        entry.workspaceKey === workspaceKey &&
        !entry.view.webContents.isDestroyed() &&
        entry.view.webContents.getURL() === url,
    )
  }

  async copyOpenImage(url: string, workspaceKey: string | null): Promise<boolean> {
    const matches = this.imageDocumentViews(url, workspaceKey)
    if (matches.length !== 1 || this.getHostWorkspaceKey(MAIN_BROWSER_HOST_ID) !== workspaceKey)
      return false
    const wc = matches[0].view.webContents
    const valid = () =>
      !wc.isDestroyed() &&
      wc.getURL() === url &&
      this.getHostWorkspaceKey(MAIN_BROWSER_HOST_ID) === workspaceKey
    return (await copyDocumentImage(wc, valid, undefined, false)) === 'image'
  }

  async saveImage(request: SaveImageRequest, nativeSource?: WebContents): Promise<ImageSaveResult> {
    const invalid = (errorMessage: string): ImageSaveResult => ({
      success: false,
      errorCode: 'invalid_source',
      errorMessage,
    })
    if (!this.downloadStore || !saveImageRequestSchema.safeParse(request).success)
      return invalid('图片地址或下载服务不可用')
    if (!nativeSource && this.getHostWorkspaceKey(MAIN_BROWSER_HOST_ID) !== request.workspaceKey)
      return invalid('工作空间已切换')
    // Without explicit provenance only use a single exact document match in this workspace.
    const matches = this.imageDocumentViews(request.sourceUrl, request.workspaceKey)
    const source = request.sourceTabId
      ? this.views.get(request.sourceTabId)
      : matches.length === 1
        ? matches[0]
        : undefined
    if (
      request.sourceTabId &&
      (!source ||
        source.workspaceKey !== request.workspaceKey ||
        (!nativeSource && source.view.webContents.getURL() !== request.sourceUrl))
    )
      return invalid('来源标签页已变化')
    const wc = nativeSource ?? source?.view.webContents
    const ses = wc?.session ?? session.defaultSession
    let page = wc?.getURL()
    if (wc && page === request.sourceUrl) {
      // A direct image tab may have been opened from a gallery with hotlink protection.
      const referringPage: unknown = await wc
        .executeJavaScriptInIsolatedWorld(IMAGE_DOCUMENT_WORLD, [{ code: 'document.referrer' }])
        .catch(() => undefined)
      if (typeof referringPage === 'string' && /^https?:\/\//i.test(referringPage))
        page = referringPage
    }
    const referrer = page && /^https?:\/\//i.test(page) ? new URL(page) : undefined
    return saveBrowserImage(this.downloadStore, request, {
      fetch: (signal) => {
        const headers = new Headers()
        const url = new URL(request.sourceUrl)
        if (wc && !wc.isDestroyed()) headers.set('User-Agent', wc.getUserAgent())
        if (referrer && !(referrer.protocol === 'https:' && url.protocol === 'http:'))
          headers.set(
            'Referer',
            referrer.origin === url.origin ? referrer.href.split('#')[0] : referrer.origin + '/',
          )
        // Chromium enforces unsafe-redirect checks (including HTTP to file/data).
        return ses.fetch(url.href, {
          signal,
          headers,
          redirect: 'follow',
          credentials: 'include',
          bypassCustomProtocolHandlers: true,
        })
      },
      choosePath: async (defaultPath) => {
        const parent =
          request.sourceTabId && source ? this.hostForEntry(source)?.rendererWindow : this.win()
        if (!parent || parent.isDestroyed()) return undefined
        const previous = this.imageDialogQueues.get(parent) ?? Promise.resolve()
        const pending = previous.then(async () => {
          if (parent.isDestroyed()) return undefined
          const result = await dialog.showSaveDialog(parent, {
            defaultPath,
            properties: ['createDirectory', 'showOverwriteConfirmation'],
          })
          return result.canceled ? undefined : result.filePath
        })
        this.imageDialogQueues.set(
          parent,
          pending.catch(() => undefined),
        )
        return pending
      },
    })
  }

  private openContextMenu(tabId: string, entry: ViewEntry, params: ContextMenuParams): void {
    const host = this.hostForEntry(entry)
    const win = host?.rendererWindow
    if (!host || !win || this.views.get(tabId) !== entry) return
    const context = normalizeBrowserContext(
      {
        workspaceKey: entry.workspaceKey,
        tabId,
        profileId: entry.profileId,
      },
      entry.view.webContents.getURL() || entry.url || 'about:blank',
      params,
    )
    if (!context) return

    const token = randomUUID()
    entry.contextMenuToken = token
    win.webContents.send(browserIpcEvents.nativeContextMenuOpened, {
      workspaceKey: entry.workspaceKey,
      tabId,
      profileId: entry.profileId,
    })
    const validate = (): boolean => {
      const current = this.views.get(tabId)
      return Boolean(
        current === entry &&
        current.contextMenuToken === token &&
        (current.view.webContents.getURL() || current.url || 'about:blank') === context.pageUrl &&
        host.workspaceKey === entry.workspaceKey &&
        host.activeViewId === tabId &&
        current.profileId === context.profileId,
      )
    }
    const srcUrl = context.srcUrl
    const saved = srcUrl && this.downloadStore?.findSavedImage(srcUrl, entry.workspaceKey)
    showBrowserContextMenu(win, {
      saveImage:
        this.downloadStore && srcUrl
          ? (destination) => {
              void this.saveImage(
                {
                  sourceUrl: srcUrl,
                  sourceTabId: tabId,
                  workspaceKey: entry.workspaceKey,
                  destination,
                },
                entry.view.webContents,
              )
            }
          : undefined,
      savedImage: saved
        ? {
            reveal: () => {
              const record = this.downloadStore?.getDownload(saved.id)
              if (record?.savedPath && !record.fileMissing)
                this.downloadStore?.revealDownload(record.id)
            },
            copyPath: () => {
              const record = this.downloadStore?.getDownload(saved.id)
              if (record?.savedPath && !record.fileMissing) clipboard.writeText(record.savedPath)
            },
          }
        : undefined,
      context,
      webContents: entry.view.webContents,
      validate,
      requestOpenTab: (request) => {
        if (!validate()) return
        // Workbench Tab 状态只由主 renderer 拥有。Browser View 拆到辅助窗口后，
        // 原生菜单仍在辅助窗口弹出，但“新建 Tab”必须回到主窗口统一创建；
        // 辅助 renderer 没有 Tab Store，也不应成为第二个状态所有者。
        const mainWindow = this.hosts.get(MAIN_BROWSER_HOST_ID)?.rendererWindow
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
        mainWindow.webContents.send(browserIpcEvents.requestOpenTab, request)
        if (entry.ownerWindowId !== MAIN_BROWSER_HOST_ID) {
          if (mainWindow.isMinimized()) mainWindow.restore()
          mainWindow.show()
          mainWindow.focus()
        }
      },
      requestAgentMount: (request) => {
        if (validate()) win.webContents.send(browserIpcEvents.contextAgentRequest, request)
      },
      requestReadSelection:
        entry.ownerWindowId === MAIN_BROWSER_HOST_ID && this.speechSelectionHandler
          ? () => {
              if (validate())
                this.speechSelectionHandler?.(tabId, params.selectionText.slice(0, 120_001))
            }
          : undefined,
    })
  }

  private isAutomated(tabId: string, entry: ViewEntry): boolean {
    const task = this.taskRuntime?.getActiveTaskForTab(tabId)
    if (entry.agentOpening || (task?.correlation?.conversationId && task.status === 'running'))
      return true
    return Boolean(
      (entry.agentCreatorTaskId !== undefined || task?.correlation?.conversationId) &&
      !this.isViewVisible(tabId),
    )
  }

  private routeBrowserAuth(
    tabId: string,
    entry: ViewEntry,
    url: string,
    includeBigModel = false,
  ): boolean {
    if (!entry.profileId || !this.browserAuthRequestHandler) return false
    const provider = resolveBrowserAuthProvider({ profileId: entry.profileId, url })
    // BigModel uses SPA redirects too. Keep its original login page visible for cancellation,
    // and start authentication only after navigation or intentional activation of that page.
    if (provider && this.isAutomated(tabId, entry)) {
      entry.deferredAuthUrl = url
      this.pauseForAuth(tabId)
      return provider !== 'bigmodel'
    }
    if (!provider || (provider === 'bigmodel' && (!includeBigModel || !this.isViewVisible(tabId))))
      return false
    const pending = this.browserAuthRequests.get(tabId)
    if (
      pending &&
      pending.runtimeGeneration === entry.runtimeGeneration &&
      pending.provider === provider
    ) {
      this.browserAuthRequestHandler(pending)
      return true
    }
    const request: BrowserAuthRequest = {
      requestId: randomUUID(),
      tabId,
      profileId: entry.profileId,
      runtimeGeneration: entry.runtimeGeneration,
      provider,
      url,
    }
    this.browserAuthRequests.set(tabId, request)
    try {
      this.browserAuthRequestHandler(request)
    } catch (error) {
      this.cancelBrowserAuth(request)
      console.error('[BrowserAuth] 认证窗口启动失败:', error)
    }
    return true
  }

  private pauseForAuth(tabId: string): void {
    const task = this.taskRuntime?.getActiveTaskForTab(tabId)
    if (task?.status === 'running')
      this.taskRuntime?.pauseForTakeover(
        task.id,
        this.views.get(tabId)?.deferredHttpAuth
          ? '网站需要身份验证，请查看原网页并刷新登录后继续'
          : '网站需要登录，请在原网页完成验证后继续',
      )
  }

  onAgentTaskStarted(tabId: string, taskId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    if (entry.agentCreatorTaskId === null) {
      entry.agentCreatorTaskId = taskId
      // The initial document can open a popup before its first load has returned to the tool.
      for (const child of this.views.values()) {
        if (
          child.agentCreatorTaskId === null &&
          child.popup?.sourceTabId === tabId &&
          child.popup.sourceRuntimeGeneration === entry.runtimeGeneration
        )
          child.agentCreatorTaskId = taskId
      }
    }
    if (entry.deferredAuthUrl || entry.deferredHttpAuth) this.pauseForAuth(tabId)
  }

  isAgentCreatedTab(tabId: string, taskId: string): boolean {
    const entry = this.views.get(tabId)
    if (!entry?.agentCreatorTaskId || !this.taskRuntime || entry.view.webContents.isDestroyed())
      return false
    const creator = this.taskRuntime.getTask(entry.agentCreatorTaskId)
    const task = this.taskRuntime.getTask(taskId)
    if (
      !creator?.correlation?.agentRunId ||
      !task?.correlation ||
      creator.correlation.agentRunId !== task.correlation.agentRunId ||
      creator.correlation.conversationId !== task.correlation.conversationId ||
      entry.workspaceKey !== task.correlation.workspaceKey ||
      entry.accountId
    )
      return false
    if (!entry.popup) return entry.profileId === creator.correlation.profileId
    const parent = this.views.get(entry.popup.sourceTabId)
    return (
      entry.popup.adoptionState === 'adopted' &&
      parent?.runtimeGeneration === entry.popup.sourceRuntimeGeneration &&
      parent.fitDocumentGeneration === entry.popup.sourceDocumentGeneration &&
      entry.profileId === parent.profileId &&
      entry.accountId === parent.accountId
    )
  }

  async prepareAgentSwitch(tabId: string): Promise<void> {
    const entry = this.views.get(tabId)
    if (!entry) throw new Error('任务页已关闭')
    if (
      !this.playwrightBridge?.onDemand &&
      entry.popup &&
      !this.isViewVisible(tabId) &&
      entry.view.webContents.getURL()
    )
      await this.prepareBackgroundViewport(entry)
    if (!this.playwrightBridge?.onDemand) await this.ensurePlaywrightPage(tabId)
  }

  /** Use the existing native close notification and BrowserTask close settlement. */
  async closeAgentView(tabId: string): Promise<void> {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) throw new Error('目标网页已关闭')
    const wc = entry.view.webContents
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        wc.removeListener('destroyed', done)
        resolve()
      }
      const timer = setTimeout(() => {
        wc.removeListener('destroyed', done)
        reject(new Error('关闭网页未完成'))
      }, 5000)
      wc.once('destroyed', done)
      try {
        wc.close({ waitForBeforeUnload: true })
      } catch (error) {
        clearTimeout(timer)
        wc.removeListener('destroyed', done)
        reject(error)
      }
    })
  }

  async waitForTaskPopup(tabId: string, signal: AbortSignal, timeout: number) {
    signal.throwIfAborted()
    const source = this.views.get(tabId)
    const task = this.taskRuntime?.getActiveTaskForTab(tabId)
    if (!source || task?.status !== 'running') throw new Error('弹窗来源已失效')
    const documentGeneration = source.fitDocumentGeneration
    return new Promise<{ tabId: string; url: string }>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        this.popupObservers.delete(observe)
        signal.removeEventListener('abort', cancel)
      }
      const cancel = () => {
        cleanup()
        reject(new Error('弹窗等待已取消'))
      }
      const observe = (id: string, entry: ViewEntry) => {
        if (
          entry.popup?.sourceTabId !== tabId ||
          entry.popup.sourceDocumentGeneration !== documentGeneration ||
          this.views.get(tabId) !== source ||
          entry.agentCreatorTaskId !== task.id ||
          !this.isAgentCreatedTab(id, task.id)
        )
          return
        cleanup()
        resolve({ tabId: id, url: entry.view.webContents.getURL() || entry.pendingUrl })
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('等待任务弹窗超时'))
      }, timeout)
      this.popupObservers.add(observe)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  private openDeferredAuth(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry?.deferredAuthUrl || !this.isViewVisible(tabId)) return
    const url = entry.deferredAuthUrl
    entry.deferredAuthUrl = undefined
    this.routeBrowserAuth(tabId, entry, url, true)
  }

  isBrowserAuthCurrent(request: BrowserAuthRequest): boolean {
    const entry = this.views.get(request.tabId)
    return (
      !!entry &&
      !entry.view.webContents.isDestroyed() &&
      entry.profileId === request.profileId &&
      entry.runtimeGeneration === request.runtimeGeneration &&
      this.browserAuthRequests.get(request.tabId)?.requestId === request.requestId
    )
  }

  cancelBrowserAuth(request: BrowserAuthRequest): void {
    if (this.browserAuthRequests.get(request.tabId)?.requestId === request.requestId) {
      this.browserAuthRequests.delete(request.tabId)
    }
  }

  /** 导航事件：记录 URL 并同步给渲染进程 */
  private onNavigate(tabId: string, url: string): void {
    const entry = this.views.get(tabId)
    if (entry) {
      entry.url = url
      if (entry.pendingHistoryDirection === 'back') {
        entry.historyIndex = Math.max(0, entry.historyIndex - 1)
        entry.pendingHistoryDirection = null
      } else if (entry.pendingHistoryDirection === 'forward') {
        entry.historyIndex = Math.min(entry.history.length - 1, entry.historyIndex + 1)
        entry.pendingHistoryDirection = null
      } else if (entry.history[entry.historyIndex] !== url) {
        entry.history = [...entry.history.slice(0, entry.historyIndex + 1), url].slice(-100)
        entry.historyIndex = entry.history.length - 1
      }
    }
    if (entry && this.instanceStore && url && url !== 'about:blank' && url !== DEFAULT_URL) {
      void this.instanceStore.recordHistory({
        id: randomUUID(),
        url,
        title: entry.view.webContents.getTitle() || null,
        visitedAt: Date.now(),
      })
    }
    if (entry)
      this.sendToOwner(entry, browserIpcEvents.urlChanged, {
        tabId,
        workspaceKey: entry.workspaceKey,
        projectOwner: entry.projectOwner,
        url,
        history: entry.history,
        historyIndex: entry.historyIndex,
      })
    if (
      entry &&
      resolveBrowserAuthProvider({ profileId: entry.profileId ?? '', url }) === 'bigmodel'
    ) {
      this.routeBrowserAuth(tabId, entry, url, true)
    }
  }

  private emitPageMeta(tabId: string, meta: { title?: string; faviconUrl?: string | null }): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    this.sendToOwner(entry, browserIpcEvents.pageMetaChanged, {
      tabId,
      workspaceKey: entry.workspaceKey,
      projectOwner: entry.projectOwner,
      ...meta,
    })
    if (this.isAudioTab(tabId, entry)) this.emitAudioTabs()
  }

  private isAudioTab(tabId: string, entry: ViewEntry): boolean {
    return entry.muted === true || this.audio.isPlaying(tabId)
  }

  listAudioTabs(): BrowserAudioTab[] {
    return [...this.views].flatMap(([tabId, entry]) => {
      if (!this.isAudioTab(tabId, entry)) return []
      const wc = entry.view.webContents
      if (!wc || wc.isDestroyed()) return []
      const { faviconUrl } = entry
      return [
        {
          tabId,
          workspaceKey: entry.workspaceKey,
          projectOwner: entry.projectOwner,
          title: (wc.getTitle() || entry.url).slice(0, 500),
          url: entry.url.length <= 32_768 ? entry.url : '',
          // 内嵌图标可能很大；超出事件上限时由界面显示站点首字。
          faviconUrl: faviconUrl && faviconUrl.length <= 32_768 ? faviconUrl : null,
          playing: this.audio.isPlaying(tabId),
          muted: entry.muted === true,
          detached: entry.ownerWindowId !== MAIN_BROWSER_HOST_ID,
        },
      ]
    })
  }

  setTabMuted(tabId: string, muted: boolean): boolean {
    const entry = this.views.get(tabId)
    const wc = entry?.view.webContents
    if (!entry || !wc || wc.isDestroyed()) return false
    wc.setAudioMuted(muted)
    entry.muted = muted
    this.emitAudioTabs()
    return true
  }

  /** 汇总展示始终在主窗口，包括后台项目和独立窗口里的网页。 */
  private emitAudioTabs(): void {
    const webContents = this.hosts.get(MAIN_BROWSER_HOST_ID)?.rendererWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return
    webContents.send(browserIpcEvents.audioTabsChanged, { tabs: this.listAudioTabs() })
  }

  /** 端口连接会等待所有 target 初始化。新标签由工作台绘制，隐藏的空 View
   * 可能还没有可响应 CDP 的文档。只启动本地空文档，不等待或重放任何站点导航。 */
  prepareBlankViewsForCdp(): void {
    if (onDemandAutomation || this.playwrightBridge?.onDemand) return
    for (const [tabId, entry] of this.views) {
      if (
        entry.boundsReceived ||
        entry.popup ||
        entry.localSite ||
        entry.pendingUrl !== 'about:blank'
      )
        continue
      const wc = entry.view.webContents
      if (!wc.isDestroyed() && !wc.getURL() && !wc.isLoading()) this.ensureLoaded(tabId)
    }
  }

  /**
   * 首次激活 + bounds 就绪时加载 pendingUrl
   * 保证视图只在真正需要展示时才发起网络请求（惰性加载）
   */
  private ensureLoaded(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry || entry.boundsReceived) return
    this.prepareFirstLoad(entry)
    void entry.view.webContents.loadURL(entry.pendingUrl).catch((error) => {
      if (!isNavigationAborted(error)) console.warn('[BrowserManager] 首次加载失败', { tabId })
    })
  }

  /** macOS 上从未挂载的 View 即使有 bounds，Chromium 也可能仍为 0×0。
   * 仅借用该页的 debugger 初始化空视口，首次展示前释放，后续由原生布局负责。 */
  private async prepareBackgroundViewport(
    entry: ViewEntry,
    taskOwnsDebugger?: () => boolean,
  ): Promise<void> {
    const wc = entry.view.webContents
    if (taskOwnsDebugger) {
      if (!taskOwnsDebugger()) return
    } else {
      if (entry.ownsBackgroundViewport || wc.debugger.isAttached()) return
      wc.debugger.attach('1.3')
      entry.ownsBackgroundViewport = true
    }
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('后台网页视口初始化超时，请手动查看任务页')), 5000)
    })
    try {
      const metrics = await Promise.race([
        wc.debugger.sendCommand('Page.getLayoutMetrics'),
        timeout,
      ])
      if (taskOwnsDebugger ? !taskOwnsDebugger() : !entry.ownsBackgroundViewport) return
      const viewport = metrics.cssLayoutViewport
      if (viewport.clientWidth > 0 && viewport.clientHeight > 0) {
        if (!taskOwnsDebugger) this.releaseBackgroundViewport(entry)
        else this.resumeDetachedFrames(entry)
        return
      }
      if (taskOwnsDebugger) {
        // The connection owns detach. Presentation may clear only this exact page's override.
        const active = this.hostForEntry(entry)?.activeViewId
        if (active && this.views.get(active) === entry) return
        const forget = () => {
          wc.debugger.removeListener('detach', forget)
          if (entry.clearTaskViewport === clear) entry.clearTaskViewport = undefined
        }
        const clear = () => {
          forget()
          if (taskOwnsDebugger())
            void wc.debugger
              .sendCommand('Emulation.clearDeviceMetricsOverride')
              .catch(() => undefined)
        }
        entry.clearTaskViewport = clear
        wc.debugger.once('detach', forget)
      }
      const pane = this.hostForEntry(entry)?.currentBounds
      await Promise.race([
        wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: pane?.width || 1280,
          height: pane?.height || 800,
          deviceScaleFactor: 0,
          mobile: false,
        }),
        timeout,
      ])
      // A never-mounted macOS View can report a full emulated viewport but deliver
      // zero animation frames. Initialize the compositor in its own host without
      // presenting the page, transferring focus or yielding to another layout.
      if (process.platform === 'darwin' && taskOwnsDebugger?.()) {
        const host = this.hostForEntry(entry)
        const parent = this.hostWindow(entry.ownerWindowId)?.contentView
        if (
          host &&
          parent &&
          !entry.view.getVisible() &&
          !parent.children.includes(entry.view) &&
          (!host.activeViewId || this.views.get(host.activeViewId) !== entry)
        ) {
          try {
            parent.addChildView(entry.view, 0)
          } finally {
            parent.removeChildView(entry.view)
          }
        }
      }
    } catch (error) {
      if (taskOwnsDebugger) throw error
      if (!entry.ownsBackgroundViewport) return
      this.releaseBackgroundViewport(entry)
      throw error
    } finally {
      clearTimeout(timer!)
    }
  }

  // On macOS a previously presented View can navigate while detached. Its new
  // document retains the old viewport dimensions but gets no animation frames,
  // even with throttling disabled. Playwright needs real frames for stable clicks.
  private resumeDetachedFrames(entry: ViewEntry): void {
    if (
      process.platform !== 'darwin' ||
      entry.releaseActionFrames ||
      entry.backgroundFrameGeneration === entry.fitDocumentGeneration
    )
      return
    const host = this.hostForEntry(entry)
    const parent = host?.nativeWindow.contentView
    const { view } = entry
    if (
      !host ||
      !parent ||
      view.getVisible() ||
      parent.children.includes(view) ||
      (host.activeViewId && this.views.get(host.activeViewId) === entry)
    )
      return
    const { x, y, width, height } = view.getBounds()
    if (!width || !height) return
    // Intersect the host by just one native point at the back. Keep the page's
    // bounds unchanged. No event-loop turn, focus call or input while mounted.
    const clip = new View()
    clip.setBounds({ x: -x, y: -y, width: x + 1, height: y + 1 })
    try {
      parent.addChildView(clip, 0)
      try {
        view.setVisible(true)
        clip.addChildView(view)
      } finally {
        try {
          view.setVisible(false)
        } finally {
          clip.removeChildView(view)
        }
      }
    } finally {
      parent.removeChildView(clip)
    }
    if (!view.webContents.isLoadingMainFrame())
      entry.backgroundFrameGeneration = entry.fitDocumentGeneration
  }

  // On macOS even an initialized, unthrottled view can stop producing frames as soon
  // as it is detached. Keep it hidden and outside the window during actionability checks.
  keepActionFrames(tabId: string, signal: AbortSignal): (() => void) | undefined {
    if (process.platform !== 'darwin' || signal.aborted) return
    const entry = this.views.get(tabId)
    if (!entry || !this.playwrightBridge?.getGrantedViewBinding(tabId, signal)) return
    const host = this.hostForEntry(entry)
    const parent = host?.nativeWindow.contentView
    const { view } = entry
    if (
      !host ||
      !parent ||
      host.activeViewId === tabId ||
      view.getVisible() ||
      parent.children.includes(view) ||
      entry.releaseActionFrames
    )
      return
    const clip = new View()
    clip.setBounds({ x: -2, y: -2, width: 1, height: 1 })
    const release = () => {
      if (entry.releaseActionFrames !== release) return
      entry.releaseActionFrames = undefined
      signal.removeEventListener('abort', release)
      try {
        clip.removeChildView(view)
      } finally {
        if (!host.nativeWindow.isDestroyed()) parent.removeChildView(clip)
      }
    }
    entry.releaseActionFrames = release
    signal.addEventListener('abort', release, { once: true })
    try {
      parent.addChildView(clip, 0)
      clip.addChildView(view)
      return release
    } catch (error) {
      release()
      throw error
    }
  }

  private releaseBackgroundViewport(entry: ViewEntry): void {
    entry.releaseActionFrames?.()
    entry.backgroundFrameGeneration = undefined
    entry.clearTaskViewport?.()
    entry.clearTaskViewport = undefined
    if (!entry.ownsBackgroundViewport) return
    entry.ownsBackgroundViewport = false
    const wc = entry.view.webContents
    // Electron may already have cleared view.webContents inside its destroyed callback.
    if (wc && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
  }

  /** 空白页可先收到显式导航，首次挂到窗口时不能再请求同一地址。 */
  private prepareFirstLoad(entry: ViewEntry): void {
    entry.boundsReceived = true
    // 未展示过浏览器的工作台也需要可操作的后台视口。用户查看时仍使用实际 pane。
    // 否则 Electron 会暴露一个空 URL 的 CDP target，Playwright connectOverCDP 可能卡住。
    const hostBounds = this.hostForEntry(entry)?.currentBounds
    const bounds =
      hostBounds && hostBounds.width > 0 && hostBounds.height > 0
        ? hostBounds
        : entry.agentOpening
          ? { x: 0, y: 0, width: 1280, height: 800 }
          : { x: 0, y: 0, width: 1, height: 1 }
    entry.view.setBounds(bounds)
  }

  /** renderer 已收到 popup 并开始切换项目；将 10 秒首次响应窗切换为有界完成租约。 */
  beginPopupAdoption(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry?.popup) throw new Error('待接纳 popup 不存在')
    if (entry.popup.adoptionState === 'adopted') return
    if (entry.popup.adoptionState === 'adopting') return
    if (entry.popup.adoptionTimer) clearTimeout(entry.popup.adoptionTimer)
    entry.popup.adoptionState = 'adopting'
    entry.popup.adoptionTimer = setTimeout(() => {
      const current = this.views.get(tabId)
      if (current !== entry || current.popup?.adoptionState !== 'adopting') return
      console.warn(`[BrowserManager] popup 接管未完成，已超时清理 tabId=${tabId}`)
      this.destroyView(tabId)
      this.emitRuntimeTabClosed(tabId, entry, 'adoption-failed')
    }, POPUP_ADOPTION_COMPLETION_TIMEOUT_MS)
  }

  /** renderer 已创建同 ID 的工作台 Tab，runtime 进入正常对账生命周期。 */
  acceptPopup(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry?.popup) throw new Error('待接纳 popup 不存在')
    if (entry.popup.adoptionState === 'adopted') return
    if (entry.workspaceKey !== this.hostForEntry(entry)?.workspaceKey) {
      const source = this.views.get(entry.popup.sourceTabId)
      const binding =
        entry.workspaceKey && entry.projectOwner && entry.projectOwner === this.projectTabs?.owner()
          ? this.projectTabs.binding(entry.workspaceKey, entry.projectOwner, tabId)
          : undefined
      if (
        !binding ||
        binding.profileId !== entry.profileId ||
        binding.accountId !== entry.accountId ||
        entry.popup.disposition !== 'background-tab' ||
        !source ||
        source.runtimeGeneration !== entry.popup.sourceRuntimeGeneration ||
        source.workspaceKey !== entry.workspaceKey ||
        source.profileId !== entry.profileId ||
        source.accountId !== entry.accountId
      ) {
        this.destroyView(tabId)
        this.emitRuntimeTabClosed(tabId, entry, 'adoption-failed')
        throw new Error('popup 来源工作空间已切换')
      }
    }
    entry.popup.adoptionState = 'adopted'
    for (const observe of this.popupObservers) observe(tabId, entry)
    if (entry.popup.adoptionTimer) clearTimeout(entry.popup.adoptionTimer)
    entry.popup.adoptionTimer = null
    // 前台 popup 必须真正出现在用户眼前。尤其来源位于单 Tab 辅助窗口时，popup 会被
    // 投影到主窗口；仅激活 renderer Tab 不会让被遮挡/最小化的主窗口自动置前。
    if (entry.popup.disposition !== 'background-tab' && !this.focusTabOwner(tabId)) {
      console.warn(`[BrowserManager] 前台 popup 已接纳但 owner 窗口无法置前 tabId=${tabId}`)
    }
  }

  /** renderer 无法安全投影该 popup，立即释放 runtime。 */
  rejectPopup(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry?.popup) return
    this.destroyView(tabId)
    this.emitRuntimeTabClosed(tabId, entry, 'adoption-failed')
  }

  private handleWebContentsDestroyed(
    tabId: string,
    entry: ViewEntry,
    closeRequested: boolean,
  ): void {
    // 工作台主动关闭、切换项目和重新绑定时已先移除 entry，不重复通知或留档。
    if (!this.removeViewEntry(tabId, entry)) return
    const reason =
      entry.popup && entry.popup.adoptionState !== 'adopted'
        ? 'adoption-failed'
        : closeRequested
          ? 'close-requested'
          : 'unexpected-destroy'
    this.emitRuntimeTabClosed(tabId, entry, reason)
  }

  private emitRuntimeTabClosed(
    tabId: string,
    entry: ViewEntry,
    reason: BrowserRuntimeTabClosedPayload['reason'],
  ): void {
    const host = this.hosts.get(entry.ownerWindowId)
    const rendererWindow = host?.rendererWindow
    if (
      !host ||
      !rendererWindow ||
      host.nativeWindow.isDestroyed() ||
      rendererWindow.webContents.isDestroyed()
    ) {
      return
    }
    rendererWindow.webContents.send(browserIpcEvents.runtimeTabClosed, {
      tabId,
      workspaceKey: entry.workspaceKey,
      projectOwner: entry.projectOwner,
      reason,
    } satisfies BrowserRuntimeTabClosedPayload)
  }

  /** 从 BrowserManager 和所有下游注册表移除 ViewEntry；不负责关闭 WebContents 本身。 */
  private removeViewEntry(tabId: string, entry: ViewEntry): boolean {
    if (this.views.get(tabId) !== entry) return false
    this.releaseBackgroundViewport(entry)
    this.clearFitTimers(entry)
    if (entry.activeFind?.fallbackTimer) clearTimeout(entry.activeFind.fallbackTimer)
    if (entry.popup?.adoptionTimer) clearTimeout(entry.popup.adoptionTimer)
    entry.contextMenuToken = null
    if (entry.popup) entry.popup.adoptionTimer = null

    const host = this.hosts.get(entry.ownerWindowId)
    if (host && !host.nativeWindow.isDestroyed()) {
      try {
        host.nativeWindow.contentView.removeChildView(entry.view)
      } catch {
        // 窗口可能已销毁，忽略
      }
    }
    entry.nightMode.dispose()
    entry.releaseObservations?.()
    entry.releaseDownloads?.()
    entry.localSite?.dispose()
    this.screenshots.clear(tabId)
    this.views.delete(tabId)
    this.browserAuthRequests.delete(tabId)
    this.lastHttpAuthByTab.delete(tabId)
    if (host?.activeViewId === tabId) host.activeViewId = null

    this.playwrightBridge?.unregisterPage(tabId)
    for (const cb of this.viewDestroyedCallbacks) cb(tabId)
    const listed = this.isAudioTab(tabId, entry)
    this.audio.remove(tabId)
    if (listed) this.emitAudioTabs()
    return true
  }

  /** 销毁指定视图 */
  destroyView(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    if (!entry.localSite) this.loginTrace?.record(entry.view.webContents, entry, '关闭页面')
    if (!this.removeViewEntry(tabId, entry)) return
    try {
      entry.view.webContents.close()
    } catch {
      // 忽略
    }
  }

  /**
   * 应用 main renderer 声明的当前浏览器投影（一次只 attach 一个）。
   *
   * 这是原生 View 可见性的唯一入口。Agent/Playwright 只允许切换自动化 Page，
   * 不能调用这里把 View 盖到 renderer 当前选中的非浏览器 Tab 上。
   * @param tabId 目标视图 tabId；null = 全部隐藏
   */
  setRendererProjectionActive(tabId: string | null): void {
    this.setActiveForWindow(MAIN_BROWSER_HOST_ID, tabId)
  }

  setActiveForWindow(windowId: string, tabId: string | null): void {
    const host = this.hosts.get(windowId)
    const win = this.hostWindow(windowId)
    if (!host || !win) return
    const wasActive = host.activeViewId === tabId

    // activeViewId 可能因旧异步调用或 removeChildView 异常失真。
    // 每次都遍历并 detach 非目标视图，避免原生 View 盖到编辑器/其他项目 Tab 上。
    for (const [viewId, entry] of this.views) {
      if (entry.ownerWindowId !== windowId) continue
      if (viewId !== tabId) {
        // setVisible(false) is the visual fail-safe even if Electron's detach becomes a no-op.
        // The View stays warm and remains available to Playwright in the background.
        entry.view.setVisible(false)
        try {
          win.contentView.removeChildView(entry.view)
        } catch {
          // 忽略
        }
      }
    }

    if (!tabId) {
      host.activeViewId = null
      return
    }

    const entry = this.views.get(tabId)
    if (!entry) {
      // 视图尚未创建（createView 尚未到达），记下活跃标记，createView 时会处理
      host.activeViewId = tabId
      return
    }
    if (entry.ownerWindowId !== windowId) {
      throw new Error(`Browser View 不属于目标 host: tab=${tabId} window=${windowId}`)
    }

    this.releaseBackgroundViewport(entry)
    entry.view.setVisible(true)
    mountPageView(win, entry.view)
    entry.view.setBounds(host.currentBounds)
    host.activeViewId = tabId
    // Agent 新建页面或重新挂载 View 时只更新可见性，用户点击网页时由 Electron 接管焦点。
    void this.automaticPlaywright?.switchToPage(tabId).catch(() => {
      // 页面尚未 claim 时由 did-finish-load 完成绑定和激活。
    })

    // 首次激活时加载页面；之后保持 warm 状态
    this.ensureLoaded(tabId)
    if (!wasActive && entry.deferredAuthUrl) {
      this.openDeferredAuth(tabId)
    } else if (
      !wasActive &&
      resolveBrowserAuthProvider({
        profileId: entry.profileId ?? '',
        url: this.getCurrentURL(tabId),
      }) === 'bigmodel'
    ) {
      this.routeBrowserAuth(tabId, entry, this.getCurrentURL(tabId), true)
    }
    // 重新计算缩放（适配当前面板宽度）
    void this.applyZoom(tabId, 'activation')
    this.emitState(tabId)
  }

  transferViewToHost(
    tabId: string,
    sourceWindowId: string,
    targetWindowId: string,
    options: { activate?: boolean } = {},
  ): void {
    const entry = this.views.get(tabId)
    if (!entry) throw new Error(`Browser View 不存在: ${tabId}`)
    if (entry.ownerWindowId !== sourceWindowId) {
      throw new Error(`Browser View source 不匹配: tab=${tabId} source=${sourceWindowId}`)
    }
    const source = this.hosts.get(sourceWindowId)
    const target = this.hosts.get(targetWindowId)
    const sourceWindow = this.hostWindow(sourceWindowId)
    const targetWindow = this.hostWindow(targetWindowId)
    if (!source || !sourceWindow) throw new Error(`Browser source host 不可用: ${sourceWindowId}`)
    if (!target || !targetWindow) throw new Error(`Browser target host 不可用: ${targetWindowId}`)

    entry.releaseActionFrames?.()
    sourceWindow.contentView.removeChildView(entry.view)
    if (source.activeViewId === tabId) source.activeViewId = null
    try {
      const activate = options.activate ?? true
      if (activate) this.releaseBackgroundViewport(entry)
      entry.view.setVisible(activate)
      if (activate) mountPageView(targetWindow, entry.view)
      entry.ownerWindowId = targetWindowId
      if (activate) {
        target.activeViewId = tabId
        entry.view.setBounds(
          target.currentBounds.width > 0 && target.currentBounds.height > 0
            ? target.currentBounds
            : { x: 0, y: 0, width: 1, height: 1 },
        )
        entry.view.webContents.focus()
        void this.automaticPlaywright?.switchToPage(tabId).catch(() => undefined)
        this.ensureLoaded(tabId)
        void this.applyZoom(tabId, 'activation')
      }
      this.emitState(tabId)
      if (this.isAudioTab(tabId, entry)) this.emitAudioTabs()
    } catch (error) {
      try {
        entry.view.setVisible(true)
        mountPageView(sourceWindow, entry.view)
        entry.ownerWindowId = sourceWindowId
        source.activeViewId = tabId
        entry.view.setBounds(source.currentBounds)
      } catch (rollbackError) {
        throw new Error(
          `Browser View attach 与 source rollback 均失败: attach=${formatError(error)} rollback=${formatError(rollbackError)}`,
        )
      }
      throw error
    }
  }

  /**
   * Emergency attachment used only after the source host is already unavailable.
   * Unlike a normal transfer it cannot roll back to source, so the caller must provide
   * a live Recovery Host before invoking it.
   */
  recoverViewToHost(tabId: string, sourceWindowId: string, recoveryWindowId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) throw new Error(`Browser View 不存在: ${tabId}`)
    if (entry.ownerWindowId !== sourceWindowId) {
      throw new Error(`Browser View recovery source 不匹配: tab=${tabId} source=${sourceWindowId}`)
    }
    const source = this.hosts.get(sourceWindowId)
    const recovery = this.hosts.get(recoveryWindowId)
    const recoveryWindow = this.hostWindow(recoveryWindowId)
    if (!recovery || !recoveryWindow) {
      throw new Error(`Browser Recovery Host 不可用: ${recoveryWindowId}`)
    }
    if (source && !source.nativeWindow.isDestroyed()) {
      try {
        source.nativeWindow.contentView.removeChildView(entry.view)
      } catch {
        // Source is already unreliable; the recovery attachment below is the authority.
      }
    }
    this.releaseBackgroundViewport(entry)
    entry.view.setVisible(true)
    mountPageView(recoveryWindow, entry.view)
    if (source?.activeViewId === tabId) source.activeViewId = null
    entry.ownerWindowId = recoveryWindowId
    recovery.activeViewId = tabId
    entry.view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
  }

  getViewOwnerWindowId(tabId: string): string | null {
    return this.views.get(tabId)?.ownerWindowId ?? null
  }

  /** 返回指定窗口实际 attach 的 Browser View；用于校准 renderer 的激活投影。 */
  getActiveViewIdForWindow(windowId: string): string | null {
    return this.hosts.get(windowId)?.activeViewId ?? null
  }

  getHostWorkspaceKey(windowId = MAIN_BROWSER_HOST_ID): string | null | undefined {
    return this.hosts.get(windowId)?.workspaceKey
  }

  /** At commit, invalidate only the main host. Detached pages retain their owner. */
  commitWorkspace(workspaceKey: string | null): void {
    this.setRendererProjectionActive(null)
    this.projection = null
    this.currentWorkspaceKey = workspaceKey
  }

  /** 让 renderer 声明当前工作区允许存在和显示的浏览器视图。 */
  reconcileViews(options: BrowserReconcileViewsOptions): void {
    this.currentWorkspaceKey = options.workspaceKey
    this.projection = options
    const expectedProfileByTabId = new Map(
      options.views.map(({ tabId, profileId }) => [tabId, normalizeBrowserProfileId(profileId)]),
    )
    const expectedAccountByTabId = new Map(
      options.views.map(({ tabId, accountId }) => [tabId, accountId ?? null]),
    )
    for (const [tabId, entry] of [...this.views]) {
      if (entry.ownerWindowId !== MAIN_BROWSER_HOST_ID) continue
      if (entry.popup && entry.popup.adoptionState !== 'adopted') {
        const rendererDeclaredPopup = expectedProfileByTabId.has(tabId)
        const bindingMismatch =
          rendererDeclaredPopup &&
          (entry.workspaceKey !== options.workspaceKey ||
            entry.profileId !== expectedProfileByTabId.get(tabId) ||
            entry.accountId !== expectedAccountByTabId.get(tabId))
        if (bindingMismatch) {
          this.destroyView(tabId)
          this.emitRuntimeTabClosed(tabId, entry, 'adoption-failed')
        }
        // 接纳 IPC 与 renderer effect 异步竞速期间，pending View 不能按孤儿销毁。
        continue
      }
      const expectedAccountId = expectedAccountByTabId.get(tabId)
      const accountBindingChanged =
        expectedProfileByTabId.has(tabId) &&
        entry.accountId !== null &&
        entry.accountId !== expectedAccountId
      if (
        accountBindingChanged ||
        shouldDestroyBrowserViewDuringReconcile({
          tabId,
          viewWorkspaceKey: entry.workspaceKey,
          viewProfileId: entry.profileId,
          activeWorkspaceKey: options.workspaceKey,
          expectedProfileByTabId,
        })
      ) {
        this.destroyView(tabId)
      }
    }

    for (const [tabId, accountId] of expectedAccountByTabId) {
      const entry = this.views.get(tabId)
      if (
        entry &&
        entry.workspaceKey === options.workspaceKey &&
        entry.profileId === expectedProfileByTabId.get(tabId)
      ) {
        if (this.playwrightBridge?.onDemand && entry.accountId !== accountId)
          this.playwrightBridge.unregisterPage(tabId)
        const bound = accountId && entry.accountId !== accountId
        entry.accountId = accountId
        if (bound && !entry.localSite)
          this.loginTrace?.record(entry.view.webContents, entry, '绑定账号')
      }
    }

    const activeEntry = options.activeTabId ? this.views.get(options.activeTabId) : null
    if (
      options.activeTabId &&
      activeEntry?.workspaceKey === options.workspaceKey &&
      this.activeViewId === options.activeTabId &&
      this.isViewVisible(options.activeTabId)
    )
      return
    this.setRendererProjectionActive(
      activeEntry && activeEntry.workspaceKey === options.workspaceKey ? options.activeTabId : null,
    )
  }

  /**
   * 更新内容区坐标（全局）
   * 由渲染进程通过 IPC 上报 Workbench 区域坐标，作用于当前活跃视图
   */
  updateBounds(bounds: {
    x: number
    y: number
    width: number
    height: number
    protectedTop?: number
  }): void {
    this.updateBoundsForWindow(MAIN_BROWSER_HOST_ID, bounds, bounds.protectedTop)
  }

  updateBoundsForWindow(
    windowId: string,
    bounds: { x: number; y: number; width: number; height: number },
    protectedTop = bounds.y,
  ): void {
    const host = this.hosts.get(windowId)
    if (!host) return
    const previousBounds = host.currentBounds
    host.currentRendererBounds = bounds
    const nativeProtectedTop = this.resolveRendererY(protectedTop, windowId)
    const nextBounds = clampBrowserBoundsBelowProtectedTop(
      this.resolveRendererBounds(bounds, windowId),
      nativeProtectedTop,
    )
    host.currentBounds = nextBounds
    host.protectedTop = protectedTop
    host.nativeProtectedTop = nativeProtectedTop
    if (!host.activeViewId) return
    const entry = this.views.get(host.activeViewId)
    if (!entry) return

    // 首次收到真实 bounds → 触发加载
    if (!entry.boundsReceived) {
      this.ensureLoaded(host.activeViewId)
      return
    }

    if (
      previousBounds.x === nextBounds.x &&
      previousBounds.y === nextBounds.y &&
      previousBounds.width === nextBounds.width &&
      previousBounds.height === nextBounds.height
    ) {
      return
    }

    // bounds 立即生效，保证 resize 跟手；缩放重算防抖处理
    entry.view.setBounds(nextBounds)
    this.scheduleFit(host.activeViewId, 'bounds')
  }

  private clearFitTimers(entry: ViewEntry): void {
    if (entry.fitDebounce) clearTimeout(entry.fitDebounce)
    if (entry.fitRetryTimer) clearTimeout(entry.fitRetryTimer)
    entry.fitDebounce = null
    entry.fitRetryTimer = null
  }

  /** 新主框架或页内导航立即回到 100%，旧页面测量不得跨文档复用。 */
  private beginFitNavigation(tabId: string, entry: ViewEntry): void {
    if (this.views.get(tabId) !== entry) return
    entry.zoomRequestGeneration += 1
    entry.fitDocumentGeneration += 1
    entry.fitWidthMeasurement = null
    entry.fitRetryCount = 0
    this.clearFitTimers(entry)
    const host = this.hostForEntry(entry)
    if (entry.zoomMode !== 'fit' || host?.activeViewId !== tabId) return
    entry.view.webContents.setZoomFactor(1)
    entry.effectiveZoom = 1
    this.emitState(tabId)
  }

  /** 防抖触发缩放重算（resize 期间高频调用，避免抖动） */
  private scheduleFit(tabId: string, trigger: FitWidthTrigger): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    // bounds 已变化，立即使正在等待 DOM 测量的旧请求失效。
    entry.zoomRequestGeneration += 1
    if (entry.fitDebounce) clearTimeout(entry.fitDebounce)
    entry.fitDebounce = setTimeout(() => {
      entry.fitDebounce = null
      void this.applyZoom(tabId, trigger)
    }, 120)
  }

  private scheduleFitRetry(tabId: string, entry: ViewEntry): void {
    if (
      entry.zoomMode !== 'fit' ||
      entry.fitRetryTimer ||
      entry.fitRetryCount >= FIT_RETRY_DELAYS_MS.length
    ) {
      return
    }
    const delay = FIT_RETRY_DELAYS_MS[entry.fitRetryCount]
    entry.fitRetryCount += 1
    entry.fitRetryTimer = setTimeout(() => {
      entry.fitRetryTimer = null
      void this.applyZoom(tabId, 'stabilization-retry')
    }, delay)
  }

  /**
   * 按当前 viewMode / zoomMode 计算并应用缩放系数
   * @param tabId 目标视图
   */
  private async applyZoom(tabId: string, trigger: FitWidthTrigger): Promise<void> {
    const entry = this.views.get(tabId)
    if (!entry) return
    const host = this.hostForEntry(entry)
    // 仅对活跃视图应用（非活跃视图会在 setActive 时重算）
    if (host?.activeViewId !== tabId) return
    const paneWidth = host.currentBounds.width
    if (paneWidth <= 0) return
    // An occluded renderer can keep its previous viewport after native resize.
    // Keep the active view rendering from native scale reset through all three
    // samples when the last measured width is stale. Preserve the original gates.
    const last = entry.lastFitDiagnostic
    const release =
      onDemandAutomation &&
      entry.zoomMode === 'fit' &&
      last &&
      (last.paneWidth !== paneWidth || last.rejectionReason === 'viewport-mismatch')
        ? keepViewRendering(entry.view.webContents)
        : undefined
    try {
      await this.applyViewZoom(tabId, entry, trigger, paneWidth)
    } finally {
      release?.()
    }
  }

  private async applyViewZoom(
    tabId: string,
    entry: ViewEntry,
    trigger: FitWidthTrigger,
    paneWidth: number,
  ): Promise<void> {
    const wc = entry.view.webContents
    const requestGeneration = ++entry.zoomRequestGeneration

    let factor = 1
    let visualScaleBeforeReset: number | null = null
    let actualVisualScale: number | null = null
    let rawFactor: number | null = null
    let contentWidth: number | null = null
    let samples: BrowserFitWidthDiagnosticSample[] = []
    let fitStatus: BrowserFitWidthDiagnosticSummary['status'] = 'manual'
    let rejectionReason: BrowserFitWidthDiagnosticSummary['rejectionReason']
    let nextFitWidthMeasurement: ViewEntry['fitWidthMeasurement'] = null
    let visualScaleResetFailed = false
    try {
      // Chromium 的 visual/pinch zoom 与 Electron page zoom 独立。缩放模式由
      // BrowserManager 统一持有时，先清掉残留 visual scale，避免 toolbar 显示
      // 100% 但页面实际仍停在 30%，也避免该状态随 WebContentsView 迁移。
      const visualReset = await resetVisualPageScale(wc.debugger)
      visualScaleBeforeReset = visualReset.before
      actualVisualScale = visualReset.after
    } catch (error) {
      visualScaleResetFailed = true
      console.warn(
        `[BrowserManager] visual scale 复位失败 tabId=${tabId}:`,
        error instanceof Error ? error.message : 'unknown',
      )
    }
    try {
      if (visualScaleResetFailed && entry.zoomMode === 'fit') {
        fitStatus = 'rejected'
        rejectionReason = 'visual-scale-reset-failed'
        factor = 1
      } else if (entry.viewMode === 'mobile') {
        // 移动版：把约 414px 的移动视口放大填满面板
        factor = paneWidth / MOBILE_WIDTH
      } else if (entry.zoomMode === 'fit') {
        let measurement =
          entry.fitWidthMeasurement?.documentGeneration === entry.fitDocumentGeneration
            ? entry.fitWidthMeasurement
            : null
        const measuredOverflow = measurement && measurement.contentWidth > measurement.paneWidth
        // 当前文档的稳定固定宽内容可直接复用；响应式页面在面板变窄时重新测量。
        const needsUnitMeasurement =
          !measurement || (!measuredOverflow && paneWidth < measurement.paneWidth)
        if (needsUnitMeasurement) {
          // 测量期间明确保持 100%，不让旧页面的错误 factor 继续显示。
          wc.setZoomFactor(1)
          entry.effectiveZoom = 1
          this.emitState(tabId)
          const resolved = stableFitWidthMeasurement(
            await this.measureContentWidth(tabId),
            paneWidth,
            entry.fitDocumentGeneration,
          )
          if (!resolved.measurement) {
            samples = resolved.samples
            rejectionReason = resolved.rejectionReason
            measurement = null
          } else {
            measurement = resolved.measurement
            samples = measurement.samples
            nextFitWidthMeasurement = measurement
          }
        }
        if (measurement) {
          contentWidth = measurement.contentWidth
          samples = measurement.samples
          rawFactor = contentWidth > paneWidth ? paneWidth / contentWidth : 1
          if (rawFactor < MIN_TRUSTED_AUTO_FIT_ZOOM) {
            rejectionReason = 'auto-fit-too-small'
            nextFitWidthMeasurement = null
            factor = 1
            fitStatus = 'rejected'
          } else {
            factor = rawFactor
            fitStatus = nextFitWidthMeasurement ? 'accepted' : 'cached'
          }
        } else {
          factor = 1
          fitStatus = 'rejected'
        }
      } else {
        // 手动缩放
        factor = entry.manualZoom
      }
    } catch {
      factor = entry.zoomMode === 'manual' ? entry.manualZoom : 1
      if (entry.zoomMode === 'fit') {
        fitStatus = 'rejected'
        rejectionReason = 'measurement-failed'
      }
    }

    const currentEntry = this.views.get(tabId)
    const currentHost = currentEntry ? this.hostForEntry(currentEntry) : null
    if (
      currentEntry !== entry ||
      entry.zoomRequestGeneration !== requestGeneration ||
      currentHost?.activeViewId !== tabId
    ) {
      return
    }

    factor = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor))
    let viewBounds = currentHost.currentBounds
    try {
      viewBounds = entry.view.getBounds()
    } catch {
      // 测试替身或已销毁 View 使用当前 host bounds 作为诊断降级。
    }
    if (entry.zoomMode === 'fit') {
      entry.lastFitDiagnostic = {
        trigger,
        status: fitStatus,
        timestamp: Date.now(),
        documentGeneration: entry.fitDocumentGeneration,
        paneWidth,
        viewBounds,
        contentWidth,
        rawFactor,
        appliedFactor: factor,
        actualZoomFactor: factor,
        visualScaleBeforeReset,
        actualVisualScale,
        ...(rejectionReason ? { rejectionReason } : {}),
        samples,
      }
      if (fitStatus === 'accepted' && nextFitWidthMeasurement) {
        if (entry.fitRetryTimer) clearTimeout(entry.fitRetryTimer)
        entry.fitRetryTimer = null
        entry.fitWidthMeasurement = nextFitWidthMeasurement
        entry.fitRetryCount = 0
      } else if (fitStatus === 'rejected') {
        entry.fitWidthMeasurement = null
        this.scheduleFitRetry(tabId, entry)
      }
    } else {
      entry.lastFitDiagnostic = {
        trigger,
        status: 'manual',
        timestamp: Date.now(),
        documentGeneration: entry.fitDocumentGeneration,
        paneWidth,
        viewBounds,
        contentWidth: null,
        rawFactor: null,
        appliedFactor: factor,
        actualZoomFactor: factor,
        visualScaleBeforeReset,
        actualVisualScale,
        samples: [],
      }
    }
    wc.setZoomFactor(factor)
    if (entry.lastFitDiagnostic) entry.lastFitDiagnostic.actualZoomFactor = wc.getZoomFactor()
    entry.effectiveZoom = factor
    this.emitState(tabId)
  }

  /** 由主进程调度三次页面快照，不依赖可能被节流的页面定时器。 */
  private async measureContentWidth(tabId: string): Promise<unknown> {
    const entry = this.views.get(tabId)
    if (!entry) return []
    const capture = (): Promise<unknown> =>
      entry.view.webContents.executeJavaScriptInIsolatedWorld(FIT_WIDTH_MEASUREMENT_WORLD_ID, [
        { code: FIT_WIDTH_MEASUREMENT_SCRIPT },
      ])
    const first = await capture()
    // 保留数字/数组形式，便于兼容旧运行时与稳定的单元测试替身。
    if (typeof first === 'number' || Array.isArray(first)) return first

    const startedAt = Date.now()
    const samples: unknown[] = [{ ...(first as object), offsetMs: 0 }]
    for (const delay of FIT_SAMPLE_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      const sample = await capture()
      samples.push({ ...(sample as object), offsetMs: Date.now() - startedAt })
    }
    return samples
  }

  /** 把指定视图的状态同步给渲染进程 */
  private emitState(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    this.sendToOwner(entry, browserIpcEvents.viewStateChanged, {
      tabId,
      ...this.getState(tabId),
    })
  }

  private setEntryLoading(tabId: string, entry: ViewEntry, loading: boolean): void {
    if (this.views.get(tabId) !== entry || entry.loading === loading) return
    entry.loading = loading
    this.emitState(tabId)
  }

  /** 获取指定视图状态 */
  getState(tabId: string): BrowserViewState | null {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) return null
    return {
      viewMode: entry.viewMode,
      zoomMode: entry.zoomMode,
      zoomFactor: entry.effectiveZoom,
      canGoBack: entry.historyIndex > 0 || !!entry.view.webContents.canGoBack?.(),
      canGoForward:
        entry.historyIndex < entry.history.length - 1 || !!entry.view.webContents.canGoForward?.(),
      loading: entry.loading,
      pagePointerSequence: entry.pagePointerSequence,
    }
  }

  /** 兼容：返回当前活跃视图状态（无活跃视图返回 null） */
  getViewState(): BrowserViewState | null {
    if (!this.activeViewId) return null
    return this.getState(this.activeViewId)
  }

  /** 当前真正 attach 到窗口里的可视浏览器视图 ID。 */
  getActiveViewId(): string | null {
    return this.activeViewId
  }

  syncFindShortcut(input: BrowserFindShortcutSyncInput): BrowserFindShortcutSyncResult {
    if (input.configVersion >= this.findShortcutConfig.configVersion) {
      this.findShortcutConfig = {
        configVersion: input.configVersion,
        bindings: input.bindings.map(normalizeKeyChord),
        newTabBindings: input.newTabBindings?.map(normalizeKeyChord),
        pageBindings: input.pageBindings?.map(({ commandId, bindings }) => ({
          commandId,
          bindings: bindings.map(normalizeKeyChord),
        })),
      }
      console.log(
        `[BrowserShortcut] 已同步 workbench.find config=${input.configVersion} bindings=${input.bindings.length}`,
      )
    }
    return { appliedConfigVersion: this.findShortcutConfig.configVersion }
  }

  getRuntimeIdentity(tabId: string): BrowserRuntimeIdentity | null {
    const entry = this.views.get(tabId)
    const ownerHost = entry ? this.hostForEntry(entry) : null
    console.log(
      `[BrowserFind] 查询 runtime tab=${tabId} found=${Boolean(entry)} active=${ownerHost?.activeViewId === tabId}`,
    )
    if (!entry) return null
    return {
      tabId,
      workspaceKey: entry.workspaceKey,
      runtimeGeneration: entry.runtimeGeneration,
    }
  }

  findInPage(input: BrowserFindRequest): BrowserFindRequestResult {
    const entry = this.requireCurrentFindTarget(input)
    const previousFind = entry.activeFind
    if (previousFind?.fallbackTimer) clearTimeout(previousFind.fallbackTimer)
    let activeMatchOrdinal = 1
    if (input.findNext && previousFind?.query === input.query && previousFind.matches > 0) {
      activeMatchOrdinal = input.forward
        ? (previousFind.activeMatchOrdinal % previousFind.matches) + 1
        : ((previousFind.activeMatchOrdinal + previousFind.matches - 2) % previousFind.matches) + 1
    }
    // Electron may emit the first found-in-page update before findInPage returns its
    // native requestId, so publish the client correlation token first.
    entry.activeFind = {
      requestToken: input.requestToken,
      nativeRequestId: 0,
      query: input.query,
      matches: previousFind?.query === input.query ? previousFind.matches : 0,
      activeMatchOrdinal,
      nativeResultReceived: false,
      fallbackTimer: null,
    }
    const nativeRequestId = entry.view.webContents.findInPage(input.query, {
      forward: input.forward,
      findNext: input.findNext,
    })
    console.log(
      `[BrowserFind] 已发起 tab=${input.tabId} generation=${input.runtimeGeneration} request=${nativeRequestId}`,
    )
    if (entry.activeFind?.requestToken === input.requestToken) {
      entry.activeFind.nativeRequestId = nativeRequestId
      if (!entry.activeFind.nativeResultReceived) {
        entry.activeFind.fallbackTimer = setTimeout(
          () => void this.emitFindFallback(input.tabId, entry, input.requestToken),
          300,
        )
      }
    }
    return { accepted: true, runtimeGeneration: entry.runtimeGeneration }
  }

  stopFindInPage(input: BrowserStopFindRequest): void {
    const entry = this.requireCurrentFindTarget(input)
    if (entry.activeFind?.fallbackTimer) clearTimeout(entry.activeFind.fallbackTimer)
    entry.activeFind = null
    entry.view.webContents.stopFindInPage(input.action)
  }

  private async emitFindFallback(
    tabId: string,
    entry: ViewEntry,
    requestToken: string,
  ): Promise<void> {
    const activeFind = entry.activeFind
    if (
      this.views.get(tabId) !== entry ||
      !activeFind ||
      activeFind.requestToken !== requestToken
    ) {
      return
    }
    activeFind.fallbackTimer = null
    try {
      const matches = await entry.view.webContents.executeJavaScript(
        `(function(q){var root=document.body;if(!root||!q)return 0;var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:function(n){var p=n.parentElement;return !p||/^(SCRIPT|STYLE|NOSCRIPT)$/.test(p.tagName)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT;}});var total=0;var needle=q.toLocaleLowerCase();var n;while((n=w.nextNode())){var text=(n.nodeValue||'').toLocaleLowerCase();var i=0;while((i=text.indexOf(needle,i))>=0){total++;i+=Math.max(needle.length,1);}}return total;})(${JSON.stringify(activeFind.query)})`,
      )
      if (
        this.views.get(tabId) !== entry ||
        entry.activeFind !== activeFind ||
        activeFind.requestToken !== requestToken
      ) {
        return
      }
      activeFind.matches = typeof matches === 'number' ? Math.max(0, Math.trunc(matches)) : 0
      activeFind.activeMatchOrdinal =
        activeFind.matches > 0
          ? Math.min(Math.max(activeFind.activeMatchOrdinal, 1), activeFind.matches)
          : 0
      console.warn(
        `[BrowserFind] 原生结果超时，使用计数降级 tab=${tabId} matches=${activeFind.matches}`,
      )
      this.sendToOwner(entry, browserIpcEvents.findResult, {
        tabId,
        workspaceKey: entry.workspaceKey,
        runtimeGeneration: entry.runtimeGeneration,
        requestToken,
        matches: activeFind.matches,
        activeMatchOrdinal: activeFind.activeMatchOrdinal,
        finalUpdate: true,
      })
    } catch (error) {
      console.warn(`[BrowserFind] 计数降级失败 tab=${tabId}:`, error)
    }
  }

  private requireCurrentFindTarget(input: BrowserRuntimeIdentity): ViewEntry {
    const entry = this.views.get(input.tabId)
    const host = entry ? this.hostForEntry(entry) : null
    if (
      !entry ||
      entry.runtimeGeneration !== input.runtimeGeneration ||
      entry.workspaceKey !== input.workspaceKey ||
      host?.workspaceKey !== input.workspaceKey ||
      host.activeViewId !== input.tabId
    ) {
      throw new Error('浏览器查找目标已失效')
    }
    return entry
  }

  /** 返回指定项目当前可见的浏览器；绝不回退到其他项目的活跃视图。 */
  getActiveViewIdForWorkspace(workspaceKey: string | null): string | null {
    for (const host of this.hosts.values()) {
      if (!host.activeViewId || host.workspaceKey !== workspaceKey) continue
      const entry = this.views.get(host.activeViewId)
      if (entry?.workspaceKey === workspaceKey && entry.ownerWindowId === host.windowId) {
        return host.activeViewId
      }
    }
    return null
  }

  /** 未指定网页时只使用当前页或唯一候选，不能按创建顺序猜测登录身份。 */
  getViewIdForWorkspace(workspaceKey: string | null): string | null {
    const activeTabId = this.getActiveViewIdForWorkspace(workspaceKey)
    if (activeTabId) return this.views.get(activeTabId)?.accountId ? null : activeTabId
    const candidates = [...this.views].filter(
      ([, entry]) =>
        entry.workspaceKey === workspaceKey &&
        !entry.accountId &&
        entry.profileId !== null &&
        (!entry.popup || entry.popup.adoptionState === 'adopted'),
    )
    return candidates.length === 1 ? candidates[0][0] : null
  }

  isWorkspaceActive(workspaceKey: string | null): boolean {
    return [...this.hosts.values()].some((host) => host.workspaceKey === workspaceKey)
  }

  /** 查询 Tab 的真实项目归属；undefined 表示视图不存在。 */
  getViewWorkspaceKey(tabId: string): string | null | undefined {
    return this.views.get(tabId)?.workspaceKey
  }

  /** A restored background Tab can be declared before its first native view is created. */
  isUnloadedWorkspaceTab(tabId: string, workspaceKey: string | null): boolean {
    return (
      !this.views.has(tabId) &&
      this.projection?.workspaceKey === workspaceKey &&
      this.projection.views.some((view) => view.tabId === tabId)
    )
  }

  /** 查询 Tab 的真实 Profile 归属；undefined 表示视图不存在。 */
  getViewProfileId(tabId: string): string | null | undefined {
    return this.views.get(tabId)?.profileId
  }

  /** 查询 Tab 的 main-owned 登记账号归属；undefined 表示视图不存在。 */
  getViewAccountId(tabId: string): string | null | undefined {
    return this.views.get(tabId)?.accountId
  }

  /** Find only an already visible view owned by this exact account identity. */
  getVisibleViewIdForAccount(
    workspaceKey: string | null,
    accountId: string,
    profileId: string,
  ): string | null {
    return (
      [...this.views]
        .filter(
          ([tabId, entry]) =>
            entry.workspaceKey === workspaceKey &&
            entry.accountId === accountId &&
            entry.profileId === profileId &&
            this.isViewVisible(tabId),
        )
        .at(-1)?.[0] ?? null
    )
  }

  /** Return an account view only when its identity is unique inside the workspace. */
  getUniqueViewIdForAccount(
    workspaceKey: string | null,
    accountId: string,
    profileId: string,
  ): string | null {
    const matches = [...this.views].filter(
      ([, entry]) =>
        entry.workspaceKey === workspaceKey &&
        entry.accountId === accountId &&
        entry.profileId === profileId &&
        !entry.view.webContents.isDestroyed(),
    )
    return matches.length === 1 ? matches[0][0] : null
  }

  /** Read only this live account Tab's own adopted children; never enumerate other tabs. */
  getAccountChildPageUrls(sourceTabId: string): string[] {
    const source = this.views.get(sourceTabId)
    if (!source?.accountId || !source.profileId) return []
    return [...this.views.values()]
      .filter(
        (entry) =>
          entry.popup?.sourceTabId === sourceTabId &&
          entry.popup.sourceRuntimeGeneration === source.runtimeGeneration &&
          entry.popup.sourceDocumentGeneration === source.fitDocumentGeneration &&
          entry.popup.adoptionState === 'adopted' &&
          entry.accountId === source.accountId &&
          entry.profileId === source.profileId &&
          entry.workspaceKey === source.workspaceKey &&
          !entry.view.webContents.isDestroyed(),
      )
      .slice(-8)
      .map((entry) => entry.view.webContents.getURL())
  }

  getViewRuntimeIdentity(tabId: string): {
    tabId: string
    browserViewRuntimeGeneration: number
    webContentsId: number
    documentGeneration: number
  } | null {
    const entry = this.views.get(tabId)
    return entry
      ? {
          tabId,
          browserViewRuntimeGeneration: entry.runtimeGeneration,
          webContentsId: entry.view.webContents.id,
          documentGeneration: entry.fitDocumentGeneration,
        }
      : null
  }

  /** 读取实际挂载到所属窗口的 View；后台存活的 Page 不能冒充可见页面。 */
  isViewVisible(tabId: string): boolean {
    const entry = this.views.get(tabId)
    const win = entry ? this.hostWindow(entry.ownerWindowId) : null
    return Boolean(
      entry &&
      !entry.view.webContents.isDestroyed() &&
      this.hosts.get(entry.ownerWindowId)?.activeViewId === tabId &&
      win?.contentView.children.includes(entry.view),
    )
  }

  /**
   * 仅供 main-owned 的站点适配器在已经绑定的可见 View 中执行固定脚本。
   * 本方法不经过 preload/IPC，也不能把任意脚本能力暴露给 Agent 或 renderer。
   */
  async executeJavaScriptInView<T>(
    tabId: string,
    script: string,
    options?: {
      userGesture?: boolean
      expectedRuntimeGeneration?: number
      expectedWebContentsId?: number
    },
  ): Promise<T> {
    const entry = this.views.get(tabId)
    if (
      !entry ||
      entry.localSite ||
      entry.view.webContents.isDestroyed() ||
      (options?.expectedRuntimeGeneration !== undefined &&
        entry.runtimeGeneration !== options.expectedRuntimeGeneration) ||
      (options?.expectedWebContentsId !== undefined &&
        entry.view.webContents.id !== options.expectedWebContentsId)
    ) {
      throw new Error(`浏览器 View 不存在或已经销毁: ${tabId}`)
    }
    return (await entry.view.webContents.executeJavaScript(
      script,
      options?.userGesture ?? false,
    )) as T
  }

  /**
   * 只读页面适配器在主框架执行固定脚本，不等页面加载完：第三方页面常有资源一直挂着，
   * 而 WebContents.executeJavaScript（含隔离世界版本）要等主框架停止加载才会执行。
   * 脚本与页面同处一个环境，返回值必须按不可信数据校验，不得据此授权或执行动作。
   * 调用方必须传入事先核对过的视图身份；执行前后文档代次变化都视为页面已切换。
   */
  async readLoadingPageInView<T>(
    tabId: string,
    script: string,
    expected: { runtimeGeneration: number; webContentsId: number; documentGeneration: number },
  ): Promise<T> {
    const entry = this.views.get(tabId)
    const same = (): boolean =>
      !!entry &&
      this.views.get(tabId) === entry &&
      !entry.localSite &&
      !entry.view.webContents.isDestroyed() &&
      entry.runtimeGeneration === expected.runtimeGeneration &&
      entry.view.webContents.id === expected.webContentsId &&
      entry.fitDocumentGeneration === expected.documentGeneration
    if (!same()) throw new Error('网页已关闭或已切换')
    const result: unknown = await entry!.view.webContents.mainFrame.executeJavaScript(script)
    if (!same()) throw new Error('网页在读取期间发生了跳转')
    return result as T
  }

  /** main-owned account launch; renderer only materializes the requested workbench projection. */
  async waitForAccountView(
    workspaceKey: string,
    profileId: string,
    accountId: string,
    initialUrl: string,
    timeoutMs = 8_000,
    preferredTabId?: string,
  ): Promise<string | null> {
    const findActiveAccountView = (): string | null => {
      // A detached original Tab can be visible in its own host while a popup is
      // active in the main host. Inspect the requested native View itself.
      const activeTabId = preferredTabId ?? this.getActiveViewIdForWorkspace(workspaceKey)
      if (!activeTabId) return null
      if (preferredTabId && !this.isViewVisible(activeTabId)) return null
      const activeEntry = this.views.get(activeTabId)
      return activeEntry?.workspaceKey === workspaceKey &&
        activeEntry.profileId === profileId &&
        activeEntry.accountId === accountId
        ? activeTabId
        : null
    }
    const deadline = Date.now() + timeoutMs
    // 用户主动开启或恢复专用任务时只请求一次。已绑定的现场切到后台后等用户返回。
    if (!(preferredTabId && this.views.has(preferredTabId))) {
      this.win()?.webContents.send(browserIpcEvents.requestOpenTab, {
        initialUrl,
        workspaceKey,
        profileId,
        accountId,
        ...(preferredTabId ? { sourceTabId: preferredTabId } : {}),
      })
    }
    while (Date.now() < deadline) {
      const tabId = findActiveAccountView()
      // Existing account Views must still go through the renderer Tab projection. Returning a
      // hidden runtime here used to make Agent/Playwright attach the native page over whichever
      // non-browser Tab happened to be selected.
      if (tabId) return tabId
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return null
  }

  /** 等待 renderer 完成浏览器 Tab -> WebContentsView 的异步创建与激活。 */
  async waitForActiveView(timeoutMs = 2500): Promise<string | null> {
    const deadline = Date.now() + timeoutMs
    let lastRequestAt = 0
    while (!this.activeViewId && Date.now() < deadline) {
      if (Date.now() - lastRequestAt >= 500) {
        this.win()?.webContents.send(browserIpcEvents.requestOpenTab, {
          initialUrl: DEFAULT_URL,
          workspaceKey: this.currentWorkspaceKey,
        })
        lastRequestAt = Date.now()
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return this.activeViewId
  }

  reportAccountWait(payload: BrowserAccountWait): void {
    this.win()?.webContents.send(browserIpcEvents.accountWait, payload)
  }

  async chooseAgentSiteAccount(
    workspaceKey: string,
    origin: string,
    accounts: Extract<SiteLoginBinding, { kind: 'choose' }>['accounts'],
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    return chooseSiteAccount(origin, accounts, (options) => {
      signal?.throwIfAborted()
      const win = this.win()
      if (!win) throw browserWorkspaceError('unavailable')
      if (this.getHostWorkspaceKey() !== workspaceKey) throw browserWorkspaceError('switched')
      return dialog.showMessageBox(win, { ...options, signal })
    })
  }

  getAgentBlankSourceOrigin(tabId: string): string | undefined {
    return this.views.get(tabId)?.agentBlankSourceOrigin
  }

  getAgentBlankDraftId(tabId: string, taskId: string): string | undefined {
    const entry = this.views.get(tabId)
    if (
      !entry?.agentBlankDraftId ||
      entry.agentCreatorTaskId !== taskId ||
      entry.accountId ||
      entry.view.webContents.isLoading() ||
      this.getCurrentURL(tabId) !== 'about:blank'
    )
      return
    return entry.agentBlankDraftId
  }

  /** 只接收本次请求创建的工作台页面，避免把并发打开的其他页面交给工具。 */
  async openWorkspaceTab(
    workspaceKey: string | null,
    url: string,
    signal?: AbortSignal,
    source?: { sourceTabId?: string; profileId: string; accountId?: string; draftId?: string },
    unassignedBlank = false,
  ): Promise<string> {
    signal?.throwIfAborted()
    // Only trusted interactive tools supply a resolved project profile. Other
    // callers retain the foreground-only contract.
    const projectOwner = (source && workspaceKey && this.projectTabs?.owner()) || undefined
    if (!projectOwner && this.getHostWorkspaceKey() !== workspaceKey)
      throw browserWorkspaceError('inactive')
    const projectId =
      projectOwner && workspaceKey
        ? await this.projectTabs!.verify(workspaceKey, projectOwner)
        : undefined
    signal?.throwIfAborted()
    const initialUrl = url || 'about:blank'
    if (initialUrl !== 'about:blank' && !['http:', 'https:'].includes(new URL(initialUrl).protocol))
      throw new Error('新网页仅支持 HTTP 或 HTTPS 地址')
    const newTabId = 'browser-request-' + randomUUID()
    const win = this.win()
    if (!win) throw new Error('工作台窗口不可用')
    let blankSourceOrigin: string | undefined
    if (source?.sourceTabId) {
      this.assertAgentTabSource(workspaceKey, { ...source, sourceTabId: source.sourceTabId })
      if (initialUrl === 'about:blank') {
        const current = this.getCurrentURL(source.sourceTabId)
        blankSourceOrigin =
          current === 'about:blank'
            ? this.getAgentBlankSourceOrigin(source.sourceTabId)
            : URL.parse(current)?.origin
      }
    }
    win.webContents.send(browserIpcEvents.requestOpenTab, {
      workspaceKey,
      initialUrl,
      newTabId,
      forceNew: true,
      ...source,
      projectOwner,
    })
    try {
      await this.prepareAgentView(
        newTabId,
        workspaceKey,
        initialUrl,
        signal,
        source,
        projectOwner,
        projectId,
      )
    } catch (error) {
      if (projectOwner) {
        const failed = this.views.get(newTabId)
        if (failed && failed.workspaceKey === workspaceKey && !this.isViewVisible(newTabId))
          this.destroyView(newTabId)
        if (!this.views.has(newTabId) && !win.isDestroyed())
          win.webContents.send(browserIpcEvents.runtimeTabClosed, {
            tabId: newTabId,
            workspaceKey,
            projectOwner,
            reason: 'adoption-failed',
          })
      }
      throw error
    }
    const entry = this.views.get(newTabId)
    if (entry && blankSourceOrigin && this.getCurrentURL(newTabId) === 'about:blank')
      entry.agentBlankSourceOrigin = blankSourceOrigin
    if (entry && unassignedBlank && initialUrl === 'about:blank' && source?.draftId)
      entry.agentBlankDraftId = source.draftId
    return newTabId
  }

  private assertAgentTabSource(
    workspaceKey: string | null,
    source: { sourceTabId: string; profileId: string; accountId?: string },
  ): void {
    const entry = this.views.get(source.sourceTabId)
    if (
      !entry ||
      entry.workspaceKey !== workspaceKey ||
      entry.profileId !== source.profileId ||
      entry.accountId !== (source.accountId ?? null)
    )
      throw new Error('来源网页已关闭或登录环境已改变')
  }

  /** 只加载已登记的任务页，不改变 host 选中项，也不把后台 View 当成可见。 */
  private async prepareAgentView(
    tabId: string,
    workspaceKey: string | null,
    initialUrl: string,
    signal?: AbortSignal,
    account?: { profileId: string; accountId?: string; sourceTabId?: string; draftId?: string },
    projectOwner?: string,
    projectId?: string,
  ): Promise<void> {
    const binding = () => {
      if (projectOwner && this.projectTabs?.owner() !== projectOwner) return
      if (this.projection?.workspaceKey === workspaceKey)
        return this.projection.views.find((view) => view.tabId === tabId)
      if (!projectOwner || !workspaceKey) return
      const declared = this.projectTabs?.binding(workspaceKey, projectOwner, tabId)
      if (account?.draftId && account.draftId !== declared?.draftId) return
      return declared
    }
    const deadline = Date.now() + 8000
    while (!binding() && Date.now() < deadline) {
      signal?.throwIfAborted()
      if (!projectOwner && this.currentWorkspaceKey !== workspaceKey)
        throw browserWorkspaceError('switched')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    signal?.throwIfAborted()
    if (
      projectOwner &&
      workspaceKey &&
      (await this.projectTabs!.verify(workspaceKey, projectOwner)) !== projectId
    )
      throw Error('项目身份已变化，已停止打开网页')
    signal?.throwIfAborted()
    const declared = binding()
    if (!declared) throw new Error('工作台未接纳后台网页')
    if (account?.sourceTabId)
      this.assertAgentTabSource(workspaceKey, { ...account, sourceTabId: account.sourceTabId })
    if (
      (declared.accountId ?? null) !== (account?.accountId ?? null) ||
      (account && declared.profileId !== account.profileId)
    )
      throw new Error('后台网页账号绑定不匹配')
    await this.createView(tabId, initialUrl, { workspaceKey, profileId: declared.profileId })
    const current = binding()
    const entry = this.views.get(tabId)
    if (
      !entry ||
      entry.workspaceKey !== workspaceKey ||
      entry.profileId !== declared.profileId ||
      !current ||
      current.profileId !== declared.profileId ||
      current.accountId !== declared.accountId
    ) {
      if (entry && !current && entry.ownerWindowId === MAIN_BROWSER_HOST_ID) this.destroyView(tabId)
      throw new Error('任务页已关闭或归属已改变')
    }
    entry.projectOwner = projectOwner
    entry.accountId = declared.accountId ?? null
    signal?.throwIfAborted()
    entry.agentCreatorTaskId = null
    entry.agentOpening = true
    try {
      if (!entry.boundsReceived) {
        try {
          await this.navigate(tabId, initialUrl)
        } catch (error) {
          // Chromium aborts a load when an authentication redirect is deferred to the user.
          if (!entry.deferredAuthUrl || !isNavigationAborted(error)) throw error
        }
      }
      if (
        !onDemandAutomation &&
        !this.playwrightBridge?.onDemand &&
        entry.view.webContents.getURL() &&
        !this.isViewVisible(tabId)
      ) {
        await this.prepareBackgroundViewport(entry)
      }
      signal?.throwIfAborted()
      if (this.views.get(tabId) !== entry || !binding()) throw new Error('任务页已关闭')
      if (this.automaticPlaywright && !entry.deferredAuthUrl) await this.ensurePlaywrightPage(tabId)
      signal?.throwIfAborted()
      if (
        this.views.get(tabId) !== entry ||
        binding()?.profileId !== entry.profileId ||
        (binding()?.accountId ?? null) !== entry.accountId
      )
        throw new Error('后台网页已关闭或绑定发生变化')
    } finally {
      entry.agentOpening = false
    }
  }

  async waitForViewBinding(
    tabId: string,
    workspaceKey: string,
    profileId: string,
    accountId: string,
    initialUrl: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    await this.prepareAgentView(tabId, workspaceKey, initialUrl, signal, { profileId, accountId })
    return true
  }

  /** 列出真实可视浏览器 View，不依赖 Playwright 是否已完成 claim。 */
  listViews(): Array<{ tabId: string; url: string; title: string }> {
    const activeWorkspaceKey = this.activeViewId
      ? (this.views.get(this.activeViewId)?.workspaceKey ?? null)
      : null
    return [...this.views]
      .filter(([, entry]) => !entry.localSite && entry.workspaceKey === activeWorkspaceKey)
      .map(([tabId, entry]) => ({
        tabId,
        url: entry.view.webContents.getURL() || entry.url || entry.pendingUrl,
        title: entry.view.webContents.getTitle() || '',
      }))
  }

  /** 列出指定项目的浏览器视图，不受当前 UI 项目影响。 */
  listViewsForWorkspace(
    workspaceKey: string | null,
  ): Array<{ tabId: string; url: string; title: string }> {
    return [...this.views]
      .filter(
        ([, entry]) =>
          !entry.localSite &&
          entry.workspaceKey === workspaceKey &&
          (!entry.projectOwner || !entry.popup || entry.popup.adoptionState === 'adopted'),
      )
      .map(([tabId, entry]) => ({
        tabId,
        url: entry.view.webContents.getURL() || entry.url || entry.pendingUrl,
        title: entry.view.webContents.getTitle() || '',
      }))
  }

  /** No evaluation, debugger, page binding or authentication child access. */
  getPassivePageDiagnostics(tabId: string): BrowserPageDiagnosticSummary | null {
    const entry = this.views.get(tabId)
    if (
      !entry?.observations ||
      entry.view.webContents.isDestroyed() ||
      entry.deferredAuthUrl ||
      entry.deferredHttpAuth ||
      entry.httpAuthRequestId ||
      this.browserAuthRequests.has(tabId)
    )
      return null
    const url = passivePageUrl(entry.view.webContents.getURL())
    if (!url || resolveBrowserAuthProvider({ profileId: entry.profileId ?? '', url })) return null
    const title = entry.view.webContents.getTitle().slice(0, 256)
    return {
      tabId,
      url,
      title,
      collectionScope: 'native-network',
      consoleErrors: [...entry.observations.consoleErrors],
      networkIssues: [...entry.observations.networkIssues],
      suspectedChallenges: /登录|登入|sign in|log in/iu.test(title) ? ['auth_required'] : [],
    }
  }

  /** Main-process only. A caller must already own a scoped grant. Never resolve by URL or focus. */
  async acquirePlaywrightView(grant: {
    taskId?: string
    tabId: string
    workspaceKey: string | null
    profileId: string
    accountId: string | null
    browserViewRuntimeGeneration: number
    webContentsId: number
    signal: AbortSignal
    isCurrent: () => boolean
  }) {
    const {
      tabId,
      workspaceKey,
      profileId,
      accountId,
      browserViewRuntimeGeneration,
      webContentsId,
      signal,
      isCurrent,
    } = grant
    const bridge = this.playwrightBridge
    const entry = this.views.get(tabId)
    if (!bridge?.availableOnDemand || !entry || entry.view.webContents.isDestroyed())
      throw new Error('按需网页不可用')
    const contents = entry.view.webContents
    const originalSession = contents.session
    const page = await bridge.acquireView(tabId, {
      get taskId() {
        return grant.taskId
      },
      contents,
      signal,
      isBackgroundTask: () =>
        !!grant.taskId &&
        this.taskRuntime?.getTaskAutomationSignal(grant.taskId) === signal &&
        !this.isViewVisible(tabId),
      onUnhandledDialog: (dismiss) => {
        const taskId = grant.taskId
        const tasks = this.taskRuntime
        if (!taskId || !tasks) return
        const binding = bridge.getGrantedViewBinding(tabId, signal)
        if (!binding) return
        void tasks.handleBackgroundDialog(
          taskId,
          signal,
          () => this.taskRuntime === tasks && bridge.isCurrentView(tabId, binding.page, signal),
          dismiss,
        )
      },
      isCurrent: () =>
        this.playwrightBridge === bridge &&
        this.views.get(tabId) === entry &&
        entry.runtimeGeneration === browserViewRuntimeGeneration &&
        entry.workspaceKey === workspaceKey &&
        entry.profileId === profileId &&
        entry.accountId === accountId &&
        !entry.localSite &&
        (!entry.popup || Boolean(grant.taskId && this.isAgentCreatedTab(tabId, grant.taskId))) &&
        !entry.deferredAuthUrl &&
        !entry.deferredHttpAuth &&
        !entry.httpAuthRequestId &&
        !this.browserAuthRequests.has(tabId) &&
        !contents.isDestroyed() &&
        contents.id === webContentsId &&
        contents.session === originalSession &&
        /^https?:\/\//iu.test(contents.getURL()) &&
        !resolveBrowserAuthProvider({ profileId, url: contents.getURL() }) &&
        isCurrent(),
    })
    if (!this.isViewVisible(tabId)) {
      await this.prepareBackgroundViewport(
        entry,
        () => !contents.isDestroyed() && bridge.isCurrentView(tabId, page, signal),
      )
    }
    if (!bridge.isCurrentView(tabId, page, signal)) throw new Error('任务页已失效')
    return page
  }

  /** A page may start its POST asynchronously after the click has already returned. */
  protectPublicationPosts(
    taskId: string,
    options: { matches: (url: string) => boolean; failed: () => void; abort?: AbortSignal },
  ): void {
    const task = this.taskRuntime?.getTask(taskId)
    const signal = this.taskRuntime?.getTaskAutomationSignal(taskId)
    const c = task?.correlation
    const entry = task && this.views.get(task.tabId)
    const wc = entry?.view.webContents
    if (
      !onDemandAutomation ||
      !task ||
      task.status !== 'running' ||
      !signal ||
      !c?.affairAttemptId ||
      !c.accountId ||
      !c.profileId ||
      !entry ||
      !wc ||
      wc.isDestroyed() ||
      wc.id !== c.webContentsId ||
      entry.runtimeGeneration !== c.browserViewRuntimeGeneration ||
      entry.accountId !== c.accountId ||
      entry.profileId !== c.profileId ||
      entry.workspaceKey !== c.workspaceKey
    )
      throw new Error('提交页面或账号已变化，禁止派发')
    const binding = this.playwrightBridge?.getGrantedViewBinding(task.tabId, signal)
    if (!binding || binding.webContentsId !== wc.id) throw new Error('提交页面连接已失效')
    const isCurrent = () => {
      return (
        !options.abort?.aborted &&
        this.playwrightBridge?.isCurrentView(task.tabId, binding.page, signal) === true &&
        binding.connectionGeneration === c.playwrightConnectionGeneration &&
        binding.generation === c.playwrightPageBindingGeneration
      )
    }
    const release = browserPostProtection(wc.session).protect(wc.id, {
      signal,
      isCurrent,
      matches: options.matches,
      failed: options.failed,
    })
    const stop = () => {
      signal.removeEventListener('abort', stop)
      binding.page.off('close', stop)
      wc.removeListener('did-navigate', stop)
      wc.removeListener('destroyed', stop)
      release()
    }
    binding.page.once('close', stop)
    wc.once('did-navigate', stop)
    wc.once('destroyed', stop)
    signal.addEventListener('abort', stop, { once: true })
  }

  /** 主动补做 Playwright claim，供工具在页面恢复竞态中自愈。 */
  async ensurePlaywrightPage(tabId: string): Promise<void> {
    const entry = this.views.get(tabId)
    if (!entry) throw new Error(`可视浏览器 Tab 不存在: ${tabId}`)
    if (!this.playwrightBridge) throw new Error('Playwright 尚未连接')
    if (this.playwrightBridge.onDemand) throw new Error('按需模式需要明确的任务与网页授权')

    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.claimViewPage(tabId, entry)
        return
      } catch (error) {
        lastError = error
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  // ─────────────────────── 缩放控制 ───────────────────────

  /** 设置手动缩放系数（切换到手动模式） */
  setZoom(tabId: string, factor: number): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    this.clearFitTimers(entry)
    entry.zoomRequestGeneration += 1
    entry.zoomMode = 'manual'
    entry.manualZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor))
    // toolbar 状态立即响应；applyZoom 再将同一个 factor 下发给 WebContents。
    entry.effectiveZoom = entry.manualZoom
    this.emitState(tabId)
    void this.applyZoom(tabId, 'manual-fit')
  }

  /** 放大一档 */
  zoomIn(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    this.setZoom(tabId, entry.effectiveZoom + ZOOM_STEP)
  }

  /** 缩小一档 */
  zoomOut(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    this.setZoom(tabId, entry.effectiveZoom - ZOOM_STEP)
  }

  /** 重置为 100% */
  resetZoom(tabId: string): void {
    this.setZoom(tabId, 1)
  }

  /** 切换到「适应宽度」自动模式 */
  setFitWidth(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    this.clearFitTimers(entry)
    entry.fitWidthMeasurement = null
    entry.fitRetryCount = 0
    entry.zoomMode = 'fit'
    void this.applyZoom(tabId, 'manual-fit')
  }

  // ─────────────────────── 设备模式 ───────────────────────

  /** 设置设备模式（桌面 / 移动）；切换 UA 并重新加载以获取对应布局 */
  setDeviceMode(tabId: string, mode: ViewMode): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    if (mode === entry.viewMode) return
    entry.zoomRequestGeneration += 1
    entry.viewMode = mode
    entry.view.webContents.setUserAgent(mode === 'mobile' ? MOBILE_UA : entry.desktopUA)
    // 重新加载，让站点按新 UA 返回对应布局；加载完成后 did-finish-load 会应用缩放
    entry.view.webContents.reload()
    this.emitState(tabId)
  }

  // ─────────────────────── 导航 ───────────────────────

  /**
   * 导航到指定 URL。Agent 传入 options：取消时立即结束等待；到时限后，已打开但仍在加载
   * 附属资源的页面返回 'loading' 供继续操作，始终没打开的页面停止加载并报错。
   */
  async navigate(
    tabId: string,
    url: string,
    options?: BrowserNavigateOptions,
  ): Promise<'loading' | undefined> {
    options?.signal?.throwIfAborted()
    const entry = this.views.get(tabId)
    if (!entry) throw new Error(`浏览器视图尚未就绪: ${tabId}`)
    if (url !== 'about:blank') entry.agentBlankDraftId = undefined
    if (this.routeBrowserAuth(tabId, entry, url)) return
    const request = (entry.navigationRequest = (entry.navigationRequest ?? 0) + 1)
    await assertBrowserUrlAccess(url, entry.workspaceKey)
    if (entry.navigationRequest !== request) return
    options?.signal?.throwIfAborted()
    if (this.views.get(tabId) !== entry) throw new Error('导航目标已关闭或已切换')
    if (!entry.boundsReceived) this.prepareFirstLoad(entry)
    entry.pendingUrl = url
    entry.url = url
    try {
      if (!options) await entry.view.webContents.loadURL(url)
      else return await this.loadWithin(tabId, entry, url, request, options)
    } catch (error) {
      options?.signal?.throwIfAborted()
      // 超时停止会使本次请求失效，必须先上抛，不能误当成被新导航取代。
      if (error instanceof NavigationTimeoutError) throw error
      if (entry.navigationRequest !== request) return
      // Chromium 会在重定向、页面自行替换导航或更新的用户导航抢占当前请求时，
      // 以 ERR_ABORTED 拒绝旧 loadURL Promise。它表示旧请求被取消，不等于最终页面加载失败；
      // did-navigate/did-fail-load 仍负责发布真实页面结果，辅助窗口不应显示原始 IPC 红条。
      if (isNavigationAborted(error)) {
        // loadURL 的 rejection 可能早于 did-navigate/URL 状态发布一个事件循环；只在真实
        // WebContents 已到达目标时把它认作“旧 Promise 被替代”。仍停在旧页的 abort 必须上抛，
        // 否则会把真正没有发生的导航伪装成成功。
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (sameNavigationDestination(entry.view.webContents.getURL(), url)) return
      }
      throw error
    }
  }

  private async loadWithin(
    tabId: string,
    entry: ViewEntry,
    url: string,
    request: number,
    { signal, timeoutMs }: BrowserNavigateOptions,
  ): Promise<'loading' | undefined> {
    const wc = entry.view.webContents
    let committed = false
    const onCommit = () => (committed = true)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    wc.on('did-navigate', onCommit)
    try {
      const outcome = await Promise.race([
        wc.loadURL(url).then(() => 'loaded' as const),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs)
        }),
        new Promise<'aborted'>((resolve) => {
          onAbort = () => resolve('aborted')
          signal?.addEventListener('abort', onAbort, { once: true })
        }),
      ])
      if (outcome === 'loaded') return
      // 已打开的页面留给用户，只停掉仍属于本次请求、尚未打开的导航。
      if (!committed && this.views.get(tabId) === entry && entry.navigationRequest === request)
        this.stopNavigation(tabId, entry)
      signal?.throwIfAborted()
      if (committed) return 'loading'
      throw new NavigationTimeoutError(
        `网页在 ${Math.round(timeoutMs / 1000)} 秒内没有打开，已停止加载: ${url}`,
      )
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      if (!wc.isDestroyed()) wc.removeListener('did-navigate', onCommit)
    }
  }

  private stopNavigation(tabId: string, entry: ViewEntry): void {
    const wc = entry.view.webContents
    entry.navigationRequest = (entry.navigationRequest ?? 0) + 1
    entry.pendingHistoryDirection = null
    wc.stop()
    entry.pendingUrl = entry.url = wc.getURL() || 'about:blank'
    if (entry.url === 'about:blank' && entry.history.length === 1) entry.history = [entry.url]
    this.sendToOwner(entry, browserIpcEvents.urlChanged, {
      tabId,
      workspaceKey: entry.workspaceKey,
      projectOwner: entry.projectOwner,
      url: entry.url,
      history: entry.history,
      historyIndex: entry.historyIndex,
    })
    this.setEntryLoading(tabId, entry, false)
  }

  private pageTarget(sender: WebContents, tabId: string) {
    const entry = this.views.get(tabId)
    if (entry?.localSite) throw new Error('项目应用不支持网页分享或截图')
    const host = entry && this.hostForEntry(entry)
    if (
      !entry ||
      entry.ownerWindowId !== MAIN_BROWSER_HOST_ID ||
      !host?.rendererWindow ||
      host.rendererWindow.webContents !== sender ||
      host.workspaceKey !== entry.workspaceKey ||
      entry.view.webContents.isDestroyed()
    )
      throw new Error('网页已关闭或已移出当前窗口')
    const wc = entry.view.webContents
    const url = wc.getURL()
    const generation = entry.fitDocumentGeneration
    const valid = () =>
      this.views.get(tabId) === entry &&
      this.hostForEntry(entry) === host &&
      host.workspaceKey === entry.workspaceKey &&
      !wc.isDestroyed() &&
      wc.getURL() === url &&
      entry.fitDocumentGeneration === generation
    return { entry, wc, parent: host.rendererWindow, url, valid }
  }

  async pageAction(
    sender: WebContents,
    tabId: string,
    action: BrowserPageAction,
  ): Promise<boolean> {
    const { entry, wc, parent, url, valid } = this.pageTarget(sender, tabId)
    if (action === 'stop') {
      this.stopNavigation(tabId, entry)
      const task = this.taskRuntime?.getActiveTaskForTab(tabId)
      if (task?.status === 'running')
        this.taskRuntime?.pauseForTakeover(task.id, '用户停止加载网页')
      return true
    }
    if (action === 'print') {
      if (!url || url === 'about:blank') throw new Error('请先打开网页')
      return new Promise<boolean>((resolve, reject) =>
        wc.print({ silent: false }, (ok, reason) => {
          if (ok || /cancel/i.test(reason)) resolve(ok)
          else reject(new Error('打印失败，请检查打印机或系统设置'))
        }),
      )
    }
    return sharePageAddress(parent, url, action === 'open-external', valid)
  }

  async previewScreenshot(
    sender: WebContents,
    tabId: string,
    scope: ScreenshotScope,
  ): Promise<ScreenshotPreview> {
    const { wc, parent, url, valid } = this.pageTarget(sender, tabId)
    if (!url || url === 'about:blank' || !this.isViewVisible(tabId))
      throw new Error('请在当前网页可见后重试')
    return this.screenshots.preview(tabId, wc, parent, scope, () => valid())
  }

  async outputScreenshot(
    sender: WebContents,
    tabId: string,
    token: string,
    output: ScreenshotOutput,
  ): Promise<void> {
    const { entry, parent } = this.pageTarget(sender, tabId)
    return this.screenshots.output(
      tabId,
      token,
      output,
      parent,
      entry.workspaceKey,
      this.downloadStore,
    )
  }

  /** 后退 */
  goBack(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    if (entry.view.webContents.canGoBack()) {
      entry.pendingHistoryDirection = 'back'
      entry.view.webContents.goBack()
      return
    }
    if (entry.historyIndex > 0) {
      entry.pendingHistoryDirection = 'back'
      void entry.view.webContents.loadURL(entry.history[entry.historyIndex - 1])
    }
  }

  /** 前进 */
  goForward(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    if (entry.view.webContents.canGoForward()) {
      entry.pendingHistoryDirection = 'forward'
      entry.view.webContents.goForward()
      return
    }
    if (entry.historyIndex < entry.history.length - 1) {
      entry.pendingHistoryDirection = 'forward'
      void entry.view.webContents.loadURL(entry.history[entry.historyIndex + 1])
    }
  }

  /** 刷新 */
  reload(tabId: string, ignoreCache = false): void {
    const wc = this.views.get(tabId)?.view.webContents
    if (ignoreCache) wc?.reloadIgnoringCache()
    else wc?.reload()
  }

  /**
   * 清理当前 Tab 所在登录环境的网页缓存后重新加载。
   * 只清可重新下载的内容（HTTP / 代码 / DNS 缓存，以及当前站点的 Service Worker 缓存）；
   * Cookie、localStorage、IndexedDB 承载登录状态和网页草稿，不在此清理。
   */
  async clearCacheAndReload(tabId: string): Promise<void> {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error(`浏览器视图尚未就绪: ${tabId}`)
    }
    const wc = entry.view.webContents
    const browserSession = wc.session
    const url = wc.getURL()
    await browserSession.clearCache()
    await browserSession.clearCodeCaches({})
    await browserSession.clearHostResolverCache()
    if (/^https?:\/\//i.test(url)) {
      await browserSession.clearStorageData({
        origin: new URL(url).origin,
        storages: ['serviceworkers', 'cachestorage'],
      })
    }
    // 清理期间 Tab 可能已关闭或重建，不再操作旧页面。
    if (this.views.get(tabId) !== entry || wc.isDestroyed()) return
    this.reload(tabId, true)
  }

  /** 捕获当前网页画面，供原生 View 暂时隐藏时作为无闪烁占位。 */
  async capturePage(tabId: string): Promise<string | null> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const entry = this.views.get(tabId)
      if (!entry || entry.localSite || entry.view.webContents.isDestroyed()) return null
      try {
        const image = await entry.view.webContents.capturePage()
        return image.isEmpty() ? null : image.toDataURL()
      } catch (error) {
        if (attempt === 3) {
          console.warn(`[BrowserManager] 网页占位截图失败 tabId=${tabId}:`, error)
          return null
        }
        await new Promise((resolve) => setTimeout(resolve, 50 * attempt))
      }
    }
    return null
  }

  /** 获取当前 URL（优先实时读取，回退到记录值） */
  getCurrentURL(tabId: string): string {
    const entry = this.views.get(tabId)
    if (!entry) return ''
    return entry.view.webContents.getURL() || entry.url
  }

  /** 获取当前页面标题（优先实时读取）。 */
  getTitle(tabId: string): string {
    const entry = this.views.get(tabId)
    if (!entry) return ''
    return entry.view.webContents.getTitle()
  }

  async completeBrowserAuth(message: BrowserAuthCompleteMessage): Promise<void> {
    const request = this.browserAuthRequests.get(message.tabId)
    if (
      !request ||
      !this.isBrowserAuthCurrent(request) ||
      !isBrowserAuthChildMessage(message, request)
    ) {
      throw new Error('登录请求已失效或返回了不匹配的目标')
    }
    const entry = this.views.get(message.tabId)
    if (!entry) throw new Error(`登录对应的浏览器 Tab 已关闭: ${message.tabId}`)
    if (entry.profileId !== message.profileId) throw new Error('登录 Profile 与目标 Tab 不一致')

    const cookies = message.cookies.filter((cookie) =>
      isAllowedBrowserAuthCookie(request.provider, cookie),
    )
    if (
      !cookies.some(
        (cookie) =>
          cookie.name === browserAuthCookieName(request.provider) &&
          cookie.value &&
          (cookie.expirationDate === undefined || cookie.expirationDate > Date.now() / 1000),
      )
    ) {
      throw new Error('登录进程未返回有效的目标网站登录状态')
    }

    const targetSession = entry.view.webContents.session
    for (const cookie of cookies) {
      if (!this.isBrowserAuthCurrent(request)) throw new Error('登录请求已失效')
      const host = cookie.domain.replace(/^\./, '')
      await targetSession.cookies.set({
        url: `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`,
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path || '/',
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        ...(typeof cookie.expirationDate === 'number'
          ? { expirationDate: cookie.expirationDate }
          : {}),
      })
    }
    await targetSession.cookies.flushStore()
    await targetSession.flushStorageData()
    if (!this.isBrowserAuthCurrent(request)) throw new Error('登录请求已失效')

    const returnUrl = resolveBrowserAuthReturnUrl(request.provider, message.returnUrl)
    entry.pendingUrl = returnUrl
    entry.url = returnUrl
    await entry.view.webContents.loadURL(returnUrl)
    this.cancelBrowserAuth(request)
  }

  recordHttpAuthOutcome(
    request: BrowserHttpAuthRequest,
    outcome: BrowserHttpAuthOutcome,
    attempt: number,
    reason?: string,
  ): void {
    const entry = this.views.get(request.tabId)
    if (!entry || entry.runtimeGeneration !== request.runtimeGeneration) return
    this.lastHttpAuthByTab.set(request.tabId, {
      timestamp: Date.now(),
      tabId: request.tabId,
      runtimeGeneration: request.runtimeGeneration,
      origin: request.origin,
      realm: request.realm,
      transport: request.transport,
      attempt: Math.max(1, Math.min(3, Math.trunc(attempt))),
      outcome,
      ...(reason ? { reason: sanitizeHttpAuthDiagnosticText(reason) } : {}),
    })
  }

  private markHttpAuthAuthenticated(
    tabId: string,
    entry: ViewEntry,
    completedOrigin: string | null,
    httpResponseCode: number,
  ): void {
    const diagnostic = this.lastHttpAuthByTab.get(tabId)
    if (
      !diagnostic ||
      diagnostic.outcome !== 'submitted' ||
      diagnostic.runtimeGeneration !== entry.runtimeGeneration ||
      diagnostic.origin !== completedOrigin ||
      !entry.httpAuthRequestId ||
      !(httpResponseCode >= 200 && httpResponseCode < 400)
    ) {
      return
    }
    if (onDemandAutomation) entry.httpAuthRequestId = undefined
    this.lastHttpAuthByTab.set(tabId, {
      ...diagnostic,
      timestamp: Date.now(),
      outcome: 'authenticated',
      reason: undefined,
    })
  }

  /** 查询指定持久化 Profile 的 Cookie 元数据；不需要先创建可见 BrowserView。 */
  async getSessionDiagnostics(
    url: string,
    profileId?: string | null,
  ): Promise<BrowserSessionDiagnosticSummary> {
    const normalizedProfileId = normalizeBrowserProfileId(profileId)
    const browserSession = normalizedProfileId
      ? session.fromPartition(browserProfilePartition(normalizedProfileId))
      : session.defaultSession
    this.sessionDiagnostics.observe(browserSession, normalizedProfileId)
    return this.sessionDiagnostics.describe(browserSession, normalizedProfileId, url)
  }

  hasProfileView(profileId: string) {
    return [...this.views.values()].some((view) => view.profileId === profileId)
  }

  /** Clear all persisted login/session data owned by one isolated website-account profile. */
  async clearProfileData(profileId: string): Promise<void> {
    const normalizedProfileId = normalizeBrowserProfileId(profileId)
    if (!normalizedProfileId) throw new Error('不能清理默认浏览器环境')
    for (const [tabId, entry] of this.views) {
      if (entry.profileId === normalizedProfileId) this.destroyView(tabId)
    }
    const browserSession = session.fromPartition(browserProfilePartition(normalizedProfileId))
    await browserSession.clearStorageData()
    await browserSession.clearCache()
    await browserSession.cookies.flushStore()
    await browserSession.flushStorageData()
  }

  /**
   * 只有当前 Tab 独占的持久 Profile 才能直接转为可清理的网站账号草稿。
   * popup/新 Tab 可能继承来源 Profile；共享环境不能交给单个草稿拥有，否则关闭草稿会
   * 连带清除其他 Tab 的登录状态。
   */
  getDraftAdoptionProfileId(
    tabId: string,
    expectedWorkspaceKey: string | null,
  ): string | null | undefined {
    const target = this.views.get(tabId)
    if (!target || target.workspaceKey !== expectedWorkspaceKey) return undefined
    return resolveDraftAdoptionProfileId(
      tabId,
      [...this.views].map(([viewTabId, entry]) => ({
        tabId: viewTabId,
        profileId: entry.profileId,
      })),
    )
  }

  /** 返回诊断所需的真实视图、Profile 和 Cookie 元数据，不暴露 Cookie 值。 */
  async getRuntimeDiagnostics(tabId: string): Promise<{
    visibleTabId: string | null
    visibleUrl: string | null
    visibleTitle: string | null
    webContentsId: number | null
    ownerWindowId: string | null
    profileId: string | null
    viewState: BrowserViewState | null
    popup: {
      adoptionState: 'pending' | 'adopting' | 'adopted'
      disposition: BrowserPopupDisposition
    } | null
    recentUrls: string[]
    engineVersions: {
      electron: string
      chromium: string
      node: string
    }
    lastClaim: {
      status: 'succeeded' | 'failed'
      timestamp: number
      expectedUrl: string
      errorMessage?: string
    } | null
    fitWidth: BrowserFitWidthDiagnosticSummary | null
    httpAuth: BrowserHttpAuthDiagnosticSummary | null
    layout: {
      rendererBounds: BrowserBounds
      nativeBounds: BrowserBounds
      protectedTop: number
      nativeProtectedTop: number
      overlapsProtectedTop: boolean
    } | null
    session: BrowserSessionDiagnosticSummary | null
  }> {
    const entry = this.views.get(tabId)
    const visibleTabId = entry
      ? (this.hosts.get(entry.ownerWindowId)?.activeViewId ?? null)
      : this.activeViewId
    if (!entry) {
      return {
        visibleTabId,
        visibleUrl: null,
        visibleTitle: null,
        webContentsId: null,
        ownerWindowId: null,
        profileId: null,
        viewState: null,
        popup: null,
        recentUrls: [],
        engineVersions: this.getEngineVersions(),
        lastClaim: this.lastClaimByTab.get(tabId) ?? null,
        fitWidth: null,
        httpAuth: this.lastHttpAuthByTab.get(tabId) ?? null,
        layout: null,
        session: null,
      }
    }

    const visibleUrl = entry.view.webContents.getURL() || entry.url || null
    const browserSession = entry.view.webContents.session
    const host = this.hosts.get(entry.ownerWindowId)
    const sessionDiagnostics = await this.sessionDiagnostics.describe(
      browserSession,
      entry.profileId,
      visibleUrl,
    )

    return {
      visibleTabId,
      visibleUrl: onDemandAutomation && visibleUrl ? passivePageUrl(visibleUrl) : visibleUrl,
      visibleTitle: entry.view.webContents.getTitle() || null,
      webContentsId: entry.view.webContents.id,
      ownerWindowId: entry.ownerWindowId,
      profileId: entry.profileId,
      viewState: this.getState(tabId),
      popup: entry.popup
        ? {
            adoptionState: entry.popup.adoptionState,
            disposition: entry.popup.disposition,
          }
        : null,
      recentUrls: onDemandAutomation
        ? entry.history.slice(-10).flatMap((item) => passivePageUrl(item) ?? [])
        : entry.history.slice(-10),
      engineVersions: this.getEngineVersions(),
      lastClaim: this.lastClaimByTab.get(tabId) ?? null,
      fitWidth: entry.lastFitDiagnostic,
      httpAuth: this.lastHttpAuthByTab.get(tabId) ?? null,
      layout: host
        ? {
            rendererBounds: host.currentRendererBounds,
            nativeBounds: host.currentBounds,
            protectedTop: host.protectedTop,
            nativeProtectedTop: host.nativeProtectedTop,
            overlapsProtectedTop: host.currentBounds.y < host.nativeProtectedTop,
          }
        : null,
      session: sessionDiagnostics,
    }
  }

  private getEngineVersions(): { electron: string; chromium: string; node: string } {
    return {
      electron: process.versions.electron ?? 'unknown',
      chromium: process.versions.chrome ?? 'unknown',
      node: process.versions.node,
    }
  }

  /** 销毁所有视图并清空窗口引用 */
  destroy(): void {
    this.documents.dispose()
    this.localSites.dispose()
    if (this.playwrightBridge) this.detachPlaywright(this.playwrightBridge)
    for (const tabId of [...this.views.keys()]) {
      this.destroyView(tabId)
    }
    this.activeViewId = null
    this.projection = null
    this.taskRuntime = undefined
    this.browserAuthRequestHandler = null
    this.browserHttpAuthRequestHandler = null
    this.lastHttpAuthByTab.clear()
    this.mainWorkspaceChangedCallbacks.clear()
    this.pageRuntimeBoundCallbacks.clear()
    this.hosts.clear()
  }
}

function passivePageUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    return ['http:', 'https:'].includes(url.protocol) ? url.origin + url.pathname : null
  } catch {
    return null
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

class NavigationTimeoutError extends Error {}

function isNavigationAborted(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; errno?: unknown }
  return candidate.code === 'ERR_ABORTED' || candidate.errno === -3
}

function sameNavigationDestination(currentUrl: string, requestedUrl: string): boolean {
  try {
    const current = new URL(currentUrl)
    const requested = new URL(requestedUrl)
    current.hash = ''
    requested.hash = ''
    return current.href === requested.href
  } catch {
    return currentUrl === requestedUrl
  }
}

function sanitizeHttpAuthDiagnosticText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 128)
}
