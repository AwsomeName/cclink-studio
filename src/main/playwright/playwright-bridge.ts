import { PlaywrightViewActions } from './playwright-view-actions'
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type ConsoleMessage,
  type Request,
  type Response,
  type Dialog,
} from 'playwright-core'
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { onDemandAutomation } from './browser-automation-mode'
import { PlaywrightViewConnection, type PlaywrightViewTarget } from './playwright-view-connection'
import type { BrowserDownloadStore } from '../browser/browser-download-store'
import type { BrowserDownloadRecord } from '../../shared/ipc/browser'
import type {
  BrowserPageDiagnosticSummary,
  BrowserViewConnectionDiagnostic,
} from '../../shared/ipc/browser'

/**
 * 控制台日志条目
 */
export interface ConsoleLogEntry {
  type: 'log' | 'warn' | 'error' | 'info'
  text: string
  timestamp: number
}

/**
 * 网络请求日志条目
 */
export interface NetworkLogEntry {
  requestId: string
  method: string
  url: string
  status?: number
  resourceType?: string
  timestamp: number
  failed?: boolean
  errorText?: string
}

interface ScopedConsoleLogEntry extends ConsoleLogEntry {
  page: Page
}

interface ScopedNetworkLogEntry extends NetworkLogEntry {
  page: Page
}

interface PageBinding {
  page: Page
  generation: number
  connectionGeneration: number
  webContentsId: number
}

interface PageClaimSample {
  contexts: number
  pages: number
}

function viewFailure(error: unknown): BrowserViewConnectionDiagnostic['failure'] {
  const text = error instanceof Error ? error.message : ''
  if (/占用/u.test(text)) return 'conflict'
  if (/失效|释放|授权/u.test(text)) return 'stale'
  if (/超时/u.test(text)) return 'timeout'
  if (/不兼容|未验证|coreBundle/u.test(text)) return 'incompatible'
  return 'attach'
}

interface PlaywrightConnectionDiagnostics {
  mode: 'port' | 'on-demand'
  view?: BrowserViewConnectionDiagnostic
  isConnected: boolean
  connectionGeneration: number
  contextCount: number
  pageCount: number
  reconnectInFlight: boolean
  lastDisconnectedAt: number | null
  lastReconnectAt: number | null
  lastReconnectTrigger: string | null
  lastReconnectError: string | null
  forcedByEmptyContexts: boolean
}

const CDP_CONNECT_TIMEOUT_MS = 5_000

class PageClaimError extends Error {
  constructor(
    message: string,
    readonly samples: PageClaimSample[],
  ) {
    super(message)
    this.name = 'PageClaimError'
  }

  get hasOnlyEmptyContexts(): boolean {
    return this.samples.length > 0 && this.samples.every((sample) => sample.contexts === 0)
  }
}

/**
 * 路由拦截处理器
 */
export interface RouteHandler {
  action: 'block' | 'modify' | 'continue' | 'mock'
  statusCode?: number
  headers?: Record<string, string>
  body?: string
  contentType?: string
}

export interface PlaywrightBridgeConnectionObserver {
  beforeConnect?(): void
  ready(): void
  failed(error: unknown): void
}

/**
 * Playwright CDP 桥接
 *
 * 连接到 Electron 内嵌的 Chromium 实例，提供完整的浏览器自动化能力。
 * 支持多 Tab 管理、网络拦截、控制台日志、对话框处理等。
 */
export class PlaywrightBridge {
  readonly onDemand = onDemandAutomation
  // Scoped connections never populate the active-page fallback used by port clients.
  private readonly recentViews = new Map<string, BrowserViewConnectionDiagnostic>()
  private readonly grants = new WeakMap<AbortSignal, number>()
  // An interrupted write revokes its grant. Count subsequent bindings of the same
  // task and native view across that boundary without ever reusing its authority.
  private readonly lastBinding = new WeakMap<
    PlaywrightViewTarget['contents'],
    { owner: string | number; count: number }
  >()
  private nextGrant = 1
  private readonly viewConnections = new Map<
    string,
    {
      target: PlaywrightViewTarget
      connection: PlaywrightViewConnection
      diagnostic: BrowserViewConnectionDiagnostic
      started: number
      dispose: () => void
      binding?: PageBinding
      actions?: PlaywrightViewActions
    }
  >()
  private readonly releasingViews = new Set<Promise<void>>()
  private browser: Browser | null = null
  private context: BrowserContext | null = null
  private page: Page | null = null
  private cdpPort: number | null = null
  private connectionGeneration = 0
  private reconnectPromise: Promise<void> | null = null
  private stopping = false
  private lastDisconnectedAt: number | null = null
  private lastReconnectAt: number | null = null
  private lastReconnectTrigger: string | null = null
  private lastReconnectError: string | null = null
  private forcedByEmptyContexts = false
  private readonly reconnectedCallbacks = new Set<(generation: number) => void>()
  private browserDisconnectedHandler: (() => void) | null = null
  private readonly contextPageHandlers = new Map<BrowserContext, (page: Page) => void>()
  private readonly pageListenerDisposers = new Map<Page, Array<() => void>>()

  /** 多 Tab 注册表：tabId → Page */
  private pages: Map<string, Page> = new Map()
  private pageBindings = new Map<string, PageBinding>()
  private nextPageBindingGeneration = 1
  /** 当前活跃 Tab ID */
  private activeTabId: string | null = null
  /** BrowserManager 已正式 claim 的可见 View ID；临时 popup ID 不进入此集合。 */
  private claimedViewTabIds = new Set<string>()
  /** 同一 View 的加载事件可能并发触发 claim；按 tabId + WebContents 合并。 */
  private viewClaims = new Map<
    string,
    { webContents: WebContents; generation: number; promise: Promise<Page> }
  >()

  /** 控制台日志缓冲 */
  private consoleLogs: ScopedConsoleLogEntry[] = []
  /** 网络请求日志缓冲 */
  private networkLog: ScopedNetworkLogEntry[] = []
  /** 路由拦截处理器：URL pattern → RouteHandler */
  private routeHandlers: Map<string, RouteHandler> = new Map()
  /** 自动对话框处理模式 */
  private dialogAutoAction: 'accept' | 'dismiss' | null = 'accept'
  private readonly waitingForDialog = new WeakSet<Page>()
  /** 对话框自动输入文本（prompt 场景） */
  private dialogAutoText: string | null = null
  /** 已安装监听器的页面，避免 claim/register 重复绑定 */
  private listenedPages = new WeakSet<Page>()
  /** 已安装对话框守卫的页面（含工作台 renderer 等非自动化页面）。 */
  private dialogGuardedPages = new WeakSet<Page>()
  /** 已安装 popup 监听器的 CDP Context；账号 Profile 可能在运行时增加多个 Context。 */
  private observedContexts = new WeakSet<BrowserContext>()
  private electronWebContentsIdByTab = new Map<string, number>()
  constructor(
    private readonly browserDownloadStore?: BrowserDownloadStore | null,
    private readonly connectionObserver?: PlaywrightBridgeConnectionObserver | null,
    private readonly canHandleTabDialogs?: (tabId: string) => boolean,
  ) {}

  get availableOnDemand(): boolean {
    return this.onDemand && !this.stopping
  }

  isCurrentView(tabId: string, page: Page, signal: AbortSignal): boolean {
    const slot = this.viewConnections.get(tabId)
    return Boolean(
      slot?.binding?.page === page &&
      slot.target.signal === signal &&
      !page.isClosed() &&
      !signal.aborted &&
      slot.connection.current,
    )
  }

  getGrantedViewBinding(tabId: string, signal: AbortSignal | undefined): PageBinding | null {
    const binding = this.viewConnections.get(tabId)?.binding
    return signal && binding && this.isCurrentView(tabId, binding.page, signal)
      ? { ...binding }
      : null
  }

  /** Only BrowserManager supplies the verified native target. The signal identifies one grant. */
  async acquireView(tabId: string, target: PlaywrightViewTarget): Promise<Page> {
    if (!this.availableOnDemand || target.signal.aborted || !target.isCurrent())
      throw new Error('按需网页授权已失效')
    let slot = this.viewConnections.get(tabId)
    if (slot && (slot.target.contents !== target.contents || slot.target.signal !== target.signal))
      throw new Error('网页已由其他任务占用')
    if (!slot) {
      const grant = this.grants.get(target.signal) ?? this.nextGrant++
      this.grants.set(target.signal, grant)
      const previous = this.lastBinding.get(target.contents)
      const diagnostic: BrowserViewConnectionDiagnostic = {
        grant,
        source: target.taskId ? 'task' : 'recovery',
        state: 'attaching',
        generation: null,
        readyMs: null,
        reconnects: previous?.owner === (target.taskId ?? grant) ? previous.count : 0,
        debuggerListeners: 0,
      }
      const connection = new PlaywrightViewConnection(
        target,
        (page) => this.waitingForDialog.has(page) && this.canHandleDialog(page),
      )
      const dispose = () => {
        if (this.viewConnections.get(tabId)?.connection !== connection) return
        const lost =
          !this.stopping &&
          !target.signal.aborted &&
          !target.contents.isDestroyed() &&
          !connection.current
        diagnostic.releaseReason = this.stopping
          ? 'shutdown'
          : target.signal.aborted
            ? 'revoked'
            : diagnostic.failure
              ? 'failed'
              : lost
                ? 'disconnected'
                : 'closed'
        if (lost) diagnostic.failure ??= 'disconnected'
        diagnostic.state = diagnostic.failure ? 'failed' : 'released'
        this.recentViews.delete(tabId)
        this.recentViews.set(tabId, diagnostic)
        if (this.recentViews.size > 64)
          this.recentViews.delete(this.recentViews.keys().next().value!)
        slot?.actions?.dispose()
        this.viewConnections.delete(tabId)
        target.signal.removeEventListener('abort', dispose)
        const releasing = connection.release()
        diagnostic.debuggerListeners = connection.debuggerListeners
        this.releasingViews.add(releasing)
        void releasing.then(
          () => this.releasingViews.delete(releasing),
          () => {
            this.releasingViews.delete(releasing)
            diagnostic.state = 'failed'
            diagnostic.failure = 'release'
            console.warn('[Playwright] 单页连接释放失败')
          },
        )
      }
      slot = { target, connection, dispose, diagnostic, started: performance.now() }
      this.viewConnections.set(tabId, slot)
      target.signal.addEventListener('abort', dispose, { once: true })
    }
    try {
      const page = await slot.connection.acquire()
      if (this.viewConnections.get(tabId) !== slot || page.isClosed() || !target.isCurrent())
        throw new Error('按需网页已失效')
      if (!slot.binding) {
        const generation = this.nextPageBindingGeneration++
        slot.binding = {
          page,
          generation,
          connectionGeneration: generation,
          webContentsId: target.contents.id,
        }
        slot.actions = new PlaywrightViewActions(
          page,
          target.contents,
          () => this.isCurrentView(tabId, page, target.signal),
          () => !this.waitingForDialog.has(page) && this.canHandleDialog(page),
          (dismiss) => {
            if (slot.connection.backgroundDialogPending) target.onUnhandledDialog?.(dismiss)
          },
        )
        page.once('close', slot.dispose)
        this.lastBinding.set(target.contents, {
          owner: target.taskId ?? slot.diagnostic.grant,
          count: slot.diagnostic.reconnects + 1,
        })
        slot.diagnostic.state = 'attached'
        slot.diagnostic.generation = generation
        slot.diagnostic.readyMs = Math.round(performance.now() - slot.started)
        slot.diagnostic.debuggerListeners = slot.connection.debuggerListeners
      }
      return page
    } catch (error) {
      if (this.viewConnections.get(tabId) === slot) slot.diagnostic.failure = viewFailure(error)
      slot.dispose()
      throw error
    }
  }

  /**
   * 通过 CDP 连接到内嵌的 Chromium
   */
  async connect(cdpPort: number): Promise<void> {
    if (this.onDemand) throw new Error('按需模式不允许端口连接')
    this.cdpPort = cdpPort
    this.stopping = false
    await this.ensureConnected('initial_connect', true)
  }

  async ensureConnected(trigger = 'tool_preflight', force = false): Promise<void> {
    if (this.stopping) throw new Error('PlaywrightBridge 正在停止')
    if (this.onDemand) throw new Error('按需模式需要明确的任务与网页授权')
    if (!force && this.isConnected()) return
    if (this.reconnectPromise) return this.reconnectPromise
    if (this.cdpPort === null) throw new Error('Playwright CDP 端口尚未配置')

    const reconnect = this.performReconnect(trigger)
    this.reconnectPromise = reconnect
    try {
      await reconnect
    } finally {
      if (this.reconnectPromise === reconnect) this.reconnectPromise = null
    }
  }

  isConnected(): boolean {
    try {
      return this.browser?.isConnected() === true
    } catch {
      return false
    }
  }

  getConnectionGeneration(): number {
    return this.connectionGeneration
  }

  isConnectionLoss(error: unknown, dispatchedGeneration: number): boolean {
    if (dispatchedGeneration !== this.connectionGeneration || !this.isConnected()) return true
    const message = error instanceof Error ? error.message : String(error ?? '')
    return /connection closed|browser has been closed|target closed|page closed|cdp|playwright.*disconnect/iu.test(
      message,
    )
  }

  onReconnected(callback: (generation: number) => void): () => void {
    this.reconnectedCallbacks.add(callback)
    return () => this.reconnectedCallbacks.delete(callback)
  }

  getConnectionDiagnostics(): PlaywrightConnectionDiagnostics {
    const contexts = this.browser?.contexts() ?? []
    const boundViews = [...this.viewConnections.values()].filter((slot) => slot.binding).length
    return {
      mode: this.onDemand ? 'on-demand' : 'port',
      isConnected: this.isConnected() || boundViews > 0,
      connectionGeneration: this.connectionGeneration,
      contextCount: contexts.length + boundViews,
      pageCount: contexts.reduce((count, current) => count + current.pages().length, boundViews),
      reconnectInFlight: this.reconnectPromise !== null,
      lastDisconnectedAt: this.lastDisconnectedAt,
      lastReconnectAt: this.lastReconnectAt,
      lastReconnectTrigger: this.lastReconnectTrigger,
      lastReconnectError: this.lastReconnectError,
      forcedByEmptyContexts: this.forcedByEmptyContexts,
    }
  }

  private async performReconnect(trigger: string): Promise<void> {
    const generation = ++this.connectionGeneration
    const oldBrowser = this.browser
    this.lastReconnectTrigger = trigger
    this.forcedByEmptyContexts = trigger === 'live_view_with_empty_contexts'
    // 先把本次 Promise 安装为 single-flight，再释放旧 transport，避免 disconnected 同步回调重入。
    await Promise.resolve()
    this.clearPlaywrightProjection(oldBrowser)
    if (oldBrowser?.isConnected()) await this.closeClientTransport(oldBrowser)

    try {
      if (this.stopping || generation !== this.connectionGeneration) {
        throw new Error('Playwright 连接已被更新的 generation 作废')
      }
      this.connectionObserver?.beforeConnect?.()
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${this.cdpPort}`, {
        // Preserve Electron's per-item save path on initial attach and reconnect.
        noDefaults: true,
        headers: { Connection: 'keep-alive' },
        timeout: CDP_CONNECT_TIMEOUT_MS,
      })
      if (generation !== this.connectionGeneration || this.stopping) {
        await this.closeClientTransport(browser)
        throw new Error('Playwright 连接已被更新的 generation 作废')
      }

      this.browser = browser
      this.browserDisconnectedHandler = () => {
        if (generation !== this.connectionGeneration || this.stopping || this.browser !== browser) {
          return
        }
        this.lastDisconnectedAt = Date.now()
        void this.ensureConnected('disconnected').catch((error) => {
          console.error('[CCLink Studio] Playwright 断线重连失败:', error)
        })
      }
      browser.on('disconnected', this.browserDisconnectedHandler)

      const contexts = this.refreshContexts(generation)
      this.context = contexts[0] ?? null
      const pages = contexts.flatMap((context) => context.pages())
      this.lastReconnectAt = Date.now()
      this.lastReconnectError = null
      this.connectionObserver?.ready()

      console.log(
        `[CCLink Studio] Playwright generation=${generation} 已连接，发现 ${contexts.length} 个 Context、${pages.length} 个页面`,
      )
      setTimeout(() => {
        if (generation !== this.connectionGeneration || this.stopping) return
        for (const callback of this.reconnectedCallbacks) callback(generation)
      }, 0)
    } catch (error) {
      if (generation === this.connectionGeneration) {
        this.browser = null
        this.context = null
        this.page = null
        this.lastReconnectError = error instanceof Error ? error.message : String(error)
        this.connectionObserver?.failed(error)
      }
      throw error
    }
  }

  private clearPlaywrightProjection(oldBrowser: Browser | null): void {
    if (oldBrowser && this.browserDisconnectedHandler) {
      oldBrowser.removeListener('disconnected', this.browserDisconnectedHandler)
    }
    this.browserDisconnectedHandler = null
    for (const [context, handler] of this.contextPageHandlers) {
      context.removeListener('page', handler)
    }
    this.contextPageHandlers.clear()
    for (const disposers of this.pageListenerDisposers.values()) {
      for (const dispose of disposers) dispose()
    }
    this.pageListenerDisposers.clear()
    this.listenedPages = new WeakSet<Page>()
    this.observedContexts = new WeakSet<BrowserContext>()
    this.pages.clear()
    this.pageBindings.clear()
    this.claimedViewTabIds.clear()
    this.viewClaims.clear()
    this.consoleLogs = []
    this.networkLog = []
    this.routeHandlers.clear()
    this.activeTabId = null
    this.page = null
    this.context = null
    if (this.browser === oldBrowser) this.browser = null
  }

  private async closeClientTransport(browser: Browser): Promise<void> {
    // connectOverCDP 创建的 BrowserProcess.close 只关闭该 CDP WebSocket transport；
    // 不向 Electron Chromium 发送 Browser.close。真实 smoke 会同时证明原 target 仍存活。
    await browser.close({ reason: 'CCLink Studio Playwright client transport closed' })
  }

  /** 仅供隔离 smoke 断开 Studio 自己的 Playwright client，不关闭 Electron Chromium。 */
  async disconnectTransportForSmoke(expectedGeneration: number): Promise<void> {
    if (
      process.env.CCLINK_STUDIO_BROWSER_CDP_RECOVERY_SMOKE !== '1' ||
      !process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH
    ) {
      throw new Error('Playwright transport 断线入口只允许隔离的 Browser CDP recovery smoke')
    }
    if (expectedGeneration !== this.connectionGeneration) {
      throw new Error('Playwright transport smoke generation 已失效')
    }
    const browser = this.browser
    if (!browser) throw new Error('Playwright transport 尚未连接')
    await this.closeClientTransport(browser)
  }

  /**
   * Electron 的持久 Session/Profile 会投影为多个 CDP BrowserContext。Context 还可能在
   * Playwright 连接后才出现，因此认领页面前必须重新读取，而不能永久固定 contexts()[0]。
   */
  private refreshContexts(generation = this.connectionGeneration): BrowserContext[] {
    const contexts = this.browser?.contexts() ?? (this.context ? [this.context] : [])
    for (const context of contexts) {
      this.observeContext(context, generation)
      for (const page of context.pages()) this.guardPageDialogs(page)
    }
    return contexts
  }

  /**
   * Playwright 会自动取消（dismiss）任何没有 'dialog' 监听的 Page 上的对话框。通过 CDP 连接时，
   * 工作台 renderer 本身也是一个 Page，于是工作台里的 confirm() 不显示就直接返回 false。
   * 给每个页面挂一个只记日志的监听，让未被自动化接管的对话框交给 Electron 原生弹窗处理；
   * 已认领的浏览器页面仍由 setupPageListeners 的自动处理策略决定。
   */
  private guardPageDialogs(page: Page): void {
    if (this.dialogGuardedPages.has(page)) return
    this.dialogGuardedPages.add(page)
    page.on('dialog', (dialog: Dialog) => {
      if (
        this.listenedPages.has(page) &&
        (this.waitingForDialog.has(page) || this.dialogAutoAction) &&
        this.canHandleDialog(page)
      )
        return
      console.log(
        `[PlaywrightBridge] 对话框交给原生弹窗处理: type=${dialog.type()}, page=${describePageOrigin(page.url())}`,
      )
    })
  }

  private observeContext(context: BrowserContext, generation: number): void {
    if (this.observedContexts.has(context)) return
    this.observedContexts.add(context)
    const handler = async (newPage: Page): Promise<void> => {
      if (generation !== this.connectionGeneration || this.stopping) return
      this.guardPageDialogs(newPage)
      for (const existing of this.pages.values()) {
        if (existing === newPage) {
          console.log(`[CCLink Studio] 新页面已在注册表，跳过自动注册: url=${newPage.url()}`)
          return
        }
      }

      const opener = await newPage.opener().catch(() => null)
      if (!opener || !Array.from(this.pages.values()).includes(opener)) {
        console.log(
          `[CCLink Studio] 未绑定 CDP 页面，等待 BrowserManager claim: url=${newPage.url()}`,
        )
        return
      }

      // 所有来自可见 Browser View 的 popup 都由 BrowserManager 分配稳定 tabId。
      // 这里不能先注册随机 ID，否则会短暂形成第二套 Tab 事实源。
      console.log(`[CCLink Studio] popup 等待 BrowserManager claim: url=${newPage.url()}`)
    }
    context.on('page', handler)
    this.contextPageHandlers.set(context, handler)
  }

  /**
   * 为页面设置事件监听器（控制台、网络、对话框、下载）
   */
  private setupPageListeners(page: Page, generation: number): void {
    if (this.listenedPages.has(page)) return
    this.listenedPages.add(page)
    const disposers: Array<() => void> = []
    const listen = (event: string, handler: (...args: any[]) => void): void => {
      page.on(event as any, handler)
      disposers.push(() => page.removeListener(event as any, handler))
    }

    // 控制台日志
    listen('console', (msg: ConsoleMessage) => {
      if (generation !== this.connectionGeneration || this.stopping) return
      this.consoleLogs.push({
        page,
        type: msg.type() as ConsoleLogEntry['type'],
        text: msg.text(),
        timestamp: Date.now(),
      })
      // 限制缓冲区大小
      if (this.consoleLogs.length > 1000) {
        this.consoleLogs = this.consoleLogs.slice(-500)
      }
    })

    // 页面错误
    listen('pageerror', (err: Error) => {
      if (generation !== this.connectionGeneration || this.stopping) return
      this.consoleLogs.push({
        page,
        type: 'error',
        text: err.message,
        timestamp: Date.now(),
      })
    })

    // 网络请求
    listen('request', (req: Request) => {
      if (generation !== this.connectionGeneration || this.stopping) return
      this.networkLog.push({
        page,
        requestId: req.url() + '::' + Date.now(),
        method: req.method(),
        url: req.url(),
        resourceType: req.resourceType(),
        timestamp: Date.now(),
      })
      // 限制缓冲区大小
      if (this.networkLog.length > 500) {
        this.networkLog = this.networkLog.slice(-250)
      }
    })

    listen('requestfailed', (req: Request) => {
      if (generation !== this.connectionGeneration || this.stopping) return
      this.networkLog.push({
        page,
        requestId: req.url() + '::failed::' + Date.now(),
        method: req.method(),
        url: req.url(),
        resourceType: req.resourceType(),
        timestamp: Date.now(),
        failed: true,
        errorText: req.failure()?.errorText,
      })
      if (this.networkLog.length > 500) {
        this.networkLog = this.networkLog.slice(-250)
      }
    })

    // 网络响应
    listen('response', (res: Response) => {
      if (generation !== this.connectionGeneration || this.stopping) return
      const url = res.url()
      const status = res.status()
      // 更新最近的匹配条目
      for (let i = this.networkLog.length - 1; i >= 0; i--) {
        if (
          this.networkLog[i].page === page &&
          this.networkLog[i].url === url &&
          !this.networkLog[i].status
        ) {
          this.networkLog[i].status = status
          break
        }
      }
    })

    // 对话框自动处理
    listen('dialog', async (dialog: Dialog) => {
      if (generation !== this.connectionGeneration || this.stopping) return
      if (this.dialogAutoAction && !this.waitingForDialog.has(page) && this.canHandleDialog(page)) {
        console.log(
          `[CCLink Studio] 自动处理对话框: type=${dialog.type()}, message=${dialog.message()}`,
        )
        if (this.dialogAutoAction === 'accept') {
          await dialog.accept(this.dialogAutoText ?? undefined)
        } else {
          await dialog.dismiss()
        }
      }
    })

    this.pageListenerDisposers.set(page, disposers)
  }

  // ── 基础访问方法（向后兼容） ──────────────────

  /**
   * 获取当前自动化页面（向后兼容）
   */
  getPage(): Page | null {
    return this.getActivePage()
  }

  /**
   * 获取当前活跃页面
   */
  getActivePage(): Page | null {
    if (this.activeTabId) {
      return this.pages.get(this.activeTabId) ?? this.page
    }
    return this.page
  }

  /**
   * 获取 Browser 实例
   */
  getBrowser(): Browser | null {
    return this.browser
  }

  /**
   * 获取 BrowserContext（用于 Cookie、新建 Tab 等操作）
   */
  getContext(): BrowserContext | null {
    const activePage = this.getActivePage()
    return activePage && typeof activePage.context === 'function'
      ? activePage.context()
      : this.context
  }

  // ── 多 Tab 管理 ──────────────────────────────

  /**
   * 注册新页面到 Tab 注册表
   *
   * @param page Playwright Page
   * @param key 可选的注册表 key（如渲染层 tabId）。省略则生成 randomUUID。
   *            用 tabId 作 key 让 Agent 作用域选择器能按用户可见的 Tab 定位到 Page。
   * @returns 实际使用的 tabId（= key 或生成的 randomUUID）
   */
  registerPage(
    page: Page,
    key?: string,
    connectionGeneration = this.connectionGeneration,
    webContentsId = key ? (this.electronWebContentsIdByTab.get(key) ?? -1) : -1,
  ): string {
    const tabId = key ?? randomUUID()
    for (const [existingTabId, existingPage] of this.pages) {
      if (existingPage === page && existingTabId !== tabId) {
        this.pages.delete(existingTabId)
        this.pageBindings.delete(existingTabId)
        this.claimedViewTabIds.delete(existingTabId)
      }
    }
    this.pages.set(tabId, page)
    const generation = this.nextPageBindingGeneration++
    this.pageBindings.set(tabId, { page, generation, connectionGeneration, webContentsId })

    // 设置事件监听
    this.setupPageListeners(page, connectionGeneration)

    // 页面关闭时清理
    const closeHandler = (): void => {
      const binding = this.pageBindings.get(tabId)
      if (
        connectionGeneration !== this.connectionGeneration ||
        binding?.page !== page ||
        binding.generation !== generation ||
        binding.connectionGeneration !== connectionGeneration ||
        binding.webContentsId !== webContentsId
      ) {
        return
      }
      this.pages.delete(tabId)
      this.pageBindings.delete(tabId)
      this.claimedViewTabIds.delete(tabId)
      if (this.activeTabId === tabId) {
        const remaining = Array.from(this.pages.keys())
        this.activeTabId = remaining.length > 0 ? remaining[0] : null
      }
    }
    page.on('close', closeHandler)
    this.pageListenerDisposers.get(page)?.push(() => page.removeListener('close', closeHandler))

    return tabId
  }

  /**
   * 为一个 WebContentsView 认领（claim）对应的 Playwright Page，绑定到给定 tabId。
   *
   * WebContentsView 的页面会作为 CDP target 出现在其 Session/Profile 对应的 context 中。
   * 本方法从全部 `browser.contexts()` 找到与该 webContents 匹配的 Page：
   *   1. 首选按 targetId 匹配（最稳，1:1）；
   *   2. 兜底按 URL 匹配（首次加载完成后）；
   *   3. 仍找不到则轮询全部 context（页面或 Profile 可能延迟出现）。
   *
   * 命中后用 tabId 注册（覆盖该 key 下的旧 Page），保证 BrowserManager tabId 与
   * Playwright 注册表 key 严格对齐。绝不静默绑错页——找不到时抛错由调用方处理。
   *
   * @param tabId 渲染层 tabId（与 BrowserManager.views 的 key 一致）
   * @param webContents 该 view 的 webContents
   * @param expectedUrl 该 view 预期加载的 URL（URL 兜底匹配 + 轮询用）
   */
  async claimPageForView(
    tabId: string,
    webContents: WebContents,
    expectedUrl?: string,
    allowEmptyContextReconnect = true,
  ): Promise<Page> {
    return this.claimPageForViewInternal(
      tabId,
      webContents,
      expectedUrl,
      allowEmptyContextReconnect,
    )
  }

  private async claimPageForViewInternal(
    tabId: string,
    webContents: WebContents,
    expectedUrl: string | undefined,
    allowEmptyContextReconnect: boolean,
  ): Promise<Page> {
    this.electronWebContentsIdByTab.set(tabId, webContents.id)
    await this.ensureConnected('claim_preflight')
    const generation = this.connectionGeneration
    const pending = this.viewClaims.get(tabId)
    if (pending?.webContents === webContents && pending.generation === generation) {
      return pending.promise
    }

    const promise = this.performPageClaim(tabId, webContents, expectedUrl, generation)
    this.viewClaims.set(tabId, { webContents, generation, promise })
    try {
      return await promise
    } catch (error) {
      if (
        allowEmptyContextReconnect &&
        error instanceof PageClaimError &&
        error.hasOnlyEmptyContexts &&
        !webContents.isDestroyed()
      ) {
        await this.ensureConnected('live_view_with_empty_contexts', true)
        return this.claimPageForViewInternal(tabId, webContents, expectedUrl, false)
      }
      throw error
    } finally {
      if (this.viewClaims.get(tabId)?.promise === promise) this.viewClaims.delete(tabId)
    }
  }

  private async performPageClaim(
    tabId: string,
    webContents: WebContents,
    expectedUrl?: string,
    generation = this.connectionGeneration,
  ): Promise<Page> {
    if (!this.browser && !this.context) {
      throw new Error('Playwright context 未就绪，无法 claim page')
    }

    // 已绑定过同 key 的 Page：直接返回（幂等，避免重复监听）
    const existing = this.pages.get(tabId)
    const existingBinding = this.pageBindings.get(tabId)
    if (
      existing &&
      !existing.isClosed() &&
      existingBinding?.page === existing &&
      existingBinding.connectionGeneration === generation &&
      existingBinding.webContentsId === webContents.id
    ) {
      return existing
    }

    let ambiguousUrlMatches = 0
    const samples: PageClaimSample[] = []
    const targetReads = new Map<Page, Promise<string | null>>()
    const matchPage = async (): Promise<Page | null> => {
      if (generation !== this.connectionGeneration || this.stopping) {
        throw new Error('Playwright claim 已被更新的 generation 作废')
      }
      const contexts = this.refreshContexts()
      const allPages = contexts.flatMap((context) => context.pages())
      samples.push({ contexts: contexts.length, pages: allPages.length })
      // A popup must never probe its opener. Attaching and detaching a second CDP
      // session on that live page during window.open can leave Chromium's
      // "Debugger paused in another tab" overlay on the user's form.
      const owned = new Set<Page>()
      for (const id of this.claimedViewTabIds) {
        const bound = this.pages.get(id)
        if (id !== tabId && bound) owned.add(bound)
      }
      const pages = allPages.filter((p) => !owned.has(p))
      // 1. 按 targetId 匹配（webContents 有 devtools targetId）
      const targetId = this.webContentsTargetId(webContents)
      if (targetId) {
        const targets = await Promise.all(
          pages.map((p) => {
            let read = targetReads.get(p)
            if (!read) {
              read = this.pageTargetId(p)
              targetReads.set(p, read)
            }
            return read
          }),
        )
        const matches = pages.filter((_p, i) => targets[i] === targetId)
        // A known native target must never fall back to another Profile's same-URL page.
        return matches.length === 1 ? matches[0] : null
      }
      // 2. 按 URL 兜底匹配（排除 about:blank / 空页面）
      if (expectedUrl) {
        const norm = expectedUrl.replace(/\/$/, '')
        const byUrl = pages.filter((p) => {
          const u = p.url().replace(/\/$/, '')
          return u && u !== 'about:blank' && u === norm
        })
        ambiguousUrlMatches = byUrl.length
        // 已被其他 View 认领的 Page 不再是候选；剩余多个 Profile 同 URL 时仍不得猜测账号。
        if (byUrl.length === 1) return byUrl[0]
      }
      return null
    }

    // 立即尝试
    let page = await matchPage()

    // 轮询兜底（页面可能延迟出现在 context.pages()）
    if (!page) {
      const maxTries = 10
      const intervalMs = 100
      for (let i = 0; i < maxTries; i++) {
        await new Promise((r) => setTimeout(r, intervalMs))
        page = await matchPage()
        if (page) break
      }
    }

    if (!page) {
      const contexts = this.refreshContexts()
      const pageCount = contexts.reduce((total, current) => total + current.pages().length, 0)
      const ambiguity =
        ambiguousUrlMatches > 1 ? `，URL 在 ${ambiguousUrlMatches} 个 Context/Page 中重复` : ''
      throw new PageClaimError(
        `claimPageForView 找不到匹配的 Playwright Page（tabId=${tabId}, url=${expectedUrl ?? 'n/a'}）` +
          `。当前 contexts=${contexts.length} 个、pages=${pageCount} 个${ambiguity}`,
        samples,
      )
    }

    if (generation !== this.connectionGeneration || this.stopping || webContents.isDestroyed()) {
      throw new Error('Playwright claim 完成时目标 View 或 generation 已失效')
    }
    const owner = this.getTabIdForPage(page)
    if (owner && owner !== tabId && this.claimedViewTabIds.has(owner)) {
      throw new Error('目标页面已被其他浏览器 Tab 绑定')
    }
    // 用 tabId 注册（覆盖旧 key），监听 + 关闭清理由 registerPage 负责
    this.registerPage(page, tabId, generation, webContents.id)
    this.claimedViewTabIds.add(tabId)
    console.log(
      `[CCLink Studio] view 已 claim 为 Playwright Page: tabId=${tabId}, url=${page.url()}`,
    )
    return page
  }

  /** 从 webContents 取 devtools targetId（用于精确匹配 Playwright Page） */
  private webContentsTargetId(webContents: WebContents): string | null {
    try {
      return webContents.getOrCreateDevToolsTargetId() || null
    } catch {
      return null
    }
  }

  /** 从 Playwright Page 取底层 CDP targetId */
  private async pageTargetId(page: Page): Promise<string | null> {
    let session: Awaited<ReturnType<BrowserContext['newCDPSession']>> | undefined
    try {
      session = await page.context().newCDPSession(page)
      const { targetInfo } = await session.send('Target.getTargetInfo')
      return targetInfo.targetId || null
    } catch {
      return null
    } finally {
      await session?.detach().catch(() => undefined)
    }
  }

  /**
   * 移除页面注册
   */
  getPageBindingIdentity(tabId: string): PageBinding | null {
    const binding = this.pageBindings.get(tabId)
    return binding ? { ...binding } : null
  }

  unregisterPageIfMatches(tabId: string, expected: PageBinding): boolean {
    const binding = this.pageBindings.get(tabId)
    if (
      !binding ||
      binding.page !== expected.page ||
      binding.generation !== expected.generation ||
      binding.connectionGeneration !== expected.connectionGeneration ||
      binding.webContentsId !== expected.webContentsId
    ) {
      return false
    }
    this.unregisterPage(tabId)
    return true
  }

  unregisterPage(tabId: string): void {
    this.viewConnections.get(tabId)?.dispose()
    this.pages.delete(tabId)
    this.pageBindings.delete(tabId)
    this.claimedViewTabIds.delete(tabId)
    this.electronWebContentsIdByTab.delete(tabId)
    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.pages.keys())
      this.activeTabId = remaining.length > 0 ? remaining[0] : null
    }
  }

  /**
   * 只切换自动化目标。每次工具调用和导航后重新绑定都会走这里，
   * bringToFront 会把工作台的原生键盘焦点转给网页。
   */
  async switchToPage(tabId: string): Promise<void> {
    const page = this.pages.get(tabId)
    if (!page || page.isClosed()) throw new Error(`Tab 不存在: ${tabId}`)
    this.activeTabId = tabId
    this.page = page
  }

  /**
   * 列出所有 Tab
   */
  async listPages(): Promise<Array<{ tabId: string; url: string; title: string }>> {
    const result: Array<{ tabId: string; url: string; title: string }> = []
    for (const [tabId, page] of this.pages) {
      try {
        result.push({
          tabId,
          url: page.url(),
          title: await page.title(),
        })
      } catch {
        result.push({ tabId, url: page.url(), title: '' })
      }
    }
    return result
  }

  /** 等待 popup 被 BrowserManager 用稳定可见 tabId claim，避免 MCP 返回临时随机 ID。 */
  async waitForClaimedPageId(page: Page, timeoutMs = 1500): Promise<string | null> {
    const deadline = Date.now() + timeoutMs
    while (true) {
      const tabId = this.getTabIdForPage(page)
      if (tabId && this.claimedViewTabIds.has(tabId)) return tabId
      if (Date.now() >= deadline) return null
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  /**
   * 按 ID 获取特定页面
   */
  getPageById(tabId: string): Page | null {
    return this.pages.get(tabId) ?? null
  }

  getViewActions(page: Page | null): PlaywrightViewActions {
    const tabId = page && this.getTabIdForPage(page)
    const actions = tabId && this.viewConnections.get(tabId)?.actions
    if (!actions) throw new Error('网页任务已失效')
    return actions
  }

  private getTabIdForPage(page: Page): string | null {
    if (this.onDemand) {
      for (const [tabId, slot] of this.viewConnections) {
        if (this.isCurrentView(tabId, page, slot.target.signal)) return tabId
      }
      return null
    }
    for (const [tabId, candidate] of this.pages) {
      if (candidate === page) return tabId
    }
    return null
  }

  /**
   * 获取当前活跃 Tab ID
   */
  getActiveTabId(): string | null {
    return this.activeTabId
  }

  // ── 对话框管理 ──────────────────────────────

  /** An explicit handler takes precedence over the default action on this page only. */
  async waitForDialog(page: Page): Promise<Dialog> {
    if (this.waitingForDialog.has(page)) throw new Error('当前网页已有工具在等待对话框')
    this.waitingForDialog.add(page)
    try {
      return await page.waitForEvent('dialog', { timeout: 5000 })
    } catch (error) {
      this.returnForegroundDialogToUser(page)
      throw error
    } finally {
      this.waitingForDialog.delete(page)
    }
  }

  returnForegroundDialogToUser(page: Page): void {
    if (!this.onDemand) return
    const tabId = this.getTabIdForPage(page)
    if (tabId) this.viewConnections.get(tabId)?.connection.returnForegroundDialogToUser()
  }

  /** Check at the instant the dialog opens, including when an earlier tool is still waiting. */
  canHandleDialog(page: Page): boolean {
    const tabId = this.getTabIdForPage(page)
    return tabId !== null && (this.canHandleTabDialogs?.(tabId) ?? true)
  }

  /**
   * 设置自动对话框处理模式
   */
  setDialogAutoAction(action: 'accept' | 'dismiss' | null, text?: string): void {
    this.dialogAutoAction = action
    this.dialogAutoText = text ?? null
  }

  /**
   * 获取当前对话框自动处理模式
   */
  getDialogAutoAction(): string | null {
    return this.dialogAutoAction
  }

  // ── 控制台日志 ──────────────────────────────

  /**
   * 获取缓冲的控制台日志
   */
  getConsoleLogs(): ConsoleLogEntry[] {
    return this.consoleLogs.map(({ page: _page, ...entry }) => entry)
  }

  /**
   * 清空控制台日志缓冲
   */
  clearConsoleLogs(): void {
    this.consoleLogs = []
  }

  // ── 网络日志 ──────────────────────────────

  /**
   * 获取缓冲的网络日志
   */
  getNetworkLog(): NetworkLogEntry[] {
    return this.networkLog.map(({ page: _page, ...entry }) => entry)
  }

  async getPageBindingDiagnostics(tabId: string): Promise<{
    playwrightTabId: string | null
    playwrightUrl: string | null
    playwrightTitle: string | null
    automationConnection: PlaywrightConnectionDiagnostics & {
      boundGeneration: number | null
      boundConnectionGeneration: number | null
      boundWebContentsId: number | null
    }
  }> {
    const slot = this.viewConnections.get(tabId)
    const binding = this.onDemand
      ? slot?.binding && this.isCurrentView(tabId, slot.binding.page, slot.target.signal)
        ? slot.binding
        : undefined
      : this.pageBindings.get(tabId)
    const page = this.onDemand ? binding?.page : this.pages.get(tabId)
    const view = slot?.diagnostic ?? this.recentViews.get(tabId)
    const automationConnection = {
      ...this.getConnectionDiagnostics(),
      ...(view && { view: { ...view } }),
      boundGeneration: binding?.generation ?? null,
      boundConnectionGeneration: binding?.connectionGeneration ?? null,
      boundWebContentsId: binding?.webContentsId ?? null,
    }
    if (!page || page.isClosed()) {
      return {
        playwrightTabId: this.activeTabId,
        playwrightUrl: null,
        playwrightTitle: null,
        automationConnection,
      }
    }
    return {
      playwrightTabId: this.getTabIdForPage(page) ?? this.activeTabId,
      playwrightUrl: this.onDemand ? stripUrlQuery(page.url()) : page.url(),
      playwrightTitle: this.onDemand ? null : await page.title().catch(() => ''),
      automationConnection,
    }
  }

  async getPageDiagnostics(tabId?: string | null): Promise<BrowserPageDiagnosticSummary | null> {
    const page = tabId ? this.pages.get(tabId) : this.getActivePage()
    if (!page || page.isClosed()) return null

    const url = page.url()
    const title = await page.title().catch(() => '')
    const recentConsole = this.consoleLogs
      .filter((entry) => entry.page === page)
      .filter((entry) => entry.type === 'error' || entry.type === 'warn')
      .slice(-20)
      .map((entry) => ({
        type: entry.type,
        text: truncate(entry.text, 500),
        timestamp: entry.timestamp,
      }))
    const recentNetwork = this.networkLog
      .filter((entry) => entry.page === page)
      .filter((entry) => {
        const statusIssue =
          typeof entry.status === 'number' && (entry.status >= 400 || entry.status === 0)
        return Boolean(entry.failed || statusIssue)
      })
      .slice(-20)
      .map((entry) => ({
        method: entry.method,
        url: stripUrlQuery(entry.url),
        status: entry.status,
        resourceType: entry.resourceType,
        timestamp: entry.timestamp,
        failed: entry.failed,
        errorText: entry.errorText,
      }))

    const textSample = await page
      .evaluate(() => document.body?.innerText?.slice(0, 3000) ?? '')
      .catch(() => '')
    return {
      tabId: this.getTabIdForPage(page) ?? tabId ?? this.activeTabId ?? 'unbound',
      url,
      title,
      consoleErrors: recentConsole,
      networkIssues: recentNetwork,
      suspectedChallenges: detectPageChallenges(`${title}\n${url}\n${textSample}`),
      pageTextSample: truncate(textSample.replace(/\s+/g, ' ').trim(), 600),
    }
  }

  /**
   * 清空网络日志缓冲
   */
  clearNetworkLog(): void {
    this.networkLog = []
  }

  // ── 路由拦截管理 ──────────────────────────────

  /**
   * 设置路由拦截处理器
   */
  setRouteHandler(pattern: string, handler: RouteHandler): void {
    this.routeHandlers.set(pattern, handler)
  }

  /**
   * 获取路由拦截处理器
   */
  getRouteHandler(pattern: string): RouteHandler | undefined {
    return this.routeHandlers.get(pattern)
  }

  /**
   * 移除路由拦截处理器
   */
  removeRouteHandler(pattern: string): void {
    this.routeHandlers.delete(pattern)
  }

  /**
   * 获取所有路由拦截处理器的 pattern 列表
   */
  getRoutePatterns(): string[] {
    return Array.from(this.routeHandlers.keys())
  }

  /**
   * 清空所有路由拦截处理器
   */
  clearRouteHandlers(): Map<string, RouteHandler> {
    const old = new Map(this.routeHandlers)
    this.routeHandlers.clear()
    return old
  }

  // ── 下载管理 ──────────────────────────────

  async waitForDownload(page: Page, timeout: number): Promise<BrowserDownloadRecord> {
    const tabId = this.getTabIdForPage(page)
    if (!tabId || !this.browserDownloadStore) throw new Error('下载 Tab 不可用')
    const controller = new AbortController()
    const onClose = (): void => controller.abort(new Error('下载 Tab 已关闭'))
    page.once('close', onClose)
    const timer =
      timeout > 0
        ? setTimeout(() => controller.abort(new Error('等待下载超时')), timeout)
        : undefined
    try {
      const signal = this.onDemand ? this.viewConnections.get(tabId)?.target.signal : undefined
      const record = await this.browserDownloadStore.waitForNativeDownload(
        tabId,
        signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      )
      return this.onDemand ? this.getDownload(page, record.id) : record
    } catch (error) {
      throw controller.signal.reason ?? error
    } finally {
      clearTimeout(timer)
      page.off('close', onClose)
    }
  }

  getDownload(page: Page, id: string): BrowserDownloadRecord {
    const record = this.browserDownloadStore?.getDownload(id)
    const tabId = this.getTabIdForPage(page)
    if (
      !record ||
      record.imageDestination ||
      !tabId ||
      record.tabId !== tabId ||
      (this.onDemand &&
        (!record.taskRunId || record.taskRunId !== this.viewConnections.get(tabId)?.target.taskId))
    )
      throw new Error(`下载不存在: ${id}`)
    return record
  }

  async saveDownload(page: Page, id: string, path: string): Promise<BrowserDownloadRecord> {
    this.getDownload(page, id)
    const store = this.browserDownloadStore!
    const tabId = this.onDemand ? this.getTabIdForPage(page) : null
    const signal = tabId ? this.viewConnections.get(tabId)?.target.signal : undefined
    await store.waitForDownloadCompletion(id, signal)
    if (this.onDemand) this.getDownload(page, id)
    return store.saveDownloadAs(id, path)
  }

  // ── 生命周期 ──────────────────────────────

  /**
   * 断开连接（不关闭 Electron 的 Chromium）
   */
  async disconnect(): Promise<void> {
    this.stopping = true
    for (const slot of this.viewConnections.values()) slot.dispose()
    if (this.releasingViews.size) await Promise.allSettled(this.releasingViews)
    this.connectionGeneration += 1
    const browser = this.browser
    this.clearPlaywrightProjection(browser)
    if (browser?.isConnected()) await this.closeClientTransport(browser)
    await this.reconnectPromise?.catch(() => undefined)
    this.reconnectPromise = null
    this.reconnectedCallbacks.clear()

    this.electronWebContentsIdByTab.clear()
    this.dialogAutoAction = null
    this.dialogAutoText = null
    this.cdpPort = null
  }
}

function stripUrlQuery(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url.split('?')[0] ?? url
  }
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength - 3)}...`
}

function detectPageChallenges(text: string): string[] {
  const normalized = text.toLowerCase()
  const signals: Array<[string, RegExp]> = [
    [
      'auth_required',
      /\/(?:login|signin)\b|登录页|账号登录|密码登录|手机号登录|请输入(?:账号|密码|手机号|验证码)|sign\s*in|log\s*in|扫码登录/iu,
    ],
    [
      'captcha_or_bot_check',
      /验证码|安全验证|人机验证|滑块|captcha|verify you are human|robot|bot check/iu,
    ],
    ['qr_login', /二维码|扫码登录|微信扫码|scan qr/iu],
    [
      'rate_limited_or_blocked',
      /访问受限|操作频繁|请求过于频繁|429|too many requests|forbidden|403|风控/iu,
    ],
  ]
  return signals.flatMap(([label, pattern]) => (pattern.test(normalized) ? [label] : []))
}

/** 诊断只记录页面来源，不记录路径、查询参数或对话框正文。 */
function describePageOrigin(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'file:' ? 'file:' : parsed.origin
  } catch {
    return 'unknown'
  }
}
