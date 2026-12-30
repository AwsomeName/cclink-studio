import { mountPageView } from '../workbench/native-overlay'
import { isDeepStrictEqual } from 'node:util'
import { BrowserWindow, session, WebContentsView, type WebContents, type Rectangle } from 'electron'
import {
  DOCUMENT_SCHEME,
  type DocumentPreviewRequest,
  type DocumentPreviewResult,
} from '../../shared/ipc/remote'
import type { RemoteProviderResolver } from '../remote/remote-provider-ipc'
import { collectDocument } from '../remote/document-assets'

type Snapshot = Awaited<ReturnType<typeof collectDocument>>
interface Guest {
  owner: WebContents
  win: BrowserWindow
  origin: string
  view?: WebContentsView
  snapshot?: Snapshot
  mounted: boolean
  close: () => void
  check: () => Promise<boolean>
  checkAssets: () => Promise<'unchanged' | 'changed'>
}
const policy = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  'sandbox allow-scripts allow-forms',
  "script-src 'unsafe-inline' " + DOCUMENT_SCHEME + ':',
  "style-src 'unsafe-inline' " + DOCUMENT_SCHEME + ':',
  'img-src data: ' + DOCUMENT_SCHEME + ':',
  'font-src data: ' + DOCUMENT_SCHEME + ':',
  "webrtc 'block'",
].join('; ')

function serve(snapshot: Snapshot, url: URL): Response {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Referrer-Policy': 'no-referrer',
  }
  // Chromium preserves literal '+' and '@' while the manifest percent-encodes each segment.
  // Canonicalize within each segment only. Encoded separators cannot change the path.
  let route: string
  try {
    route = url.pathname
      .split('/')
      .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
      .join('/')
  } catch {
    return new Response(null, { status: 400 })
  }
  if (route === snapshot.route) {
    const prelude =
      '<meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><script>for(const k of ["RTCPeerConnection","webkitRTCPeerConnection","WebTransport","open","showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false})</script>'
    return new Response(
      '<!doctype html>' + prelude + snapshot.root.replace(/^\s*<!doctype\s+html\s*>/i, ''),
      {
        headers: {
          ...headers,
          'Content-Type': 'text/html;charset=UTF-8',
          'Content-Security-Policy': policy,
        },
      },
    )
  }
  const asset = snapshot.assets.get(route)
  return asset
    ? new Response(new Uint8Array(asset.data), {
        headers: { ...headers, 'Content-Type': asset.type },
      })
    : new Response(null, { status: 404 })
}

/** BrowserManager owns the native documents. No host preload, local file URL, account or live filesystem. */
export class DocumentViews {
  private guests = new Map<string, Guest>()
  private partition?: Electron.Session
  private denyTimer?: NodeJS.Immediate
  private denyDownload = (e: Electron.Event) => e.preventDefault()
  private getSession() {
    if (this.partition) return this.partition
    const ses = session.fromPartition('studio-offline-documents', { cache: false })
    const deny = () => {
      ses.setPermissionCheckHandler(() => false)
      ses.setPermissionRequestHandler((_wc, _name, done) => done(false))
    }
    deny()
    this.denyTimer = setImmediate(deny)
    ses.on('will-download', this.denyDownload)
    ses.webRequest.onBeforeRequest((details, done) => {
      const url = new URL(details.url)
      const guest = this.guests.get(url.hostname)
      done({
        cancel:
          url.protocol !== DOCUMENT_SCHEME + ':' ||
          !guest?.view ||
          guest.view.webContents.id !== details.webContentsId ||
          details.method !== 'GET',
      })
    })
    ses.protocol.handle(DOCUMENT_SCHEME, (req) => {
      const url = new URL(req.url)
      const guest = this.guests.get(url.hostname)
      return guest?.snapshot && req.method === 'GET'
        ? serve(guest.snapshot, url)
        : new Response(null, { status: 403 })
    })
    this.partition = ses
    return ses
  }
  async control(
    owner: WebContents,
    request: DocumentPreviewRequest,
    resolve: RemoteProviderResolver,
  ): Promise<DocumentPreviewResult> {
    const { id } = request
    const existing = this.guests.get(id)
    if (request.action !== 'open') {
      if (!existing || existing.owner !== owner)
        return { ok: false, message: '预览已关闭，请重新读取' }
      if (request.action === 'close') existing.close()
      else if (request.action === 'bounds') this.place(existing, request.rect)
      else if (!(await existing.check().catch(() => false))) {
        existing.close()
        return { ok: false, message: '设备离线或文件服务不可用，预览已停止' }
      } else if (request.assets) {
        const assets = await existing.checkAssets().catch(() => 'unavailable' as const)
        if (this.guests.get(id) !== existing)
          return { ok: false, message: '预览已关闭，请重新读取' }
        return { ok: true, assets }
      }
      return { ok: true }
    }
    const { ref, path, text } = request
    const win = BrowserWindow.fromWebContents(owner)
    const provider = resolve(ref.transport)
    if (!win || !provider || existing || this.guests.size >= 8)
      return { ok: false, message: '隔离视图不可用，请关闭其他预览后重试' }
    const active = () => this.guests.get(id) === guest && !owner.isDestroyed() && !win.isDestroyed()
    const close = () => {
      if (this.guests.get(id) !== guest) return
      this.guests.delete(id)
      owner.removeListener('destroyed', close)
      owner.removeListener('render-process-gone', close)
      owner.removeListener('did-start-navigation', navigate)
      this.place(guest, null)
      const wc = guest.view?.webContents
      if (wc && !wc.isDestroyed()) wc.close()
      guest.snapshot = undefined
    }
    const navigate = (
      event: Electron.Event & { isMainFrame: boolean; isSameDocument: boolean },
    ) => {
      if (event.isMainFrame && !event.isSameDocument) close()
    }
    const guest: Guest = {
      owner,
      win,
      origin: DOCUMENT_SCHEME + '://' + id,
      mounted: false,
      close,
      check: async () => {
        if (!active() || resolve(ref.transport) !== provider) return false
        const status = await provider.getStatus(ref)
        return active() && status.state === 'online' && status.capabilities.file.read
      },
      // Only recovery checks revisit dependencies. The normal heartbeat stays permission-only.
      checkAssets: async () => {
        const snapshot = guest.snapshot
        if (!snapshot || (!snapshot.assets.size && !snapshot.missing.length)) return 'unchanged'
        const next = await collectDocument(provider, ref, path, text, active, snapshot.assets)
        return isDeepStrictEqual(snapshot, next) ? 'unchanged' : 'changed'
      },
    }
    this.guests.set(id, guest)
    owner.once('destroyed', close)
    owner.once('render-process-gone', close)
    owner.on('did-start-navigation', navigate)
    let deadline: NodeJS.Timeout | undefined
    const expired = new Promise<never>((_resolve, reject) => {
      deadline = setTimeout(() => reject(Error('预览超时')), 30000)
    })
    try {
      if (!(await Promise.race([guest.check(), expired]))) throw Error()
      const snapshot = await Promise.race([
        collectDocument(provider, ref, path, text, active),
        expired,
      ])
      if (!active()) throw Error()
      guest.snapshot = snapshot
      const view = new WebContentsView({
        webPreferences: {
          session: this.getSession(),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          webgl: false,
          devTools: false,
          disableDialogs: true,
          webviewTag: false,
          disableBlinkFeatures: 'FileSystemAccess,WebBluetooth,WebUSB',
        },
      })
      guest.view = view
      const wc = view.webContents
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-navigate', (e) => e.preventDefault())
      wc.on('will-frame-navigate', (e) => e.preventDefault())
      wc.on('will-attach-webview', (e) => e.preventDefault())
      wc.on('render-process-gone', close)
      wc.on('unresponsive', close)
      wc.once('destroyed', close)
      await Promise.race([wc.loadURL(guest.origin + snapshot.route), expired])
      if (!active()) throw Error()
      return { ok: true, missing: snapshot.missing }
    } catch (error) {
      close()
      return {
        ok: false,
        message:
          error instanceof Error && error.message.startsWith('文件已变化')
            ? error.message
            : '无法安全加载完整网页，请查看源码或重新读取',
      }
    } finally {
      clearTimeout(deadline)
    }
  }
  private place(guest: Guest, rect: Rectangle | null): void {
    const { view, win, owner } = guest
    if (!view || win.isDestroyed()) return
    if (!rect || owner.isDestroyed() || view.webContents.isDestroyed()) {
      if (guest.mounted) win.contentView.removeChildView(view)
      guest.mounted = false
      return
    }
    const scale = owner.getZoomFactor()
    const x = Math.round(rect.x * scale),
      y = Math.round(rect.y * scale)
    const area = win.getContentBounds()
    const width = Math.min(area.width - x, Math.round(rect.width * scale))
    const height = Math.min(area.height - y, Math.round(rect.height * scale))
    if (x < 0 || y < 40 || width < 1 || height < 1) return this.place(guest, null)
    view.setBounds({ x, y, width, height })
    if (!guest.mounted) mountPageView(win, view)
    guest.mounted = true
  }
  dispose() {
    for (const guest of this.guests.values()) guest.close()
    if (!this.partition) return
    clearImmediate(this.denyTimer)
    this.partition.webRequest.onBeforeRequest(null)
    this.partition.protocol.unhandle(DOCUMENT_SCHEME)
    this.partition.removeListener('will-download', this.denyDownload)
    this.partition = undefined
  }
}
