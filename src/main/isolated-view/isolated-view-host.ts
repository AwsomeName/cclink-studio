import { mountPageView } from '../workbench/native-overlay'
import { session, WebContentsView, type BrowserWindow, type Rectangle } from 'electron'
import { randomUUID } from 'node:crypto'
import { installIsolatedImageMenu } from '../browser/browser-context-menu'

export const disableGuestAPIs =
  'for(const key of ["RTCPeerConnection","webkitRTCPeerConnection","WebTransport","open","alert","prompt","confirm"]) Object.defineProperty(window,key,{value:undefined,writable:false,configurable:false})'

export class IsolatedViewSession {
  readonly ses: Electron.Session
  private readonly permissions: NodeJS.Immediate
  private readonly clients = new Map<string, IsolatedViewHost>()
  constructor(
    readonly scheme: string,
    partition: string,
    private errorResponse: (error: unknown) => Response = () => new Response(null, { status: 400 }),
  ) {
    if (partition.startsWith('persist:') || !partition) throw Error('需要隔离内存分区')
    this.ses = session.fromPartition(partition, { cache: false })
    const denyPermissions = () => {
      this.ses.setPermissionRequestHandler((_wc, _p, done) => done(false))
      this.ses.setPermissionCheckHandler(() => false)
    }
    // Studio installs its default media policy on session creation and again next tick.
    denyPermissions()
    this.permissions = setImmediate(denyPermissions)
    this.ses.on('will-download', this.prevent)
    this.ses.webRequest.onBeforeRequest((details, done) => {
      const url = URL.parse(details.url)
      if (!url) return done({ cancel: true })
      const client = this.clients.get(url.host)
      done({
        cancel:
          url.protocol !== scheme + ':' ||
          !client ||
          client.view.webContents.isDestroyed() ||
          details.webContentsId !== client.view.webContents.id,
      })
    })
    this.ses.protocol.handle(scheme, async (req) => {
      try {
        const client = this.clients.get(new URL(req.url).host)
        if (client) return await client.serve(req)
      } catch (error) {
        return this.errorResponse(error)
      }
      return new Response(null, { status: 403 })
    })
  }
  private prevent = (event: Electron.Event) => event.preventDefault()

  register(client: IsolatedViewHost) {
    const key = randomUUID()
    this.clients.set(key, client)
    return { origin: this.scheme + '://' + key, unregister: () => this.clients.delete(key) }
  }
  dispose() {
    for (const client of this.clients.values()) client.close()
    this.ses.protocol.unhandle(this.scheme)
    this.ses.webRequest.onBeforeRequest(null)
    this.ses.removeListener('will-download', this.prevent)
    clearImmediate(this.permissions)
    this.ses.setPermissionRequestHandler(null)
    this.ses.setPermissionCheckHandler(null)
  }
}

export abstract class IsolatedViewHost {
  readonly view: WebContentsView

  readonly origin: string
  private unregister: () => void
  abstract serve(req: Request): Promise<Response>
  get visible() {
    return this.mounted && !this.closed
  }
  failed = false
  protected closed = false
  protected mounted = false
  protected ready?: (ok: boolean) => void

  constructor(
    private win: BrowserWindow,
    session: IsolatedViewSession,
    private valid: () => boolean,
    preload?: string,
    private onFailure?: () => void,
  ) {
    this.view = new WebContentsView({
      webPreferences: {
        session: session.ses,
        preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        disableDialogs: true,
        webSecurity: true,
        webgl: false,
        devTools: false,
        backgroundThrottling: false,
      },
    })
    const { origin, unregister } = session.register(this)
    this.origin = origin
    this.unregister = unregister
    win.once('closed', this.onClosed)
    const wc = this.view.webContents
    installIsolatedImageMenu(this.win, wc, () => this.mounted && !this.closed && this.valid())
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.on('will-frame-navigate', (e) => e.preventDefault())
    wc.on('will-attach-webview', (e) => e.preventDefault())
    wc.on('render-process-gone', () => this.fail())
    wc.on('unresponsive', () => this.fail())
  }
  private onClosed = () => this.close()
  protected fail() {
    if (this.closed) return
    this.failed = true
    this.onFailure?.()
    this.ready?.(false)
    this.close()
  }
  async start(entry: string, failure: Error, timeout = 6000) {
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeout)
      this.ready = (value) => {
        clearTimeout(timer)
        resolve(value)
      }
      void this.view.webContents.loadURL(this.origin + '/' + entry).catch(() => this.ready?.(false))
    })
    if (!ok || this.closed) throw failure
  }
  show(rect: Rectangle | null): void {
    if (this.closed || this.win.isDestroyed()) return
    if (!rect || !this.valid()) {
      if (this.mounted) this.win.contentView.removeChildView(this.view)
      this.mounted = false
      return
    }
    const scale = this.win.webContents.getZoomFactor()
    const { width, height } = this.win.getContentBounds()
    const x = Math.round(rect.x * scale),
      y = Math.round(rect.y * scale)
    const w = Math.min(width - x, Math.round(rect.width * scale)),
      h = Math.min(height - y, Math.round(rect.height * scale))
    if (y < 40 || w < 1 || h < 1) return this.show(null)
    this.view.setBounds({ x, y, width: w, height: h })
    if (!this.mounted) mountPageView(this.win, this.view)
    this.mounted = true
  }
  close() {
    if (this.closed) return
    this.show(null)
    this.closed = true
    this.ready?.(false)
    this.win.off('closed', this.onClosed)
    this.unregister()
    if (!this.view.webContents.isDestroyed())
      this.view.webContents.close({ waitForBeforeUnload: false })
  }
}
