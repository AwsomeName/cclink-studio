import { projectIdentity } from './workspace-identity'
import { sanitizedAgentError, unwrapRemoteIpcErrorMessage } from '../../../shared/agent-error'
/**
 * McpToolHost — 统一 MCP 工具注册中心
 *
 * 接收任意 ToolModule 注册，通过 JSON-RPC over HTTP 对外暴露 MCP 工具。
 *
 * 架构说明：
 * - Claude Code backend may spawn a fresh CLI process per sendMessage
 *   (therefore a fresh MCP client).
 * - MCP SDK 1.29+ 的 StreamableHTTPServerTransport 设计为「单客户端单会话」，
 *   无论是 stateless 还是 stateful 模式都无法支持多进程复用。
 * - 因此直接实现 JSON-RPC over HTTP，每个请求独立处理，无 session 管理。
 *
 * 支持的 MCP 方法：
 * - initialize — 返回 server 信息（每次请求单独处理，不维护 session）
 * - tools/list — 返回所有已注册工具
 * - tools/call — 调用指定工具
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import type { McpClientManager } from '../../mcp/client-manager'
import type { ExternalTool } from '../../mcp/external-session'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { ToolPreviewRefusal } from './types.js'
import type {
  ToolExecutionPolicy,
  ToolModule,
  ToolDefinition,
  ToolAnnotations,
  ToolExecutionContext,
} from './types.js'
import { canUseTool } from './run-access'
import { commandReport, isWorkspaceCommand, type WorkspaceCommandResult } from './workspace-command'
import { MIND_RECORD_FILE } from '../../../shared/personal-mind'
import {
  AgentToolAuthorizationBroker,
  type ToolPermissionController,
  type ToolAuthorizationResult,
  type RemoteToolAuthorizationInput,
  type RemoteToolAuthorizationPlan,
  type RemoteTurnRequest,
} from './agent-tool-authorization-broker.js'

export type {
  ToolConfirmationInput,
  ToolPermissionController,
} from './agent-tool-authorization-broker.js'

/** JSON-RPC 请求 */
interface JsonRpcRequest {
  jsonrpc: string
  id: number | string | null
  method: string
  params?: unknown
}

interface McpToolSession {
  external?: Map<string, ExternalTool>
  context: ToolExecutionContext
  tools: readonly ToolDefinition[]
}

export function taskAllowsStudioTool(
  allowed: readonly string[] | undefined,
  name: string,
): boolean {
  const qualified = 'mcp__cclink_studio__' + name
  return (
    !allowed ||
    allowed.some((pattern) =>
      pattern.endsWith('*')
        ? qualified.startsWith(pattern.slice(0, -1))
        : qualified === pattern || name === pattern,
    )
  )
}

function runDenial(context: ToolExecutionContext, name: string): string | undefined {
  if (
    !taskAllowsStudioTool(context.allowedTools, name) ||
    (context.backendToolNames && !context.backendToolNames.includes(name)) ||
    (context.scheduledTaskPolicy && !context.scheduledTaskPolicy.allowedTools.includes(name))
  )
    return '当前任务范围未授权使用该工具'
  if (!canUseTool(context, name))
    return `本轮未授权工具 "${name}"，直接操作需要完全访问交互会话和对应的资源范围`
}

/** Agent 工具输入（含 JSON envelope）的硬上限；用于限制 loopback 服务的主进程内存压力。 */
export const MAX_MCP_REQUEST_BYTES = 8 * 1024 * 1024
export const MAX_MCP_BATCH_REQUESTS = 100

class McpHttpRequestError extends Error {
  constructor(
    readonly status: number,
    readonly rpcCode: number,
    message: string,
  ) {
    super(message)
    this.name = 'McpHttpRequestError'
  }
}

/** JSON-RPC 成功的响应 */
function jsonRpcResult(id: number | string | null, result: unknown) {
  return { jsonrpc: '2.0', id, result }
}

/** JSON-RPC 错误的响应 */
function jsonRpcError(id: number | string | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

export class McpToolHost {
  private httpServer: Server | null = null
  private port: number = 0
  /** 模块名 → 模块 */
  private readonly modules: Map<string, ToolModule> = new Map()
  /** 工具名 → 所属模块名（用于路由） */
  private readonly toolToModule: Map<string, string> = new Map()
  /** 用户显式禁用的模块；禁用后既不广播工具，也拒绝残留客户端调用。 */
  private readonly disabledModules: Set<string> = new Set()
  /** Agent 工具授权的唯一策略 owner。 */
  private readonly authorizationBroker: AgentToolAuthorizationBroker
  /** 单轮 Agent 进程 → CCLink Studio 会话的短期映射 */
  private readonly toolSessions = new Map<string, McpToolSession>()
  private readonly toolSessionAbortControllers = new Map<
    string,
    { cancel: AbortController; release: AbortController }
  >()
  private readonly cancelledToolSessions = new WeakSet<ToolExecutionContext>()
  /** 已进入本机工具处理链的调用；取消终态必须等这些调用全部结束。 */
  private readonly activeToolCalls = new WeakMap<ToolExecutionContext, Set<Promise<unknown>>>()

  constructor(
    private readonly permissionManager: ToolPermissionController,
    private readonly configuredMcp?: McpClientManager,
    checkFileTarget?: (path: string) => Promise<string>,
  ) {
    this.authorizationBroker = new AgentToolAuthorizationBroker(permissionManager, checkFileTarget)
  }

  authorizeRemoteTurn(input: RemoteTurnRequest) {
    return this.authorizationBroker.authorizeRemoteTurn(input)
  }

  planRemoteToolAuthorization(input: RemoteToolAuthorizationInput): RemoteToolAuthorizationPlan {
    return this.authorizationBroker.planRemoteTool(input)
  }

  getPermissionMode() {
    return this.permissionManager.getMode?.()
  }

  hasFullLocalAccess(context: ToolExecutionContext): boolean {
    // A full approval grant inside a task root never selects an unrestricted native sandbox.
    return !context.workspaceAccess && this.authorizationBroker.hasFullLocalAccess(context)
  }

  /** Native Codex auto-runs trusted reads; disable that executor when Studio requires read confirmation. */
  allowsUnattendedNativeReads(permissionMode?: ToolExecutionContext['permissionMode']): boolean {
    return !this.permissionManager.needsConfirmation(
      'Codex 原生命令',
      {
        readOnlyHint: true,
        destructiveHint: false,
      },
      { permissionMode },
    )
  }

  authorizeSdkTool(input: {
    toolName: string
    params: Record<string, unknown>
    context: ToolExecutionContext
    reason?: string
    authorizationId?: string
  }): Promise<ToolAuthorizationResult> {
    return this.authorizationBroker.authorizeSdkTool(input)
  }

  authorizeClassifiedTool(input: {
    fileTargets?: readonly string[]
    toolName: string
    params: Record<string, unknown>
    riskLevel: 'read' | 'write' | 'destructive'
    context: ToolExecutionContext
    reason?: string
  }): Promise<ToolAuthorizationResult> {
    return this.authorizationBroker.authorizeClassifiedTool(input)
  }

  /**
   * 注册工具模块
   *
   * 必须在 start() 之前调用。
   */
  registerModule(module: ToolModule): void {
    for (const tool of module.tools) {
      if (this.toolToModule.has(tool.name)) {
        const existing = this.toolToModule.get(tool.name)
        console.warn(
          `[McpToolHost] 警告: 工具 "${tool.name}" 已在模块 "${existing}" 中注册，` +
            `将被模块 "${module.name}" 覆盖`,
        )
      }
      this.toolToModule.set(tool.name, module.name)
    }
    this.modules.set(module.name, module)
    module.bindModuleEnabled?.(
      () => this.modules.get(module.name) === module && this.isModuleEnabled(module.name),
    )
    console.log(`[McpToolHost] 已注册工具模块: ${module.name} (${module.tools.length} 个工具)`)
  }

  /**
   * 获取所有已注册的工具定义
   */
  getAllTools(): ToolDefinition[] {
    const all: ToolDefinition[] = []
    for (const module of this.modules.values()) {
      if (this.disabledModules.has(module.name)) continue
      all.push(...module.tools)
    }
    return all
  }

  /** 返回所有已注册模块及其完整工具定义，供状态页审计。 */
  getRegisteredModules(): Array<{ name: string; enabled: boolean; tools: ToolDefinition[] }> {
    return Array.from(this.modules.values(), (module) => ({
      name: module.name,
      enabled: !this.disabledModules.has(module.name),
      tools: [...module.tools],
    }))
  }

  /** 立即启用或禁用一个已注册模块。 */
  setModuleEnabled(moduleName: string, enabled: boolean): boolean {
    if (!this.modules.has(moduleName)) return false
    if (enabled) this.disabledModules.delete(moduleName)
    else if (!this.disabledModules.has(moduleName)) {
      this.disabledModules.add(moduleName)
      this.modules.get(moduleName)?.onDisabled?.()
    }
    return true
  }

  isModuleEnabled(moduleName: string): boolean {
    return this.modules.has(moduleName) && !this.disabledModules.has(moduleName)
  }

  /**
   * 创建一轮 MCP 工具会话。
   *
   * Claude Code 每次 sendMessage 都会拿到独立 MCP URL，工具调用回到这里时可恢复会话归属。
   */
  createToolSession(context: Omit<ToolExecutionContext, 'confirmationGranted'>): string {
    const token = randomUUID()
    const cancel = new AbortController()
    const release = new AbortController()
    const sessionContext = {
      ...context,
      ...(context.allowedTools ? { allowedTools: Object.freeze([...context.allowedTools]) } : {}),
      permissionMode: context.permissionMode ?? this.getPermissionMode(),
      abortSignal: context.abortSignal
        ? AbortSignal.any([cancel.signal, context.abortSignal])
        : cancel.signal,
      sessionEndSignal: AbortSignal.any([
        cancel.signal,
        release.signal,
        ...(context.abortSignal ? [context.abortSignal] : []),
      ]),
    }
    // MCP advertises listChanged: false. A workspace switch during thread startup
    // must not change the inventory that the backend will verify for this run.
    this.toolSessions.set(token, {
      context: sessionContext,
      tools: this.getToolsVisibleTo(sessionContext),
    })
    this.toolSessionAbortControllers.set(token, { cancel, release })
    return token
  }

  /** Both local backends await discovery before publishing the immutable turn inventory. */
  async prepareExternalTools(token: string): Promise<void> {
    const session = this.toolSessions.get(token)
    if (!session || !this.configuredMcp || session.external) return
    const { context } = session
    const { trustedWorkspace: workspace, sessionEndSignal: end } = context
    if (
      !end ||
      end.aborted ||
      !context.nativeMcp ||
      workspace?.kind !== 'local' ||
      !context.conversationId ||
      !context.agentRunId ||
      context.scheduledTaskPolicy ||
      context.affairDiscussion ||
      context.articlePublishingPolicy ||
      context.imageResearchPolicy ||
      context.forceVisibleBrowser ||
      !['codex', 'claude-code', 'agy'].includes(context.agentBackend ?? '') ||
      this.configuredMcp.activeProject() !== projectIdentity(workspace)
    )
      return
    const servers = this.configuredMcp.runtimeServers(projectIdentity(workspace))
    if (!servers.length) return
    session.external = new Map()
    try {
      const { discoverExternalTools } = await import('../../mcp/external-session')
      if (end.aborted || this.configuredMcp.activeProject() !== projectIdentity(workspace)) return
      const tools = await discoverExternalTools(servers, workspace.rootPath, end)
      if (end.aborted) return
      for (const tool of tools) {
        const name = tool.definition.name
        if (
          taskAllowsStudioTool(context.allowedTools, name) &&
          !this.toolToModule.has(name) &&
          !session.external.has(name)
        )
          session.external.set(name, tool)
      }
      session.tools = [
        ...session.tools,
        ...Array.from(session.external.values(), (t) => t.definition),
      ]
    } catch {
      for (const server of servers) server.report('外部 MCP 加载失败')
    }
  }

  getToolSessionTools(token: string): readonly ToolDefinition[] {
    const session = this.toolSessions.get(token)
    if (!session) throw new Error('本轮工具会话已结束')
    return this.sessionInventory(session)
  }

  private sessionInventory(session: McpToolSession) {
    // A disabled module revokes its tools even for a stale client. Never add
    // new tools or re-evaluate project visibility during a running turn.
    return session.tools.filter((t) => {
      const module = this.toolToModule.get(t.name)
      return !module || this.isModuleEnabled(module)
    })
  }

  /** A backend may replace its MCP transport within one Agent run. */
  finishRun(conversationId: string, runId: string): void {
    for (const [token, { context }] of this.toolSessions) {
      if (context.conversationId === conversationId && context.agentRunId === runId)
        this.releaseToolSession(token)
    }
    this.authorizationBroker.finishRun(conversationId, runId)
  }

  private finishTransport(context?: ToolExecutionContext): void {
    if (!context?.conversationId || !context.agentRunId) return
    for (const session of this.toolSessions.values())
      if (
        session.context.conversationId === context.conversationId &&
        session.context.agentRunId === context.agentRunId
      )
        return
    this.authorizationBroker.finishToolSessions(context.conversationId, context.agentRunId)
  }

  /** 释放一轮 MCP 工具会话。 */
  releaseToolSession(token: string): void {
    const context = this.toolSessions.get(token)?.context
    this.toolSessions.delete(token)
    this.finishTransport(context)
    this.toolSessionAbortControllers.get(token)?.release.abort()
    this.toolSessionAbortControllers.delete(token)
  }

  /** 取消中的 run 会撤销等待确认、通知在途工具，并限时等待本机工具收尾；卡住的工具不能拖住停止。 */
  async cancelToolSession(token: string): Promise<void> {
    const context = this.toolSessions.get(token)?.context
    this.toolSessions.delete(token)
    this.toolSessionAbortControllers.get(token)?.cancel.abort()
    this.toolSessionAbortControllers.delete(token)
    if (!context) return
    this.cancelledToolSessions.add(context)
    if (context.conversationId && context.agentRunId) {
      this.authorizationBroker.cancelForRun(context.conversationId, context.agentRunId)
    }
    const activeCalls = this.activeToolCalls.get(context)
    if (activeCalls?.size) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const settled = await Promise.race([
        Promise.allSettled([...activeCalls]).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), CANCEL_TOOL_DRAIN_LIMIT_MS)
        }),
      ])
      clearTimeout(timer)
      if (!settled)
        console.warn('[McpToolHost] 在途工具未在限时内收尾；已发出取消信号，停止不再等待', {
          pending: activeCalls.size,
        })
    }
    this.finishTransport(context)
  }

  /**
   * 启动 HTTP 服务器
   * @returns 实际监听端口
   */
  async start(): Promise<number> {
    this.httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (requestUrl.pathname !== '/mcp') {
          this.writeHttpError(res, 404, -32000, 'Not Found')
          return
        }
        const session = this.resolveToolSession(req.url)
        if (!session) {
          this.writeHttpError(res, 401, -32001, 'Unauthorized')
          return
        }
        const { context } = session
        if (req.method !== 'POST') {
          this.writeHttpError(res, 405, -32000, 'Method Not Allowed')
          return
        }

        const declaredLength = this.readDeclaredContentLength(req)
        if (declaredLength !== null && declaredLength > MAX_MCP_REQUEST_BYTES) {
          this.writeHttpError(res, 413, -32002, 'Request body too large')
          return
        }

        const body = await this.readRequestBody(req)
        if (!body) {
          this.writeHttpError(res, 400, -32700, 'Parse error')
          return
        }

        // 支持批量请求或单请求
        const requests = Array.isArray(body) ? body : [body]
        if (requests.length === 0 || requests.length > MAX_MCP_BATCH_REQUESTS) {
          this.writeHttpError(res, 400, -32600, 'Invalid request batch')
          return
        }
        // A pending command is approvable only while both the turn and its MCP caller are live.
        let commandSignal: AbortSignal | undefined
        if (
          (context.workspaceCommands ||
            (context.trustedWorkspace?.kind === 'local' &&
              context.trustedWorkspace.machineAccess?.automaticProject)) &&
          context.sessionEndSignal
        ) {
          const disconnected = new AbortController()
          res.once('close', () => {
            if (!res.writableFinished) disconnected.abort()
          })
          if (res.destroyed) disconnected.abort()
          commandSignal = AbortSignal.any([context.sessionEndSignal, disconnected.signal])
        }
        const results = await Promise.all(
          requests.map((r) => this.handleJsonRpc(r, session, commandSignal)),
        )

        const resultList = results.filter((r) => r !== null)
        if (resultList.length === 0) {
          // 全部是 notification（无 id），返回 202
          res.writeHead(202)
          res.end()
          return
        }

        const responseBody = resultList.length === 1 ? resultList[0] : resultList
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(responseBody))
      } catch (err) {
        if (err instanceof McpHttpRequestError) {
          if (!res.headersSent) {
            this.writeHttpError(res, err.status, err.rpcCode, unwrapRemoteIpcErrorMessage(err))
          }
          return
        }
        console.error('[McpToolHost] 请求处理错误:', unwrapRemoteIpcErrorMessage(err))
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(jsonRpcError(null, -32603, 'Internal error')))
        }
      }
    })

    return new Promise((resolve, reject) => {
      this.httpServer!.listen(0, '127.0.0.1', () => {
        const addr = this.httpServer!.address()
        if (addr && typeof addr === 'object') {
          this.port = addr.port
          console.log(`[McpToolHost] MCP server 已启动: 127.0.0.1:${this.port}`)
          resolve(this.port)
        } else {
          reject(new Error('无法获取 MCP server 端口'))
        }
      })

      this.httpServer!.on('error', (err) => {
        console.error('[McpToolHost] HTTP 服务器错误:', unwrapRemoteIpcErrorMessage(err))
        reject(sanitizedAgentError(err))
      })
    })
  }

  /**
   * 获取当前监听端口
   */
  getPort(): number {
    return this.port
  }

  /**
   * 关闭 HTTP 服务器
   */
  async stop(): Promise<void> {
    if (this.httpServer) {
      this.httpServer.close()
      this.httpServer = null
    }
    for (const { cancel } of this.toolSessionAbortControllers.values()) cancel.abort()
    this.toolSessions.clear()
    this.authorizationBroker.clearPersonalDecisions()
    this.toolSessionAbortControllers.clear()
    console.log('[McpToolHost] 已关闭')
  }

  private resolveToolSession(rawUrl: string | undefined): McpToolSession | null {
    const url = new URL(rawUrl ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/mcp') return null
    const token = url.searchParams.get('session')
    if (!token) return null
    return this.toolSessions.get(token) ?? null
  }

  private writeHttpError(
    res: ServerResponse,
    status: number,
    rpcCode: number,
    message: string,
  ): void {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(jsonRpcError(null, rpcCode, message)))
  }

  private readDeclaredContentLength(req: IncomingMessage): number | null {
    const value = req.headers['content-length']
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : MAX_MCP_REQUEST_BYTES + 1
  }

  /**
   * 处理单个 JSON-RPC 请求
   * @returns 需要返回的响应对象；notification（无 id）返回 null
   */
  private async handleJsonRpc(
    req: JsonRpcRequest,
    session: McpToolSession,
    commandSignal?: AbortSignal,
  ): Promise<object | null> {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      return jsonRpcError(null, -32600, 'Invalid request')
    }
    const { id, method, params } = req

    // Notification（无 id）不需要响应
    if (id === null || id === undefined) {
      return null
    }

    try {
      switch (method) {
        case 'initialize':
          return jsonRpcResult(id, {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: 'cclink_studio',
              version: '1.0.0',
            },
          })

        case 'tools/list':
          return jsonRpcResult(id, {
            tools: this.sessionInventory(session).map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            })),
          })

        case 'tools/call': {
          const callParams = params as
            | { name?: string; arguments?: Record<string, unknown> }
            | undefined
          if (!callParams?.name) {
            return jsonRpcError(id, -32602, 'Invalid params: missing tool name')
          }

          const toolName = callParams.name
          const args = callParams.arguments ?? {}
          const result = await this.trackToolCall(
            session.context,
            this.handleToolCall(toolName, args, session, commandSignal),
          )
          return jsonRpcResult(id, result)
        }

        case 'notifications/initialized':
          // 忽略 notification
          return jsonRpcResult(id, {})

        case 'ping':
          return jsonRpcResult(id, {})

        default:
          return jsonRpcError(id, -32601, `Method not found: ${method}`)
      }
    } catch (err) {
      console.error(`[McpToolHost] JSON-RPC 错误 (${method}):`, unwrapRemoteIpcErrorMessage(err))
      return jsonRpcError(id, -32603, `Internal error: ${unwrapRemoteIpcErrorMessage(err)}`)
    }
  }

  /**
   * 执行工具调用（权限检查 → 模块路由 → 执行）
   */
  private async handleToolCall(
    toolName: string,
    args: Record<string, unknown>,
    session: McpToolSession,
    commandSignal?: AbortSignal,
  ): Promise<{
    content: Array<
      { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' }
    >
    isError?: boolean
  }> {
    const { context } = session
    if (this.cancelledToolSessions.has(context)) return cancelledToolResult()
    const scheduledPolicyFailure = await validateScheduledTaskToolCall(toolName, args, context)
    if (scheduledPolicyFailure) {
      return {
        content: [{ type: 'text' as const, text: scheduledPolicyFailure }],
        isError: true,
      }
    }
    const external = session.external?.get(toolName)
    if (external && context.trustedWorkspace?.kind === 'local') {
      const root = projectIdentity(context.trustedWorkspace)
      const signal = AbortSignal.any([external.signal, ...(commandSignal ? [commandSignal] : [])])
      const unavailable = () => signal.aborted || this.configuredMcp?.activeProject() !== root
      const failed = (text: string) => ({
        content: [{ type: 'text' as const, text }],
        isError: true,
      })
      if (unavailable()) return failed('当前项目的外部 MCP 已不可用')
      try {
        const decision = await this.authorizationBroker.authorizeSdkTool({
          toolName: external.qualifiedName,
          params: args,
          context: { ...context, abortSignal: signal },
        })
        if (decision.behavior !== 'allow') return failed(decision.reason ?? '外部 MCP 调用被拒绝')
        if (unavailable()) return failed('外部 MCP 已停用或项目已切换')
        return await external.call(args, signal)
      } catch {
        return failed('外部 MCP 调用失败，请检查服务连接或配置')
      }
    }
    const moduleName = this.toolToModule.get(toolName)
    if (!moduleName) {
      const authorization = this.authorizationBroker.authorizeUnavailableTool(toolName)
      return {
        content: [
          {
            type: 'text' as const,
            text: authorization.reason ?? `错误：未找到工具 "${toolName}"`,
          },
        ],
        isError: true,
      }
    }

    const module = this.modules.get(moduleName)
    if (!module) {
      return {
        content: [{ type: 'text' as const, text: `错误：未找到工具模块 "${moduleName}"` }],
        isError: true,
      }
    }

    if (!this.isModuleEnabled(moduleName)) {
      return {
        content: [{ type: 'text' as const, text: `工具模块 "${moduleName}" 已在设置中禁用` }],
        isError: true,
      }
    }

    const denied = runDenial(context, toolName)
    if (denied) {
      return {
        content: [{ type: 'text', text: denied }],
        isError: true,
      }
    }

    // The initial list is an upper bound, never a grant. Recheck live access
    // even when the tool was advertised before the user switched projects.
    if (
      !session.tools.some((tool) => tool.name === toolName) ||
      (module.isVisible && !module.isVisible(context, toolName))
    ) {
      return {
        content: [
          {
            type: 'text' as const,
            text: module.unavailableReason?.(context) || `工具 "${toolName}" 在这个任务中不可用`,
          },
        ],
        isError: true,
      }
    }

    const command = !!context.workspaceCommands && isWorkspaceCommand(toolName)
    const start = Date.now()
    const mode = command ? (context.permissionMode ?? this.getPermissionMode()) : undefined
    const trace = () =>
      `命令审批 · ${mode} · workspaceWrite · network=false · run=${context.agentRunId ?? '-'} · ${Date.now() - start}ms · `
    let disposeRequest: (() => void) | undefined
    let granted = ''
    try {
      // 权限检查
      const toolDef = module.tools.find((t) => t.name === toolName)
      const annotations: ToolAnnotations | undefined = toolDef?.annotations
      const workspace = context.trustedWorkspace
      const fullLocal = this.hasFullLocalAccess(context)
      const callContext: ToolExecutionContext =
        fullLocal && workspace && workspace.kind !== 'remote'
          ? { ...context, trustedWorkspace: { ...workspace, fullLocalAccess: true } }
          : context
      const executionPolicy:
        | (ToolExecutionPolicy & { localTargets?: { paths: string[]; writes?: string[] } })
        | null
        | undefined = await module.getExecutionPolicy?.(toolName, args, callContext)
      disposeRequest = executionPolicy?.singleUse?.dispose
      // Physical paths come only from the main-process policy snapshot. Reads that
      // send data outside the machine keep their original tool classification.
      const targets = executionPolicy?.localTargets
      const authorization = await this.authorizationBroker.authorizeInternalTool({
        toolName,
        params: targets ? { ...args, paths: targets.paths } : args,
        ...(targets?.writes ? { fileTargets: targets.writes } : {}),
        annotations,
        executionPolicy,
        context: commandSignal ? { ...context, abortSignal: commandSignal } : context,
      })
      if (authorization.behavior === 'deny') {
        return {
          content: [
            {
              type: 'text' as const,
              text:
                (command ? trace() : '') + (authorization.reason ?? `工具授权被拒绝: ${toolName}`),
            },
          ],
          isError: true,
        }
      }
      if (
        context.sessionEndSignal?.aborted ||
        this.cancelledToolSessions.has(context) ||
        commandSignal?.aborted
      )
        return cancelledToolResult()
      if (
        !this.isModuleEnabled(moduleName) ||
        this.modules.get(moduleName) !== module ||
        (module.isVisible && !module.isVisible(context))
      )
        return {
          content: [{ type: 'text', text: '工具模块已禁用或不可用，请重新操作' }],
          isError: true,
        }

      if (!this.isModuleEnabled(moduleName)) throw Error('工具模块已禁用，操作未执行')
      if (fullLocal && !this.hasFullLocalAccess(context)) throw Error('完全访问已关闭，请重新操作')
      if (command) granted = authorization.reason ?? 'RULE_ALLOW 规则自动放行'
      const result = await module.execute(toolName, args, {
        ...callContext,
        ...(authorization.confirmationGranted ? { confirmationGranted: true } : {}),
        ...(authorization.editorAccess && callContext.trustedWorkspace?.kind === 'local'
          ? {
              trustedWorkspace: {
                ...callContext.trustedWorkspace,
                rootPath: authorization.editorAccess.root,
                writeBoundary: authorization.editorAccess,
              },
            }
          : {}),
      })
      if (this.cancelledToolSessions.has(context)) return cancelledToolResult()
      if (command) {
        const execution = result as WorkspaceCommandResult
        const { approval, ...output } = commandReport(execution, granted)
        return {
          content: [{ type: 'text', text: trace() + approval + '\n' + JSON.stringify(output) }],
          isError: !!execution.error || !!execution.exitCode,
        }
      }
      // Browser screenshots are visual evidence. Serializing the PNG as JSON text
      // makes clients truncate it and leaves the Agent unable to inspect the page.
      if (
        (moduleName === 'browser' && toolName === 'browser_screenshot') ||
        (moduleName === 'video' && toolName === 'video_extract_frames') ||
        (moduleName === 'pdf' && toolName === 'pdf_render')
      ) {
        const screenshot = (result as { screenshot?: unknown } | null)?.screenshot
        if (
          typeof screenshot !== 'string' ||
          screenshot.length > 24 * 1024 * 1024 ||
          !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/u.test(screenshot)
        ) {
          throw new Error('工具没有返回有效且大小受限的 PNG，不能作为图像核验')
        }
        return {
          content: [{ type: 'image' as const, data: screenshot, mimeType: 'image/png' as const }],
        }
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      }
    } catch (err) {
      if (err instanceof ToolPreviewRefusal)
        return { content: [{ type: 'text' as const, text: JSON.stringify(err.result) }] }
      if (command) {
        const message = err instanceof Error ? unwrapRemoteIpcErrorMessage(err) : ''
        const reason =
          /^(?:INVALID_REQUEST|RUN_EXPIRED|CWD_OUTSIDE|PROCESS_UNAVAILABLE|PROCESS_LIMIT) /.test(
            message,
          )
            ? message
            : (err as NodeJS.ErrnoException)?.code === 'ENOENT'
              ? 'CWD_MISSING 工作目录不存在，请核对路径'
              : 'COMMAND_ERROR 工作区命令请求失败，请检查工作目录和本机 Codex 状态'
        return {
          content: [{ type: 'text', text: trace() + (granted ? granted + ' · ' : '') + reason }],
          isError: true,
        }
      }
      return {
        content: [{ type: 'text' as const, text: `操作失败: ${unwrapRemoteIpcErrorMessage(err)}` }],
        isError: true,
      }
    } finally {
      disposeRequest?.()
    }
  }

  private trackToolCall<T>(context: ToolExecutionContext, operation: Promise<T>): Promise<T> {
    let activeCalls = this.activeToolCalls.get(context)
    if (!activeCalls) {
      activeCalls = new Set()
      this.activeToolCalls.set(context, activeCalls)
    }
    const tracked = operation.finally(() => {
      activeCalls!.delete(tracked)
      if (activeCalls!.size === 0) this.activeToolCalls.delete(context)
    })
    activeCalls.add(tracked)
    return tracked
  }

  /** Tools a session with this host-signed context may see; modules can hide themselves per session. */
  getToolsVisibleTo(context: Omit<ToolExecutionContext, 'confirmationGranted'>): ToolDefinition[] {
    context = { ...context, permissionMode: context.permissionMode ?? this.getPermissionMode() }
    const visible: ToolDefinition[] = []
    for (const module of this.modules.values()) {
      if (this.disabledModules.has(module.name)) continue
      visible.push(
        ...module.tools.filter(
          (tool) =>
            !runDenial(context, tool.name) &&
            (!module.isVisible || module.isVisible(context, tool.name)),
        ),
      )
    }
    return visible
  }

  /**
   * 读取 HTTP 请求体
   */
  private readRequestBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let receivedBytes = 0
      let settled = false
      const onData = (chunk: Buffer): void => {
        if (settled) return
        receivedBytes += chunk.length
        if (receivedBytes > MAX_MCP_REQUEST_BYTES) {
          settled = true
          chunks.length = 0
          req.off('data', onData)
          req.resume()
          reject(new McpHttpRequestError(413, -32002, 'Request body too large'))
          return
        }
        chunks.push(chunk)
      }
      req.on('data', onData)
      req.on('end', () => {
        if (settled) return
        settled = true
        const body = Buffer.concat(chunks).toString('utf-8')
        if (!body) {
          resolve(undefined)
          return
        }
        try {
          resolve(JSON.parse(body))
        } catch {
          reject(new McpHttpRequestError(400, -32700, 'Parse error'))
        }
      })
      req.on('error', (error) => {
        if (settled) return
        settled = true
        reject(error)
      })
    })
  }
}

export const CANCEL_TOOL_DRAIN_LIMIT_MS = 15_000

function cancelledToolResult(): {
  content: Array<{ type: 'text'; text: string }>
  isError: true
} {
  return {
    content: [{ type: 'text', text: 'Agent run 已取消，工具调用未执行' }],
    isError: true,
  }
}

async function validateScheduledTaskToolCall(
  toolName: string,
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<string | null> {
  const policy = context.scheduledTaskPolicy
  if (!policy) return null
  if (!policy.taskId || !policy.runId || policy.taskRevision < 1) {
    return '定时任务 correlation 不完整，已拒绝工具调用'
  }
  if (!policy.allowedTools.includes(toolName)) {
    return `定时任务不支持工具 "${toolName}"`
  }
  if (toolName === 'web_search' || toolName === 'web_fetch') {
    if (!policy.webSearch?.isGranted()) return '定时任务未授权联网搜索'
    if (args.suggestDefault !== undefined) return '定时任务不能调整全局设置'
    return null
  }
  const pathValue =
    toolName === 'editor_read'
      ? args.filePath
      : toolName === 'editor_list'
        ? args.dirPath
        : undefined
  if (typeof pathValue !== 'string' || !isAbsolute(pathValue)) {
    return '定时任务文件工具必须提供工作空间内的绝对路径'
  }
  try {
    const canonical = await realpath(pathValue)
    const allowed = await Promise.all(policy.readRoots.map((root) => realpath(root)))
    if (!allowed.some((root) => isPathWithin(root, canonical))) {
      return '定时任务只能读取声明的工作空间资源'
    }
    // The 心理 page's record file stays with the user; no scheduled task reads it.
    if (
      toolName === 'editor_read' &&
      canonical === resolve(await realpath(policy.workspaceRoot), MIND_RECORD_FILE)
    ) {
      return `${MIND_RECORD_FILE} 只供本人查看，定时任务不读取`
    }
  } catch {
    return '定时任务声明的读取路径不可用'
  }
  return null
}

function isPathWithin(rootPath: string, candidatePath: string): boolean {
  const fromRoot = relative(resolve(rootPath), resolve(candidatePath))
  return fromRoot === '' || (!fromRoot.startsWith('..') && !isAbsolute(fromRoot))
}
