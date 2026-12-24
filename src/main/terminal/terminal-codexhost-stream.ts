import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { EventEmitter } from 'node:events'
import {
  asRecord,
  CodexHostTerminalError,
  hostRefusal,
  parseJson,
  parseTerminalInfo,
  protocolError,
  type CodexHostTerminalConnection,
  type CodexHostTerminalInfo,
} from './terminal-codexhost-protocol'

const HANDSHAKE_TIMEOUT_MS = 8_000
const SNAPSHOT_TIMEOUT_MS = 15_000
const ACK_TIMEOUT_MS = 10_000
const HEARTBEAT_MS = 15_000
const MAX_FRAME_BYTES = 16 * 1024 * 1024
const MAX_BUFFERED_BYTES = 1024 * 1024

interface HostSocket extends EventEmitter {
  readyState: number
  bufferedAmount: number
  ping(): void
  terminate(): void
  send(data: string, callback: (error?: Error) => void): void
}
const NodeSocket = WebSocket as unknown as new (
  url: string,
  options: {
    headers: Record<string, string>
    handshakeTimeout: number
    maxPayload: number
    followRedirects: false
    perMessageDeflate: false
  },
) => HostSocket

export type CodexHostTerminalCommand =
  | { type: 'write'; data: string }
  | { type: 'resize'; cols: number; rows: number }

export interface CodexHostTerminalStreamHandlers {
  onSnapshot(info: CodexHostTerminalInfo, screen: string, writable: boolean): void
  onOutput(data: string): void
  onState(info: CodexHostTerminalInfo, writable: boolean | undefined): void
  onReadonly(): void
  /** 无论本地关闭还是远端断开，仅触发一次。 */
  onClose(error: Error): void
}

interface PendingCommand {
  resolve: () => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** 一次 terminal/attach。断开即作废，不重连，也不重放命令。 */
export class CodexHostTerminalStream {
  private readonly socket: HostSocket
  private readonly streamId = randomUUID()
  private readonly pending = new Map<number, PendingCommand>()
  private readonly snapshotTimer: NodeJS.Timeout
  private heartbeat: NodeJS.Timeout | undefined
  private sequence = 0
  private ready = false
  private alive = true
  private closed = false

  constructor(
    private readonly connection: CodexHostTerminalConnection,
    target: { agentId: string; id: string },
    private readonly handlers: CodexHostTerminalStreamHandlers,
  ) {
    connection.check()
    this.socket = new NodeSocket(`${connection.origin.replace(/^http/u, 'ws')}/api/remote.mux`, {
      headers: { Authorization: `Bearer ${connection.token}` },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      maxPayload: MAX_FRAME_BYTES,
      followRedirects: false,
      perMessageDeflate: false,
    })
    this.snapshotTimer = setTimeout(() => this.close(disconnected()), SNAPSHOT_TIMEOUT_MS)
    this.socket.on('open', () => {
      this.guard(() => {
        this.connection.check()
        this.transmit({
          type: 'open',
          streamId: this.streamId,
          endpoint: 'terminal/attach',
          payload: { args: target },
        })
      })
      if (!this.closed) this.startHeartbeat()
    })
    this.socket.on('message', (data, binary) => {
      if (this.closed) return
      this.alive = true
      this.guard(() => {
        if (binary) throw protocolError()
        this.receive(asRecord(parseJson(String(data))))
      })
    })
    this.socket.on('pong', () => {
      this.alive = true
    })
    this.socket.on('close', () => this.close(disconnected()))
    // 必须一直监听：握手中 terminate 也会异步触发 error。
    this.socket.on('error', () => this.close(disconnected()))
  }

  send(command: CodexHostTerminalCommand): Promise<void> {
    if (this.closed || !this.ready || this.socket.readyState !== WebSocket.OPEN)
      return Promise.reject(disconnected())
    if (this.socket.bufferedAmount > MAX_BUFFERED_BYTES || this.pending.size >= 1024)
      return Promise.reject(
        new CodexHostTerminalError('TERMINAL_BUSY', '远端接收较慢，本次输入未发送', true),
      )
    try {
      this.connection.check()
    } catch (error) {
      this.close(disconnected())
      return Promise.reject(error)
    }
    const sequence = ++this.sequence
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.settle(sequence, unconfirmed()), ACK_TIMEOUT_MS)
      this.pending.set(sequence, { resolve, reject, timer })
      this.transmit({
        type: 'item',
        streamId: this.streamId,
        value: { ...command, sequence },
      })
    })
  }

  close(error: Error): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.snapshotTimer)
    clearInterval(this.heartbeat)
    for (const sequence of [...this.pending.keys()]) this.settle(sequence, unconfirmed())
    this.socket.terminate()
    this.handlers.onClose(error)
  }

  private receive(frame: Record<string, unknown> | undefined): void {
    if (!frame) throw protocolError()
    if (frame.streamId !== this.streamId) return
    if (frame.type === 'error') throw hostRefusal('terminal/attach', asRecord(frame.error)?.code)
    if (frame.type === 'end') throw hostRefusal('terminal/attach', 'stream-ended')
    const item = asRecord(frame.value)
    if (frame.type !== 'item' || !item) return

    if (item.type === 'snapshot') {
      const screen = item.screen
      if (typeof screen !== 'string' || typeof item.writable !== 'boolean') throw protocolError()
      const info = parseTerminalInfo(item.info)
      this.ready = true
      clearTimeout(this.snapshotTimer)
      this.handlers.onSnapshot(info, screen, item.writable)
      return
    }
    // 首帧快照会覆盖此前内容。
    if (!this.ready) return
    switch (item.type) {
      case 'output':
        if (typeof item.data !== 'string') throw protocolError()
        this.handlers.onOutput(item.data)
        return
      case 'state':
        this.handlers.onState(
          parseTerminalInfo(item.info),
          typeof item.writable === 'boolean' ? item.writable : undefined,
        )
        return
      case 'ack':
        this.acknowledge(item)
    }
  }

  private acknowledge(ack: Record<string, unknown>): void {
    if (typeof ack.sequence !== 'number') throw protocolError()
    if (ack.refusal === undefined || ack.refusal === null) {
      this.settle(ack.sequence)
    } else if (ack.refusal === 'read-only') {
      this.handlers.onReadonly()
      this.settle(ack.sequence, readonlyError())
    } else if (ack.refusal === 'not-running') {
      this.settle(
        ack.sequence,
        new CodexHostTerminalError('TERMINAL_NOT_RUNNING', '远端进程已不在运行，操作未执行'),
      )
    } else {
      this.settle(ack.sequence, hostRefusal('终端操作', ack.refusal))
    }
  }

  private settle(sequence: number, error?: Error): void {
    const command = this.pending.get(sequence)
    if (!command) return
    this.pending.delete(sequence)
    clearTimeout(command.timer)
    if (error) command.reject(error)
    else command.resolve()
  }

  private transmit(frame: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(frame), (error) => {
      if (error) this.close(disconnected())
    })
  }

  private startHeartbeat(): void {
    this.heartbeat = setInterval(() => {
      this.guard(() => {
        if (!this.alive) throw disconnected()
        this.connection.check()
        this.alive = false
        this.socket.ping()
      })
    }, HEARTBEAT_MS)
    this.heartbeat.unref()
  }

  private guard(action: () => void): void {
    try {
      action()
    } catch (error) {
      this.close(error instanceof CodexHostTerminalError ? error : disconnected())
    }
  }
}

export function disconnected(): CodexHostTerminalError {
  return new CodexHostTerminalError('TERMINAL_OFFLINE', 'CodexHost 终端连接已断开', true)
}

export function readonlyError(): CodexHostTerminalError {
  return new CodexHostTerminalError('TERMINAL_READ_ONLY', '终端由其他窗口控制，当前只读')
}

function unconfirmed(): CodexHostTerminalError {
  return new CodexHostTerminalError(
    'TERMINAL_UNCONFIRMED',
    '远端未确认本次操作，可能已执行；不会自动重发',
  )
}
