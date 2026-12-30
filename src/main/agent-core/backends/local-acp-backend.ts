import { sanitizedAgentError, unwrapRemoteIpcErrorMessage } from '../../../shared/agent-error'
import { loopbackProxyExclusions } from '../runtime/claude-process-environment'
import { AGENT_MODEL_ID_PATTERN, type AgentRuntimeModelOption } from '../../../shared/agent-model'
import { AGY_MIN_VERSION, versionAtLeast } from '../../../shared/agent-runtime'
import { hostEnvironmentForAgent } from '../../hosts/host-agent-exposure'
import { killWindowsProcessTree } from '../runtime/windows-agent-cli'
import { guardAgentCommand } from '../tools/space-source-protection'
import {
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type ClientConnection,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import { acpContextUsageSnapshot } from './acp-chat-backend.js'
import {
  decideAcpDelegationPermission,
  type AcpPermissionDecision,
} from './acp-delegation-permission.js'
import type {
  AgentBackendStatus,
  AgentEventHandler,
  AgentSendOptions,
  IAgentBackend,
} from './types.js'

export type { AcpPermissionDecision }

const execFileAsync = promisify(execFile)

/**
 * Fixed ACP runtime profiles (ADR 0030). Each one was verified on a real machine; nothing
 * here accepts an arbitrary command.
 */
export type AcpImplementationId = 'agy'
export interface AcpRuntimeProfile {
  id: AcpImplementationId
  label: string
  /** `agentInfo.name` the server must report during `initialize`. */
  agentName: string
  minVersion: string
  args: string[]
  /** Absolute locations tried before PATH. */
  locations: () => string[]
  executableName: string
  loginHint: string
}

export const AGY_PROFILE: AcpRuntimeProfile = {
  id: 'agy',
  label: 'Antigravity (agy)',
  agentName: 'Antigravity ACP Server',
  minVersion: AGY_MIN_VERSION,
  args: ['acp', '--disable-telemetry'],
  locations: () => [
    join(homedir(), '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ],
  executableName: process.platform === 'win32' ? 'agy.exe' : 'agy',
  loginHint: '请在终端运行 agy，用 Google 账号登录后重试',
}

export const ACP_PROFILES: Record<AcpImplementationId, AcpRuntimeProfile> = { agy: AGY_PROFILE }

export interface AcpReadiness {
  state: 'ready' | 'missing' | 'not-logged-in' | 'incompatible' | 'failed'
  message: string
  executable?: string
  version?: string
}

/** Only what the runtime needs to find its own login and binaries; no Studio secrets. */
export function buildAcpEnvironment(): NodeJS.ProcessEnv {
  const keep = [
    ...['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'],
    // Studio 网络代理设置（见 main/network/network-proxy.ts）
    ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'],
    ...['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'],
    ...(process.platform === 'win32'
      ? [
          'SystemRoot',
          'COMSPEC',
          'PATHEXT',
          'TEMP',
          'TMP',
          'USERPROFILE',
          'APPDATA',
          'LOCALAPPDATA',
        ]
      : []),
  ]
  const environment: NodeJS.ProcessEnv = {}
  for (const key of keep) if (process.env[key]) environment[key] = process.env[key]
  environment.PATH ??= '/usr/local/bin:/usr/bin:/bin'
  environment.HOME ??= homedir()
  return { ...environment, ...loopbackProxyExclusions(environment) }
}

export async function resolveAcpExecutable(profile: AcpRuntimeProfile): Promise<string | null> {
  const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [
    ...profile.locations(),
    ...pathEntries.map((entry) => join(entry, profile.executableName)),
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // try the next location
    }
  }
  return null
}

/** Startup readiness without a model turn: executable, version and login state. */
export async function probeAcpRuntime(
  profile: AcpRuntimeProfile,
  signal?: AbortSignal,
  /** Listing models goes over the network and can take over 10 s; skip it for a local check. */
  checkLogin = true,
): Promise<AcpReadiness> {
  const executable = await resolveAcpExecutable(profile)
  if (!executable) return { state: 'missing', message: `未找到 ${profile.executableName}` }
  const env = buildAcpEnvironment()
  try {
    const version = (
      await execFileAsync(executable, ['--version'], { env, timeout: 5_000, signal })
    ).stdout.trim()
    if (!/^\d+\.\d+\.\d+/.test(version) || !versionAtLeast(version, profile.minVersion))
      return {
        state: 'incompatible',
        executable,
        version,
        message: `${profile.label} 版本 ${version || '未知'} 低于 ${profile.minVersion}`,
      }
    if (!checkLogin)
      return { state: 'ready', executable, version, message: `${profile.label} ${version}` }
    const { models, loginRequired } = await listAgyModels(executable, signal, 10_000)
    if (loginRequired)
      return { state: 'not-logged-in', executable, version, message: profile.loginHint }
    if (!models.length)
      return {
        state: 'failed',
        executable,
        version,
        message: `${profile.label} 无法列出模型，请检查网络或登录状态`,
      }
    return { state: 'ready', executable, version, message: `${profile.label} ${version} 已就绪` }
  } catch (error) {
    return {
      state: 'failed',
      executable,
      message: unwrapRemoteIpcErrorMessage(error),
    }
  }
}

// Only a successful command's stdout is a catalog. Diagnostics may contain
// column-like text or credentials and must never be returned as model names.
export async function listAgyModels(
  executable: string,
  signal: AbortSignal | undefined,
  timeout: number,
) {
  const login = /sign in|not logged in|unauthenticated/i
  try {
    const { stdout, stderr } = await execFileAsync(executable, ['models'], {
      env: buildAcpEnvironment(),
      signal,
      timeout,
    })
    const loginRequired = login.test(stdout + '\n' + stderr)
    return { loginRequired, models: loginRequired ? [] : parseAgyModelsOutput(stdout) }
  } catch (error) {
    const result = error as { stdout?: string; stderr?: string }
    return { loginRequired: login.test([result.stdout, result.stderr].join('\n')), models: [] }
  }
}

export function agyModelPool(model: string) {
  return /^gemini/i.test(model) ? 'gemini' : 'claude-gpt'
}

const ANSI_ESCAPE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g
/** Parses `agy models` stdout into validated options grouped by quota pool. */
export function parseAgyModelsOutput(stdout: string): AgentRuntimeModelOption[] {
  const cleaned = stdout.replace(ANSI_ESCAPE, '')
  const seen = new Set<string>()
  const options: AgentRuntimeModelOption[] = []

  for (const rawLine of cleaned.split(/\r?\n/)) {
    // Spinner frames often overwrite the same line using '\r'; keep the final segment.
    const line = (rawLine.split('\r').pop() ?? '').trim()
    if (!line || /fetching available models/i.test(line) || /sign in/i.test(line)) continue
    const match = line.match(/^(\S+)(?:\t+|[ \t]{2,})(.+)$/)
    if (!match) continue
    const id = match[1].trim()
    const displayName = match[2].trim()
    if (!AGENT_MODEL_ID_PATTERN.test(id) || seen.has(id)) continue
    seen.add(id)
    const pool = agyModelPool(id)
    options.push({
      id,
      displayName: displayName || id,
      group: pool === 'gemini' ? 'Gemini 系列' : 'Claude / GPT 系列',
      pool,
    })
  }
  return options
}

export function resolveAgySessionModel(payload: unknown) {
  const data = payload as { configOptions?: unknown; models?: { currentModelId?: unknown } } | null
  const options: unknown[] = Array.isArray(data?.configOptions) ? data.configOptions : []
  function option(id: string) {
    return options.find((o) => o && typeof o === 'object' && 'id' in o && o.id === id) as
      | { type?: unknown; currentValue?: unknown }
      | undefined
  }
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const value = (id: string) => {
    const item = option(id)
    return item?.type === 'select' ? clean(item.currentValue) : ''
  }
  const baseModel = value('model')
  const thoughtLevel = value('thought_level')
  const currentModelId = clean(data?.models?.currentModelId)
  const compositeModel = baseModel && thoughtLevel ? baseModel + '-' + thoughtLevel : baseModel
  const hasModelOption = !!option('model')
  const effectiveModel = hasModelOption ? compositeModel : currentModelId
  return {
    baseModel,
    thoughtLevel,
    currentModelId,
    compositeModel,
    effectiveModel,
    hasModelOption,
    hasModeOption: !!option('mode'),
    mode: value('mode'),
    invalidLevel: !!option('thought_level') && !thoughtLevel,
  }
}

/** A resumed session reports its last choice, not the tool default. Only new sessions establish it. */
export class AgySessionConfig {
  private toolDefaultModelId = ''
  private hasModelOverride = false
  reset() {
    this.toolDefaultModelId = ''
    this.hasModelOverride = false
  }
  async apply(
    agent: ClientConnection['agent'],
    sessionId: string,
    opened: unknown,
    created: boolean,
    modelId?: string,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    let current = resolveAgySessionModel(opened)
    if (created) this.toolDefaultModelId = current.effectiveModel
    const set = async (configId: string, value: string) => {
      const result = await agent.request('session/set_config_option', {
        sessionId,
        configId,
        value,
      })
      signal?.throwIfAborted()
      return resolveAgySessionModel(result)
    }
    if (current.hasModeOption && current.mode !== 'default') {
      const updated = await set('mode', 'default')
      if (updated.mode !== 'default') throw Error('agy 未接受默认权限模式，已停止本轮')
      if (updated.hasModelOption || updated.currentModelId) current = updated
    }
    const requested = modelId?.trim()
    const target = requested || (!created && this.hasModelOverride ? this.toolDefaultModelId : '')
    if (target && (target !== current.effectiveModel || current.invalidLevel)) {
      current = await set('model', target).catch(() => {
        signal?.throwIfAborted()
        throw Error('切换 agy 模型失败（' + target + '），可改选其他模型或恢复“跟随工具默认”。')
      })
      if (current.hasModeOption && current.mode !== 'default')
        throw Error('agy 未接受默认权限模式，已停止本轮')
      if (
        current.invalidLevel ||
        (current.effectiveModel !== target && current.baseModel !== target)
      )
        throw Error('agy 未接受所选模型（' + target + '），请改选其他模型或恢复“跟随工具默认”。')
    }
    this.hasModelOverride = !!requested
    return current.effectiveModel
  }
}

export function acpAccessError(error: unknown, label: string, loginHint: string) {
  const reason = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  if (code === -32800 || /cancelled|canceled|已取消/i.test(reason))
    return Error(label + ' 已取消，请重新发送')
  if (code === -32000 || /sign in|auth|login|未登录|\b401\b/i.test(reason))
    return Error(label + ' 未登录' + (/\b401\b/.test(reason) ? '（401）' : '') + '。' + loginHint)
  return undefined
}

export function classifyAcpSessionOpenError(
  error: unknown,
  mode: 'new' | 'resume',
  label: string,
  loginHint: string,
) {
  const reason = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  const access = acpAccessError(error, label, loginHint)
  if (access) return access
  if (code === -32002 || /session.*not found|unknown session|invalid session|expired/i.test(reason))
    return Error('原 ' + label + ' 会话不存在或已过期，已保留历史，可切换算力位或新建会话继续')
  const retained = mode === 'resume' ? '，原会话已保留' : ''
  if (/timeout|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|ECONNRESET|proxy|\b50[234]\b/i.test(reason))
    return Error(label + ' 连接或网络异常' + retained + '，请检查网络后重试')
  if (/已退出|process exited/i.test(reason)) {
    const detail = reason.match(/\b(?:code=\d{1,4}|signal=SIG[A-Z]{2,8})\b/)?.[0]
    return Error(
      label + ' 进程异常退出' + (detail ? '（' + detail + '）' : '') + retained + '，请稍后重试',
    )
  }
  return Error(
    label +
      (mode === 'resume'
        ? ' 原生会话恢复失败，已保留历史，可切换算力位或新建会话继续'
        : ' 原生会话创建失败，请检查登录和运行环境'),
  )
}

function terminateAcp(child: ChildProcessWithoutNullStreams, detached = false) {
  if (process.platform === 'win32') return killWindowsProcessTree(child)
  if (detached && child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      /* group already exited */
    }
  }
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

async function waitForExit(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) return
  await Promise.race([
    new Promise<void>((resolve) => child.once('exit', () => resolve())),
    delay(2000, undefined, { ref: false }),
  ])
}

export interface AcpConnection {
  child: ChildProcessWithoutNullStreams
  connection: ClientConnection
}

/** Launches a fixed profile and verifies its identity before any session exists. */
export async function connectAcp(
  profile: AcpRuntimeProfile,
  executable: string,
  cwd: string,
  handlers: {
    onPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse>
    onUpdate(params: SessionNotification): void
    onExit(error: Error): void
  },
  options: {
    /** Own process group, so a cancelled turn also ends the commands it started. */
    signal?: AbortSignal
    detached?: boolean
    environment?: NodeJS.ProcessEnv
  } = {},
): Promise<AcpConnection> {
  options.signal?.throwIfAborted()
  const launch = guardAgentCommand(executable, profile.args)
  const child = spawn(launch.command, launch.args, {
    cwd,
    env: { ...buildAcpEnvironment(), ...hostEnvironmentForAgent(), ...options.environment },
    shell: false,
    detached: process.platform !== 'win32' && (options.detached ?? false),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  child.stderr.resume()
  // Writes can race the exit; the exit handler reports the failure.
  child.stdin.on('error', () => {})
  const app = client({ name: 'cclink-studio' })
    .onRequest('session/request_permission', ({ params }) => handlers.onPermission(params))
    .onNotification('session/update', ({ params }) => handlers.onUpdate(params))
  const connection = app.connect(
    ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ),
  )
  const exited = (error: Error) => {
    connection.close(error)
    handlers.onExit(error)
  }
  child.once('error', exited)
  child.once('exit', (code, signal) =>
    exited(Error(profile.label + ' 已退出（code=' + code + ', signal=' + signal + '）')),
  )
  const abort = () => {
    connection.close(Error('ACP 已取消'))
    terminateAcp(child, options.detached)
  }
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const initialized = await connection.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: false },
      },
      clientInfo: { name: 'cclink-studio', title: 'CCLink Studio', version: '1' },
    })
    if (initialized.protocolVersion !== PROTOCOL_VERSION)
      throw new Error(
        `ACP 协议不兼容：需要 ${PROTOCOL_VERSION}，当前 ${initialized.protocolVersion}`,
      )
    if (initialized.agentInfo?.name !== profile.agentName)
      throw new Error(`ACP 实现不匹配：${initialized.agentInfo?.name ?? '未知实现'}`)
    const version = initialized.agentInfo?.version ?? ''
    if (!versionAtLeast(version, profile.minVersion))
      throw new Error(`${profile.label} 版本 ${version || '未知'} 低于 ${profile.minVersion}`)
    return { child, connection }
  } catch (error) {
    connection.close(error)
    terminateAcp(child, options.detached)
    await waitForExit(child)
    throw sanitizedAgentError(error)
  } finally {
    options.signal?.removeEventListener('abort', abort)
  }
}

export interface AcpDelegationOptions {
  fullAccess?: boolean
  projectRoot: string
  mode: 'review' | 'edit'
  onPermission?: (decision: AcpPermissionDecision) => void
  onToolCall?: (call: { kind: string | null; title: string | null; input: unknown }) => void
}

export interface LocalAcpBackendOptions {
  profile: AcpRuntimeProfile
  /** Parent folder for this backend's own empty workspace. */
  workspaceRoot: string
  /** Resolves the executable; tests inject a fake server. */
  resolveExecutable?: () => Promise<string | null>
  /** Project-scoped delegation (ADR 0047); omit for text-only ADR 0030 turns. */
  delegation?: AcpDelegationOptions
}

/**
 * Text-only ACP backend (ADR 0030). Every turn must carry no tools: all permission requests are
 * rejected, and any tool call — including reads and web searches that never ask — cancels the
 * turn. The session runs in an empty Studio-owned folder, never a user workspace.
 */
export class LocalAcpBackend implements IAgentBackend {
  private eventHandler: AgentEventHandler | null = null
  private child: ChildProcessWithoutNullStreams | null = null
  private connection: ClientConnection | null = null
  private sessionId: string | null = null
  private configuration = new AgySessionConfig()
  private activeModel = ''
  private currentPrompt: Promise<unknown> | null = null
  private currentText = ''
  private violation: string | null = null
  private turnRevision = 0
  private destroyed = false
  private temporary?: string
  private lifetime = new AbortController()
  private sending = false
  private startPromise: Promise<void> | null = null
  private workspace: string | null = null

  constructor(private readonly options: LocalAcpBackendOptions) {}

  private get label() {
    return this.options.profile.label
  }

  onEvent(handler: AgentEventHandler): void {
    this.eventHandler = handler
  }

  async start(): Promise<void> {
    if (this.closing) await this.closing
    if (this.destroyed) throw Error(this.label + ' 已销毁')
    if (this.connection) return
    if (this.startPromise) return this.startPromise
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController()
    this.startPromise = this.startProcess(this.lifetime.signal)
      .catch(async (error) => {
        await this.closeProcess()
        throw sanitizedAgentError(error)
      })
      .finally(() => {
        this.startPromise = null
      })
    return this.startPromise
  }

  async sendMessage(message: string, options?: AgentSendOptions): Promise<void> {
    if (this.sending) throw new Error(`${this.label} 正在响应中`)
    if (
      !this.options.delegation &&
      !(options?.disableBuiltinTools && options.allowedTools?.length === 0)
    )
      throw new Error(`${this.label} 目前只用于 Bot 的纯文本步骤，不能执行带工具的任务`)
    if (options?.images?.length) throw new Error(`${this.label} 的纯文本步骤不接受图片`)
    this.sending = true
    const turnRevision = ++this.turnRevision
    this.currentText = ''
    this.violation = null
    try {
      await this.start()
      if (this.destroyed || turnRevision !== this.turnRevision) return
      const sessionId = await this.ensureSession(this.lifetime.signal, options?.modelId)
      if (this.destroyed || turnRevision !== this.turnRevision) return
      const promptText = options?.studioInstructions
        ? [
            'CCLink Studio 工作台提示：',
            options.studioInstructions,
            '',
            '用户消息：',
            message,
          ].join('\n')
        : message
      const prompt = this.connection!.agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: promptText }],
      })
      this.currentPrompt = prompt
      const result = await prompt
      if (turnRevision !== this.turnRevision) return
      if (this.violation) throw new Error(this.violation)
      if (result.stopReason === 'cancelled') throw Error(this.label + ' 已取消')
      this.emit('complete', {
        protocol: 'studio-agent-event-v1',
        event: {
          type: 'complete',
          sessionId,
          stopReason: result.stopReason,
          text: this.currentText,
          usage: result.usage ?? null,
        },
        ...(this.activeModel ? { model: this.activeModel } : {}),
        result: this.currentText,
        session_id: sessionId,
        is_error: false,
      })
    } catch (error) {
      if (turnRevision !== this.turnRevision) return
      const failure =
        acpAccessError(error, this.label, this.options.profile.loginHint) ??
        sanitizedAgentError(error)
      if (this.currentPrompt) {
        this.emit('error', {
          protocol: 'studio-agent-event-v1',
          code: 'acp_prompt_failed',
          message: failure.message,
        })
      }
      throw failure
    } finally {
      await this.closeProcess()
      this.sending = false
      if (turnRevision === this.turnRevision) {
        this.currentPrompt = null
        this.currentText = ''
      }
    }
  }

  async abort(): Promise<void> {
    this.turnRevision += 1
    this.lifetime.abort()
    if (this.sessionId && this.currentPrompt)
      void this.connection?.agent
        .notify('session/cancel', { sessionId: this.sessionId })
        .catch(() => {})
    this.connection?.close(Error('ACP 已取消'))
    this.currentPrompt = null
    await this.startPromise?.catch(() => {})
    await this.closeProcess()
  }

  private closing?: Promise<void>
  private closeProcess() {
    return (this.closing ??= this.drainProcess().finally(() => {
      this.closing = undefined
    }))
  }
  private async drainProcess() {
    const { child, connection, temporary } = this
    this.child = null
    this.connection = null
    this.temporary = undefined
    if (connection && this.sessionId && !this.lifetime.signal.aborted)
      await Promise.race([
        connection.agent.request('session/close', { sessionId: this.sessionId }).catch(() => {}),
        delay(500, undefined, { ref: false }),
      ])
    connection?.close()
    if (child) {
      terminateAcp(child, true)
      await waitForExit(child)
    }
    if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {})
  }

  getStatus(): AgentBackendStatus {
    return { connected: this.currentPrompt !== null, sessionId: this.sessionId }
  }

  resetSession(): void {
    this.configuration.reset()
    const previousSessionId = this.sessionId
    this.sessionId = null
    if (this.connection && previousSessionId) {
      void this.connection.agent
        .request('session/close', { sessionId: previousSessionId })
        .catch(() => undefined)
    }
  }

  getSessionId(): string | null {
    return this.sessionId
  }

  setSessionId(sessionId: string | null): void {
    if (this.sessionId === sessionId) return
    this.configuration.reset()
    this.sessionId = sessionId
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    await this.abort()
    this.eventHandler = null
    if (!this.options.delegation && this.workspace) {
      await rm(this.workspace, { recursive: true, force: true }).catch(() => {})
    }
    this.workspace = null
  }

  private async workspaceDir(): Promise<string> {
    if (this.options.delegation) return this.options.delegation.projectRoot
    if (this.workspace) return this.workspace
    await mkdir(this.options.workspaceRoot, { recursive: true, mode: 0o700 })
    this.workspace = await mkdtemp(join(this.options.workspaceRoot, this.options.profile.id + '-'))
    return this.workspace
  }

  private async startProcess(signal: AbortSignal): Promise<void> {
    const profile = this.options.profile
    const executable = await (
      this.options.resolveExecutable ?? (() => resolveAcpExecutable(profile))
    )()
    signal.throwIfAborted()
    if (!executable) throw new Error(`未找到 ${profile.executableName}；${profile.loginHint}`)
    const cwd = await this.workspaceDir()
    signal.throwIfAborted()
    this.temporary = await mkdtemp(join(tmpdir(), 'agy-acp-'))
    const { child, connection } = await connectAcp(
      profile,
      executable,
      cwd,
      {
        onPermission: (params) => this.handlePermission(params),
        onUpdate: (params) => this.handleSessionUpdate(params),
        onExit: () => {},
      },
      { signal, detached: true, environment: { TMPDIR: this.temporary } },
    )
    this.child = child
    this.connection = connection
    signal.throwIfAborted()
  }

  private async ensureSession(signal: AbortSignal, modelId?: string): Promise<string> {
    if (!this.connection) throw new Error(this.label + ' 连接未就绪')
    const { agent } = this.connection
    const cwd = await this.workspaceDir()
    const previous = this.sessionId
    signal.throwIfAborted()
    const opened = await (
      previous
        ? agent.request('session/resume', { sessionId: previous, cwd, mcpServers: [] })
        : agent.request('session/new', { cwd, mcpServers: [] })
    ).catch((error) => {
      signal.throwIfAborted()
      throw classifyAcpSessionOpenError(
        error,
        previous ? 'resume' : 'new',
        this.label,
        this.options.profile.loginHint,
      )
    })
    const id = previous ?? (opened && 'sessionId' in opened ? String(opened.sessionId) : '')
    if (!id) throw Error('agy 会话标识无效')
    this.activeModel = await this.configuration.apply(agent, id, opened, !previous, modelId, signal)
    signal.throwIfAborted()
    if (opened) {
      this.sessionId = id
      this.emitSession(id, previous ? 'resumed' : 'created')
    }
    return id
  }

  /** Text-only turns never grant a tool; project delegation decides per ADR 0047. */
  private async handlePermission(params: RequestPermissionRequest) {
    const prompt = this.currentPrompt
    const current = () =>
      !!prompt && this.currentPrompt === prompt && this.sessionId === params.sessionId
    const cancelled = { outcome: { outcome: 'cancelled' as const } }
    if (!current()) return cancelled
    const delegation = this.options.delegation
    if (delegation) {
      const decision = await decideAcpDelegationPermission({
        kind: params.toolCall.kind,
        locations: params.toolCall.locations,
        mode: delegation.mode,
        fullAccess: delegation.fullAccess,
        projectRoot: delegation.projectRoot,
      })
      if (!current()) return cancelled
      if (decision.allowed) {
        const allowOnce = params.options.find((option) => option.kind === 'allow_once')
        if (allowOnce) {
          delegation.onPermission?.(decision)
          return { outcome: { outcome: 'selected' as const, optionId: allowOnce.optionId } }
        }
        delegation.onPermission?.({ ...decision, allowed: false })
        return { outcome: { outcome: 'cancelled' as const } }
      }
      delegation.onPermission?.(decision)
      const rejectOnce = params.options.find((option) => option.kind === 'reject_once')
      return rejectOnce
        ? { outcome: { outcome: 'selected' as const, optionId: rejectOnce.optionId } }
        : { outcome: { outcome: 'cancelled' as const } }
    }
    this.stopForTool(params.toolCall.kind, params.toolCall.title)
    const rejectOnce = params.options.find((option) => option.kind === 'reject_once')
    return rejectOnce
      ? { outcome: { outcome: 'selected' as const, optionId: rejectOnce.optionId } }
      : { outcome: { outcome: 'cancelled' as const } }
  }

  private stopForTool(kind?: string | null, title?: string | null) {
    if (this.violation || !this.currentPrompt) return
    this.violation = `${this.label} 在纯文本步骤里调用了工具（${kind ?? '未知'}${
      title ? '：' + title : ''
    }），Studio 已停止本轮`
    this.emit('stream', {
      protocol: 'studio-agent-event-v1',
      event: { type: 'notice', text: this.violation },
    })
    if (this.connection && this.sessionId)
      void this.connection.agent
        .notify('session/cancel', { sessionId: this.sessionId })
        .catch(() => undefined)
  }

  private handleSessionUpdate(notification: SessionNotification): void {
    if (notification.sessionId !== this.sessionId) return
    const update = notification.update
    if (update.sessionUpdate === 'usage_update') {
      const snapshot = acpContextUsageSnapshot(update, this.activeModel || null)
      if (snapshot) {
        this.emit('system', {
          type: 'system',
          subtype: 'context_usage',
          session_id: this.sessionId ?? undefined,
          contextUsage: snapshot,
        })
      }
      return
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      if (this.violation) return
      this.currentText += update.content.text
      this.emit('stream', {
        protocol: 'studio-agent-event-v1',
        event: {
          type: 'text-delta',
          messageId: update.messageId ?? null,
          text: update.content.text,
        },
      })
      return
    }
    if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') {
      this.emit('stream', {
        protocol: 'studio-agent-event-v1',
        event: {
          type: 'thought-delta',
          messageId: update.messageId ?? null,
          text: update.content.text,
        },
      })
      return
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      this.emitToolUpdate(update)
      if (update.sessionUpdate === 'tool_call') {
        if (this.options.delegation) {
          this.options.delegation.onToolCall?.({
            kind: update.kind ?? null,
            title: update.title ?? null,
            input: update.rawInput ?? null,
          })
        } else {
          this.stopForTool(update.kind, update.title)
        }
      }
    }
  }

  private emitToolUpdate(
    update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>,
  ): void {
    this.emit('stream', {
      protocol: 'studio-agent-event-v1',
      event: {
        type: 'tool',
        action: update.sessionUpdate === 'tool_call' ? 'start' : 'update',
        toolCallId: update.toolCallId,
        name: update.name ?? update.title ?? update.kind ?? `${this.label} 工具`,
        title: update.title ?? null,
        kind: update.kind ?? null,
        status: update.status ?? null,
        input: update.rawInput ?? null,
        output: update.rawOutput ?? null,
      },
    })
  }

  private emitSession(sessionId: string, state: 'created' | 'resumed'): void {
    this.emit('stream', {
      protocol: 'studio-agent-event-v1',
      event: { type: 'session', sessionId, state },
    })
  }

  private emit(type: 'stream' | 'complete' | 'error' | 'system', data: unknown): void {
    this.eventHandler?.(type, data)
  }
}
