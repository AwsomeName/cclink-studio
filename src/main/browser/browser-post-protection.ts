import type { Session } from 'electron'

type Request = Pick<
  Electron.OnBeforeSendHeadersListenerDetails,
  'id' | 'method' | 'webContentsId' | 'resourceType' | 'url'
>
type Owner = {
  matches: (url: string) => boolean
  signal: AbortSignal
  isCurrent: () => boolean
  failed: () => void
}
type Protection = Owner & { blocked: boolean }
type Pending = { owner: Protection; finish: (send: boolean) => void }
const WAIT_MS = 5000

/** One coordinator per on-demand browser Session, using the existing WebRequest listeners.
 * Chromium can retry a POST below WebRequest when a reused socket closes before headers.
 * Never drain a pool with another observed request in flight. No URL, headers or body
 * are used as identity or copied to another transport. */
export class BrowserPostProtection {
  private readonly active = new Map<number, Protection | undefined>()
  private readonly owners = new Map<number, Protection>()
  private readonly pending = new Map<number, Pending>()
  private readonly deferred = new Map<number, () => void>()
  private closing = false

  constructor(private readonly session: Session) {}

  protect(id: number, options: Owner) {
    const owner = { ...options, blocked: false }
    if (owner.signal.aborted || !owner.isCurrent() || this.owners.has(id))
      throw new Error('提交页面授权已失效或已有提交')
    this.owners.set(id, owner)
    const release = () => {
      if (this.owners.get(id) !== owner) return
      this.owners.delete(id)
      for (const [requestId, activeOwner] of this.active) {
        if (activeOwner === owner) this.active.set(requestId, undefined)
      }
      owner.signal.removeEventListener('abort', release)
      for (const request of this.pending.values()) {
        if (request.owner === owner) request.finish(false)
      }
    }
    owner.signal.addEventListener('abort', release, { once: true })
    return release
  }

  beforeSend(request: Request, respond: (send: boolean) => void) {
    const { id, webContentsId, method, resourceType } = request
    const candidate =
      method === 'POST' && webContentsId && ['xhr', 'mainFrame', 'subFrame'].includes(resourceType)
        ? this.owners.get(webContentsId)
        : undefined
    const owner = candidate?.matches(request.url) ? candidate : undefined
    const send = () => {
      this.active.set(id, owner)
      respond(true)
    }
    if (!owner) {
      if (this.closing) this.deferred.set(id, send)
      else send()
      return
    }
    if (owner.blocked) return respond(false)
    const timer = setTimeout(() => finish(false), WAIT_MS)
    const finish = (allowed: boolean) => {
      if (this.pending.get(id)?.finish !== finish) return
      this.pending.delete(id)
      clearTimeout(timer)
      if (allowed && !owner.blocked && !owner.signal.aborted && owner.isCurrent()) send()
      else {
        respond(false)
        this.block(owner)
      }
    }
    this.pending.set(id, { owner, finish })
    this.drain()
  }

  private block(owner: Protection) {
    if (owner.blocked) return
    owner.blocked = true
    owner.failed()
    for (const request of this.pending.values()) {
      if (request.owner === owner) request.finish(false)
    }
  }

  settled(id: number, failed = false) {
    const owner = this.active.get(id)
    this.active.delete(id)
    // Stop even a page-initiated retry queued before the failure reaches the renderer.
    if (failed && owner && !owner.signal.aborted && owner.isCurrent()) this.block(owner)
    this.deferred.delete(id)
    this.pending.get(id)?.finish(false)
    this.drain()
  }

  private drain() {
    if (this.closing || this.active.size) return
    const next = this.pending.values().next().value
    if (!next) return
    this.closing = true
    void this.freshConnection(next).finally(() => {
      this.closing = false
      for (const send of this.deferred.values()) send()
      this.deferred.clear()
      this.drain()
    })
  }

  private async freshConnection(next: Pending) {
    if (next.owner.signal.aborted || !next.owner.isCurrent()) return next.finish(false)
    // A stalled native call must not indefinitely block ordinary traffic.
    let timeout: ReturnType<typeof setTimeout> | undefined
    let closed = false
    try {
      closed = await Promise.race([
        this.session.closeAllConnections().then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), WAIT_MS)
        }),
      ])
    } catch {
      // Never send the protected request on a possibly reused connection.
    } finally {
      clearTimeout(timeout)
    }
    next.finish(closed)
  }
}
