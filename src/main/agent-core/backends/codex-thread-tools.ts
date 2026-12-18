import type { CodexAppServer, CodexMessage } from './codex-app-server'
import { CodexRuntimeError } from './codex-runtime-policy'

const studio = 'cclink_studio'
const limit = 100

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
  private readonly startup = new Map<string, 'starting' | 'ready'>()
  private invalid = false
  private usingConnections = false

  observe(message: CodexMessage): CodexRuntimeError | undefined {
    if (message.method !== 'mcpServer/startupStatus/updated') return
    // A change after switching to the live inventory invalidates its authorization evidence.
    if (this.usingConnections) {
      this.invalid = true
      return isolationFailure()
    }
    const { threadId, environmentId, name, status } = message.params ?? {}
    if (
      typeof threadId !== 'string' ||
      !threadId ||
      (this.threadId && this.threadId !== threadId) ||
      environmentId != null ||
      typeof name !== 'string' ||
      !name ||
      (status !== 'starting' && status !== 'ready') ||
      (status === 'starting' && (this.startup.has(name) || this.startup.size >= limit)) ||
      (status === 'ready' && this.startup.get(name) !== 'starting')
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

      // An unfiltered query reloads config and can reconnect even healthy servers.
      // Only threadId + serverName reads the existing connection. Require evidence for
      // the complete enabled set, including every inherited server, before using it.
      const names = [studio, ...inherited]
      const allReady = () =>
        !this.invalid &&
        this.threadId === threadId &&
        this.startup.size === names.length &&
        names.every((name) => this.startup.get(name) === 'ready')
      if (!studioUrl || !allReady()) {
        // Startup events can arrive during the existing retry interval. Older CLIs
        // without the complete notification sequence still require a full inventory.
        await new Promise((resolve) => setTimeout(resolve, 250))
        if (cancelled()) throw error
        if (!studioUrl || !allReady()) return server.request(method, params)
      }

      this.usingConnections = true
      const data = []
      for (const name of names) {
        if (cancelled()) throw error
        const page = await server.request(method, { ...params, serverName: name })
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
      console.info('[LocalCodex] MCP status RPC -32603 recovered using verified thread connections')
      return { data }
    }
  }
}
