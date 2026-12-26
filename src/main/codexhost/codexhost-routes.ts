import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type {
  CodexHostAddress,
  CodexHostConnectionInput,
  CodexHostRouteAction,
} from '../../shared/compute-slots'
import {
  CodexHostClient,
  CodexHostError,
  CodexHostIdentityError,
  type CodexHostEventCursor,
} from './codexhost-client'
import type { CodexHostConnection, CodexHostConnectionStore } from './codexhost-connection-store'
import { parseCodexHostConnection } from './codexhost-connection-input'
import { parseCodexHostOrigin } from './codexhost-origin'
import { localPeer, networkKey, TrustRequired } from './codexhost-route-lan'
import { checkRoute, type VerifiedRoute } from './codexhost-route-check'
import { writePrivateJson } from './private-json-file'
import { RelayV2Transport } from './relay-v2-transport'

const entry = z
  .object({
    id: z.string().uuid(),
    origin: z.string().min(1).max(512),
    token: z.string().min(16).max(512).optional(),
  })
  .strict()
const file = z
  .object({
    version: z.literal(1),
    primary: z.string(),
    hidden: z.boolean(),
    extras: z.array(entry).max(16),
    trusted: z.record(z.string(), z.string()),
    blocked: z.array(z.string()),
    last: z.record(z.string(), z.string()),
    retry: z.record(z.string(), z.number()),
  })
  .strict()
type Book = z.infer<typeof file>
type Row = z.infer<typeof entry>
type Note = Pick<CodexHostAddress, 'status' | 'detail'>
type Check = { controller: AbortController; done: Promise<void> }
type Live = {
  book: Book
  notes: Map<string, Note>
  active?: CodexHostConnection
  activeBinding?: string
  prepared?: VerifiedRoute & { controller: AbortController }
  job?: Check
  order?: string[]
  lastCheck?: number
  verifiedAt?: number
  failedOrigin?: string
  shortDrop?: boolean
  rejected?: Set<string>
  confirmations?: Map<string, ConfirmRoute>
}
type Watch = {
  cursor: () => CodexHostEventCursor | undefined
  changed: () => void
  online: () => boolean
  limitedUntil: () => number | undefined
}
export type ConfirmRoute = (name: string, addresses: string[], peer?: string) => Promise<boolean>
const isPlainLan = (origin: string) =>
  origin.startsWith('http:') && parseCodexHostOrigin(origin).kind === 'lan'
function label(origin: string) {
  return origin.startsWith('relay-v2:') ? 'Relay v2 · ' + new URL(origin).host : origin
}
function group(origin: string) {
  const kind = parseCodexHostOrigin(origin).kind
  return kind === 'lan' ? 0 : kind === 'tailscale' ? 1 : 2
}
function blank(primary: string): Book {
  return {
    version: 1,
    primary,
    hidden: false,
    extras: [],
    trusted: {},
    blocked: [],
    last: {},
    retry: {},
  }
}
function rows(book: Book): Row[] {
  return [...(book.hidden ? [] : [{ id: 'primary', origin: book.primary }]), ...book.extras]
}
function ordered(book: Book) {
  return rows(book).sort((a, b) => {
    const left = group(a.origin),
      right = group(b.origin)
    return left - right || Number(book.last[right] === b.id) - Number(book.last[left] === a.id)
  })
}

// Owned by the connection store. Existing v1/v2 files stay independently
// readable; route preferences never change the card ID or its pairing.
export class CodexHostRoutes {
  private readonly live = new Map<string, Live>()
  private readonly watches = new Map<string, Watch>()
  private tick?: ReturnType<typeof setInterval>
  private key = ''
  private stopped = false
  private readonly pending = new Set<string>()
  onChange?: (id: string) => void
  constructor(
    private readonly store: CodexHostConnectionStore,
    private readonly directory: string,
    private readonly verify = checkRoute,
    private readonly peer = localPeer,
  ) {}

  private path(id: string) {
    return join(this.directory, 'routes-' + z.string().uuid().parse(id) + '.json')
  }
  private state(base: CodexHostConnection): Live | undefined {
    const cached = this.live.get(base.id)
    if (cached) return cached
    const path = this.path(base.id)
    if (!existsSync(path)) return
    let book: Book
    try {
      book = file.parse(JSON.parse(readFileSync(path, 'utf8')))
      for (const row of book.extras) {
        const { kind, origin } = parseCodexHostOrigin(row.origin)
        if (origin !== row.origin || kind === 'loopback' || (kind === 'relay-v2' && !row.token))
          throw Error()
      }
      if (book.primary !== base.origin) this.rebase(book, base.origin)
    } catch {
      book = blank(base.origin)
      book.hidden = true
    }
    const state: Live = { book, notes: new Map() }
    this.live.set(base.id, state)
    return state
  }

  private save(id: string, book: Book) {
    try {
      writePrivateJson(this.path(id), file.parse(book))
    } catch {
      throw new Error('未能保存连接地址，请检查本地存储')
    }
  }

  private rebase(book: Book, origin: string) {
    book.primary = origin
    book.hidden = false
    book.extras = book.extras.filter((r) => r.origin !== origin)
    delete book.trusted.primary
    book.blocked = book.blocked.filter((k) => k !== 'primary')
    delete book.retry.primary
  }

  reset(id: string, removed = false) {
    this.pending.delete(id)
    const live = this.live.get(id)
    if (live) {
      this.cancel(live)
      this.release(live)
      this.live.delete(id)
    }
    if (removed) {
      if (existsSync(this.path(id))) unlinkSync(this.path(id))
    } else {
      const base = this.store.primary(id)
      if (base && (live || existsSync(this.path(id)))) {
        const book = live?.book ?? this.state(base)!.book
        this.rebase(book, base.origin)
        this.save(id, book)
      }
    }
  }

  resolve(base: CodexHostConnection): CodexHostConnection {
    const live = this.state(base)
    if (!live) return base
    return live.active ? { ...live.active, name: base.name } : { ...base, routePending: true }
  }

  includes(base: CodexHostConnection, origin: string) {
    return (
      base.origin === origin || !!this.state(base)?.book.extras.some((r) => r.origin === origin)
    )
  }

  /** Whether `origin` is the persisted primary or a non-blocked extra route of this machine. */
  isKnownRoute(base: CodexHostConnection, origin: string) {
    if (base.origin === origin) return true
    const book = this.state(base)?.book
    return !!book?.extras.some((r) => r.origin === origin && !book.blocked.includes(r.id))
  }

  summary(base: CodexHostConnection): CodexHostAddress[] | undefined {
    if (parseCodexHostOrigin(base.origin).kind === 'loopback') return
    const live = this.state(base)
    const book = live?.book ?? blank(base.origin)
    const list = ordered(book)
    const order = live?.order
    if (order) list.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    return list.map(({ id, origin }) => {
      let note: Note = live?.notes.get(id) ?? {
        status: 'pending',
        detail: live?.active ? '备用' : '待核验',
      }
      if (book.blocked.includes(id)) note = { status: 'blocked', detail: '主机身份不符，已隔离' }
      else if (book.retry[id] > Date.now())
        note = {
          status: 'limited',
          detail: '限流至 ' + new Date(book.retry[id]).toLocaleTimeString(),
        }
      else if (live?.active?.origin === origin)
        note = { status: 'selected', detail: '已核验 · 当前地址' }
      else if (!live) note = { status: 'pending', detail: '原配对地址' }
      return { id, address: label(origin), kind: parseCodexHostOrigin(origin).kind, ...note }
    })
  }

  async edit(
    action: CodexHostRouteAction,
    confirm: ConfirmRoute,
    input?: CodexHostConnectionInput,
  ) {
    const id = action.nodeId.slice('codexhost:'.length)
    const base = this.store.primary(id)
    if (!base || parseCodexHostOrigin(base.origin).kind === 'loopback')
      throw new Error('请选择已配对的远程主机')
    const previous = this.state(base)
    const source = previous?.book
    const book = structuredClone(source ?? blank(base.origin))
    const consent = new Set<string>()
    if (action.action === 'add' || action.action === 'link') {
      const inputs = action.action === 'add' ? action.addresses : [null]
      const added: Row[] = []
      for (const address of inputs) {
        const parsed = address === null && input ? parseCodexHostConnection(input) : undefined
        if (parsed && !parsed.ok) throw new Error(parsed.message)
        if (!parsed && (!address || !/^https?:\/\//i.test(address)))
          throw new Error('请填写 http:// 或 https:// 地址，完整登录链接请单独粘贴')
        const { origin, kind } = parseCodexHostOrigin(parsed?.origin ?? address!)
        if (kind === 'loopback' || /^https?:\/\/(?:0\.|\[::(?:ffff:|\]))/i.test(origin))
          throw new Error('不能添加本机地址')
        if (!parsed && base.origin.startsWith('relay-v2:'))
          throw new Error('Relay v2 密钥不能用于其他地址，请粘贴该地址的完整登录链接')
        if (
          added.some((r) => r.origin === origin) ||
          book.extras.some((r) => r.origin === origin) ||
          (origin === base.origin && !book.hidden) ||
          this.store.otherOwner(id, origin)
        )
          throw new Error('地址重复或已属于另一台主机')
        const row = {
          id: origin === base.origin ? 'primary' : randomUUID(),
          origin,
          ...(parsed ? { token: parsed.token } : {}),
        }
        if (row.id === 'primary' && parsed && parsed.token !== base.token)
          throw new Error('请通过更新连接更换原凭据')
        added.push(row)
      }
      if (added.length + rows(book).length > 16) throw new Error('每台主机最多保存 16 条地址')
      if (
        !(await confirm(
          base.name,
          added.map((row) => label(row.origin)),
        ))
      )
        throw new Error('已取消添加')
      for (const row of added) {
        if (this.store.otherOwner(id, row.origin)) throw new Error('地址已经属于另一台主机')
        if (row.id === 'primary') book.hidden = false
        else book.extras.push(row)
        consent.add(row.id)
      }
    } else if (action.action !== 'check') {
      const target = rows(book).find((r) => r.id === action.addressId)
      if (!target) throw new Error('地址已移除')
      if (action.action === 'remove') {
        if (target.id === 'primary') book.hidden = true
        else book.extras = book.extras.filter((r) => r !== target)
        delete book.trusted[target.id]
        book.blocked = book.blocked.filter((k) => k !== target.id)
      } else {
        if (!isPlainLan(target.origin)) throw new Error('该地址不需要局域网确认')
        delete book.trusted[target.id]
        consent.add(target.id)
      }
    }
    // A concurrent check can record a newly blocked identity or Retry-After
    // while the native confirmation is open. Never roll that evidence back.
    if (source && (action.action === 'add' || action.action === 'link')) {
      book.blocked = source.blocked
      book.retry = source.retry
      book.trusted = source.trusted
      book.last = source.last
    }
    const current = this.store.primary(id)
    if (
      this.stopped ||
      current?.origin !== base.origin ||
      current.token !== base.token ||
      this.state(current)?.book !== source
    )
      throw new Error('连接已变化，请重新检查')
    const live: Live = previous ?? { book, notes: new Map() }
    const watch = this.watches.get(id)
    // The original stream can enter Retry-After while the user is confirming.
    const limitedUntil = watch?.limitedUntil()
    if (!previous && limitedUntil) book.retry.primary = limitedUntil
    let restart = !previous && watch && !watch.online()
    if (action.action !== 'check' || !previous) {
      this.save(id, book)
      this.cancel(live)
      live.book = book
      this.live.set(id, live)
      if (!previous && watch?.online()) live.active = base
      if (!previous && isPlainLan(base.origin)) consent.add('primary')
      if (live.active && !rows(book).some((r) => r.origin === live.active?.origin)) {
        this.release(live)
        restart = true
      }
    }
    this.onChange?.(id)
    live.confirmations ??= new Map()
    for (const row of rows(book))
      if (consent.has(row.id) && isPlainLan(row.origin)) live.confirmations.set(row.id, confirm)
    if (action.action === 'remove') live.confirmations.delete(action.addressId)
    if (!watch) this.pending.add(id)
    this.monitor()
    void this.check(id, true, action.action === 'check' || action.action === 'trust')
    // A single-address watch may already have stopped on an auth, identity or
    // version error. Join this same check and resume its normal retry loop even
    // when every newly saved address is temporarily unavailable.
    if (restart) watch?.changed()
  }

  replaceExtra(base: CodexHostConnection, origin: string, token: string) {
    const live = this.state(base)
    if (!live) return false
    const book = structuredClone(live.book)
    const target = book.extras.find((row) => row.origin === origin)
    if (!target) return false
    target.token = token
    book.blocked = book.blocked.filter((id) => id !== target.id)
    this.save(base.id, book)
    this.cancel(live)
    live.book = book
    live.notes.delete(target.id)
    live.rejected?.delete(target.id)
    if (live.active?.origin === origin) {
      this.release(live)
      this.watches.get(base.id)?.changed()
    }
    this.onChange?.(base.id)
    void this.check(base.id, true)
    return true
  }

  managed(id: string) {
    return this.live.has(id)
  }

  watch(id: string, watch: Watch) {
    this.pending.delete(id)
    this.watches.set(id, watch)
    if (this.live.has(id)) this.monitor()
  }

  unwatch(id: string) {
    this.watches.delete(id)
    const live = this.live.get(id)
    if (live) {
      this.cancel(live)
      this.release(live)
      live.confirmations?.clear()
      this.onChange?.(id)
    }
    if (!this.watches.size && !this.pending.size) {
      clearInterval(this.tick)
      this.tick = undefined
    }
  }

  private monitor() {
    if (this.tick) return
    this.key = networkKey()
    this.tick = setInterval(() => {
      const key = networkKey()
      const changed = key !== this.key
      this.key = key
      if (changed)
        for (const id of this.pending) {
          this.pending.delete(id)
          this.networkChanged(id)
        }
      if (!this.pending.size && !this.watches.size) {
        clearInterval(this.tick)
        this.tick = undefined
      }
      for (const [id, watch] of this.watches) {
        const live = this.live.get(id)
        if (!live) continue
        if (changed) this.networkChanged(id)
        else if (
          live.active &&
          group(live.active.origin) > 0 &&
          Date.now() - (live.lastCheck ?? 0) > 30000 &&
          rows(live.book).some((row) => group(row.origin) === 0) &&
          watch.online()
        )
          void this.check(id)
      }
    }, 3000)
    this.tick.unref()
  }

  networkChanged(id: string) {
    const live = this.live.get(id)
    if (!live) return
    this.cancel(live)
    void this.check(id, false, true)
  }

  private cancel(live: Live) {
    live.job?.controller.abort()
    live.job = undefined
    for (const [id, note] of live.notes) if (note.status === 'checking') live.notes.delete(id)
  }

  private release(live: Live) {
    live.prepared?.controller.abort()
    live.prepared = undefined
    if (live.active?.origin !== live.book.primary) live.active?.relayTransport?.dispose()
    live.active = undefined
    live.activeBinding = undefined
    live.verifiedAt = undefined
  }

  take(id: string, signal: AbortSignal) {
    const live = this.live.get(id)
    if (!live?.prepared) return
    const prepared = live.prepared
    live.prepared = undefined
    signal.addEventListener('abort', () => prepared.controller.abort(), { once: true })
    return prepared
  }

  disconnected(connection: CodexHostConnection, error?: unknown, shortDrop = false) {
    const live = this.live.get(connection.id)
    if (!live || live.active?.origin !== connection.origin) return
    const row = rows(live.book).find((r) => r.origin === connection.origin)
    this.release(live)
    live.failedOrigin = connection.origin
    live.shortDrop = shortDrop
    if (row)
      try {
        this.failed(connection.id, live, row, error)
      } catch {
        live.notes.set(row.id, { status: 'failed', detail: '未能保存检查状态' })
      }
    this.onChange?.(connection.id)
  }

  private failed(id: string, live: Live, row: Row, error: unknown) {
    const book = live.book
    let note: Note = { status: 'failed', detail: '无法连接' }
    if (error instanceof CodexHostIdentityError) {
      if (!book.blocked.includes(row.id)) book.blocked.push(row.id)
      this.save(id, book)
    } else if (error instanceof TrustRequired) note = { status: 'trust', detail: error.message }
    else if (error instanceof CodexHostError) {
      if (error.code === 'rate-limited') {
        book.retry[row.id] = Date.now() + (error.detail.retryAfterSec ?? 60) * 1000
        this.save(id, book)
      } else if (error.code === 'auth' || error.code === 'local-token-rejected') {
        live.rejected ??= new Set()
        live.rejected.add(row.id)
        note.detail = '授权失效，请更新登录链接'
      } else if (error.code === 'timeout') note.detail = '连接超时'
      else if (error.code === 'not-ready') note.detail = '主机尚未就绪'
    }
    live.notes.set(row.id, note)
  }

  verifiedAt(id: string) {
    return this.live.get(id)?.verifiedAt
  }

  async ensure(id: string) {
    const base = this.store.primary(id)
    if (!base) return
    const live = this.state(base)
    if (!live) return
    if (live.active && (this.watches.has(id) || Date.now() - (live.verifiedAt ?? 0) < 10000)) return
    await this.check(id)
  }

  private async check(id: string, manual = false, recheck = false) {
    const live = this.live.get(id)
    if (!live || this.stopped) return
    if (live.job) return live.job.done
    const controller = new AbortController()
    const done = Promise.resolve()
      .then(async () => {
        if (controller.signal.aborted) return
        const base = this.store.primary(id)
        if (!base) return
        const { book } = live
        const list = ordered(book)
        if (live.failedOrigin) {
          const failed = live.failedOrigin
          // A LAN that says hello then immediately closes can otherwise starve
          // every public alternative. Demote it for just this retry.
          if (!manual && !recheck)
            list.sort(
              (a, b) =>
                (live.shortDrop ? 0 : group(a.origin) - group(b.origin)) ||
                Number(a.origin === failed) - Number(b.origin === failed),
            )
          live.failedOrigin = undefined
          live.shortDrop = undefined
        }
        live.order = list.map((row) => row.id)
        live.lastCheck = Date.now()
        let lost = false
        for (const row of list) {
          if (controller.signal.aborted) return
          if (book.blocked.includes(row.id) || book.retry[row.id] > Date.now()) continue
          if (!base.remoteNodeId && row.id !== 'primary') {
            live.notes.set(row.id, {
              status: 'pending',
              detail: '请先用原地址核实旧配对的主机身份',
            })
            continue
          }
          if (
            !recheck &&
            live.active?.origin === row.origin &&
            this.watches.get(id)?.online() &&
            (!isPlainLan(row.origin) || !!live.active.fetchImpl)
          )
            break
          if (!manual && live.rejected?.has(row.id)) continue
          live.rejected?.delete(row.id)
          const attempt = new AbortController()
          const signal = AbortSignal.any([controller.signal, attempt.signal])
          const kind = parseCodexHostOrigin(row.origin).kind
          let timer = setTimeout(
            () => attempt.abort(),
            kind === 'lan' ? 3000 : kind === 'relay-v2' ? 18000 : 7000,
          )
          let accepted = false
          let transport: RelayV2Transport | undefined
          live.notes.set(row.id, { status: 'checking', detail: '正在检查…' })
          this.onChange?.(id)
          try {
            let checkPeer: CodexHostConnection['checkPeer']
            let verifiedBinding: string | undefined
            if (isPlainLan(row.origin)) {
              const binding = await this.peer(row.origin, signal)
              signal.throwIfAborted()
              if (book.trusted[row.id] !== binding) {
                const confirm = live.confirmations?.get(row.id)
                if (!confirm) throw new TrustRequired('请确认当前局域网设备')
                clearTimeout(timer)
                live.confirmations?.delete(row.id)
                const allow = await confirm(base.name, [row.origin], binding)
                signal.throwIfAborted()
                if (!allow) throw new TrustRequired('等待确认可信设备')
                timer = setTimeout(() => attempt.abort(), 5000)
                book.trusted[row.id] = binding
                this.save(id, book)
              }
              verifiedBinding = binding
              checkPeer = async (guard) => {
                if ((await this.peer(row.origin, guard, false)) !== binding)
                  throw new TrustRequired('局域网设备发生变化')
                guard.throwIfAborted()
              }
            }
            const token = row.token ?? base.token
            if (!row.token && row.id !== 'primary' && base.origin.startsWith('relay-v2:'))
              throw new TrustRequired('请重新添加完整登录链接')
            if (kind === 'relay-v2')
              transport =
                row.id === 'primary' ? base.relayTransport : new RelayV2Transport(row.origin, token)
            const candidate: CodexHostConnection = {
              ...base,
              origin: row.origin,
              token,
              relayTransport: transport,
              checkPeer,
              fetchImpl: checkPeer
                ? async (url, options) => {
                    await checkPeer(options?.signal ?? AbortSignal.timeout(2000))
                    return fetch(url, options)
                  }
                : undefined,
            }
            const watch = this.watches.get(id)
            if (!base.remoteNodeId) {
              const manifest = await new CodexHostClient(candidate).manifest({ signal })
              signal.throwIfAborted()
              if (!manifest.nodeId) throw new CodexHostIdentityError()
              this.store.setRemoteNodeId(id, manifest.nodeId)
              candidate.remoteNodeId = manifest.nodeId
            }
            const ready = await this.verify(candidate, watch?.cursor(), signal)
            signal.throwIfAborted()
            const latest = this.store.primary(id)
            if (
              latest?.origin !== base.origin ||
              latest.token !== base.token ||
              latest.remoteNodeId !== candidate.remoteNodeId
            )
              return
            if (book.last[group(row.origin)] !== row.id) {
              book.last[group(row.origin)] = row.id
              this.save(id, book)
            }
            this.pending.delete(id)
            if (
              watch?.online() &&
              live.active?.origin === row.origin &&
              live.activeBinding === verifiedBinding &&
              ready.caughtUp(watch.cursor())
            ) {
              live.notes.delete(row.id)
              live.verifiedAt = Date.now()
              break
            }
            this.release(live)
            live.active = candidate
            live.activeBinding = verifiedBinding
            live.verifiedAt = Date.now()
            live.notes.delete(row.id)
            if (watch && watch === this.watches.get(id)) {
              live.prepared = { ...ready, controller: attempt }
              accepted = true
              watch.changed()
            }
            break
          } catch (error) {
            if (controller.signal.aborted) return
            if (live.active?.origin === row.origin) {
              lost = true
              this.release(live)
            }
            this.failed(
              id,
              live,
              row,
              attempt.signal.aborted ? new CodexHostError('timeout', '连接超时') : error,
            )
          } finally {
            clearTimeout(timer)
            if (!accepted) attempt.abort()
            if (
              transport &&
              transport !== base.relayTransport &&
              transport !== live.active?.relayTransport
            )
              transport.dispose()
          }
        }
        if (lost && !live.active && !controller.signal.aborted) this.watches.get(id)?.changed()
      })
      .catch(() => {
        if (!controller.signal.aborted)
          for (const [key, note] of live.notes)
            if (note.status === 'checking')
              live.notes.set(key, { status: 'failed', detail: '请检查本地存储或连接配置' })
      })
      .finally(() => {
        if (live.job?.controller === controller) {
          live.job = undefined
          this.onChange?.(id)
        }
      })
    live.job = { controller, done }
    return done
  }

  dispose() {
    this.stopped = true
    clearInterval(this.tick)
    this.watches.clear()
    this.pending.clear()
    for (const live of this.live.values()) {
      this.cancel(live)
      this.release(live)
    }
    this.live.clear()
  }
}
