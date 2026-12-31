import { session, type WebContents } from 'electron'
import { CookieJar } from 'tough-cookie'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createConnection, type Socket } from 'node:net'
import { request as send } from 'node:http'
import { Readable } from 'node:stream'
import { once } from 'node:events'
import { isRegisteredSite } from '../../shared/registered-application'

// Keep the restriction through loading, redirects and disconnected pages, even without a URL.
const localSiteContents = new WeakSet<WebContents>()
export function isLocalSiteContents(contents: WebContents): boolean {
  return localSiteContents.has(contents) || isRegisteredSite(contents.getURL())
}

export interface LocalSiteTarget {
  root: string
  cookies?: true
  instanceNonce?: string
  onAttach?: (wc: WebContents) => () => void
  stopped?: AbortSignal
  pid: number
  port: number
  valid: () => boolean
  verify: () => Promise<void>
}
const run = promisify(execFile)
const host = '127.0.0.1'
const disconnected = () =>
  new Response('后台连接已失效，请关闭此页后从「应用」重新连接。', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })

// An established TCP peer cannot be swapped by rebinding the listening port.
// Send no request bytes before the registered process owns this exact connection.
export async function verifyPeer(socket: Socket, target: LocalSiteTarget) {
  const localPort = socket.localPort
  const { stdout } = await run(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(target.pid), '-iTCP', '-sTCP:ESTABLISHED', '-Fn'],
    { timeout: 3000 },
  )
  if (
    !localPort ||
    socket.destroyed ||
    !target.valid() ||
    !stdout.split('\n').includes('n' + host + ':' + target.port + '->' + host + ':' + localPort)
  )
    throw Error('服务连接已变化')
}
// Frameworks also redirect with relative or absolute loopback addresses. Keep them in this view.
function redirect(location: string | undefined, url: URL, port?: number) {
  if (!location) return
  const base = 'http://' + host + ':' + port
  let to: URL
  try {
    to = new URL(location, base + url.pathname + url.search)
  } catch {
    return
  }
  if (to.origin === base || to.origin === 'http://localhost:' + port)
    return url.origin + to.pathname + to.search + to.hash
}
async function forward(
  req: Request,
  url: URL,
  socket: Socket,
  nonce?: string,
  jar?: CookieJar,
): Promise<Response> {
  const headers: Record<string, string> = { connection: 'close' }
  if (jar) {
    const cookie = jar.getCookieStringSync(url.href)
    if (cookie) headers.cookie = cookie
  }
  // Login pages commonly carry CSRF tokens in custom headers.
  if (jar)
    req.headers.forEach((value, name) => {
      if (name.startsWith('x-')) headers[name] = value
    })
  if (nonce) headers['x-studio-instance'] = nonce
  for (const name of ['accept', 'content-type', 'authorization', 'range']) {
    const value = req.headers.get(name)
    if (value) headers[name] = value
  }
  return new Promise((resolve, reject) => {
    const out = send(
      {
        host,
        port: socket.remotePort,
        method: req.method,
        path: url.pathname + url.search,
        headers,
        createConnection: () => socket,
        signal: req.signal,
      },
      (res) => {
        const status = res.statusCode ?? 502
        const head = new Headers({
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        })
        if (jar) {
          for (const value of res.headers['set-cookie'] ?? [])
            jar.setCookieSync(value, url.href, { ignoreError: true })
          const location = redirect(res.headers.location, url, socket.remotePort)
          if (location) head.set('location', location)
        }
        for (const name of [
          'content-type',
          'content-security-policy',
          'content-disposition',
          'content-range',
          'accept-ranges',
        ]) {
          const value = res.headers[name]
          if (typeof value === 'string') head.set(name, value)
        }
        if (req.method === 'HEAD' || [204, 205, 304].includes(status)) {
          res.resume()
          resolve(new Response(null, { status, headers: head }))
        } else
          resolve(
            new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
              status,
              headers: head,
            }),
          )
      },
    )
    out.once('error', reject)
    if (req.body) {
      const input = Readable.fromWeb(req.body as import('node:stream/web').ReadableStream)
      input.once('error', (error) => out.destroy(error))
      out.once('close', () => input.destroy())
      input.pipe(out)
    } else out.end()
  })
}

export class LocalSites {
  private pending = new Map<string, { target: LocalSiteTarget; timer: NodeJS.Timeout }>()
  grant(target: LocalSiteTarget) {
    const origin = 'https://studio-local-' + randomUUID().replaceAll('-', '') + '.invalid'
    const timer = setTimeout(() => this.pending.delete(origin), 30000)
    this.pending.set(origin, { target, timer })
    return origin + '/'
  }
  dispose() {
    for (const { timer } of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
  }
  take(url: string | undefined, workspaceKey: string | null) {
    if (!url || !isRegisteredSite(url)) return
    const origin = new URL(url).origin
    const grant = this.pending.get(origin)
    if (grant) {
      clearTimeout(grant.timer)
      this.pending.delete(origin)
    }
    const target = grant?.target
    const ses = session.fromPartition('local-site-' + randomUUID(), { cache: false })
    const jar = target?.cookies ? new CookieJar() : undefined
    const sockets = new Set<Socket>()
    // Share only the in-flight deployment check. Every socket still needs its own peer check.
    let checking: Promise<void> | undefined
    let closed = false
    const allowed = () => !closed && target?.root === workspaceKey && target.valid()
    ses.setPermissionRequestHandler((_wc, _permission, done) => done(false))
    ses.setPermissionCheckHandler(() => false)
    ses.webRequest.onBeforeRequest((details, done) => {
      done({
        cancel:
          !details.url.startsWith(origin + '/') && !details.url.startsWith('blob:' + origin + '/'),
      })
    })
    ses.protocol.handle('https', async (req) => {
      if (!target || !allowed() || !req.url.startsWith(origin + '/')) return disconnected()
      const socket = createConnection({ host, port: target.port })
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      socket.on('error', () => socket.destroy())
      socket.setTimeout(60000, () => socket.destroy())
      try {
        await once(socket, 'connect', { signal: AbortSignal.timeout(4000) })
        checking ??= target.verify().finally(() => {
          checking = undefined
        })
        await Promise.all([checking, verifyPeer(socket, target)])
        if (!allowed() || socket.destroyed || req.signal.aborted) throw Error('后台已断开')
        return await forward(req, new URL(req.url), socket, target.instanceNonce, jar)
      } catch {
        socket.destroy()
        return disconnected()
      }
    })
    let detach: (() => void) | undefined
    return {
      session: ses,
      attach(wc: WebContents) {
        localSiteContents.add(wc)
        const disconnect = () => {
          for (const socket of sockets) socket.destroy()
          if (!closed && !wc.isDestroyed()) {
            // Replace the old admin frame with the local disconnected response.
            void wc.loadURL(origin + '/').catch(() => {})
            void ses.clearStorageData().catch(() => {})
          }
        }
        target?.stopped?.addEventListener('abort', disconnect, { once: true })
        const unbind = target?.onAttach?.(wc)
        detach = () => {
          unbind?.()
          target?.stopped?.removeEventListener('abort', disconnect)
        }
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        wc.on('will-navigate', (e, url) => {
          if (!url.startsWith(origin + '/')) e.preventDefault()
        })
      },
      dispose() {
        closed = true
        jar?.removeAllCookiesSync()
        detach?.()
        for (const socket of sockets) socket.destroy()
        ses.protocol.unhandle('https')
        void ses.clearStorageData().catch(() => undefined)
      },
    }
  }
}
