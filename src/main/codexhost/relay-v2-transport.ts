import { createHash, randomBytes } from 'node:crypto'
import type { ClientRequest } from 'node:http'
import type { TLSSocket } from 'node:tls'
import WebSocket from 'ws'
import { RelayHandshake, type RelayChannel } from './relay-v2-channel'
import { officialRelay, otherOfficialNodes } from './relay-v2-nodes'
import { readRelayRoute } from './relay-v2-link'

const frame = {
  request: 16,
  upload: 17,
  uploaded: 18,
  response: 19,
  data: 20,
  end: 21,
  reset: 22,
  ping: 48,
  pong: 49,
  ack: 50,
}
/** Queued bytes stay below this during an upload, so heartbeats are answered on a slow uplink. */
const UPLOAD_QUEUE_BYTES = 512 * 1024
const json = (value: unknown) => Buffer.from(JSON.stringify(value))

interface Socket extends WebSocket {
  terminate(): void
}
interface SocketOptions {
  maxPayload: number
  perMessageDeflate: false
  followRedirects: false
  rejectUnauthorized: boolean
  finishRequest?: (request: ClientRequest) => void
}
const NodeSocket = WebSocket as unknown as new (url: string, options: SocketOptions) => Socket

// A pinned self-hosted relay authenticates with the exact SHA-256 SPKI supplied
// in the link. Do not send the upgrade request until the certificate matches.
function dial(url: string, pin: string | null): Socket {
  const options: SocketOptions = {
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
    followRedirects: false,
    rejectUnauthorized: true,
  }
  if (pin) {
    options.rejectUnauthorized = false
    options.finishRequest = (request) => {
      request.once('socket', (socket) => {
        const tls = socket as TLSSocket
        tls.once('secureConnect', () => {
          try {
            const der = tls
              .getPeerX509Certificate()
              ?.publicKey.export({ format: 'der', type: 'spki' })
            if (der && createHash('sha256').update(der).digest('base64url') === pin) {
              request.end()
              return
            }
          } catch {
            /* fail closed */
          }
          request.destroy(new Error('Relay certificate mismatch'))
        })
      })
    }
  }
  return new NodeSocket(url, options)
}

export class RelayFailure extends Error {
  constructor(
    readonly reason: 'auth' | 'offline' | 'busy' | 'protocol' | 'closed' | 'backpressure',
  ) {
    super('Relay v2 ' + reason)
  }
}

interface Pending {
  path: string
  init: RequestInit
  resolve: (response: Response) => void
  reject: (error: Error) => void
  cleanup: () => void
  sink?: ReadableStreamDefaultController<Uint8Array>
}

// One lazily opened socket per saved machine. Only the existing client's HTTP requests
// travel inside this channel. No loopback listener, web UI or CodexHost peer mutation.
export class RelayV2Transport {
  private socket?: Socket
  private handshake?: RelayHandshake
  private channel?: RelayChannel
  private nextId = 1
  private readonly streams = new Map<number, Pending>()
  private idle?: NodeJS.Timeout
  private deadline?: NodeJS.Timeout
  private heartbeat?: NodeJS.Timeout
  private pong?: Buffer
  private disposed = false
  private discovery?: AbortController
  private alternatives?: string[]
  private preferred: string
  private readonly target: ReturnType<typeof readRelayRoute>
  constructor(
    private readonly origin: string,
    private readonly token: string,
    private readonly connect = dial,
  ) {
    this.target = readRelayRoute(origin)
    this.preferred = this.target.relay
  }

  readonly fetch: typeof fetch = (input, init = {}) =>
    new Promise<Response>((resolve, reject) => {
      const path = String(input).slice(this.origin.length)
      if (
        this.disposed ||
        !String(input).startsWith(this.origin) ||
        (!/^\/api\/(peer|ch)\/v1\//.test(path) &&
          !(init.method === 'POST' && /^\/api\/codexhost\/git\/(status|diff|log)$/.test(path))) ||
        (init.body != null &&
          typeof init.body !== 'string' &&
          !(init.body instanceof Uint8Array)) ||
        this.streams.size >= 64
      )
        throw new RelayFailure('closed')
      init.signal?.throwIfAborted()
      clearTimeout(this.idle)
      const id = this.nextId++
      const cancel = () => this.cancel(id)
      this.streams.set(id, {
        path,
        init,
        resolve,
        reject,
        cleanup: () => init.signal?.removeEventListener('abort', cancel),
      })
      init.signal?.addEventListener('abort', cancel, { once: true })
      try {
        if (this.channel) this.request(id)
        else if (!this.socket && !this.discovery) this.open(this.preferred)
      } catch {
        this.fail('closed')
      }
    })

  dispose() {
    this.disposed = true
    this.fail('closed')
  }

  // Never switch an authenticated channel underneath an in-flight write. The
  // session service alone decides when to reconnect an established event stream.
  private async unavailable(socket: Socket, reason: RelayFailure['reason']) {
    if (this.socket !== socket) return
    if (this.channel || this.target.pin || !officialRelay(this.preferred) || reason === 'auth') {
      this.fail(reason)
      return
    }
    this.socket = undefined
    this.handshake = undefined
    clearTimeout(this.deadline)
    socket.terminate()
    if (!this.alternatives) {
      const controller = new AbortController()
      this.discovery = controller
      const candidates = await otherOfficialNodes(this.preferred, controller.signal).catch(() => [])
      if (this.discovery !== controller) return
      this.discovery = undefined
      this.alternatives = candidates
    }
    const next = this.alternatives.shift()
    if (!next) return this.fail(reason)
    try {
      this.open(next)
    } catch {
      this.fail('closed')
    }
  }

  private open(relay: string) {
    const { hostId, pin } = this.target
    const socket = this.connect(relay.replace(/^https:/, 'wss:') + '/v2/connect/' + hostId, pin)
    this.socket = socket
    socket.binaryType = 'arraybuffer'
    this.deadline = setTimeout(
      () => void this.unavailable(socket, 'offline'),
      !pin && officialRelay(relay) ? 5500 : 15000,
    )
    socket.onclose = ({ code }) => {
      if (this.socket === socket)
        void this.unavailable(
          socket,
          code === 4401 ? 'auth' : code === 4429 ? 'busy' : code === 4404 ? 'offline' : 'closed',
        )
    }
    socket.onerror = () => {
      if (this.socket === socket) void this.unavailable(socket, 'closed')
    }
    socket.onmessage = (event) => {
      if (this.socket !== socket) return
      try {
        if (typeof event.data === 'string') {
          const { type } = JSON.parse(event.data)
          if (type === 'drain') return void this.unavailable(socket, 'offline')
          if (this.channel || this.handshake) throw new RelayFailure('protocol')
          if (type !== 'paired') return
          this.handshake = new RelayHandshake(hostId, this.token)
          socket.send(this.handshake.hello())
          return
        }
        const packet = Buffer.from(event.data as ArrayBuffer)
        if (!this.channel) {
          if (!this.handshake) throw new RelayFailure('protocol')
          this.channel = this.handshake.accept(packet)
          this.preferred = relay
          this.alternatives = undefined
          this.handshake = undefined
          clearTimeout(this.deadline)
          this.heartbeat = setInterval(() => this.ping(), 20000)
          for (const id of this.streams.keys()) this.request(id)
          return
        }
        const { kind, id, body } = this.channel.decode(packet)
        if (kind === frame.ping) {
          const payload =
            body.subarray(0, 4).toString() === 'PGAK' && body.length >= 12
              ? Buffer.concat([Buffer.from('POAK'), this.channel.ack(), body.subarray(12)])
              : body
          this.send(frame.pong, 0, payload)
        } else if (kind === frame.pong) {
          if (this.pong && body.subarray(-this.pong.length).equals(this.pong)) this.pong = undefined
        } else if (kind !== frame.ack) {
          if (this.channel.supportsAck) this.send(frame.ack, 0, this.channel.ack())
          // A malformed HTTP reply belongs to just this authenticated stream.
          try {
            this.receive(kind, id, body)
          } catch {
            this.cancel(id, 'protocol')
          }
        }
      } catch {
        this.fail('protocol')
      }
    }
  }

  private ping() {
    if (!this.channel || this.pong) return this.fail('offline')
    try {
      this.pong = randomBytes(8)
      this.send(frame.ping, 0, Buffer.concat([Buffer.from('PGAK'), this.channel.ack(), this.pong]))
    } catch {
      this.fail('closed')
    }
  }

  private send(kind: number, id: number, body?: Buffer) {
    if (
      !this.socket ||
      this.socket.readyState !== 1 ||
      !this.channel ||
      this.socket.bufferedAmount > 32 * 1024 * 1024
    )
      throw new RelayFailure('closed')
    this.socket.send(this.channel.encode(kind, id, body))
  }

  private request(id: number) {
    const stream = this.streams.get(id)!
    const { init, path } = stream
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const data =
      typeof init.body === 'string'
        ? Buffer.from(init.body)
        : init.body instanceof Uint8Array
          ? Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength)
          : undefined
    this.send(
      frame.request,
      id,
      json({ method: init.method ?? 'GET', path, headers, hasBody: !!data }),
    )
    if (!data) return
    if (typeof init.body !== 'string') {
      const channel = this.channel
      void this.upload(id, data).catch(() => {
        if (this.channel === channel) this.fail('closed')
      })
      return
    }
    const chunk = 65536
    for (let i = 0; i < data.length; i += chunk)
      this.send(frame.upload, id, data.subarray(i, i + chunk))
    this.send(frame.uploaded, id)
  }

  /** Files are paced; the stream may be cancelled or answered while bytes still wait. */
  private async upload(id: number, data: Buffer) {
    const { socket, channel } = this
    const stream = this.streams.get(id)
    const chunk = 65536
    for (let i = 0; i < data.length; i += chunk) {
      while (socket!.bufferedAmount > UPLOAD_QUEUE_BYTES && this.streams.get(id) === stream)
        await new Promise((resolve) => setTimeout(resolve, 20))
      if (this.channel !== channel || this.streams.get(id) !== stream) return
      this.send(frame.upload, id, data.subarray(i, i + chunk))
    }
    this.send(frame.uploaded, id)
  }

  private receive(kind: number, id: number, body: Buffer) {
    const stream = this.streams.get(id)
    if (!stream) return // late after cancellation
    if (kind === frame.reset) return this.finish(id, new RelayFailure('closed'))
    if (kind === frame.response && !stream.sink) {
      const { status, headers } = JSON.parse(body.toString())
      if (
        !Number.isInteger(status) ||
        status < 200 ||
        status > 599 ||
        (status >= 300 && status < 400)
      )
        throw new RelayFailure('protocol')
      let sink!: ReadableStreamDefaultController<Uint8Array>
      const content = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            sink = controller
          },
          cancel: () => this.cancel(id),
        },
        new ByteLengthQueuingStrategy({ highWaterMark: 4 * 1024 * 1024 }),
      )
      // Response validates headers and can throw. Until then finish() must reject fetch().
      const response = new Response([204, 205].includes(status) ? null : content, {
        status,
        headers,
      })
      stream.sink = sink
      stream.resolve(response)
    } else if (kind === frame.data && stream.sink) {
      if ((stream.sink.desiredSize ?? 0) < body.length) return this.cancel(id, 'backpressure')
      stream.sink.enqueue(body)
    } else if (kind === frame.end && stream.sink) this.finish(id)
    else throw new RelayFailure('protocol')
  }

  private cancel(id: number, reason: RelayFailure['reason'] = 'closed') {
    if (!this.streams.has(id)) return
    if (this.channel) {
      try {
        this.send(frame.reset, id, json({ message: 'cancelled' }))
      } catch {
        return this.fail('closed')
      }
    }
    this.finish(id, new RelayFailure(reason))
  }

  private finish(id: number, error?: Error) {
    const stream = this.streams.get(id)
    if (!stream) return
    this.streams.delete(id)
    stream.cleanup()
    if (error) {
      if (stream.sink) stream.sink.error(error)
      else stream.reject(error)
    } else stream.sink?.close()
    if (!this.streams.size && (this.socket || this.discovery)) {
      if (!this.channel) this.fail('closed')
      else this.idle = setTimeout(() => this.fail('closed'), 5000)
    }
  }

  private fail(reason: RelayFailure['reason']) {
    clearTimeout(this.deadline)
    clearTimeout(this.idle)
    clearInterval(this.heartbeat)
    this.discovery?.abort()
    this.discovery = undefined
    this.alternatives = undefined
    const socket = this.socket
    this.socket = undefined
    this.handshake = undefined
    this.channel = undefined
    this.pong = undefined
    socket?.terminate()
    for (const id of this.streams.keys()) this.finish(id, new RelayFailure(reason))
  }
}
