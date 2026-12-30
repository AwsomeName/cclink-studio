import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { basename, isAbsolute, join } from 'node:path'
import { killWindowsProcessTree } from './windows-agent-cli'
import { sourceDenyRules } from '../tools/space-source-protection'
import type {
  ClaudeActiveQuery,
  ClaudeControlMethod,
  ClaudeForkSessionInput,
  ClaudeForkSessionResult,
  ClaudeLane,
  ClaudeModelInfo,
  ClaudeNativeCommandInfo,
  ClaudeQueryCallbacks,
  ClaudeQueryStartOptions,
  ClaudeSdkMessage,
  ClaudeTransport,
  ClaudeUsageProbeResponse,
  ClaudeUserMessage,
  MainToWorkerMessage,
  WorkerToMainMessage,
} from './claude-transport-types'

const WORKER_READY_TIMEOUT_MS = 15_000
const WORKER_CLOSE_KILL_GRACE_MS = 2_000
const WORKER_FORCE_KILL_GRACE_MS = 500
const FORK_TIMEOUT_MS = 30_000

const STUDIO_WORKER_BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'SystemRoot',
  'COMSPEC',
  'USERPROFILE',
] as const

export interface ClaudeSdkBridgeOptions {
  /** Resolves the integrity-verified absolute path to `sdk.mjs`. */
  resolveSdkEntryPath: () => Promise<string>
  /** Path to the built `claude-sdk-worker.js` script; defaults to sibling file in `out/main/`. */
  workerScriptPath?: string
  /** Executable used to spawn the worker; defaults to `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. */
  execPath?: string
  /** Optional extra args inserted before `workerScriptPath` (e.g. test runners). */
  execArgv?: string[]
  /** Override whether `ELECTRON_RUN_AS_NODE=1` is injected (default true). */
  runAsNode?: boolean
}

/**
 * Main-process bridge for ADR 0093: runs the downloaded `@anthropic-ai/claude-agent-sdk`
 * exclusively inside isolated per-request Node child processes over stdio NDJSON.
 *
 * Main process never imports or evaluates `sdk.mjs`, and `studio-api-key` vs `own-login`
 * lanes never share a worker process.
 */
export class ClaudeSdkBridge implements ClaudeTransport {
  private readonly resolveSdkEntryPath: () => Promise<string>
  private readonly workerScriptPath: string
  private readonly execPath: string
  private readonly execArgv: string[]
  private readonly runAsNode: boolean

  constructor(options: ClaudeSdkBridgeOptions) {
    this.resolveSdkEntryPath = options.resolveSdkEntryPath
    this.workerScriptPath = options.workerScriptPath ?? resolveDefaultWorkerScriptPath()
    this.execPath = options.execPath ?? process.execPath
    this.execArgv = options.execArgv ?? []
    this.runAsNode = options.runAsNode ?? true
  }

  async startQuery(
    options: ClaudeQueryStartOptions,
    callbacks: ClaudeQueryCallbacks = {},
  ): Promise<ClaudeActiveQuery> {
    if (!options.executablePath || !isAbsolute(options.executablePath)) {
      throw new Error('Claude Code 可执行文件路径必须是显式绝对路径')
    }
    const sdkPath = await this.resolveSdkEntryPath()
    // Compute main-process space-source Seatbelt rules here because bindSpaceSource()
    // lives in the main process and is not bound inside the isolated worker process.
    const mainSpaceDenyRules = sourceDenyRules()
    if (mainSpaceDenyRules.length > 0 && process.platform !== 'darwin') {
      throw new Error('当前系统无法隔离空间源码，已阻止直接执行 Agent 命令')
    }
    const mergedDenyRules = [...mainSpaceDenyRules, ...(options.extraSandboxDenyRules ?? [])]
    const workerOptions: ClaudeQueryStartOptions =
      mergedDenyRules.length > 0 ? { ...options, extraSandboxDenyRules: mergedDenyRules } : options
    const workerEnv = buildWorkerProcessEnv(workerOptions.lane, workerOptions.env, this.runAsNode)
    const worker = this.spawnWorker(sdkPath, workerEnv)
    const session = new WorkerQuerySession(worker, callbacks)
    try {
      await session.start(workerOptions)
      return session
    } catch (error) {
      session.forceKill()
      throw error
    }
  }

  async forkSession(
    input: ClaudeForkSessionInput,
    signal?: AbortSignal,
  ): Promise<ClaudeForkSessionResult> {
    signal?.throwIfAborted()
    const sdkPath = await this.resolveSdkEntryPath()
    const workerEnv = buildForkWorkerEnv(input.configDir, this.runAsNode)
    const worker = this.spawnWorker(sdkPath, workerEnv)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined

    try {
      return await new Promise<ClaudeForkSessionResult>((resolve, reject) => {
        let settled = false
        let stderrTail = ''
        const finish = (error?: Error, result?: ClaudeForkSessionResult): void => {
          if (settled) return
          settled = true
          if (error) reject(error)
          else resolve(result!)
        }

        const parser = createNdjsonLineReader((line) => {
          const message = parseWorkerMessage(line)
          if (!message) return
          if (message.type === 'worker.ready') {
            writeWorkerMessage(worker, {
              type: 'session.fork',
              id: 'fork-1',
              sessionId: input.sessionId,
              dir: input.dir,
              points: input.points,
            })
            return
          }
          if (message.type === 'session.fork_result' && message.id === 'fork-1') {
            if (message.error) finish(new Error(message.error))
            else if (message.result) finish(undefined, message.result)
            else finish(new Error('Claude 分支边界核验失败'))
          }
        })

        worker.stdout.setEncoding('utf8')
        worker.stdout.on('data', parser)
        worker.stderr.setEncoding('utf8')
        worker.stderr.on('data', (chunk: string) => {
          stderrTail = (stderrTail + chunk).slice(-2000)
        })
        worker.once('error', (error) => finish(error))
        worker.once('exit', (code, exitSignal) => {
          finish(
            new Error(
              stderrTail.trim() ||
                `Claude 分支 Worker 异常退出 (code=${code ?? 'null'}, signal=${exitSignal ?? 'null'})`,
            ),
          )
        })

        timer = setTimeout(() => finish(new Error('Claude 分支超时')), FORK_TIMEOUT_MS)
        onAbort = () => finish(new Error('Claude 分支已取消'))
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      terminateWorker(worker)
    }
  }

  private spawnWorker(sdkPath: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
    return spawn(this.execPath, [...this.execArgv, this.workerScriptPath, '--sdk-path', sdkPath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
  }
}

class WorkerQuerySession implements ClaudeActiveQuery {
  private readonly worker: ChildProcessWithoutNullStreams
  private readonly callbacks: ClaudeQueryCallbacks
  private readonly eventQueue: ClaudeSdkMessage[] = []
  private readonly pendingControls = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  private controlSeq = 0
  private spawnedPid: number | null = null
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private startedResolve: (() => void) | null = null
  private startedReject: ((error: Error) => void) | null = null
  private eventWake: (() => void) | null = null
  private streamDone = false
  private streamError: Error | null = null
  private stderrTail = ''
  private closed = false

  constructor(worker: ChildProcessWithoutNullStreams, callbacks: ClaudeQueryCallbacks) {
    this.worker = worker
    this.callbacks = callbacks
    this.attachStreams()
  }

  get pid(): number | null {
    return this.spawnedPid
  }

  async start(options: ClaudeQueryStartOptions): Promise<void> {
    const ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    const started = new Promise<void>((resolve, reject) => {
      this.startedResolve = resolve
      this.startedReject = reject
    })

    const timer = setTimeout(() => {
      const error = new Error('Claude SDK Worker 启动超时')
      this.failAll(error)
    }, WORKER_READY_TIMEOUT_MS)

    try {
      await ready
      writeWorkerMessage(this.worker, { type: 'query.start', options })
      await started
    } finally {
      clearTimeout(timer)
      this.readyResolve = null
      this.readyReject = null
      this.startedResolve = null
      this.startedReject = null
    }
  }

  pushUserMessage(message: ClaudeUserMessage): void {
    if (this.closed || this.streamDone) {
      throw new Error('当前输入通道已关闭')
    }
    writeWorkerMessage(this.worker, { type: 'query.user_message', message })
  }

  closeInput(): void {
    if (this.closed) return
    writeWorkerMessage(this.worker, { type: 'query.close_input' })
  }

  getContextUsage(): Promise<unknown> {
    return this.sendControl('get_context_usage')
  }

  supportedCommands(): Promise<ClaudeNativeCommandInfo[]> {
    return this.sendControl('supported_commands') as Promise<ClaudeNativeCommandInfo[]>
  }

  supportedModels(): Promise<ClaudeModelInfo[]> {
    return this.sendControl('supported_models') as Promise<ClaudeModelInfo[]>
  }

  initializationResult(): Promise<Record<string, unknown>> {
    return this.sendControl('initialization_result') as Promise<Record<string, unknown>>
  }

  getUsage(): Promise<ClaudeUsageProbeResponse> {
    return this.sendControl('get_usage') as Promise<ClaudeUsageProbeResponse>
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const closedError = new Error('Claude SDK Worker 已关闭')
    if (this.readyReject) {
      this.readyReject(closedError)
      this.readyReject = null
    }
    if (this.startedReject) {
      this.startedReject(closedError)
      this.startedReject = null
    }
    writeWorkerMessage(this.worker, { type: 'query.close' })
    this.endWorkerStdinAndScheduleCleanup(WORKER_CLOSE_KILL_GRACE_MS)
  }

  forceKill(): void {
    this.closed = true
    const killedError = new Error('Claude SDK Worker 已强制终止')
    if (this.readyReject) {
      this.readyReject(killedError)
      this.readyReject = null
    }
    if (this.startedReject) {
      this.startedReject(killedError)
      this.startedReject = null
    }
    writeWorkerMessage(this.worker, { type: 'query.force_kill' })
    this.endWorkerStdinAndScheduleCleanup(WORKER_FORCE_KILL_GRACE_MS)
  }

  private endWorkerStdinAndScheduleCleanup(graceMs: number): void {
    try {
      this.worker.stdin.end()
    } catch {
      // Stdin already closed.
    }
    const timer = setTimeout(() => terminateWorker(this.worker), graceMs)
    timer.unref()
    this.worker.once('exit', () => clearTimeout(timer))
  }

  [Symbol.asyncIterator](): AsyncIterator<ClaudeSdkMessage> {
    return {
      next: async (): Promise<IteratorResult<ClaudeSdkMessage>> => {
        while (true) {
          if (this.eventQueue.length > 0) {
            return { value: this.eventQueue.shift()!, done: false }
          }
          if (this.streamError) {
            const error = this.streamError
            this.streamError = null
            this.streamDone = true
            throw error
          }
          if (this.streamDone) {
            return { value: undefined, done: true }
          }
          await new Promise<void>((resolve) => {
            this.eventWake = resolve
          })
        }
      },
      return: async (): Promise<IteratorResult<ClaudeSdkMessage>> => {
        this.close()
        return { value: undefined, done: true }
      },
    }
  }

  private sendControl(method: ClaudeControlMethod): Promise<unknown> {
    if (this.closed || this.streamDone) {
      return Promise.reject(new Error('Claude SDK Worker 已关闭'))
    }
    const id = `ctl-${++this.controlSeq}`
    return new Promise<unknown>((resolve, reject) => {
      this.pendingControls.set(id, { resolve, reject })
      writeWorkerMessage(this.worker, { type: 'control.request', id, method })
    })
  }

  private attachStreams(): void {
    this.worker.stdout.setEncoding('utf8')
    this.worker.stdout.on(
      'data',
      createNdjsonLineReader((line) => {
        const message = parseWorkerMessage(line)
        if (!message) return
        this.handleWorkerMessage(message)
      }),
    )

    this.worker.stderr.setEncoding('utf8')
    this.worker.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000)
      this.callbacks.onStderr?.(chunk)
    })

    this.worker.once('error', (error) => {
      this.failAll(error)
    })

    this.worker.once('exit', (code, signal) => {
      if (this.streamDone) {
        this.rejectPendingControls(new Error('Claude SDK Worker 已退出'))
        return
      }
      if (this.closed) {
        this.finishStream()
        this.rejectPendingControls(new Error('Claude SDK Worker 已关闭'))
        return
      }
      const detail =
        this.stderrTail.trim() ||
        `Claude SDK Worker 异常退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
      this.failAll(new Error(detail))
    })
  }

  private handleWorkerMessage(message: WorkerToMainMessage): void {
    switch (message.type) {
      case 'worker.ready':
        this.readyResolve?.()
        return
      case 'query.started':
        this.startedResolve?.()
        return
      case 'query.spawned':
        this.spawnedPid = message.pid
        return
      case 'query.stderr':
        this.stderrTail = (this.stderrTail + message.chunk).slice(-2000)
        this.callbacks.onStderr?.(message.chunk)
        return
      case 'query.event':
        this.eventQueue.push(message.event)
        this.wakeIterator()
        return
      case 'query.end':
        this.closed = true
        this.finishStream()
        this.rejectPendingControls(new Error('Claude 查询已结束'))
        this.endWorkerStdinAndScheduleCleanup(WORKER_CLOSE_KILL_GRACE_MS)
        return
      case 'query.error': {
        this.closed = true
        const error = new Error(message.message)
        if (this.startedReject) {
          this.startedReject(error)
          this.startedReject = null
        }
        this.failStream(error)
        this.rejectPendingControls(error)
        this.endWorkerStdinAndScheduleCleanup(WORKER_CLOSE_KILL_GRACE_MS)
        return
      }
      case 'control.response': {
        const pending = this.pendingControls.get(message.id)
        if (!pending) return
        this.pendingControls.delete(message.id)
        if (message.error !== undefined) pending.reject(new Error(message.error))
        else pending.resolve(message.result)
        return
      }
      case 'callback.pre_tool_use':
        void this.handlePreToolUse(message.id, message.input, message.toolUseID)
        return
      case 'callback.can_use_tool':
        void this.handleCanUseTool(message.id, message.toolName, message.input, message.options)
        return
      case 'session.fork_result':
        return
    }
  }

  private async handlePreToolUse(
    id: string,
    input: Parameters<NonNullable<ClaudeQueryCallbacks['onPreToolUse']>>[0],
    toolUseID?: string,
  ): Promise<void> {
    try {
      const result = this.callbacks.onPreToolUse
        ? await this.callbacks.onPreToolUse(input, toolUseID)
        : { continue: true }
      writeWorkerMessage(this.worker, { type: 'callback.response', id, result })
    } catch (error) {
      writeWorkerMessage(this.worker, {
        type: 'callback.response',
        id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private async handleCanUseTool(
    id: string,
    toolName: string,
    input: Record<string, unknown>,
    options: Parameters<NonNullable<ClaudeQueryCallbacks['onCanUseTool']>>[2],
  ): Promise<void> {
    try {
      const result = this.callbacks.onCanUseTool
        ? await this.callbacks.onCanUseTool(toolName, input, options)
        : { behavior: 'deny', message: '未注册权限处理器', toolUseID: options.toolUseID }
      writeWorkerMessage(this.worker, { type: 'callback.response', id, result })
    } catch (error) {
      writeWorkerMessage(this.worker, {
        type: 'callback.response',
        id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private finishStream(): void {
    this.streamDone = true
    this.wakeIterator()
  }

  private failStream(error: Error): void {
    if (!this.streamDone && !this.streamError) {
      this.streamError = error
    }
    this.streamDone = true
    this.wakeIterator()
  }

  private failAll(error: Error): void {
    if (this.readyReject) {
      this.readyReject(error)
      this.readyReject = null
    }
    if (this.startedReject) {
      this.startedReject(error)
      this.startedReject = null
    }
    this.failStream(error)
    this.rejectPendingControls(error)
  }

  private rejectPendingControls(error: Error): void {
    for (const pending of this.pendingControls.values()) {
      pending.reject(error)
    }
    this.pendingControls.clear()
  }

  private wakeIterator(): void {
    const wake = this.eventWake
    this.eventWake = null
    wake?.()
  }
}

export function resolveDefaultWorkerScriptPath(baseDir = __dirname): string {
  return basename(baseDir) === 'chunks'
    ? join(baseDir, '..', 'claude-sdk-worker.js')
    : join(baseDir, 'claude-sdk-worker.js')
}

export function buildWorkerProcessEnv(
  lane: ClaudeLane,
  optionsEnv: Record<string, string | undefined>,
  runAsNode = true,
  hostEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (lane === 'studio-api-key') {
    const env: NodeJS.ProcessEnv = {}
    for (const key of STUDIO_WORKER_BASE_ENV_KEYS) {
      if (hostEnv[key] !== undefined) env[key] = hostEnv[key]
    }
    if (optionsEnv.CLAUDE_CONFIG_DIR) {
      env.CLAUDE_CONFIG_DIR = optionsEnv.CLAUDE_CONFIG_DIR
    }
    if (runAsNode) env.ELECTRON_RUN_AS_NODE = '1'
    return env
  }

  const env: NodeJS.ProcessEnv = { ...hostEnv }
  for (const key of Object.keys(env)) {
    if (/^(CCLINK_|ELECTRON_)/.test(key) || key === 'CLAUDECODE') delete env[key]
  }
  if (runAsNode) env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

export function buildForkWorkerEnv(
  configDir: string,
  runAsNode = true,
  hostEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    CLAUDE_CONFIG_DIR: configDir,
  }
  for (const key of ['HOME', 'USERPROFILE', 'PATH', 'TMPDIR'] as const) {
    if (hostEnv[key] !== undefined) env[key] = hostEnv[key]
  }
  if (runAsNode) env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

function writeWorkerMessage(
  worker: ChildProcessWithoutNullStreams,
  message: MainToWorkerMessage,
): void {
  if (worker.killed || worker.stdin.destroyed || worker.stdin.writableEnded) return
  try {
    worker.stdin.write(`${JSON.stringify(message)}\n`)
  } catch {
    // Worker stdin closed concurrently.
  }
}

function terminateWorker(worker: ChildProcessWithoutNullStreams): void {
  if (worker.exitCode !== null || worker.signalCode !== null) return
  try {
    if (process.platform === 'win32') killWindowsProcessTree(worker)
    else worker.kill('SIGKILL')
  } catch {
    // Worker already exited.
  }
}

function createNdjsonLineReader(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = ''
  return (chunk: string) => {
    buffer += chunk
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, '')
      buffer = buffer.slice(newlineIndex + 1)
      if (line.trim()) onLine(line)
      newlineIndex = buffer.indexOf('\n')
    }
  }
}

function parseWorkerMessage(line: string): WorkerToMainMessage | null {
  try {
    const parsed = JSON.parse(line) as { type?: unknown }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') return null
    return parsed as WorkerToMainMessage
  } catch {
    return null
  }
}
