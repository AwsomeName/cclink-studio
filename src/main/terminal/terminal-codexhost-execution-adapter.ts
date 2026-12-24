import { randomUUID } from 'node:crypto'
import {
  terminalRuntimeMatchesWorkspace,
  type TerminalExecutionEvent,
  type TerminalRuntimeRef,
  type TerminalControl as Control,
} from '../../shared/terminal'
import { sameWorkspaceIdentity, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  asRecord,
  cancelledError,
  discardEmptyDraft,
  type TerminalMethod,
  CodexHostTerminalError,
  hostRequest,
  mismatchError,
  normalizeConnection,
  parseTerminalInfo,
  protocolError,
  terminalListContains,
  type CodexHostTerminalConnection,
  type CodexHostTerminalInfo,
} from './terminal-codexhost-protocol'
import {
  CodexHostTerminalStream,
  disconnected,
  readonlyError,
  type CodexHostTerminalCommand,
} from './terminal-codexhost-stream'
import type {
  TerminalCloseIntent,
  TerminalExecutionAdapter,
  TerminalExecutionEventListener,
  TerminalSize,
  TerminalStartInput,
  TerminalStartResult,
  TerminalWriteInput,
} from './terminal-execution-adapter'

const CONNECT_TIMEOUT_MS = 20_000
const DRAFT_CLEANUP_TIMEOUT_MS = 5_000
const RETRY_BASE_MS = 500
const RETRY_MAX_MS = 30_000
const STABLE_CONNECTION_MS = 30_000
const MAX_RECLAIM_ATTEMPTS = 5

/**
 * detached：只读流断开，不自动附加，因为 Host 会把输入权交给后附加者。
 * exited / orphaned：进程已退出 / 创建失败，仅剩 Host 端记录待回收。
 */
type Phase = 'starting' | 'live' | 'reconnecting' | 'detached' | 'exited' | 'orphaned'

interface Link {
  connection: CodexHostTerminalConnection
  signal: AbortSignal
}

/** 仅存于内存。draftId 不得进入事件、返回值、错误或日志。 */
interface Binding {
  readonly sessionId: string
  readonly ref: RemoteWorkspaceRef
  readonly terminalId: string
  draftId: string
  nodeId?: string
  maxInputBytes: number
  size: TerminalSize
  sizePending: boolean
  phase: Phase
  control?: Control
  /** 当前连接的取消器，每次重新核对连接时更换。 */
  abort: AbortController
  link?: Link
  stream?: CodexHostTerminalStream
  timer?: NodeJS.Timeout
  attempts: number
  liveSince: number
  starting?: Promise<TerminalStartResult>
  closing?: Promise<void>
}

export class CodexHostTerminalExecutionAdapter implements TerminalExecutionAdapter {
  readonly backend = 'remote-shell' as const
  private readonly bindings = new Map<string, Binding>()
  private readonly listeners = new Set<TerminalExecutionEventListener>()
  private disposed = false

  constructor(
    private readonly resolveConnection: (
      ref: RemoteWorkspaceRef,
    ) => Promise<CodexHostTerminalConnection>,
  ) {}

  async start(input: TerminalStartInput): Promise<TerminalStartResult> {
    if (this.disposed) throw cancelledError()
    const ref = requireCodexHostRef(input.runtime)
    const existing = this.bindings.get(input.sessionId)
    if (existing) {
      if (!sameWorkspaceIdentity(existing.ref, ref)) throw mismatchError()
      const requested = input.resume?.processId
      if (requested !== undefined && String(requested) !== processId(existing))
        throw resumeUnavailable()
      if (!isFinished(existing)) return this.reuse(existing)
      throw resumeUnavailable()
    }
    // 绑定只在内存中。重启后不凭外部 processId 附加，也不擅自新建。
    if (input.resume) throw resumeUnavailable()

    const binding: Binding = {
      sessionId: input.sessionId,
      ref: { ...ref },
      terminalId: randomUUID(),
      draftId: '',
      maxInputBytes: 0,
      size: normalizeSize(input.size),
      sizePending: false,
      phase: 'starting',
      abort: new AbortController(),
      attempts: 0,
      liveSince: 0,
    }
    this.bindings.set(binding.sessionId, binding)
    binding.starting = this.create(binding).finally(() => {
      binding.starting = undefined
    })
    return binding.starting
  }

  async write(input: TerminalWriteInput): Promise<void> {
    const binding = this.requireBinding(input.sessionId)
    const stream = requireWritable(binding)
    if (!input.data) return
    if (Buffer.byteLength(input.data, 'utf8') > binding.maxInputBytes)
      throw new CodexHostTerminalError(
        'TERMINAL_INVALID_REQUEST',
        `单次输入不能超过 ${binding.maxInputBytes} 字节，本次未发送`,
      )
    await stream.send({ type: 'write', data: input.data })
  }

  /** 不可写时只记住尺寸，待 Host 确认可写后应用。 */
  async resize(sessionId: string, size: TerminalSize): Promise<void> {
    const binding = this.requireBinding(sessionId)
    binding.size = normalizeSize(size)
    binding.sizePending = true
    await this.flushSize(binding)
  }

  async terminate(sessionId: string, intent?: TerminalCloseIntent): Promise<void> {
    const binding = this.bindings.get(sessionId)
    if (!binding) return
    // The Host may reassign input after the renderer checks the confirmation.
    // A view-only request must never reach closeRemote, even during startup or cleanup.
    if (intent === 'detach') {
      if (binding.control !== 'readonly' || isFinished(binding))
        throw new CodexHostTerminalError('TERMINAL_CONTROL_CHANGED', '终端输入权已变化，请重新关闭')
      return this.unbind(binding)
    }
    if (intent === 'terminate' && binding.control === 'readonly') throw readonlyError()
    if (binding.phase === 'starting') {
      binding.abort.abort()
      await binding.starting?.catch(() => undefined)
      if (!this.owns(binding)) return
    }
    if (isFinished(binding)) return this.reclaim(binding)
    if (binding.control === 'readonly') return this.unbind(binding)
    if (binding.phase !== 'live') {
      // 断线期间可能已被他人接管，核实前不关闭进程。
      if (binding.timer) this.scheduleReconnect(binding, 0)
      throw new CodexHostTerminalError(
        'TERMINAL_OFFLINE',
        '连接中断，尚未关闭远端终端；重连后可重试',
        true,
      )
    }
    await this.reclaim(binding)
  }

  onEvent(listener: TerminalExecutionEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 连接变更：断开旧地址并对原终端重新核对。省略 machineId 时作用于全部。 */
  invalidate(machineId?: string): void {
    for (const binding of [...this.bindings.values()]) {
      if (machineId !== undefined && binding.ref.endpointId !== machineId) continue
      binding.attempts = 0
      binding.abort.abort()
      if (isFinished(binding)) this.scheduleReclaim(binding)
      else if (binding.phase === 'reconnecting' && binding.timer) this.scheduleReconnect(binding, 0)
    }
  }

  /** 仅解绑本窗口，不结束远端进程；进行中的创建会尽力撤销。 */
  dispose(): void {
    this.disposed = true
    this.listeners.clear()
    for (const binding of [...this.bindings.values()]) this.unbind(binding)
  }

  private async create(binding: Binding): Promise<TerminalStartResult> {
    let createSent = false
    try {
      const link = await this.connect(binding)
      const request = (method: TerminalMethod, args: Record<string, unknown>) =>
        hostRequest(link.connection, method, args, link.signal)

      const draft = asRecord(
        await request('session/create', {
          request: { cwd: binding.ref.path, initialModel: { harnessId: 'codex' } },
        }),
      )
      // 只使用内部草稿，绝不落到用户对话。
      if (typeof draft?.sessionId !== 'string' || !draft.sessionId.startsWith('draft-'))
        throw protocolError()
      binding.draftId = draft.sessionId
      binding.link = link

      const environment = asRecord(
        await request('terminal/environment', { agentId: binding.draftId }),
      )
      if (environment?.cwd !== binding.ref.path) throw mismatchError()
      const maxInputBytes = environment.maxInputBytes
      if (typeof maxInputBytes !== 'number' || !(maxInputBytes > 0)) throw protocolError()
      binding.maxInputBytes = maxInputBytes

      createSent = true
      const { columns, rows } = binding.size
      const info = parseTerminalInfo(
        await request('terminal/create', {
          agentId: binding.draftId,
          request: { id: binding.terminalId, cols: columns, rows },
        }),
      )
      if (!matches(binding, info)) throw mismatchError()
      await this.attach(binding, link)
      return startResult(binding)
    } catch (error) {
      // create 超时也可能已生效，按自选 id 撤销；撤销失败则保留以便重试。
      if (createSent) {
        binding.phase = 'orphaned'
        await this.reclaim(binding).catch(() => this.scheduleReclaim(binding))
      } else {
        if (binding.draftId) await this.discardUnusedDraft(binding)
        this.unbind(binding)
      }
      throw error
    }
  }

  private reuse(binding: Binding): Promise<TerminalStartResult> {
    if (binding.starting) return binding.starting
    if (binding.control)
      this.emit({
        kind: 'control',
        sessionId: binding.sessionId,
        control: binding.control,
        timestamp: Date.now(),
      })
    if (binding.phase === 'reconnecting' && binding.timer) {
      this.scheduleReconnect(binding, 0)
    }
    return Promise.resolve(startResult(binding))
  }

  private async connect(binding: Binding): Promise<Link> {
    binding.abort.abort()
    const abort = (binding.abort = new AbortController())
    return this.resolveLink(binding, abort.signal)
  }

  private async resolveLink(binding: Binding, signal: AbortSignal): Promise<Link> {
    const connection = normalizeConnection(
      await raceAbort(this.resolveConnection({ ...binding.ref }), signal),
    )
    connection.check()
    if (binding.nodeId && binding.nodeId !== connection.nodeId) throw mismatchError()
    binding.nodeId = connection.nodeId
    return { connection, signal }
  }

  /** 收到并核对首帧快照后完成。 */
  private async attach(binding: Binding, link: Link): Promise<void> {
    // WebSocket bypasses fetch, so apply the route's LAN identity guard before its handshake.
    if (link.connection.checkPeer)
      await link.connection.checkPeer(AbortSignal.any([link.signal, AbortSignal.timeout(2000)]))
    return new Promise<void>((resolve, reject) => {
      if (link.signal.aborted) throw cancelledError()
      let attached = false
      const cancel = () => stream.close(cancelledError())
      const verify = (info: CodexHostTerminalInfo) => {
        if (matches(binding, info)) return true
        stream.close(mismatchError())
        return false
      }
      const stream = new CodexHostTerminalStream(
        link.connection,
        { agentId: binding.draftId, id: binding.terminalId },
        {
          onSnapshot: (info, screen, writable) => {
            if (isFinished(binding) || !verify(info)) return
            if (!attached) {
              attached = true
              binding.stream = stream
              binding.link = link
              binding.liveSince = Date.now()
              if (binding.phase === 'starting')
                this.emit({
                  kind: 'started',
                  sessionId: binding.sessionId,
                  processId: processId(binding),
                  timestamp: Date.now(),
                })
              binding.phase = 'live'
              resolve()
            }
            this.output(binding, screen, 'stdout', true)
            this.applyState(binding, info, writable)
          },
          onOutput: (data) => this.output(binding, data, 'stdout'),
          onState: (info, writable) => {
            if (!isFinished(binding) && verify(info)) this.applyState(binding, info, writable)
          },
          onReadonly: () => this.setControl(binding, 'readonly'),
          onClose: (error) => {
            link.signal.removeEventListener('abort', cancel)
            if (!attached) return reject(error)
            binding.stream = undefined
            binding.link = undefined
            this.handleDrop(binding, error)
          },
        },
      )
      link.signal.addEventListener('abort', cancel, { once: true })
    })
  }

  private applyState(
    binding: Binding,
    info: CodexHostTerminalInfo,
    writable: boolean | undefined,
  ): void {
    if (info.state === 'running') {
      if (writable !== undefined) this.setControl(binding, writable ? 'writable' : 'readonly')
      return
    }
    // 退出帧的 writable 不代表归属，以退出前最后确认的输入权为准。
    const owned = binding.control !== 'readonly'
    binding.phase = 'exited'
    binding.attempts = 0
    const finish = () => {
      if (!this.owns(binding)) return
      this.emit({
        kind: 'exit',
        sessionId: binding.sessionId,
        exitCode: info.exitCode,
        signal: info.signal,
        timestamp: Date.now(),
      })
      if (owned) void this.reclaim(binding).catch(() => this.scheduleReclaim(binding))
      else this.unbind(binding)
    }
    // 启动即退出时，让 start 的 running 结果先于 exit 到达调用方。
    if (binding.starting) setImmediate(finish)
    else finish()
  }

  private handleDrop(binding: Binding, error: Error): void {
    if (!this.owns(binding) || isFinished(binding)) return
    if (isMismatch(error)) return this.lose(binding, error)
    if (binding.control === 'readonly') {
      binding.phase = 'detached'
      this.output(
        binding,
        '\r\n[只读连接已断开。为避免抢占其他窗口的输入权，未自动重连]\r\n',
        'stderr',
      )
      return
    }
    if (Date.now() - binding.liveSince >= STABLE_CONNECTION_MS) binding.attempts = 0
    binding.phase = 'reconnecting'
    const recover = () => {
      if (binding.phase !== 'reconnecting') return
      this.setControl(binding, 'reconnecting')
      this.scheduleReconnect(binding)
    }
    // 关闭请求在途时先等结果，避免重连取消它。
    if (binding.closing) void binding.closing.then(recover, recover)
    else recover()
  }

  private scheduleReconnect(binding: Binding, delay = retryDelay(binding.attempts++)): void {
    if (!this.owns(binding) || binding.phase !== 'reconnecting') return
    this.schedule(binding, delay, () => void this.reconnect(binding))
  }

  private async reconnect(binding: Binding): Promise<void> {
    const connecting = this.connect(binding)
    const abort = binding.abort
    let link: Link | undefined
    try {
      link = await connecting
      await this.attach(binding, link)
    } catch (error) {
      const lost =
        isMismatch(error) || (link && isHostRefusal(error) && (await this.isMissing(binding, link)))
      // 等待期间可能已解绑，或被新一轮核对取代。
      if (!this.owns(binding) || binding.abort !== abort) return
      if (!lost) return this.scheduleReconnect(binding)
      this.lose(
        binding,
        isMismatch(error)
          ? error
          : new CodexHostTerminalError('TERMINAL_NOT_FOUND', '原远端终端已不存在，请另开终端'),
      )
    }
  }

  /** 只有 Host 明确作答才算丢失；查询失败按未知处理。 */
  private async isMissing(binding: Binding, link: Link): Promise<boolean> {
    try {
      const list = await hostRequest(
        link.connection,
        'terminal/list',
        { sessionId: binding.draftId },
        link.signal,
      )
      return !terminalListContains(list, binding.terminalId)
    } catch (error) {
      return isHostRefusal(error) && /(?:^|[/-])not-found$/u.test(error.hostCode ?? '')
    }
  }

  /** 关闭 Host 终端，确认后才解绑。失败时保留绑定供重试。 */
  private reclaim(binding: Binding): Promise<void> {
    binding.closing ??= this.closeRemote(binding)
      .then(() => {
        const announce = this.owns(binding) && !isFinished(binding)
        this.unbind(binding)
        if (announce)
          this.emit({
            kind: 'exit',
            sessionId: binding.sessionId,
            signal: 'client_close',
            timestamp: Date.now(),
          })
      })
      .finally(() => {
        binding.closing = undefined
      })
    return binding.closing
  }

  private async closeRemote(binding: Binding): Promise<void> {
    const link =
      binding.link && !binding.link.signal.aborted ? binding.link : await this.connect(binding)
    try {
      await hostRequest(
        link.connection,
        'terminal/close',
        { agentId: binding.draftId, id: binding.terminalId },
        link.signal,
      )
    } catch (error) {
      // 上次关闭可能已生效但回执丢失。
      if (!isHostRefusal(error) || !(await this.isMissing(binding, link))) throw error
    }
    await this.cleanDraft(binding, link)
  }

  /** 启动可能因取消而失败，原连接已中止。重新取得连接并核对主机后再回收。 */
  private async discardUnusedDraft(binding: Binding): Promise<void> {
    const signal = AbortSignal.timeout(DRAFT_CLEANUP_TIMEOUT_MS)
    try {
      const link =
        binding.link && !binding.link.signal.aborted
          ? binding.link
          : await this.resolveLink(binding, signal)
      await this.cleanDraft(binding, link)
    } catch {
      console.warn('[Terminal] 未能重新连接 CodexHost，已保留草稿')
    }
  }

  private async cleanDraft(binding: Binding, link: Link) {
    // Closing a terminal must not remove a draft reused for a message or another PTY.
    await discardEmptyDraft(link.connection, binding.draftId, binding.ref.path, link.signal).catch(
      () => {
        console.warn('[Terminal] 未能核对 CodexHost 空草稿，已保留')
      },
    )
  }

  private scheduleReclaim(binding: Binding): void {
    if (!this.owns(binding) || binding.attempts >= MAX_RECLAIM_ATTEMPTS) return
    this.schedule(binding, retryDelay(binding.attempts++), () => {
      void this.reclaim(binding).catch(() => this.scheduleReclaim(binding))
    })
  }

  private schedule(binding: Binding, delay: number, action: () => void): void {
    clearTimeout(binding.timer)
    binding.timer = setTimeout(() => {
      binding.timer = undefined
      action()
    }, delay)
    binding.timer.unref()
  }

  private async flushSize(binding: Binding): Promise<void> {
    if (!binding.sizePending || binding.phase !== 'live' || binding.control !== 'writable') return
    binding.sizePending = false
    const { columns, rows } = binding.size
    const command: CodexHostTerminalCommand = { type: 'resize', cols: columns, rows }
    await binding.stream?.send(command)
  }

  private setControl(binding: Binding, control: Control): void {
    if (!this.owns(binding) || isFinished(binding) || binding.control === control) return
    binding.control = control
    this.emit({ kind: 'control', sessionId: binding.sessionId, timestamp: Date.now(), control })
    if (control === 'writable') void this.flushSize(binding).catch(() => undefined)
  }

  private output(binding: Binding, data: string, stream: 'stdout' | 'stderr', reset = false): void {
    if (!this.owns(binding)) return
    // The existing IPC bounds each output event. Split at code point boundaries.
    for (let offset = 0; offset < data.length || offset === 0; ) {
      let end = Math.min(data.length, offset + 900000)
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--
      this.emit({
        kind: 'output',
        sessionId: binding.sessionId,
        data: data.slice(offset, end),
        stream,
        timestamp: Date.now(),
        ...(reset && !offset ? { reset: true } : {}),
      })
      if (end === data.length) break
      offset = end
    }
  }

  private lose(binding: Binding, error: CodexHostTerminalError): void {
    this.unbind(binding)
    this.emit({
      kind: 'error',
      sessionId: binding.sessionId,
      message: error.message,
      executionError: error.executionError,
      timestamp: Date.now(),
    })
  }

  private unbind(binding: Binding): void {
    if (this.owns(binding)) this.bindings.delete(binding.sessionId)
    clearTimeout(binding.timer)
    binding.timer = undefined
    binding.abort.abort()
  }

  private owns(binding: Binding): boolean {
    return this.bindings.get(binding.sessionId) === binding
  }

  private requireBinding(sessionId: string): Binding {
    const binding = this.bindings.get(sessionId)
    if (!binding || isFinished(binding))
      throw new CodexHostTerminalError('TERMINAL_NOT_FOUND', '远程终端不存在或已经退出')
    return binding
  }

  private emit(event: TerminalExecutionEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

function requireCodexHostRef(runtime: TerminalRuntimeRef): RemoteWorkspaceRef {
  const ref = runtime.workspaceRef
  if (
    ref.kind !== 'remote' ||
    ref.transport !== 'codexhost' ||
    !ref.path ||
    !terminalRuntimeMatchesWorkspace(runtime)
  )
    throw mismatchError()
  return ref
}

function requireWritable(binding: Binding): CodexHostTerminalStream {
  if (binding.control === 'readonly') throw readonlyError()
  if (binding.phase !== 'live' || binding.control !== 'writable' || !binding.stream)
    throw disconnected()
  return binding.stream
}

function matches(binding: Binding, info: CodexHostTerminalInfo): boolean {
  return info.id === binding.terminalId && info.cwd === binding.ref.path
}

function isFinished(binding: Binding): boolean {
  return binding.phase === 'exited' || binding.phase === 'orphaned'
}

function isHostRefusal(error: unknown): error is CodexHostTerminalError {
  return error instanceof CodexHostTerminalError && error.hostCode !== undefined
}

function isMismatch(error: unknown): error is CodexHostTerminalError {
  return (
    error instanceof CodexHostTerminalError && error.executionError.code === 'WORKSPACE_MISMATCH'
  )
}

function processId(binding: Binding): string {
  return `codexhost:${binding.terminalId}`
}

function startResult(binding: Binding): TerminalStartResult {
  return { sessionId: binding.sessionId, status: 'running', processId: processId(binding) }
}

function resumeUnavailable(): CodexHostTerminalError {
  return new CodexHostTerminalError(
    'TERMINAL_RESUME_UNAVAILABLE',
    '本次运行中没有该远程终端的绑定，无法恢复；请另开终端',
  )
}

function normalizeSize(size?: TerminalSize): TerminalSize {
  const columns = Math.floor(size?.columns ?? 120)
  const rows = Math.floor(size?.rows ?? 32)
  if (!(columns >= 2 && columns <= 1_000 && rows >= 1 && rows <= 1_000))
    throw new CodexHostTerminalError('TERMINAL_INVALID_SIZE', '远程终端尺寸无效')
  return { columns, rows }
}

function retryDelay(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(attempts, 10))
}

/** 连接回调不接受取消信号，由此处保证超时和取消。 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(cancelledError())
    const timer = setTimeout(() => reject(disconnected()), CONNECT_TIMEOUT_MS)
    signal.addEventListener('abort', cancel, { once: true })
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    })
    if (signal.aborted) cancel()
  })
}
