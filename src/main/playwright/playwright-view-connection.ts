import { keepViewRendering } from '../browser/browser-view-rendering'
import { scopeViewDialogs } from './electron-view-dialog'
import { pendingDebuggerAccess, registerViewDebugger } from '../browser/browser-debugger-access'
import type { WebContents } from 'electron'
import type { Browser, Page } from 'playwright-core'
import {
  createViewConnector,
  type ProtocolCommand,
  type ViewTransport,
} from './in-process-playwright'

/** Main-only binding, supplied by the owner of the task. Never accept this from IPC. */
export interface PlaywrightViewTarget {
  readonly taskId?: string
  readonly contents: WebContents
  readonly signal: AbortSignal
  readonly isCurrent: () => boolean
  /** Only the view owner can decide whether a native dialog is unattended. */
  readonly isBackgroundTask?: () => boolean
  readonly onUnhandledDialog?: (dismiss: () => Promise<void>) => void
}

// One existing page and only its Chromium iframe sessions. No browser-wide
// Storage, discovery, workers, extra pages or permission management.
const PAGE_COMMANDS = new Set([
  'Page.enable',
  'Page.getFrameTree',
  'Page.setLifecycleEventsEnabled',
  'Page.createIsolatedWorld',
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.removeScriptToEvaluateOnNewDocument',
  'Page.getLayoutMetrics',
  'Page.captureScreenshot',
  'Page.handleJavaScriptDialog',
  'DOM.setFileInputFiles',
  'Input.setInterceptDrags',
  'Input.dispatchDragEvent',
  'Log.enable',
  'Network.enable',
  'Network.getResponseBody',
  'Network.getRequestPostData',
  'Network.setCacheDisabled',
  'Fetch.disable',
  'Fetch.continueRequest',
  'Fetch.fulfillRequest',
  'Fetch.failRequest',
  'Page.setInterceptFileChooserDialog',
  'DOM.getFrameOwner',
  'Runtime.enable',
  'Runtime.runIfWaitingForDebugger',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.releaseObject',
  'Runtime.getProperties',
  'Runtime.addBinding',
  'Runtime.removeBinding',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.getContentQuads',
  'DOM.getBoxModel',
  'DOM.scrollIntoViewIfNeeded',
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Input.dispatchTouchEvent',
])

class SingleViewTransport implements ViewTransport {
  onmessage?: (message: object) => void
  onclose?: () => void
  private closed = false
  private announced = false
  private readonly debugger: Electron.Debugger
  private readonly targetId: string
  private readonly releaseRendering: () => void
  private readonly unregister: () => void
  private readonly frameParents = new Map<string, string>()
  dialogs?: ReturnType<typeof scopeViewDialogs>

  constructor(private readonly target: PlaywrightViewTarget) {
    const wc = target.contents
    this.debugger = wc.debugger
    this.targetId = wc.getOrCreateDevToolsTargetId()
    if (!this.targetId || this.debugger.isAttached())
      throw new Error('网页目标无效或调试器已被占用')
    this.debugger.attach('1.3')
    try {
      // Hidden Views can suspend animation frames needed for locator and actionability checks.
      this.releaseRendering = keepViewRendering(wc)
    } catch (error) {
      this.debugger.detach()
      throw error
    }
    this.unregister = registerViewDebugger(this.debugger, () => this.valid())
    this.debugger.on('message', this.forward)
    this.debugger.once('detach', this.lost)
    wc.once('destroyed', this.lost)
    target.signal.addEventListener('abort', this.close, { once: true })
  }

  private readonly forward = (
    _event: Electron.Event,
    method: string,
    params: object,
    sessionId: string,
  ) => {
    if (this.closed || !this.announced || (sessionId && !this.frameParents.has(sessionId))) return
    if (!this.valid()) {
      this.close()
      return
    }
    if (method === 'Page.javascriptDialogClosed') this.dialogs?.closed()
    const parent = sessionId || 'view'
    const { sessionId: child, targetInfo } = params as {
      sessionId?: string
      targetInfo?: { type?: string }
    }
    if (method === 'Target.attachedToTarget') {
      if (
        !child ||
        child === 'view' ||
        targetInfo?.type !== 'iframe' ||
        this.frameParents.has(child)
      )
        return
      this.frameParents.set(child, parent)
    } else if (method === 'Target.detachedFromTarget') {
      if (!child || this.frameParents.get(child) !== parent) return
      this.forgetFrame(child)
    } else if (method.startsWith('Target.')) return
    this.onmessage?.({ sessionId: parent, method, params })
  }

  private forgetFrame(id: string) {
    this.frameParents.delete(id)
    for (const [child, parent] of this.frameParents) {
      if (parent === id) this.forgetFrame(child)
    }
  }

  get ownedListeners(): number {
    return (
      Number(this.debugger.listeners('message').includes(this.forward)) +
      Number(this.debugger.listeners('detach').includes(this.lost))
    )
  }

  private readonly lost = () => {
    this.dispose(false)
  }

  readonly close = () => this.dispose(true)

  private dispose(detach: boolean) {
    if (this.closed) return
    this.closed = true
    this.unregister()
    this.frameParents.clear()
    const { contents, signal } = this.target
    signal.removeEventListener('abort', this.close)
    contents.removeListener('destroyed', this.lost)
    this.debugger.removeListener('message', this.forward)
    this.debugger.removeListener('detach', this.lost)
    try {
      this.dialogs?.dispose()
      this.dialogs = undefined
      if (detach && !contents.isDestroyed() && this.debugger.isAttached()) this.debugger.detach()
    } finally {
      try {
        this.releaseRendering()
      } finally {
        this.onclose?.()
      }
    }
  }

  valid(): boolean {
    const { contents, signal, isCurrent } = this.target
    try {
      return (
        !this.closed &&
        !signal.aborted &&
        !contents.isDestroyed() &&
        this.debugger.isAttached() &&
        isCurrent()
      )
    } catch {
      return false
    }
  }

  assertCurrent(): void {
    if (!this.valid() || this.target.contents.getOrCreateDevToolsTargetId() !== this.targetId) {
      this.close()
      throw new Error('绑定的网页或任务已失效')
    }
  }

  send(command: ProtocolCommand): void {
    // Playwright registers its response callback after send returns.
    queueMicrotask(async () => {
      const { id, sessionId } = command
      // Cancellation may precede Playwright installing its onclose callback.
      if (this.closed) {
        this.onclose?.()
        return
      }
      try {
        this.assertCurrent()
        const result = await this.dispatch(command)
        this.assertCurrent()
        this.onmessage?.({ id, sessionId, result })
      } catch (error) {
        if (!this.closed)
          this.onmessage?.({
            id,
            sessionId,
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : '单页调试命令失败',
            },
          })
      }
    })
  }

  private async dispatch({ method, params = {}, sessionId }: ProtocolCommand): Promise<unknown> {
    if (!sessionId) {
      if (method === 'Browser.getVersion') return this.debugger.sendCommand(method)
      if (
        method === 'Target.getTargetInfo' ||
        (method === 'Target.setAutoAttach' && !this.announced)
      ) {
        const { targetInfo } = await this.debugger.sendCommand('Target.getTargetInfo')
        this.assertCurrent()
        if (targetInfo.targetId !== this.targetId || targetInfo.type !== 'page')
          throw new Error('网页目标不匹配')
        if (method === 'Target.getTargetInfo') return { targetInfo }
        this.announced = true
        this.onmessage?.({
          method: 'Target.attachedToTarget',
          params: { sessionId: 'view', targetInfo, waitingForDebugger: false },
        })
        return {}
      }
    } else if (this.announced && (sessionId === 'view' || this.frameParents.has(sessionId))) {
      const child = sessionId === 'view' ? undefined : sessionId
      if (method === 'Target.setAutoAttach') {
        // Chromium enforces the parent relationship. Never suspend unhandled targets.
        return this.debugger.sendCommand(
          method,
          {
            autoAttach: true,
            flatten: true,
            waitForDebuggerOnStart: false,
            filter: [{ type: 'iframe' }, { exclude: true }],
          },
          child,
        )
      }
      // Keep Basic/proxy authentication with the native login handler.
      if (method === 'Fetch.enable')
        return this.debugger.sendCommand(method, { ...params, handleAuthRequests: false }, child)
      if (PAGE_COMMANDS.has(method)) return this.debugger.sendCommand(method, params, child)
    }
    throw new Error('单页连接不支持 ' + method)
  }
}

/** One instance per authorized task and WebContents. A released instance is terminal. */
export class PlaywrightViewConnection {
  private pending?: Promise<Page>
  private transport?: SingleViewTransport
  private browser?: Browser
  private closing?: Promise<void>
  private readonly released = new AbortController()

  constructor(
    private readonly target: PlaywrightViewTarget,
    private readonly awaitingDialog?: (page: Page) => boolean,
  ) {}

  returnForegroundDialogToUser() {
    this.transport?.dialogs?.returnForegroundToUser()
  }

  get debuggerListeners(): number {
    return this.transport?.ownedListeners ?? 0
  }

  // Electron detach is synchronous. Playwright can deliver Page.close later.
  get current(): boolean {
    return this.transport?.valid() === true
  }

  get backgroundDialogPending(): boolean {
    return this.transport?.dialogs?.pending === true
  }

  acquire(): Promise<Page> {
    if (this.closing || this.target.signal.aborted)
      return Promise.reject(new Error('网页连接已释放'))
    if (this.pending && this.transport) {
      try {
        this.transport.assertCurrent()
      } catch (e) {
        return Promise.reject(e)
      }
    }
    this.pending ??= this.open()
    return this.pending
  }

  private async open(): Promise<Page> {
    const { contents, signal, isCurrent } = this.target
    if (signal.aborted || contents.isDestroyed() || !isCurrent())
      throw new Error('未获当前网页授权')
    // A zoom reset or full-page capture can already be using the native debugger.
    // Await only Studio-owned work. Do not wait for, or steal, an external owner.
    if (pendingDebuggerAccess(contents.debugger)) {
      const deadline = AbortSignal.any([signal, this.released.signal, AbortSignal.timeout(5000)])
      let cancel!: () => void
      const interrupted = new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('等待原生网页操作超时或授权已失效'))
        deadline.addEventListener('abort', cancel, { once: true })
      })
      try {
        while (pendingDebuggerAccess(contents.debugger)) {
          const job = pendingDebuggerAccess(contents.debugger)!
          await Promise.race([job.catch(() => undefined), interrupted])
          if (deadline.aborted || contents.isDestroyed() || !isCurrent())
            throw new Error('网页授权已失效')
        }
      } finally {
        deadline.removeEventListener('abort', cancel)
      }
    }
    const connect = createViewConnector()
    const transport = new SingleViewTransport(this.target)
    this.transport = transport
    let timeout: NodeJS.Timeout | undefined
    try {
      const browser = await Promise.race([
        connect(transport),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('按需连接网页超时')), 5000)
        }),
      ])
      this.browser = browser
      transport.assertCurrent()
      const pages = browser.contexts().flatMap((context) => context.pages())
      if (pages.length !== 1 || pages[0].isClosed()) throw new Error('未取得唯一目标页')
      const { isBackgroundTask } = this.target
      if (isBackgroundTask)
        transport.dialogs = scopeViewDialogs(
          contents,
          () => transport.valid() && isBackgroundTask(),
          () => transport.valid() && this.awaitingDialog?.(pages[0]) === true,
        )
      return pages[0]
    } catch (e) {
      transport.close()
      throw e
    } finally {
      clearTimeout(timeout)
    }
  }

  release(): Promise<void> {
    if (!this.closing) this.closing = this.dispose()
    return this.closing
  }

  private async dispose(): Promise<void> {
    this.released.abort()
    this.transport?.close()
    await this.pending?.catch(() => undefined)
    // A pre-launched Browser is borrowed. Closing its transport must leave the View alive.
    const browser = this.browser
    if (!browser?.isConnected()) return
    await new Promise<void>((resolve, reject) => {
      const disconnected = () => {
        clearTimeout(timeout)
        resolve()
      }
      const timeout = setTimeout(() => {
        browser.off('disconnected', disconnected)
        reject(new Error('等待 Playwright 释放网页超时'))
      }, 5000)
      browser.once('disconnected', disconnected)
    })
  }
}
