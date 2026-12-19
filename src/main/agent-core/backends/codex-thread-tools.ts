import type { CodexAppServer, CodexMessage } from './codex-app-server'
import { CodexRuntimeError } from './codex-runtime-policy'

const studio = 'cclink_studio'
const limit = 100
type Startup = 'starting' | 'ready' | 'failed' | 'cancelled'

/** Time allowed for every enabled server to finish starting before the reload-based inventory. */
export const MCP_STARTUP_WAIT_MS = 30_000
/** CLIs without startup notifications emit nothing; stop waiting for them early. */
export const MCP_STARTUP_SILENT_MS = 250
const POLL_MS = 50

function isolationFailure(): CodexRuntimeError {
  return new CodexRuntimeError(
    'CODEX_TOOL_ISOLATION_FAILED',
    '无法核对当前 Codex 会话的工具及权限，已停止运行。',
    'run-failed',
    'tools',
  )
}

/** One app-server process per run. Never retain raw notification errors, URLs or tool payloads. */
export class CodexThreadTools {
  private threadId?: string
  private readonly startup = new Map<string, Startup>()
  private invalid = false
  private usingConnections = false

  constructor(
    private readonly waitMs = MCP_STARTUP_WAIT_MS,
    private readonly silentMs = MCP_STARTUP_SILENT_MS,
  ) {}

  observe(message: CodexMessage): CodexRuntimeError | undefined {
    if (message.method !== 'mcpServer/startupStatus/updated') return
    // A change after switching to the live inventory invalidates its authorization evidence.
    if (this.usingConnections) {
      this.invalid = true
      return isolationFailure()
    }
    const { threadId, environmentId, name, status } = message.params ?? {}
    const terminal = status === 'ready' || status === 'failed' || status === 'cancelled'
    if (
      typeof threadId !== 'string' ||
      !threadId ||
      (this.threadId && this.threadId !== threadId) ||
      environmentId != null ||
      typeof name !== 'string' ||
      !name ||
      (status !== 'starting' && !terminal) ||
      (status === 'starting' && (this.startup.has(name) || this.startup.size >= limit)) ||
      (terminal && this.startup.get(name) !== 'starting')
    ) {
      this.invalid = true
      return
    }
    this.threadId = threadId
    this.startup.set(name, status)
  }

  async list(
    server: CodexAppServer,
    threadId: string,
    inherited: ReadonlySet<string>,
    studioUrl: string | null,
    allowed: ReadonlySet<string>,
    cancelled: () => boolean,
  ): Promise<Record<string, unknown>> {
    const params = { threadId, limit, detail: 'toolsAndAuthOnly' }
    const method = 'mcpServerStatus/list'
    const names = [studio, ...inherited]
    // Startup evidence for the complete enabled set, and nothing else. Studio must be ready;
    // an inherited server that failed or was cancelled exposes no tools.
    const settled = () =>
      !this.invalid &&
      this.threadId === threadId &&
      this.startup.size === names.length &&
      this.startup.get(studio) === 'ready' &&
      names.every((name) => {
        const state = this.startup.get(name)
        return state !== undefined && state !== 'starting'
      })

    // An unfiltered query reloads config from disk (user and project layers) and can
    // reconnect even healthy servers. A config the CLI cannot reload must not block a run
    // whose thread is already established, so prefer the live per-server connections.
    // Any server outside the enabled set can never settle: leave it to the full inventory.
    const unexpected = () => [...this.startup.keys()].some((name) => !names.includes(name))
    if (studioUrl) {
      const started = Date.now()
      while (!settled() && !this.invalid && !unexpected() && !cancelled()) {
        const elapsed = Date.now() - started
        if (elapsed >= this.waitMs || (this.threadId !== threadId && elapsed >= this.silentMs))
          break
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      if (cancelled()) throw new Error('Codex 运行已取消')
      if (settled())
        return this.fromConnections(server, params, names, studioUrl, allowed, cancelled)
    }

    // Older CLIs without the complete notification sequence still require a full inventory.
    try {
      return await server.request(method, params)
    } catch (error) {
      if (
        cancelled() ||
        !(error instanceof CodexRuntimeError) ||
        error.stage !== 'tools' ||
        error.code !== 'CODEX_RPC_-32603'
      )
        throw error
      if (!studioUrl || !settled()) {
        // Startup events can arrive during the retry interval.
        await new Promise((resolve) => setTimeout(resolve, 250))
        if (cancelled()) throw error
        if (!studioUrl || !settled()) return server.request(method, params)
      }
      return this.fromConnections(server, params, names, studioUrl, allowed, cancelled)
    }
  }

  /** Only threadId + serverName reads the existing connection without reloading config. */
  private async fromConnections(
    server: CodexAppServer,
    params: Record<string, unknown>,
    names: readonly string[],
    studioUrl: string,
    allowed: ReadonlySet<string>,
    cancelled: () => boolean,
  ): Promise<Record<string, unknown>> {
    this.usingConnections = true
    const data = []
    for (const name of names) {
      if (cancelled()) throw new Error('Codex 运行已取消')
      if (this.startup.get(name) !== 'ready') continue
      const page = await server.request('mcpServerStatus/list', { ...params, serverName: name })
      const entry: Record<string, unknown> | undefined =
        Array.isArray(page.data) && page.data.length === 1 ? page.data[0] : undefined
      if (
        this.invalid ||
        page.nextCursor != null ||
        entry?.name !== name ||
        entry.environmentId != null ||
        entry.runtimeStatus !== 'connected' ||
        entry.toolsError != null ||
        !entry.tools ||
        typeof entry.tools !== 'object' ||
        Array.isArray(entry.tools)
      )
        throw isolationFailure()
      if (name === studio) {
        const tools = Object.keys(entry.tools)
        if (
          entry.httpUrl !== studioUrl ||
          tools.length !== allowed.size ||
          tools.some((tool) => !allowed.has(tool))
        )
          throw isolationFailure()
      }
      data.push(entry)
    }
    return { data }
  }
}
