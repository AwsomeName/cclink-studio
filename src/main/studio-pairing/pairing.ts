import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { z } from 'zod'
import { SRP, SrpClient, SrpServer } from 'fast-srp-hap'
import { generate } from 'selfsigned'
import { writePrivateJson } from '../codexhost/private-json-file'
import { discover, listen, type Link } from './lan'
import { folderSchema, selectFolder, serveFile, type Folder } from './files'
import { openAI, type AIChannel } from './studio-ai'
import type { PairAction, PairState, PairedDevice } from '../../shared/ipc/studio-pairing'
import { CodexHostError, record } from '../codexhost/codexhost-client'

const nameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const grantSchema = z.object({
  id: z.string().uuid(),
  name: nameSchema,
  root: z.string().max(4096).startsWith('/'),
  remember: z.boolean(),
})
const savedSchema = grantSchema.extend({
  pin: z.string().min(64),
  folder: folderSchema.optional(),
  threads: z.array(z.string()).max(512),
})
type Device = z.infer<typeof savedSchema> & {
  link?: Link
  ai?: AIChannel
  requested?: boolean
  enabled?: boolean
  reconnecting?: Promise<Link>
}
type Invite = { code: string; expires: number; attempts: number; folder?: Folder }
type Pending = { link: Link; name: string; id: string }
const identitySchema = z.object({ cert: z.string(), key: z.string() })
const lanError =
  '找不到对方或配对码有误。请确认两台电脑在同一局域网、允许 Studio 访问本地网络，并检查配对码是否过期。'
function decode(data: unknown, size: number) {
  if (typeof data !== 'string' || data.length !== size * 2 || !/^[\da-f]+$/u.test(data))
    throw new Error()
  return Buffer.from(data, 'hex')
}
export class StudioPairing {
  readonly name = nameSchema.catch('Studio').parse(
    hostname()
      .replace(/\.local$/iu, '')
      .slice(0, 64),
  )
  private readonly file: string
  private readonly identityFile: string
  private keys?: Promise<z.infer<typeof identitySchema>>
  private devices = new Map<string, Device>()
  private invite?: Invite
  private pending?: Pending
  private timer?: NodeJS.Timeout
  private controller?: AbortController
  private listener?: Promise<() => void>
  private incoming = new Set<Link>()
  private stopped = false
  private message?: string
  private connected?: string
  private readonly shutdown = new AbortController()
  private events = new Map<string, Set<(event?: unknown) => void>>()
  constructor(
    private userData: string,
    private changed: (id: string) => void,
  ) {
    this.file = join(userData, 'studio-pairing', 'devices.json')
    this.identityFile = join(userData, 'studio-pairing', 'identity.json')
    try {
      if (existsSync(this.file)) {
        const devices = z
          .array(savedSchema)
          .max(64)
          .parse(JSON.parse(readFileSync(this.file, 'utf8')))
        for (const d of devices) if (d.remember) this.devices.set(d.id, d)
        if (devices.some((d) => d.folder))
          void this.ensureListener().catch(() => {
            this.message = '局域网监听失败，请重新检测。'
          })
      }
    } catch {
      this.message = '无法读取已配对电脑，请重新配对。'
    }
  }
  private identity() {
    return (this.keys ??= (async () => {
      if (existsSync(this.identityFile))
        return identitySchema.parse(JSON.parse(readFileSync(this.identityFile, 'utf8')))
      const pair = await generate([{ name: 'commonName', value: 'Studio' }], {
        keySize: 2048,
        algorithm: 'sha256',
        notAfterDate: new Date(Date.now() + 315360000000),
      })
      const keys = { cert: pair.cert, key: pair.private }
      writePrivateJson(this.identityFile, keys)
      return keys
    })().catch((e) => {
      this.keys = undefined
      throw e
    }))
  }
  private persist() {
    writePrivateJson(
      this.file,
      [...this.devices.values()].filter((d) => d.remember).map((d) => savedSchema.parse(d)),
    )
  }
  state(): PairState {
    this.expire()
    const i = this.invite,
      p = this.pending
    return {
      name: this.name,
      invite: i && { code: i.code, expires: i.expires, folder: i.folder?.root },
      pending: p && { id: p.id, name: p.name, match: p.link.match },
      searching: !!this.controller,
      connected: this.connected,
      message: this.message,
      devices: [...this.devices.values()].map(
        (d): PairedDevice => ({
          id: d.id,
          name: d.name,
          root: d.root,
          incoming: !!d.folder,
          remember: d.remember,
          online: !!d.link,
          ai: d.enabled ? 'enabled' : d.requested ? 'requested' : 'off',
        }),
      ),
    }
  }
  private expire() {
    if (this.invite && this.invite.expires <= Date.now()) this.cancel('配对码已过期，请重新生成。')
  }
  cancel(message?: string) {
    this.controller?.abort()
    this.controller = undefined
    clearTimeout(this.timer)
    this.invite = undefined
    this.pending?.link.close()
    this.pending = undefined
    this.connected = undefined
    this.message = message
    this.trim()
  }
  private trim() {
    if (this.invite || [...this.devices.values()].some((d) => d.folder && d.remember)) return
    const active = this.listener
    this.listener = undefined
    void active?.then(
      (close) => close(),
      () => {},
    )
    for (const link of this.incoming)
      if (![...this.devices.values()].some((d) => d.link === link)) link.close()
  }
  private ensureListener() {
    if (this.stopped) throw new Error()
    if (this.listener) return this.listener
    const pending = this.identity()
      .then((keys) =>
        listen(
          keys,
          (id) => (id === 'new' ? !!this.invite && !this.pending : !!this.devices.get(id)?.folder),
          (link) => this.accept(link),
          () => {
            if (this.listener === pending) {
              this.listener = undefined
              void pending.then(
                (close) => close(),
                () => {},
              )
              this.cancel('本地网络不可用，请重新检测。')
            }
          },
        ),
      )
      .catch((e) => {
        if (this.listener === pending) this.listener = undefined
        throw e
      })
    this.listener = pending
    return pending
  }
  private accept(link: Link) {
    if (this.stopped) return link.close()
    this.incoming.add(link)
    let challenge: { server: SrpServer; invite: Invite } | undefined
    link.closed = () => {
      this.incoming.delete(link)
      if (this.pending?.link === link) this.cancel('对方已取消申请。')
    }
    link.handle = async (input) => {
      const { op, id, name, a, proof } = record(input)
      this.expire()
      if (this.pending?.link === link) throw new Error()
      if (op === 'resume' && !challenge) {
        const d = this.devices.get(z.string().uuid().parse(id))
        if (!d?.folder || !d.remember || d.pin !== link.pin) throw new Error()
        this.attach(d, link)
        return true
      }
      const i = this.invite
      if (!i || this.pending) throw new Error()
      if (op === 'begin' && !challenge) {
        if (i.attempts++ >= 5) {
          this.cancel('尝试次数过多，请重新生成配对码。')
          throw new Error()
        }
        const salt = randomBytes(16)
        const server = new SrpServer(
          SRP.params.hap,
          salt,
          link.binding,
          Buffer.from(i.code),
          randomBytes(32),
        )
        challenge = { server, invite: i }
        return { salt: salt.toString('hex'), b: server.computeB().toString('hex') }
      }
      if (op !== 'prove' || challenge?.invite !== i) throw new Error()
      const { server } = challenge
      challenge = undefined
      server.setA(decode(a, 384))
      server.checkM1(decode(proof, 64))
      const pending = { link, name: nameSchema.parse(name), id: randomUUID() }
      this.pending = pending
      link.socket.setTimeout(0)
      return { name: this.name, id: pending.id, proof: server.computeM2().toString('hex') }
    }
  }
  private attach(d: Device, link: Link) {
    const old = d.link
    d.link = link
    link.authorize()
    old?.close()
    d.ai?.close()
    d.ai = undefined
    d.enabled = false
    d.requested = false
    link.socket.setTimeout(0)
    link.closed = () => {
      this.incoming.delete(link)
      if (d.link !== link) return
      d.link = undefined
      d.ai?.close()
      d.ai = undefined
      d.enabled = false
      d.requested = false
      if (!d.remember) this.devices.delete(d.id)
      if (!d.folder) this.invalidate(d.id)
      this.trim()
    }
    link.handle = async (input) => {
      const { op, body } = record(input)
      const active = () => this.devices.get(d.id) === d && d.link === link && !link.socket.destroyed
      if (!active()) throw new Error()
      if (!d.folder) {
        if (op === 'revoked') {
          this.remove(d)
          return true
        }
        if (op === 'aiState') {
          d.enabled = body === true
          d.requested = false
          this.message = d.enabled
            ? '对方已允许本次 AI 访问。请在项目内开启对话。'
            : '对方已关闭 AI 访问，文件仍可浏览。'
          this.invalidate(d.id)
          return true
        }
        if (op === 'event' && d.enabled) {
          for (const send of this.events.get(d.id) ?? []) send(body)
          return true
        }
        throw new Error()
      }
      if (op === 'askAI') {
        if (!d.enabled) d.requested = true
        return true
      }
      if (op === 'file') {
        const value = await serveFile(d.folder, body, this.userData, active)
        if (!active()) throw new Error()
        return value
      }
      if (op === 'ai' && d.ai && d.enabled) {
        const channel = d.ai
        const result = await channel.request(body)
        if (!active() || channel !== d.ai) throw new Error()
        return result
      }
      throw new Error()
    }
    if (!d.folder) this.invalidate(d.id)
  }
  private invalidate(id: string) {
    for (const send of this.events.get(id) ?? []) send()
    this.events.delete(id)
    this.changed(id)
  }
  private remove(d: Device) {
    this.devices.delete(d.id)
    d.ai?.close()
    if (d.remember) {
      try {
        this.persist()
      } catch (error) {
        // Keep an unsuccessful revocation visible and retryable, never report it as durable.
        this.devices.set(d.id, d)
        d.link?.close()
        throw error
      }
    }
    if (d.link && d.folder)
      void d.link
        .call({ op: 'revoked' }, 500)
        .catch(() => {})
        .finally(() => d.link?.close())
    else d.link?.close()
    if (!d.folder) this.invalidate(d.id)
    this.trim()
  }
  private async connect(code: string) {
    this.cancel()
    const controller = new AbortController()
    this.controller = controller
    try {
      const keys = await this.identity()
      const verified = new Map<Link, Pending>()
      const link = await discover(keys, controller.signal, async (l) => {
        const hello = record(await l.call({ op: 'begin' }, 3000))
        const srp = new SrpClient(
          SRP.params.hap,
          decode(hello.salt, 16),
          l.binding,
          Buffer.from(code),
          randomBytes(32),
        )
        srp.setB(decode(hello.b, 384))
        const reply = record(
          await l.call(
            {
              op: 'prove',
              name: this.name,
              a: srp.computeA().toString('hex'),
              proof: srp.computeM1().toString('hex'),
            },
            3000,
          ),
        )
        srp.checkM2(decode(reply.proof, 64))
        verified.set(l, {
          link: l,
          name: nameSchema.parse(reply.name),
          id: z.string().uuid().parse(reply.id),
        })
      })
      if (controller.signal.aborted || link.socket.destroyed) {
        link.close()
        throw new Error()
      }
      this.pending = verified.get(link)!
      this.controller = undefined
      link.socket.setTimeout(0)
      link.closed = () => {
        if (this.pending?.link === link) this.cancel('对方已拒绝、取消或配对码已失效。')
      }
      this.timer = setTimeout(() => this.cancel('申请已超时。'), 121000)
      link.handle = async (input) => {
        const { op, body } = record(input)
        const g = grantSchema.parse(body)
        if (
          op !== 'grant' ||
          this.pending?.link !== link ||
          g.id !== this.pending.id ||
          g.name !== this.pending.name ||
          this.devices.has(g.id) ||
          this.devices.size >= 64
        )
          throw new Error()
        const d = { ...g, pin: link.pin, threads: [] }
        this.devices.set(g.id, d)
        try {
          if (d.remember) this.persist()
        } catch {
          this.devices.delete(g.id)
          throw new Error()
        }
        this.pending = undefined
        clearTimeout(this.timer)
        this.attach(d, link)
        this.connected = d.id
        return true
      }
    } catch {
      if (this.controller === controller) this.cancel(lanError)
    }
  }
  private async resume(d: Device) {
    if (this.devices.get(d.id) !== d) throw new Error()
    if (d.link && !d.link.socket.destroyed) return d.link
    if (d.folder || !d.remember || this.stopped) throw new Error()
    if (!d.reconnecting) {
      d.reconnecting = this.identity()
        .then((keys) =>
          discover(
            keys,
            this.shutdown.signal,
            async (l) => {
              if (
                l.pin !== d.pin ||
                this.devices.get(d.id) !== d ||
                (await l.call({ op: 'resume', id: d.id }, 3000)) !== true
              )
                throw new Error()
            },
            d.id,
          ),
        )
        .then((l) => {
          if (this.stopped || this.devices.get(d.id) !== d || l.socket.destroyed) {
            l.close()
            throw new Error()
          }
          this.attach(d, l)
          return l
        })
        .finally(() => {
          d.reconnecting = undefined
        })
    }
    return d.reconnecting
  }
  async rpc(id: string, op: 'file' | 'ai' | 'status', body?: unknown) {
    const d = this.devices.get(id)
    if (!d || d.folder) throw new CodexHostError('auth', '这台电脑的授权已失效')
    const link = await this.resume(d).catch(() => {
      throw new CodexHostError('unreachable', '对方离线或授权已撤销，请在设置中重新配对。')
    })
    if (op === 'status') return d.enabled
    if (op === 'ai' && !d.enabled)
      throw new CodexHostError('not-ready', '请在「远程设备与主机」单独申请 AI 访问。')
    return link.call({ op, body })
  }
  async subscribe(id: string, send: (event?: unknown) => void) {
    if (!(await this.rpc(id, 'status'))) throw new CodexHostError('not-ready', 'AI 尚未授权')
    const sinks = this.events.get(id) ?? new Set()
    this.events.set(id, sinks)
    sinks.add(send)
    try {
      await this.rpc(id, 'ai', { method: 'events' })
    } catch (e) {
      sinks.delete(send)
      throw e
    }
    return () => {
      sinks.delete(send)
    }
  }
  async run(
    input: PairAction,
    choose: () => Promise<string | undefined>,
    copy: (text: string) => void,
  ) {
    this.expire()
    if (this.stopped) throw new Error()
    switch (input.action) {
      case 'status':
        return
      case 'cancel':
        this.cancel()
        return
      case 'invite': {
        this.cancel()
        const i = {
          code: String(randomInt(1000000)).padStart(6, '0'),
          expires: Date.now() + 120000,
          attempts: 0,
        }
        this.invite = i
        this.timer = setTimeout(() => this.expire(), 120010)
        try {
          await this.ensureListener()
        } catch {
          if (this.invite === i) this.cancel(lanError)
        }
        return
      }
      case 'copy':
        if (this.invite && !this.pending) copy(this.invite.code)
        return
      case 'connect':
        return this.connect(input.code)
      case 'choose': {
        const i = this.invite
        if (!i) throw new Error()
        const path = await choose()
        if (path && this.invite === i) i.folder = await selectFolder(path, this.userData)
        return
      }
      case 'approve': {
        const i = this.invite,
          p = this.pending
        if (!i?.folder || p?.id !== input.id || p.link.socket.destroyed || this.devices.size >= 64)
          throw new Error()
        const d: Device = {
          id: p.id,
          name: p.name,
          remember: input.remember,
          pin: p.link.pin,
          root: i.folder.root,
          folder: i.folder,
          threads: [],
        }
        this.devices.set(d.id, d)
        try {
          if (d.remember) this.persist()
        } catch {
          this.devices.delete(d.id)
          throw new Error()
        }
        this.pending = undefined
        this.invite = undefined
        clearTimeout(this.timer)
        this.attach(d, p.link)
        try {
          if (
            (await p.link.call(
              {
                op: 'grant',
                body: { id: d.id, name: this.name, remember: d.remember, root: d.root },
              },
              5000,
            )) !== true
          )
            throw new Error()
          this.connected = d.id
        } catch {
          this.remove(d)
          throw new Error()
        }
        this.trim()
        return
      }
      default: {
        const d = this.devices.get(input.id)
        if (!d) throw new Error()
        if (input.action === 'remove') return this.remove(d)
        if (input.action === 'reconnect') {
          if (d.folder) await this.ensureListener()
          else await this.resume(d)
          this.message = undefined
          return
        }
        if (input.action === 'askAI' && !d.folder) {
          const link = await this.resume(d)
          d.requested = true
          try {
            await link.call({ op: 'askAI' })
          } catch {
            d.requested = false
            throw new Error()
          }
          return
        }
        const link = d.link
        if (!link || !d.folder) throw new Error()
        if (input.action === 'allowAI' && d.requested) {
          const ai = await openAI(
            d.folder,
            this.userData,
            d.threads,
            () => {
              if (d.remember) this.persist()
            },
            (event) => link.call({ op: 'event', body: event }),
          )
          if (this.devices.get(d.id) !== d || d.link !== link || !d.requested) {
            ai.close()
            throw new Error()
          }
          d.ai = ai
          d.enabled = true
        } else if (input.action === 'denyAI') {
          d.ai?.close()
          d.ai = undefined
          d.enabled = false
        } else throw new Error()
        d.requested = false
        await link.call({ op: 'aiState', body: d.enabled })
      }
    }
  }
  dispose() {
    this.stopped = true
    this.shutdown.abort()
    for (const d of this.devices.values()) {
      d.link?.close()
      d.ai?.close()
    }
    this.devices.clear()
    this.cancel()
    for (const link of this.incoming) link.close()
  }
}
