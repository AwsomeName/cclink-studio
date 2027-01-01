import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { IPty, IPtyForkOptions } from 'node-pty'
import * as pty from 'node-pty'
import type {
  TerminalBackend,
  TerminalExecutionErrorInfo,
  TerminalExecutionEvent,
} from '../../shared/terminal'
import type {
  TerminalExecutionAdapter,
  TerminalExecutionEventListener,
  TerminalSize,
  TerminalStartInput,
  TerminalStartResult,
  TerminalWriteInput,
} from './terminal-execution-adapter'
import { withTerminalGitDefaults } from './terminal-git-environment'
import { prepareShellIntegration } from './terminal-shell-integration'
import { ShellIntegrationParser } from './terminal-shell-integration-parser'

interface PtySession {
  finishOutput?: () => void
  process: PtyProcess
  runtimeCwd?: string
  cwdMissing?: boolean
  exited: boolean
  exitPromise: Promise<void>
  resolveExit: () => void
}

interface PtyProcess {
  pid: number
  write(data: string): void
  resize(columns: number, rows: number): void
  kill(signal?: string): void
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void }
}

export interface PtySpawnInput {
  shell: string
  args?: string[]
  cwd?: string
  env: NodeJS.ProcessEnv
  columns: number
  rows: number
}

export interface PtyExecutionAdapterOptions {
  userData?: string
  now?: () => number
  spawnPty?: (input: PtySpawnInput) => PtyProcess
  wait?: (ms: number) => Promise<void>
  terminateGraceMs?: number
  terminateForceGraceMs?: number
  browserEnvironment?: NodeJS.ProcessEnv
}

export class TerminalPtyError extends Error {
  readonly executionError: TerminalExecutionErrorInfo

  constructor(executionError: TerminalExecutionErrorInfo) {
    super(executionError.message)
    this.name = 'TerminalPtyError'
    this.executionError = executionError
  }
}

export class PtyExecutionAdapter implements TerminalExecutionAdapter {
  readonly backend: TerminalBackend = 'local-shell'

  private readonly sessions = new Map<string, PtySession>()
  private readonly listeners = new Set<TerminalExecutionEventListener>()
  private readonly now: () => number
  private readonly spawnPty: NonNullable<PtyExecutionAdapterOptions['spawnPty']>
  private readonly wait: NonNullable<PtyExecutionAdapterOptions['wait']>
  private readonly terminateGraceMs: number
  private readonly terminateForceGraceMs: number
  private readonly browserEnvironment: NodeJS.ProcessEnv

  constructor(private readonly options: PtyExecutionAdapterOptions = {}) {
    this.now = options.now ?? Date.now
    this.spawnPty = options.spawnPty ?? defaultSpawnPty
    this.wait = options.wait ?? delay
    this.terminateGraceMs = options.terminateGraceMs ?? 800
    this.terminateForceGraceMs = options.terminateForceGraceMs ?? 400
    this.browserEnvironment = options.browserEnvironment ?? {}
  }

  async start(input: TerminalStartInput): Promise<TerminalStartResult> {
    if (input.runtime.location !== 'local') {
      throw this.createUnavailableError(
        input.sessionId,
        'terminal.startPty',
        '本地 PTY 只支持本机 Terminal；远程 PTY 需要远端执行通道接入',
      )
    }

    const existing = this.sessions.get(input.sessionId)
    if (existing) {
      return {
        sessionId: input.sessionId,
        status: 'running',
        processId: existing.process.pid,
        ...(input.shellIntegration ? { launchCwd: existing.runtimeCwd } : {}),
        ...(existing.cwdMissing ? { cwdMissing: true } : {}),
      }
    }

    let cwd = input.requireCwd ? input.runtime.cwd : normalizeCwd(input.runtime.cwd)
    if (input.requireCwd && !cwd) throw new Error('消息命令缺少工作空间目录')
    const size = normalizeTerminalSize(input.size)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...input.env,
      ...this.browserEnvironment,
      TERM: process.env.TERM || 'xterm-256color',
      COLORTERM: process.env.COLORTERM || 'truecolor',
      CCLINK_STUDIO_TERMINAL_SESSION_ID: input.sessionId,
      CCLINK_STUDIO_TERMINAL_PARENT_PID: String(process.pid),
      CCLINK_STUDIO_TERMINAL_RUNTIME: input.runtime.location,
    }
    const integration =
      input.shellIntegration && !input.launch && this.options.userData
        ? prepareShellIntegration(this.options.userData, input.runtime, env)
        : undefined
    if (integration && input.startCwd && isAbsolute(input.startCwd)) {
      try {
        if (statSync(input.startCwd).isDirectory()) cwd = input.startCwd
      } catch {
        // The source directory may disappear after the IPC check.
      }
    }
    // The login wrapper reads .profile before executing the target shell. Keep the
    // nonce out of argv and install ZDOTDIR only after that initialization.
    let setup = ''
    if (integration) {
      env.CCLINK_STUDIO_PTY_NONCE = integration.nonce
      delete env.CCLINK_STUDIO_SHELL_NONCE
      setup =
        'export CCLINK_STUDIO_SHELL_NONCE="$CCLINK_STUDIO_PTY_NONCE"; unset CCLINK_STUDIO_PTY_NONCE; '
      if (!integration.bashRc) {
        const dir = env.ZDOTDIR!
        if (env.CCLINK_STUDIO_ORIG_ZDOTDIR === undefined) delete env.ZDOTDIR
        else env.ZDOTDIR = env.CCLINK_STUDIO_ORIG_ZDOTDIR
        delete env.CCLINK_STUDIO_ORIG_ZDOTDIR
        setup +=
          'if [ "${ZDOTDIR+x}" ]; then export CCLINK_STUDIO_ORIG_ZDOTDIR="$ZDOTDIR"; else unset CCLINK_STUDIO_ORIG_ZDOTDIR; fi; export ZDOTDIR=' +
          shellQuote(dir) +
          '; '
      }
    }
    if (cwd) env.CCLINK_STUDIO_TERMINAL_CWD = cwd
    const launch = createPtyLaunch(
      input.runtime.shell || getDefaultShell(),
      input.sessionId,
      this.browserEnvironment,
      input.launch,
      integration?.bashRc,
      setup,
    )
    const child = this.spawnPty({
      shell: launch.shell,
      args: launch.args,
      cwd,
      env: withTerminalGitDefaults(env),
      columns: size.columns,
      rows: size.rows,
    })

    let resolveExit = (): void => undefined
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const session: PtySession = {
      process: child,
      runtimeCwd: cwd,
      cwdMissing: !!integration && !!input.startCwd && input.startCwd !== cwd,
      exited: false,
      exitPromise,
      resolveExit,
    }
    this.sessions.set(input.sessionId, session)
    this.bindPtyProcess(input.sessionId, session, integration?.nonce)
    this.emit({
      kind: 'started',
      sessionId: input.sessionId,
      processId: child.pid,
      timestamp: this.now(),
    })

    return {
      sessionId: input.sessionId,
      status: 'running',
      processId: child.pid,
      ...(input.shellIntegration ? { launchCwd: cwd } : {}),
      ...(session.cwdMissing ? { cwdMissing: true } : {}),
    }
  }

  async write(input: TerminalWriteInput): Promise<void> {
    const session = this.sessions.get(input.sessionId)
    if (!session) {
      throw this.createUnavailableError(
        input.sessionId,
        'terminal.writePty',
        'Terminal PTY session 不存在或已经退出',
        false,
      )
    }
    session.process.write(input.data)
  }

  async resize(sessionId: string, size: TerminalSize): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session) return
    const normalized = normalizeTerminalSize(size)
    session.process.resize(normalized.columns, normalized.rows)
  }

  async terminate(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.process.kill(getGracefulSignal())
    await this.waitForExit(session, this.terminateGraceMs)
    if (session.exited || !this.sessions.has(sessionId)) return

    session.process.kill(getForceSignal())
    await this.waitForExit(session, this.terminateForceGraceMs)
    if (!session.exited) {
      session.finishOutput?.()
      this.sessions.delete(sessionId)
    }
  }

  onEvent(listener: TerminalExecutionEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.destroy()
  }

  destroy(): void {
    for (const [sessionId, session] of this.sessions) {
      session.finishOutput?.()
      void this.terminate(sessionId)
    }
    this.sessions.clear()
    this.listeners.clear()
  }

  private bindPtyProcess(sessionId: string, session: PtySession, nonce?: string): void {
    const parser = nonce ? new ShellIntegrationParser(nonce) : undefined
    let timer: NodeJS.Timeout | undefined
    const output = (data: string) => {
      if (!data) return
      this.emit({
        kind: 'output',
        sessionId,
        data,
        stream: 'stdout',
        timestamp: this.now(),
      })
    }
    const flush = () => {
      clearTimeout(timer)
      if (parser) output(parser.flush())
    }
    const subscription = session.process.onData((data) => {
      if (!parser) return output(data)
      clearTimeout(timer)
      const result = parser.push(data)
      if (parser.needsTimeout) timer = setTimeout(flush, 20)
      output(result.output)
      for (const event of result.events)
        this.emit({ kind: 'shell', sessionId, timestamp: this.now(), ...event })
    })
    session.finishOutput = () => {
      subscription.dispose()
      flush()
      session.finishOutput = undefined
    }
    session.process.onExit((event) => {
      session.finishOutput?.()
      session.exited = true
      session.resolveExit()
      this.sessions.delete(sessionId)
      this.emit({
        kind: 'exit',
        sessionId,
        exitCode: event.exitCode,
        signal: event.signal ? String(event.signal) : undefined,
        timestamp: this.now(),
      })
    })
  }

  private async waitForExit(session: PtySession, timeoutMs: number): Promise<void> {
    if (session.exited) return
    if (timeoutMs <= 0) return
    await Promise.race([session.exitPromise, this.wait(timeoutMs)])
  }

  private createUnavailableError(
    sessionId: string,
    operation: string,
    message: string,
    retryable = true,
  ): TerminalPtyError {
    const executionError: TerminalExecutionErrorInfo = {
      layer: 'execution-backend',
      code: 'EXECUTION_BACKEND_UNAVAILABLE',
      message,
      retryable,
      context: {
        backend: this.backend,
        operation,
        sessionId,
      },
    }

    this.emit({
      kind: 'error',
      sessionId,
      message,
      executionError,
      timestamp: this.now(),
    })

    return new TerminalPtyError(executionError)
  }

  private emit(event: TerminalExecutionEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

function getGracefulSignal(): string | undefined {
  if (process.platform === 'win32') return undefined
  return 'SIGHUP'
}

function getForceSignal(): string | undefined {
  if (process.platform === 'win32') return undefined
  return 'SIGKILL'
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function defaultSpawnPty(input: PtySpawnInput): IPty {
  const options: IPtyForkOptions = {
    name: 'xterm-256color',
    cols: input.columns,
    rows: input.rows,
    cwd: input.cwd,
    env: input.env,
  }
  return pty.spawn(input.shell, input.args ?? [], options)
}

function createPtyLaunch(
  shell: string,
  sessionId: string,
  browserEnvironment: NodeJS.ProcessEnv,
  program?: TerminalStartInput['launch'],
  bashRc?: string,
  setup = '',
): { shell: string; args?: string[] } {
  if (process.platform === 'win32')
    return program ? { shell: program.command, args: program.args } : { shell }
  const interactiveShellArguments = bashRc
    ? `--rcfile ${shellQuote(bashRc)} -i`
    : getInteractiveShellArguments(shell)
  const browserAssignments = ['PATH', 'BROWSER', 'npm_config_browser'].flatMap((key) => {
    const value = browserEnvironment[key]
    return typeof value === 'string' ? [`${key}=${shellQuote(value)}`] : []
  })
  if (program) {
    // Keep sh as the parent: the orphan cleaner recognizes this PTY by the id in its argv.
    const words = [program.command, ...program.args].map(shellQuote).join(' ')
    const notice = program.notice ? `printf '%s\\n' ${shellQuote(program.notice)}; ` : ''
    return {
      shell: '/bin/sh',
      args: [
        '-c',
        `${notice}CCLINK_STUDIO_TERMINAL_SESSION_ID=${shellQuote(sessionId)} ${words}; status=$?; exit $status`,
      ],
    }
  }
  return {
    shell: '/bin/sh',
    args: [
      '-lc',
      `${setup}${browserAssignments.join(' ')} CCLINK_STUDIO_TERMINAL_SESSION_ID=${shellQuote(sessionId)} ${shellQuote(shell)} ${interactiveShellArguments}`,
    ],
  }
}

function getInteractiveShellArguments(shell: string): string {
  // macOS Terminal opens zsh as a login + interactive shell. Match that behavior so
  // commands added to ~/.zprofile (for example Claude Code) are also available here.
  // Keep unknown/custom shells on the existing interactive-only behavior because
  // login flag support is shell-specific.
  return /(^|\/)zsh$/.test(shell) ? '-l -i' : '-i'
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function getDefaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC || 'cmd.exe'
  return process.env.SHELL || '/bin/zsh'
}

function normalizeCwd(cwd: string | undefined): string | undefined {
  if (!cwd || !existsSync(cwd)) return undefined
  return cwd
}

function normalizeTerminalSize(size: TerminalSize | undefined): TerminalSize {
  return {
    columns: clampInteger(size?.columns, 2, 500, 80),
    rows: clampInteger(size?.rows, 2, 200, 24),
  }
}

function clampInteger(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}
