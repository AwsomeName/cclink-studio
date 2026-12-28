import { AGY_MIN_VERSION, versionAtLeast } from '../../../shared/agent-runtime'
import { hostEnvironmentForAgent } from '../../hosts/host-agent-exposure'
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
import { homedir } from 'node:os'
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
  executableName: 'agy',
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
  ]
  const environment: NodeJS.ProcessEnv = {}
  for (const key of keep) if (process.env[key]) environment[key] = process.env[key]
  environment.PATH ??= '/usr/local/bin:/usr/bin:/bin'
  environment.HOME ??= homedir()
  return environment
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
    const models = await execFileAsync(executable, ['models'], {
      env,
      timeout: 10_000,
      signal,
    }).then(
      (r) => r.stdout + r.stderr,
      (e: { stdout?: string; stderr?: string; message?: string }) =>
        (e.stdout ?? '') + (e.stderr ?? '') + (e.message ?? ''),
    )
    if (/sign in/i.test(models))
      return { state: 'not-logged-in', executable, version, message: profile.loginHint }
    if (!/\S+\t\S/.test(models))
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
      message: error instanceof Error ? error.message : String(error),
    }
  }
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
    detached?: boolean
    environment?: NodeJS.ProcessEnv
  } = {},
): Promise<AcpConnection> {
  const launch = guardAgentCommand(executable, profile.args)
  const child = spawn(launch.command, launch.args, {
    cwd,
    env: { ...buildAcpEnvironment(), ...hostEnvironmentForAgent(), ...options.environment },
    shell: false,
    detached: options.detached ?? false,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-8_192)
  })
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
    exited(
      new Error(
        `${profile.label} 已退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}）${
          stderr.trim() ? `: ${stderr.trim().slice(-400)}` : ''
        }`,
      ),
    ),
  )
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
    if (!child.killed) child.kill()
    throw error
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
  private sessionAttached = false
  private currentPrompt: Promise<unknown> | null = null
  private currentText = ''
  private violation: string | null = null
  private turnRevision = 0
  private destroyed = false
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
    if (this.connection) return
    if (this.startPromise) return this.startPromise
    this.startPromise = this.startProcess().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  async sendMessage(message: string, options?: AgentSendOptions): Promise<void> {
    if (this.currentPrompt) throw new Error(`${this.label} 正在响应中`)
    if (
      !this.options.delegation &&
      !(options?.disableBuiltinTools && options.allowedTools?.length === 0)
    )
      throw new Error(`${this.label} 目前只用于 Bot 的纯文本步骤，不能执行带工具的任务`)
    if (options?.images?.length) throw new Error(`${this.label} 的纯文本步骤不接受图片`)
    const turnRevision = ++this.turnRevision
    this.currentText = ''
    this.violation = null
    try {
      await this.start()
      const sessionId = await this.ensureSession()
      const promptText = options?.agentProfile
        ? [
            'CCLink Studio 已为当前 Thread 绑定以下可信角色说明：',
            options.agentProfile.systemInstructions,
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
      this.emit('complete', {
        protocol: 'studio-agent-event-v1',
        event: {
          type: 'complete',
          sessionId,
          stopReason: result.stopReason,
          text: this.currentText,
          usage: result.usage ?? null,
        },
        result: this.currentText,
        session_id: sessionId,
        is_error: false,
      })
    } catch (error) {
      if (turnRevision !== this.turnRevision) return
      if (this.currentPrompt) {
        this.emit('error', {
          protocol: 'studio-agent-event-v1',
          code: 'acp_prompt_failed',
          message: this.errorMessage(error),
        })
      }
      throw error
    } finally {
      if (turnRevision === this.turnRevision) {
        this.currentPrompt = null
        this.currentText = ''
      }
    }
  }

  async abort(): Promise<void> {
    this.turnRevision += 1
    if (this.connection && this.sessionId && this.currentPrompt) {
      await this.connection.agent
        .notify('session/cancel', { sessionId: this.sessionId })
        .catch(() => undefined)
    }
    this.currentPrompt = null
  }

  getStatus(): AgentBackendStatus {
    return { connected: this.currentPrompt !== null, sessionId: this.sessionId }
  }

  resetSession(): void {
    const previousSessionId = this.sessionId
    this.sessionId = null
    this.sessionAttached = false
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
    this.sessionId = sessionId
    this.sessionAttached = false
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    await this.abort()
    const connection = this.connection
    const child = this.child
    this.connection = null
    this.child = null
    if (connection && this.sessionId) {
      await connection.agent
        .request('session/close', { sessionId: this.sessionId })
        .catch(() => undefined)
    }
    connection?.close()
    if (child && !child.killed) child.kill()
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

  private async startProcess(): Promise<void> {
    const profile = this.options.profile
    const executable = await (
      this.options.resolveExecutable ?? (() => resolveAcpExecutable(profile))
    )()
    if (!executable) throw new Error(`未找到 ${profile.executableName}；${profile.loginHint}`)
    const cwd = await this.workspaceDir()
    const { child, connection } = await connectAcp(profile, executable, cwd, {
      onPermission: (params) => this.handlePermission(params),
      onUpdate: (params) => this.handleSessionUpdate(params),
      onExit: () => this.handleProcessExit(),
    })
    this.child = child
    this.connection = connection
  }

  private async ensureSession(): Promise<string> {
    if (!this.connection) throw new Error(`${this.label} 连接未就绪`)
    const cwd = await this.workspaceDir()
    if (this.sessionId && !this.sessionAttached) {
      try {
        await this.connection.agent.request('session/resume', {
          sessionId: this.sessionId,
          cwd,
          mcpServers: [],
        })
        this.sessionAttached = true
        this.emitSession(this.sessionId, 'resumed')
        return this.sessionId
      } catch {
        this.sessionId = null
        this.sessionAttached = false
        this.emit('stream', {
          protocol: 'studio-agent-event-v1',
          event: {
            type: 'notice',
            text: `原 ${this.label} 会话无法恢复，已保留历史并建立新会话。`,
          },
        })
      }
    }
    if (!this.sessionId) {
      const session = await this.connection.agent
        .request('session/new', { cwd, mcpServers: [] })
        .catch((error: unknown) => {
          const text = this.errorMessage(error)
          throw new Error(
            /sign in|auth|login|unauthenticated/i.test(text)
              ? `${this.label} 未登录：${this.options.profile.loginHint}`
              : text,
          )
        })
      this.sessionId = session.sessionId
      this.sessionAttached = true
      this.emitSession(session.sessionId, 'created')
    }
    return this.sessionId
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
      const snapshot = acpContextUsageSnapshot(update, null)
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

  private handleProcessExit(): void {
    if (this.destroyed || !this.connection) return
    this.connection = null
    this.child = null
    this.sessionAttached = false
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  private emit(type: 'stream' | 'complete' | 'error' | 'system', data: unknown): void {
    this.eventHandler?.(type, data)
  }
}
