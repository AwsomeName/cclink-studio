import { hostEnvironmentForAgent } from '../../hosts/host-agent-exposure'
import { guardAgentCommand } from '../tools/space-source-protection'
import { killWindowsProcessTree, windowsCodexCandidates } from '../runtime/windows-agent-cli'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface, type Interface } from 'node:readline'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { sanitizeDiagnosticText } from '../../../shared/diagnostics'
import type { CodexDiagnosticStage, CodexRuntimeDiagnostic } from '../../../shared/codex-runtime'
import { CodexRuntimeError, codexRpcError } from './codex-runtime-policy'
import { codexPermissionFacts, codexPermissionMismatches } from './codex-permission-diagnostics'

export interface CodexMessage {
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string }
}

export function codexExecutableCandidates(): string[] {
  if (process.platform === 'win32') return [...new Set(windowsCodexCandidates())]
  const candidates = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .map((p) => join(p, 'codex'))
  if (process.platform === 'darwin') {
    for (const root of ['/Applications', join(homedir(), 'Applications')]) {
      for (const app of ['Codex.app', 'ChatGPT.app']) {
        candidates.push(
          join(root, app, 'Contents/Resources/codex'),
          join(root, app, 'Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'),
        )
      }
    }
  }
  return [...new Set(candidates)]
}

export async function resolveCodexExecutable(
  candidates = codexExecutableCandidates(),
): Promise<string> {
  let permissionDenied = false
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch (error) {
      permissionDenied ||= (error as NodeJS.ErrnoException).code === 'EACCES'
      /* next */
    }
  }
  if (permissionDenied)
    throw new CodexRuntimeError(
      'CODEX_NOT_EXECUTABLE',
      '找到 Codex 候选路径，但没有执行或目录访问权限。',
      'start-failed',
      'discovery',
    )
  throw new CodexRuntimeError(
    'CODEX_NOT_FOUND',
    '未找到可执行的本机 Codex。请检查安装位置和 Studio 进程的 PATH。',
    'not-found',
    'discovery',
  )
}

export function codexEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(ANTHROPIC_|CLAUDE_|CCLINK_|ELECTRON_|CODEX_INTERNAL_|CODEX_THREAD)/.test(key) ||
      ['CLAUDECODE', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'].includes(key)
    )
      delete env[key]
  }
  // Studio MCP is loopback-only. Inherited proxies must not receive its requests
  // (including the per-run session token); keep proxies for the model service.
  const noProxy = [
    ...new Set(
      [env.NO_PROXY, env.no_proxy, '127.0.0.1,localhost,::1']
        .flatMap((value) => value?.split(',') ?? [])
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ].join(',')
  env.NO_PROXY = noProxy
  env.no_proxy = noProxy
  return { ...env, ...hostEnvironmentForAgent() }
}

/**
 * macOS apps opened from Finder/Dock do not inherit the shell's proxy variables, while the
 * Codex CLI only honours environment proxies. Without one, account and quota requests that reach
 * chatgpt.com fail as opaque RPC errors. Read the system HTTP(S) proxy (`scutil --proxy`) and
 * apply it only when no proxy variable is already present; PAC-only setups are left untouched.
 */
export function parseScutilProxy(output: string): string | null {
  const field = (key: string) => output.match(new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)`, 'm'))?.[1]
  for (const scheme of ['HTTPS', 'HTTP']) {
    if (field(`${scheme}Enable`) !== '1') continue
    const host = field(`${scheme}Proxy`)
    const port = Number(field(`${scheme}Port`))
    if (
      host &&
      /^[A-Za-z0-9.:[\]-]+$/.test(host) &&
      Number.isInteger(port) &&
      port > 0 &&
      port < 65536
    )
      return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`
  }
  return null
}

const PROXY_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
]

export async function withSystemProxy(
  env: NodeJS.ProcessEnv,
  readSystemProxy: () => Promise<string> = () =>
    new Promise((resolve) =>
      execFile('/usr/sbin/scutil', ['--proxy'], { timeout: 2_000 }, (error, stdout) =>
        resolve(error ? '' : stdout),
      ),
    ),
  platform: NodeJS.Platform = process.platform,
): Promise<NodeJS.ProcessEnv> {
  if (platform !== 'darwin' || PROXY_KEYS.some((key) => env[key])) return env
  const proxy = parseScutilProxy(await readSystemProxy().catch(() => ''))
  return proxy ? { ...env, HTTPS_PROXY: proxy, HTTP_PROXY: proxy } : env
}

/** Owned stdio connection; never attaches to or mutates another Codex app's server. */
export class CodexAppServer {
  private child: ChildProcessWithoutNullStreams | null = null
  private lines: Interface | null = null
  private sequence = 0
  private closed = false
  private exited: Promise<void> = Promise.resolve()
  private diagnostic: CodexRuntimeDiagnostic = {
    checkedAt: new Date().toISOString(),
    state: 'start-failed',
    stage: 'discovery',
    code: 'CODEX_NOT_STARTED',
    message: '尚未启动',
    executable: null,
    searchedPaths: [],
    platform: process.platform,
    arch: process.arch,
    auth: 'not-checked',
    exitCode: null,
    signal: null,
  }
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      method: string
      stage: CodexDiagnosticStage
      cwd?: string
      sessionId?: string
    }
  >()

  constructor(
    private readonly onMessage: (message: CodexMessage) => void,
    private readonly onExit: (error: Error) => void,
    private readonly requestTimeoutMs = 60_000,
  ) {}

  getDiagnostic(error?: unknown): CodexRuntimeDiagnostic {
    const known = error instanceof CodexRuntimeError ? error : null
    return {
      ...this.diagnostic,
      checkedAt: new Date().toISOString(),
      ...(error
        ? {
            state:
              known?.state ??
              (['thread', 'tools', 'turn'].includes(this.diagnostic.stage)
                ? 'run-failed'
                : 'start-failed'),
            stage: known?.stage ?? this.diagnostic.stage,
            code: known?.code ?? 'CODEX_OPERATION_FAILED',
            message:
              known?.message ?? 'Codex 操作失败；请结合失败阶段和运行错误检查版本、配置及网络。',
          }
        : {}),
    }
  }

  recordAccount(account: Record<string, unknown>): void {
    const type = (account.account as { type?: unknown } | null)?.type
    this.diagnostic.auth = !account.account
      ? 'missing'
      : type === 'chatgpt' && account.requiresOpenaiAuth === true
        ? 'chatgpt'
        : 'unsupported'
  }

  recordNativeTools(facts: NonNullable<CodexRuntimeDiagnostic['nativeTools']>): void {
    this.diagnostic.nativeTools = { ...facts }
  }

  recordValidation(step: NonNullable<CodexRuntimeDiagnostic['validationStep']>): void {
    this.diagnostic.validationStep = step
  }

  recordTools(facts: NonNullable<CodexRuntimeDiagnostic['tools']>): void {
    this.diagnostic.tools = { ...facts }
  }

  markRunSucceeded(): void {
    this.diagnostic.state = 'ready'
    this.diagnostic.code = 'CODEX_RUN_SUCCEEDED'
    this.diagnostic.message = '本次 Codex 模型执行已完成。'
  }

  markReady(): void {
    this.diagnostic.state = 'ready'
    this.diagnostic.code = 'CODEX_READY'
    this.diagnostic.message =
      '进程握手和本地 ChatGPT 文件登录检查通过；尚未验证模型网络请求或账号额度。'
  }

  async start(
    cwd: string,
    commandProfile?: { id: string; filesystem: Record<string, 'read' | 'write' | 'deny'> },
    guardProcess = false,
  ): Promise<void> {
    const candidates = codexExecutableCandidates()
    this.diagnostic.searchedPaths = candidates
      .slice(0, 100)
      .map((path) => sanitizeDiagnosticText(path, 500))
    const executable = await resolveCodexExecutable(candidates)
    this.diagnostic.executable = sanitizeDiagnosticText(executable, 500)
    this.diagnostic.stage = 'spawn'
    if (this.closed) throw new Error('Codex 运行已取消')
    const env = await withSystemProxy(codexEnvironment())
    if (this.closed) throw new Error('Codex 运行已取消')
    this.diagnostic.customCodexHome = Boolean(env.CODEX_HOME)
    this.diagnostic.modelRequestSent = false
    const args = [
      'app-server',
      '--listen',
      'stdio://',
      '-c',
      'cli_auth_credentials_store="file"',
      '-c',
      'mcp_oauth_credentials_store="file"',
      '-c',
      'analytics.enabled=false',
    ]
    if (commandProfile) {
      // Standalone command/exec resolves profiles from the app-server's startup config,
      // independently of thread/start. Pass one TOML table as argv, never through a shell.
      const filesystem = Object.entries(commandProfile.filesystem)
        .map(([key, value]) => JSON.stringify(key) + ' = ' + JSON.stringify(value))
        .join(', ')
      args.push(
        '-c',
        'default_permissions=":read-only"',
        '-c',
        'permissions.' + commandProfile.id + '.filesystem={' + filesystem + '}',
        '-c',
        'permissions.' + commandProfile.id + '.network.enabled=false',
      )
    }
    for (const feature of [
      'apps',
      'plugins',
      'hooks',
      'multi_agent',
      'multi_agent_v2',
      'browser_use',
      'computer_use',
      'in_app_browser',
      'in_app_local_automation',
      'skill_mcp_dependency_install',
    ])
      args.push('-c', `features.${feature}=false`)
    // Codex is the user's own local CLI with its own login (ADR 0050): no credential sandbox.
    const launch = guardProcess
      ? guardAgentCommand(executable, args)
      : { command: executable, args }
    const child = spawn(launch.command, launch.args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    this.child = child
    this.exited = new Promise((resolve) => {
      child.once('exit', () => resolve())
      child.once('error', () => resolve())
    })
    // Drain without logging provider diagnostics that can contain credentials or prompts.
    child.stderr.resume()
    child.stdin.on('error', () => this.fail(new Error('Codex 输入通道已关闭')))
    child.once('error', (error: NodeJS.ErrnoException) =>
      this.fail(
        new CodexRuntimeError(
          `CODEX_SPAWN_${['ENOENT', 'EACCES', 'ENOEXEC', 'EPERM'].includes(error.code ?? '') ? error.code : 'FAILED'}`,
          'Codex 进程启动失败，请检查可执行文件、系统权限和架构是否匹配。',
          'start-failed',
          'spawn',
        ),
      ),
    )
    child.once('exit', (code, signal) => {
      if (this.closed) return
      this.diagnostic.exitCode = code
      this.diagnostic.signal = signal
      this.fail(
        new CodexRuntimeError(
          'CODEX_PROCESS_EXITED',
          `Codex 进程异常退出（${code ?? signal ?? 'unknown'}）。`,
          ['thread', 'tools', 'turn'].includes(this.diagnostic.stage)
            ? 'run-failed'
            : 'start-failed',
          this.diagnostic.stage,
        ),
      )
    })
    this.lines = createInterface({ input: child.stdout })
    this.lines.on('line', (line) => {
      let message: CodexMessage
      try {
        message = JSON.parse(line) as CodexMessage
      } catch {
        return
      }
      if (!message || typeof message !== 'object') return
      if (typeof message.id === 'number' && !message.method) {
        const pending = this.pending.get(message.id)
        if (!pending) return
        this.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.error)
          pending.reject(
            codexRpcError(message.error.code, message.error.message, pending.stage, pending.method),
          )
        else {
          if (
            (pending.method === 'thread/start' || pending.method === 'thread/resume') &&
            pending.cwd &&
            this.diagnostic.thread
          ) {
            const response =
              message.result && typeof message.result === 'object'
                ? (message.result as Record<string, unknown>)
                : {}
            const thread = response.thread as { id?: unknown } | undefined
            this.diagnostic.thread.returned = codexPermissionFacts(response, pending.cwd)
            this.diagnostic.thread.sameSession =
              pending.method === 'thread/resume' ? thread?.id === pending.sessionId : null
            this.diagnostic.thread.mismatches = codexPermissionMismatches(
              response,
              this.diagnostic.thread.requested.sandboxType === 'danger-full-access'
                ? 'dangerFullAccess'
                : this.diagnostic.thread.requested.sandboxType === 'workspace-write'
                  ? 'workspaceWrite'
                  : 'readOnly',
              this.diagnostic.thread.requested.approvalPolicy === 'never',
            )
          }
          pending.resolve(message.result)
        }
      } else this.onMessage(message)
    })
    const initialized = await this.request('initialize', {
      clientInfo: { name: 'cclink_studio', title: 'CCLink Studio', version: '1' },
      // Required by runtimeWorkspaceRoots on thread start/resume. This opts into
      // protocol fields only; runtime feature flags and approval checks stay restricted.
      capabilities: { experimentalApi: true },
    })
    this.diagnostic.runtimeVersion =
      typeof initialized.userAgent === 'string'
        ? (initialized.userAgent.match(
            /^cclink_studio\/([0-9][0-9A-Za-z.+-]{0,80})(?:[ )]|$)/,
          )?.[1] ?? null)
        : null
    this.write({ method: 'initialized', params: {} })
  }

  request<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    if (this.closed || !this.child) return Promise.reject(new Error('Codex 连接未就绪'))
    const stages: Record<string, CodexDiagnosticStage> = {
      initialize: 'initialize',
      'account/read': 'account',
      'config/read': 'config',
      'thread/start': 'thread',
      'thread/resume': 'thread',
      'mcpServerStatus/list': 'tools',
      'turn/start': 'turn',
    }
    if (stages[method]) this.diagnostic.stage = stages[method]
    if (stages[method]) this.diagnostic.requestMethod = method
    const threadRequest = method === 'thread/start' || method === 'thread/resume'
    const cwd = threadRequest && typeof params.cwd === 'string' ? params.cwd : undefined
    if (threadRequest && cwd) {
      this.diagnostic.thread = {
        method,
        requested: codexPermissionFacts(params, cwd, true),
        returned: null,
        sameSession: null,
        mismatches: [],
      }
    }
    const stage = this.diagnostic.stage
    const id = ++this.sequence
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id)
          reject(
            new CodexRuntimeError(
              'CODEX_REQUEST_TIMEOUT',
              `Codex 请求超时：${method}`,
              ['thread', 'tools', 'turn'].includes(stage) ? 'run-failed' : 'start-failed',
              stage,
            ),
          )
        },
        method === 'command/exec' && typeof params.timeoutMs === 'number'
          ? Math.max(this.requestTimeoutMs, params.timeoutMs + 5000)
          : this.requestTimeoutMs,
      )
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        method,
        stage,
        cwd,
        sessionId:
          threadRequest && typeof params.threadId === 'string' ? params.threadId : undefined,
      })
      if (method === 'turn/start') this.diagnostic.modelRequestSent = true
      this.write({ id, method, params })
    })
  }

  respond(id: number | string, result: unknown): void {
    this.write({ id, result })
  }

  private write(message: CodexMessage): void {
    if (!this.closed && this.child?.stdin.writable)
      this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  close(): void {
    this.closed = true
    this.lines?.close()
    this.lines = null
    const child = this.child
    this.child = null
    child?.stdin.end()
    if (child && child.exitCode === null && child.signalCode === null) {
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (process.platform === 'win32') killWindowsProcessTree(child)
          else if (child.pid) process.kill(-child.pid, signal)
          else child.kill(signal)
        } catch {
          /* Already exited. */
        }
      }
      kill('SIGTERM')
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) kill('SIGKILL')
      }, 2000)
      child.once('exit', () => clearTimeout(timer))
      timer.unref()
    }
    this.rejectPending(new Error('Codex 连接已关闭'))
  }

  async stop(): Promise<void> {
    this.close()
    await this.exited
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private fail(error: Error): void {
    if (this.closed) return
    this.rejectPending(error)
    this.onExit(error)
  }
}
