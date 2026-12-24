import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as ws from 'ws'
import type { TerminalExecutionEvent, TerminalRuntimeRef } from '../../shared/terminal'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CodexHostTerminalConnection } from './terminal-codexhost-protocol'
import { CodexHostTerminalExecutionAdapter } from './terminal-codexhost-execution-adapter'

interface WebSocket {
  readyState: number
  send(data: string): void
  terminate(): void
  on(event: 'message', cb: (data: Buffer) => void): void
}
interface WebSocketServer {
  on(event: 'connection', cb: (socket: WebSocket) => void): void
  close(): void
}
const { WebSocketServer } = ws as unknown as {
  WebSocketServer: new (options: { server: Server; path: string }) => WebSocketServer
}

const TOKEN = 'secret-token'
const CWD = '/srv/demo'
const ref = remoteWorkspaceRef(
  { endpointId: 'machine-a', workspaceId: CWD, path: CWD },
  'codexhost',
)
const runtime = {
  location: 'remote',
  transport: 'codexhost',
  backend: 'remote-shell',
  endpointId: ref.endpointId,
  workspaceRef: ref,
  cwd: CWD,
} satisfies TerminalRuntimeRef

interface Frame {
  type: string
  streamId: string
  payload?: { args: { agentId: string; id: string } }
  value?: { type: string; sequence: number; data?: string; cols?: number; rows?: number }
}

/** 仅监听回环地址的假 Host，后附加者获得输入权。 */
class FakeHost {
  origin = ''
  calls: { method: string; args: Record<string, unknown> }[] = []
  commands: NonNullable<Frame['value']>[] = []
  terminals = new Map<string, { state: string; exitCode?: number }>()
  screen = 'prompt$ '
  snapshotCwd = CWD
  environmentCwd = CWD
  blank = true
  writable = true
  acknowledge = true
  refusal: string | undefined
  attachError: string | undefined
  failures = new Map<string, string>()
  hung = new Set<string>()
  redirect = false
  streams: { socket: WebSocket; streamId: string; id: string }[] = []
  private http!: Server
  private wss!: WebSocketServer

  async listen(): Promise<void> {
    this.http = createServer((request, response) => {
      if (this.redirect) {
        response.writeHead(302, { Location: '/elsewhere' }).end()
        return
      }
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString()))
      request.on('end', () => {
        const { method, payload } = JSON.parse(body) as {
          method: string
          payload: { args: Record<string, unknown> }
        }
        expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`)
        expect(request.url).toBe(`/api/${method}`)
        this.calls.push({ method, args: payload.args })
        if (this.hung.has(method)) return
        const code = this.failures.get(method)
        const result = code
          ? { ok: false, error: { code } }
          : { ok: true, value: this.handle(method, payload.args) }
        response.end(JSON.stringify({ result }))
      })
    })
    this.wss = new WebSocketServer({ server: this.http, path: '/api/remote.mux' })
    this.wss.on('connection', (socket) => {
      socket.on('message', (data) => this.receive(socket, JSON.parse(String(data)) as Frame))
    })
    await new Promise<void>((resolve) => this.http.listen(0, '127.0.0.1', resolve))
    this.origin = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    this.drop()
    this.wss.close()
    this.http.closeAllConnections()
    await new Promise<void>((resolve) => this.http.close(() => resolve()))
  }

  drop(): void {
    for (const { socket } of this.streams) socket.terminate()
  }

  push(value: Record<string, unknown>): void {
    const stream = this.streams.at(-1)!
    stream.socket.send(JSON.stringify({ type: 'item', streamId: stream.streamId, value }))
  }

  pushState(state: string, writable: boolean, exitCode?: number): void {
    const { id } = this.streams.at(-1)!
    this.terminals.set(id, { state, exitCode })
    this.push({ type: 'state', info: this.info(id), writable })
  }

  count(method: string): number {
    return this.calls.filter((call) => call.method === method).length
  }

  private info(id: string) {
    return { id, cwd: this.snapshotCwd, ...this.terminals.get(id) }
  }

  private handle(method: string, args: Record<string, unknown>): unknown {
    switch (method) {
      case 'session/create':
        return { sessionId: 'draft-private' }
      case 'terminal/environment':
        return { cwd: this.environmentCwd, maxInputBytes: 16 }
      case 'terminal/create': {
        const { id } = args.request as { id: string }
        this.terminals.set(id, { state: 'running' })
        return { id, cwd: CWD, state: 'running' }
      }
      case 'session/list':
        return {
          items: [{ sessionId: 'draft-private', blank: this.blank, running: false, cwd: CWD }],
        }
      case 'session/delete':
        return {}
      case 'terminal/close':
        this.terminals.delete(args.id as string)
        return null
      case 'terminal/list':
        return [...this.terminals.keys()].map((id) => this.info(id))
      default:
        throw new Error(`unexpected ${method}`)
    }
  }

  private receive(socket: WebSocket, frame: Frame): void {
    const { streamId } = frame
    if (frame.type === 'open') {
      const { id, agentId } = frame.payload!.args
      expect(agentId).toBe('draft-private')
      if (this.attachError || !this.terminals.has(id)) {
        const code = this.attachError ?? 'terminal/missing'
        socket.send(JSON.stringify({ type: 'error', streamId, error: { code } }))
        return
      }
      this.streams.push({ socket, streamId, id })
      this.push({
        type: 'snapshot',
        info: this.info(id),
        screen: this.screen,
        writable: this.writable,
      })
      return
    }
    this.commands.push(frame.value!)
    if (!this.acknowledge) return
    const ack = { type: 'ack', sequence: frame.value!.sequence, refusal: this.refusal }
    socket.send(JSON.stringify({ type: 'item', streamId, value: ack }))
  }
}

describe('CodexHostTerminalExecutionAdapter', () => {
  let host: FakeHost
  let adapter: CodexHostTerminalExecutionAdapter
  let events: TerminalExecutionEvent[]
  const check = vi.fn<() => void>()
  const connect = vi.fn(
    async (): Promise<CodexHostTerminalConnection> => ({
      origin: host.origin,
      token: TOKEN,
      nodeId: 'node-a',
      check,
    }),
  )

  const start = () => adapter.start({ sessionId: 'local-1', runtime })
  const write = (data: string) => adapter.write({ sessionId: 'local-1', data, actor: 'user' })
  const controls = () =>
    events.flatMap((event) => (event.kind === 'control' ? [event.control] : []))
  const kinds = (kind: TerminalExecutionEvent['kind']) =>
    events.filter((event) => event.kind === kind)
  const eventually = (assertion: () => void) => vi.waitFor(assertion, { timeout: 4_000 })

  beforeEach(async () => {
    host = new FakeHost()
    await host.listen()
    check.mockReset()
    connect.mockClear()
    events = []
    adapter = new CodexHostTerminalExecutionAdapter(connect)
    adapter.onEvent((event) => events.push(event))
  })

  afterEach(async () => {
    adapter.dispose()
    await host.stop()
  })

  it('创建并操作终端，不泄露草稿 ID 和令牌', async () => {
    const result = await start()
    expect(events.map((event) => event.kind)).toEqual(['started', 'output', 'control'])
    expect(events[1]).toMatchObject({ data: 'prompt$ ', reset: true })
    expect(controls()).toEqual(['writable'])

    await Promise.all([write('a'), write('b')])
    await adapter.resize('local-1', { columns: 104, rows: 32 })
    expect(host.commands).toEqual([
      { type: 'write', data: 'a', sequence: 1 },
      { type: 'write', data: 'b', sequence: 2 },
      { type: 'resize', cols: 104, rows: 32, sequence: 3 },
    ])
    host.push({ type: 'output', data: 'hello' })
    await eventually(() => expect(events.at(-1)).toMatchObject({ data: 'hello' }))
    expect(events.at(-1)).not.toHaveProperty('reset')
    expect(JSON.stringify([result, events])).not.toMatch(/draft-|secret-token/u)
  })

  it('附加前复核局域网设备，拒绝向变更的设备开流', async () => {
    const checkPeer = vi.fn(async () => {
      throw new Error('局域网设备发生变化')
    })
    connect.mockResolvedValueOnce({
      origin: host.origin,
      nodeId: 'node-a',
      token: TOKEN,
      check,
      checkPeer,
    })
    await expect(start()).rejects.toThrow('设备发生变化')
    expect(checkPeer).toHaveBeenCalledOnce()
    expect(host.streams).toHaveLength(0)
    expect(host.terminals.size).toBe(0)
  })

  it('重连时主机身份变化，保留原端进程，不附加到其他主机', async () => {
    await start()
    connect.mockResolvedValueOnce({ origin: host.origin, nodeId: 'node-b', token: TOKEN, check })
    adapter.invalidate('machine-a')
    await eventually(() => expect(kinds('error')).toHaveLength(1))
    expect(host.streams).toHaveLength(1)
    expect(host.count('terminal/close')).toBe(0)
  })

  it('拒绝超长输入，且发送前同步检查连接', async () => {
    await start()
    await expect(write('汉字汉字汉字')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_INVALID_REQUEST' },
    })
    check.mockImplementation(() => {
      throw new Error('revoked')
    })
    await expect(write('x')).rejects.toThrow('revoked')
    expect(host.commands).toEqual([])
  })

  it('短断流后附加原终端，不重放未确认的输入', async () => {
    const first = await start()
    host.acknowledge = false
    const lost = expect(write('danger')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_UNCONFIRMED', retryable: false },
    })
    await eventually(() => expect(host.commands).toHaveLength(1))
    host.screen = 'after'
    host.drop()
    await lost
    await expect(write('offline')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_OFFLINE' },
    })
    await eventually(() => expect(controls()).toEqual(['writable', 'reconnecting', 'writable']))

    expect(kinds('output').at(-1)).toMatchObject({ data: 'after', reset: true })
    expect(host.count('terminal/create')).toBe(1)
    expect(host.commands).toHaveLength(1)
    host.acknowledge = true
    await write('new')
    expect(host.commands.at(-1)).toMatchObject({ data: 'new', sequence: 1 })
    expect(await start()).toEqual(first)
  })

  it('失去输入权后只读，关闭仅解绑本窗口', async () => {
    await start()
    host.refusal = 'read-only'
    await expect(write('x')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_READ_ONLY' },
    })
    expect(controls()).toEqual(['writable', 'readonly'])
    await adapter.resize('local-1', { columns: 90, rows: 20 })
    expect(host.commands).toHaveLength(1)

    await adapter.terminate('local-1')
    expect(host.count('terminal/close')).toBe(0)
    expect(host.terminals.size).toBe(1)
    expect(kinds('exit')).toEqual([])
  })

  it('在主进程拒绝因输入权变化而错用的关闭请求', async () => {
    await start()
    await expect(adapter.terminate('local-1', 'detach')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_CONTROL_CHANGED' },
    })
    await write('x')
    host.pushState('running', false)
    await eventually(() => expect(controls().at(-1)).toBe('readonly'))
    await expect(adapter.terminate('local-1', 'terminate')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_READ_ONLY' },
    })
    await adapter.terminate('local-1', 'detach')
    expect(host.count('terminal/close')).toBe(0)
    expect(host.terminals.size).toBe(1)
    expect(kinds('exit')).toEqual([])
  })

  it('恢复可写后只应用最新尺寸', async () => {
    await start()
    host.pushState('running', false)
    await eventually(() => expect(controls().at(-1)).toBe('readonly'))
    await adapter.resize('local-1', { columns: 90, rows: 20 })
    await adapter.resize('local-1', { columns: 91, rows: 21 })
    host.pushState('running', true)
    await eventually(() =>
      expect(host.commands).toEqual([{ type: 'resize', cols: 91, rows: 21, sequence: 1 }]),
    )
  })

  it('只读流断开后不自动抢占输入权', async () => {
    await start()
    host.pushState('running', false)
    await eventually(() => expect(controls().at(-1)).toBe('readonly'))
    host.drop()
    await eventually(() => expect(kinds('output').at(-1)).toMatchObject({ stream: 'stderr' }))
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(host.streams).toHaveLength(1)
    await start()
    expect(controls().at(-1)).toBe('readonly')
    expect(host.streams).toHaveLength(1)
    expect(host.count('terminal/create')).toBe(1)
  })

  it.each([true, false])('仅回收本次创建且未被其他用途占用的空草稿 %s', async (blank) => {
    host.blank = blank
    await start()
    await adapter.terminate('local-1')
    expect(host.count('session/delete')).toBe(blank ? 1 : 0)
    expect(host.terminals.size).toBe(0)
  })
  it('关闭可写终端；失败时保留并可重试', async () => {
    await start()
    host.failures.set('terminal/close', 'host/busy')
    await expect(adapter.terminate('local-1')).rejects.toMatchObject({
      executionError: { retryable: true },
    })
    expect(kinds('exit')).toEqual([])
    host.failures.clear()
    await Promise.all([adapter.terminate('local-1'), adapter.terminate('local-1')])
    expect(host.terminals.size).toBe(0)
    expect(kinds('exit')).toHaveLength(1)
  })

  it('断线时不盲目关闭，接回后可关闭', async () => {
    await start()
    host.drop()
    await eventually(() => expect(controls().at(-1)).toBe('reconnecting'))
    await expect(adapter.terminate('local-1')).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_OFFLINE' },
    })
    expect(host.count('terminal/close')).toBe(0)
    await eventually(() => expect(controls().at(-1)).toBe('writable'))
    await adapter.terminate('local-1')
    expect(host.terminals.size).toBe(0)
  })

  it('进程退出后上报退出码并回收 Host 终端', async () => {
    await start()
    host.pushState('exited', false, 7)
    await eventually(() => expect(host.terminals.size).toBe(0))
    expect(kinds('exit')).toEqual([expect.objectContaining({ exitCode: 7 })])
  })

  it('他人接管的进程退出后不回收', async () => {
    await start()
    host.pushState('running', false)
    host.pushState('exited', false, 0)
    await eventually(() => expect(kinds('exit')).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(host.count('terminal/close')).toBe(0)
  })

  it('invalidate 只断开指定机器，并重新获取连接', async () => {
    await start()
    adapter.invalidate('machine-b')
    expect(controls()).toEqual(['writable'])
    adapter.invalidate('machine-a')
    expect(controls().at(-1)).toBe('reconnecting')
    await eventually(() => expect(controls().at(-1)).toBe('writable'))
    expect(connect).toHaveBeenCalledTimes(2)
    expect(connect).toHaveBeenLastCalledWith(ref)
    expect(host.count('terminal/create')).toBe(1)
  })

  it('重连后目标不符或原终端消失时停止，不新建也不关闭', async () => {
    await start()
    host.snapshotCwd = '/other'
    host.drop()
    await eventually(() =>
      expect(kinds('error')).toEqual([
        expect.objectContaining({
          executionError: expect.objectContaining({ code: 'WORKSPACE_MISMATCH' }),
        }),
      ]),
    )
    expect(host.count('terminal/close')).toBe(0)

    host.snapshotCwd = CWD
    events.length = 0
    await start()
    host.terminals.clear()
    host.drop()
    await eventually(() =>
      expect(kinds('error')).toEqual([
        expect.objectContaining({
          executionError: expect.objectContaining({ code: 'TERMINAL_NOT_FOUND' }),
        }),
      ]),
    )
    expect(host.count('terminal/create')).toBe(2)
  })

  it('附加失败时撤销已创建的终端', async () => {
    host.attachError = 'host/attach-failed'
    await expect(start()).rejects.toMatchObject({ hostCode: 'host/attach-failed' })
    expect(host.count('terminal/close')).toBe(1)
    expect(host.terminals.size).toBe(0)
    expect(events).toEqual([])
  })

  it('撤销失败时保留绑定，关闭可重试', async () => {
    host.attachError = 'host/attach-failed'
    host.failures.set('terminal/close', 'host/busy')
    await expect(start()).rejects.toMatchObject({ hostCode: 'host/attach-failed' })
    expect(host.terminals.size).toBe(1)
    host.failures.clear()
    await adapter.terminate('local-1')
    expect(host.terminals.size).toBe(0)
  })

  it('启动途中可取消', async () => {
    host.hung.add('session/create')
    const starting = expect(start()).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_CANCELLED' },
    })
    await eventually(() => expect(host.count('session/create')).toBe(1))
    await adapter.terminate('local-1')
    await starting
    expect(host.count('terminal/create')).toBe(0)
  })

  it.each(['node-a', 'node-b'])('草稿创建后取消启动，仅在原主机 %s 回收', async (nodeId) => {
    host.hung.add('terminal/environment')
    const starting = expect(start()).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_CANCELLED' },
    })
    await eventually(() => expect(host.count('terminal/environment')).toBe(1))
    connect.mockResolvedValueOnce({ origin: host.origin, nodeId, token: TOKEN, check })
    await adapter.terminate('local-1')
    await starting
    expect(host.count('terminal/create')).toBe(0)
    expect(host.count('session/delete')).toBe(nodeId === 'node-a' ? 1 : 0)
  })

  it('dispose 仅解绑，之后拒绝启动', async () => {
    await start()
    adapter.dispose()
    await eventually(() => expect(host.streams[0]!.socket.readyState).toBe(3))
    expect(host.count('terminal/close')).toBe(0)
    await expect(start()).rejects.toMatchObject({
      executionError: { code: 'TERMINAL_CANCELLED' },
    })
  })

  it('没有内存绑定时拒绝恢复，且不访问 Host', async () => {
    await expect(
      adapter.start({ sessionId: 'old', runtime, resume: { processId: 'codexhost:x' } }),
    ).rejects.toMatchObject({ executionError: { code: 'TERMINAL_RESUME_UNAVAILABLE' } })
    expect(connect).not.toHaveBeenCalled()
  })

  it('同一会话不能换绑到其他工作空间', async () => {
    await start()
    const other = { ...ref, path: '/other' }
    await expect(
      adapter.start({
        sessionId: 'local-1',
        runtime: { ...runtime, workspaceRef: other, cwd: other.path },
      }),
    ).rejects.toMatchObject({ executionError: { code: 'WORKSPACE_MISMATCH' } })
  })

  it('环境目录不符、无会话环境或重定向时不创建终端', async () => {
    host.environmentCwd = '/other'
    await expect(start()).rejects.toMatchObject({ executionError: { code: 'WORKSPACE_MISMATCH' } })
    host.failures.set('session/create', 'host/no-harness')
    await expect(start()).rejects.toThrow('远端没有可用的会话环境')
    host.redirect = true
    await expect(start()).rejects.toMatchObject({ executionError: { code: 'TERMINAL_OFFLINE' } })
    expect(host.count('terminal/create')).toBe(0)
  })

  it.each(['ftp://127.0.0.1', 'http://user:pass@127.0.0.1', 'http://127.0.0.1/path', 'bad'])(
    '拒绝无效地址 %s',
    async (origin) => {
      connect.mockResolvedValueOnce({ origin, token: TOKEN, nodeId: 'node-a', check })
      await expect(start()).rejects.toMatchObject({
        executionError: { code: 'TERMINAL_INVALID_CONNECTION' },
      })
      expect(host.calls).toEqual([])
    },
  )
})
