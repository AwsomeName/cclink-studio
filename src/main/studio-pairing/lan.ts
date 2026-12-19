import { randomUUID } from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import { connect, createServer, type TLSSocket, type SecureContextOptions } from 'node:tls'
import { z } from 'zod'

const group = '239.255.82.37'
const servicePort = 48937
const protocol = 'studio-pair/1'
function local(address = '') {
  if (address === '127.0.0.1') return true
  if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/u.test(address)) return false
  return interfaces().some(
    (i) =>
      i.netmask !== '0.0.0.0' &&
      i.netmask
        .split('.')
        .every(
          (mask, n) =>
            (Number(i.address.split('.')[n]) & Number(mask)) ===
            (Number(address.split('.')[n]) & Number(mask)),
        ),
  )
}
function interfaces() {
  return Object.values(networkInterfaces())
    .flatMap((net) => net ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal)
}
function stop(s: Socket) {
  try {
    s.close()
  } catch {
    /* Not bound yet. */
  }
}
const envelope = z
  .object({
    id: z.string().uuid(),
    reply: z.boolean(),
    data: z.unknown(),
    failed: z.boolean().optional(),
  })
  .strict()
const MAX = 16 * 1024 * 1024
export class Link {
  private frame = Buffer.alloc(4)
  private received = 0
  private header = true
  private limit = 4096
  authorize() {
    this.limit = MAX
    this.socket.setTimeout(0)
  }
  private pending = new Map<string, (value?: unknown) => void>()
  private active = 0
  readonly pin: string
  readonly binding: Buffer
  handle: (input: unknown) => Promise<unknown> = async () => {
    throw new Error()
  }
  closed = () => {}
  constructor(readonly socket: TLSSocket) {
    this.pin = socket.getPeerCertificate()?.fingerprint256
    this.binding = socket.exportKeyingMaterial(32, 'EXPORTER-Studio-Pair-v1', Buffer.alloc(0))
    socket.on('error', () => this.close())
    socket.once('close', () => {
      for (const finish of this.pending.values()) finish()
      this.closed()
    })
    socket
      .setNoDelay(true)
      .setKeepAlive(true, 5000)
      .setTimeout(12000, () => this.close())
    socket.on('data', (part: Buffer) => {
      try {
        let offset = 0
        while (offset < part.length) {
          const n = part.copy(this.frame, this.received, offset)
          offset += n
          this.received += n
          if (this.received < this.frame.length) break
          this.received = 0
          if (this.header) {
            const size = this.frame.readUInt32BE(0)
            if (!size || size > this.limit) throw new Error()
            this.frame = Buffer.alloc(size)
            this.header = false
            continue
          }
          const msg = envelope.parse(JSON.parse(this.frame.toString('utf8')))
          this.frame = Buffer.alloc(4)
          this.header = true
          if (msg.reply) this.pending.get(msg.id)?.(msg.failed ? undefined : msg.data)
          else {
            if (++this.active > 12) throw new Error()
            void this.handle(msg.data)
              .then(
                (data) => this.send(msg.id, true, data ?? null),
                () => this.send(msg.id, true, null, true),
              )
              .catch(() => this.close())
              .finally(() => this.active--)
          }
        }
      } catch {
        this.close()
      }
    })
    if (!this.pin) this.close()
  }
  get match() {
    const words = [
      '星河',
      '松树',
      '雪山',
      '海浪',
      '灯塔',
      '飞鸟',
      '白云',
      '月亮',
      '溪流',
      '风筝',
      '竹林',
      '琥珀',
      '青石',
      '夏雨',
      '晨光',
      '银杏',
    ]
    return [
      words[this.binding[0]! % 16],
      words[this.binding[1]! % 16],
      this.binding.subarray(2, 5).toString('hex').toUpperCase(),
    ].join(' · ')
  }
  private send(id: string, reply: boolean, data: unknown, failed = false) {
    if (this.socket.destroyed || this.socket.writableLength > MAX) throw new Error()
    const bytes = Buffer.from(JSON.stringify({ id, reply, data, failed }))
    if (bytes.length > MAX) throw new Error()
    const header = Buffer.alloc(4)
    header.writeUInt32BE(bytes.length)
    this.socket.write(Buffer.concat([header, bytes]))
  }
  async call(data: unknown, timeout = 20000): Promise<unknown> {
    if (this.pending.size >= 32) throw new Error()
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const finish = (result?: unknown) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (result === undefined) reject(new Error('对方未响应或已拒绝访问'))
        else resolve(result)
      }
      const timer = setTimeout(finish, timeout)
      this.pending.set(id, finish)
      try {
        this.send(id, false, data)
      } catch {
        finish()
      }
    })
  }
  close() {
    this.socket.destroy()
  }
}

export async function listen(
  identity: SecureContextOptions,
  available: (id: string) => boolean,
  accept: (link: Link) => void,
  fail: () => void,
) {
  const tcp = createServer(
    {
      ...identity,
      minVersion: 'TLSv1.3',
      requestCert: true,
      rejectUnauthorized: false,
      handshakeTimeout: 5000,
    },
    (socket) => {
      // TLS verifies possession. No request is authorized until SRP approval or a stored client pin.
      if (!local(socket.remoteAddress) || !socket.getPeerCertificate()?.fingerprint256)
        return socket.destroy()
      accept(new Link(socket))
    },
  )
  tcp.maxConnections = 24
  const udp = createSocket({ type: 'udp4', reuseAddr: true })
  const close = () => {
    stop(udp)
    tcp.close()
  }
  try {
    await new Promise<void>((ok, bad) => {
      tcp.once('error', bad)
      tcp.listen(0, '0.0.0.0', () => {
        tcp.off('error', bad)
        ok()
      })
    })
    tcp.on('error', fail)
    const addr = tcp.address()
    if (!addr || typeof addr === 'string') throw new Error()
    await new Promise<void>((ok, bad) => {
      udp.once('error', bad)
      udp.bind(servicePort, () => {
        udp.off('error', bad)
        ok()
      })
    })
    udp.on('error', fail)
    udp.addMembership(group)
    for (const i of interfaces())
      try {
        udp.addMembership(group, i.address)
      } catch {
        /* already joined */
      }
    let last = 0
    udp.on('message', (packet, source) => {
      if (packet.length > 160 || !local(source.address) || Date.now() - last < 40) return
      const [kind, nonce, id] = packet.toString().split(' ')
      if (
        kind !== protocol ||
        !nonce ||
        !id ||
        !z.string().uuid().safeParse(nonce).success ||
        !available(id)
      )
        return
      last = Date.now()
      udp.send(protocol + ' ' + nonce + ' ' + addr.port, source.port, source.address, () => {})
    })
    return close
  } catch {
    close()
    throw new Error('无法启用局域网连接')
  }
}

export async function discover(
  identity: SecureContextOptions,
  signal: AbortSignal,
  authenticate: (link: Link) => Promise<void>,
  id = 'new',
) {
  const udp = createSocket('udp4')
  const nonce = randomUUID()
  const seen = new Set<string>()
  const sockets = new Set<TLSSocket>()
  let abort = () => {}
  let winner: Link | undefined
  let timer: NodeJS.Timeout | undefined
  let repeat: NodeJS.Timeout | undefined
  try {
    return await new Promise<Link>((ok, bad) => {
      if (signal.aborted) return bad()
      abort = () => bad()
      signal.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => bad(), 5800)
      udp.on('error', bad)
      udp.on('message', (packet, { address }) => {
        if (packet.length > 120 || !local(address) || seen.size >= 8) return
        const [kind, echo, raw] = packet.toString().split(' ')
        const port = Number(raw)
        if (
          kind !== protocol ||
          echo !== nonce ||
          !Number.isInteger(port) ||
          port < 1024 ||
          port > 65535 ||
          seen.has(address + ':' + port)
        )
          return
        seen.add(address + ':' + port)
        const socket = connect(
          { ...identity, host: address, port, minVersion: 'TLSv1.3', rejectUnauthorized: false },
          () => {
            if (winner || signal.aborted || !socket.getPeerCertificate()?.fingerprint256)
              return socket.destroy()
            const link = new Link(socket)
            // No application data until the SRP proof or saved certificate pin matches.
            void authenticate(link).then(
              () => {
                if (winner || signal.aborted) return link.close()
                winner = link
                ok(link)
              },
              () => link.close(),
            )
          },
        )
        sockets.add(socket)
        socket.on('error', () => socket.destroy())
        socket.setTimeout(4500, () => socket.destroy())
      })
      udp.bind(0, () => {
        try {
          udp.setMulticastTTL(1)
          udp.setMulticastLoopback(true)
          const probe = () =>
            udp.send(protocol + ' ' + nonce + ' ' + id, servicePort, group, () => {})
          probe()
          repeat = setInterval(probe, 950)
        } catch {
          bad()
        }
      })
    })
  } finally {
    clearTimeout(timer)
    clearInterval(repeat)
    stop(udp)
    signal.removeEventListener('abort', abort)
    for (const socket of sockets) if (socket !== winner?.socket) socket.destroy()
  }
}
