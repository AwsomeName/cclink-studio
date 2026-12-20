import type { Page, Request, Dialog, ConsoleMessage, Response } from 'playwright-core'
import type { WebContents } from 'electron'
import type { ConsoleLogEntry, NetworkLogEntry, RouteHandler } from './playwright-bridge'

type CookieAction = {
  type: string
  urls?: string[]
  name?: string
  names?: string[]
  value?: string
  url?: string
  path?: string
  domain?: string
  expires?: number
  httpOnly?: boolean
  secure?: boolean
  sameSite?: string
}

type NativeCookie = {
  name: string
  domain: string
  path: string
  session: boolean
  partitionKey?: unknown
  partitionKeyOpaque?: boolean
}

/** Only the internal action executor can request these operations. The MCP policy is unchanged. */
export class PlaywrightViewActions {
  private readonly routes = new Map<string, RouteHandler>()
  private readonly network: NetworkLogEntry[] = []
  private readonly requests = new WeakMap<Request, NetworkLogEntry>()
  private readonly messages: ConsoleLogEntry[] = []
  private dialog?: { action: 'accept' | 'dismiss'; text?: string }
  private closed = false

  constructor(
    private readonly page: Page,
    private readonly wc: WebContents,
    private readonly current: () => boolean,
    private readonly canAutoHandle: () => boolean,
    private readonly onUnhandledDialog?: (dismiss: () => Promise<void>) => void,
  ) {
    page.on('request', this.request)
    page.on('requestfailed', this.failed)
    page.on('response', this.response)
    page.on('console', this.consoleMessage)
    page.on('pageerror', this.pageError)
    page.on('dialog', this.handleDialog)
  }

  dispose(): void {
    this.closed = true
    this.page.off('request', this.request)
    this.page.off('requestfailed', this.failed)
    this.page.off('response', this.response)
    this.page.off('console', this.consoleMessage)
    this.page.off('pageerror', this.pageError)
    this.page.off('dialog', this.handleDialog)
    this.routes.clear()
    this.network.length = this.messages.length = 0
    this.dialog = undefined
  }

  private check(): void {
    if (this.closed || !this.current()) throw new Error('网页任务已失效')
  }

  private readonly request = (request: Request) => {
    if (!this.current()) return
    const url = URL.parse(request.url())
    if (!url || !['http:', 'https:'].includes(url.protocol)) return
    const entry = {
      requestId: crypto.randomUUID(),
      method: request.method(),
      resourceType: request.resourceType(),
      url: url.origin + url.pathname,
      timestamp: Date.now(),
    }
    this.requests.set(request, entry)
    this.network.push(entry)
    if (this.network.length > 500) this.network.shift()
  }

  private readonly failed = (request: Request) => {
    const entry = this.requests.get(request)
    if (entry) entry.failed = true
  }

  private readonly response = (response: Response) => {
    const entry = this.requests.get(response.request())
    if (entry) entry.status = response.status()
  }

  private readonly consoleMessage = (message: ConsoleMessage) => {
    const type = message.type()
    this.record(type === 'warning' ? 'warn' : type === 'error' || type === 'info' ? type : 'log')
  }
  private readonly pageError = () => this.record('error')
  private record(type: ConsoleLogEntry['type']) {
    if (!this.current()) return
    this.messages.push({ type, text: '网页控制台消息（正文未采集）', timestamp: Date.now() })
    if (this.messages.length > 1000) this.messages.shift()
  }

  getNetworkLog() {
    this.check()
    return this.network.map((entry) => ({ ...entry }))
  }
  getConsoleLogs() {
    this.check()
    return this.messages.map((entry) => ({ ...entry }))
  }
  getRouteHandler(pattern: string) {
    return this.current() ? this.routes.get(pattern) : undefined
  }
  setRouteHandler(pattern: string, handler: RouteHandler) {
    this.check()
    this.routes.set(pattern, handler)
  }
  clearRouteHandlers() {
    this.check()
    const previous = new Map(this.routes)
    this.routes.clear()
    return previous
  }
  setDialogAutoAction(action: 'accept' | 'dismiss' | null, text?: string) {
    this.check()
    this.dialog = action ? { action, text } : undefined
  }
  private readonly handleDialog = (dialog: Dialog) => {
    if (this.closed || !this.current() || !this.canAutoHandle()) return
    if (!this.dialog) {
      this.onUnhandledDialog?.(() => dialog.dismiss())
      return
    }
    const result =
      this.dialog.action === 'accept' ? dialog.accept(this.dialog.text) : dialog.dismiss()
    void result.catch(() => undefined)
  }

  async cookieAction(action: CookieAction) {
    this.check()
    const client = this.wc.debugger
    if (action.type === 'setCookie') {
      const { name, value, url, domain, path, expires, secure, httpOnly, sameSite } = action
      const { success } = await client.sendCommand('Network.setCookie', {
        name,
        value,
        url,
        domain,
        path,
        expires,
        secure,
        httpOnly,
        sameSite,
      })
      this.check()
      if (!success) throw new Error('当前分区写入 Cookie 失败')
      return { set: true }
    }
    // BrowserContext Storage commands are not exposed by the single-view transport.
    // Use this target's network context and return only counts.
    const { cookies }: { cookies: NativeCookie[] } =
      action.type === 'getCookies' && action.urls?.length
        ? await client.sendCommand('Network.getCookies', { urls: action.urls })
        : await client.sendCommand('Network.getAllCookies')
    this.check()
    if (action.type === 'getCookies')
      return {
        cookieCount: cookies.length,
        persistentCookieCount: cookies.filter((c) => !c.session).length,
      }
    if (action.type !== 'clearCookies') throw new Error('不支持的 Cookie 操作')
    const matches = cookies.filter(
      (c) =>
        (!action.names?.length || action.names.includes(c.name)) &&
        (!action.domain || action.domain === c.domain) &&
        (!action.path || action.path === c.path),
    )
    if (matches.some((c) => c.partitionKeyOpaque)) throw new Error('无法精确清理不透明分区 Cookie')
    for (const { name, domain, path, partitionKey } of matches) {
      this.check()
      await client.sendCommand('Network.deleteCookies', {
        name,
        domain,
        path,
        ...(partitionKey ? { partitionKey } : {}),
      })
    }
    this.check()
    return { cleared: matches.length }
  }
}
