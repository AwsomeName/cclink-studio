import { terminalToolSummary, isTerminalRead } from './terminal-tool-summary'
import { realpath } from 'node:fs/promises'
import type { SessionNotification, PromptRequest, PromptResponse } from '@agentclientprotocol/sdk'
import type { AgentEventHandler, AgentSendOptions, BackendConfig, IAgentBackend } from './types'
import { filterToolsByScope, type AgentScope } from '../runtime/scope'
import type { McpToolHost } from '../tools/tool-host'
import type { ToolExecutionContext } from '../tools/types'
import { ordinaryAgentChat } from '../../../shared/agent-handoff'
import { openCodeSession } from './opencode-acp'
import { openResponsesEndpoint } from './opencode-openai'
import { backendWorkspacePath } from './workspace-path'
import { macOwnerCommandPolicy, runMacOwnerCommand } from './macos-owner-command'
import { runOwnerShellCommand } from './owner-shell-command'
import { EDITOR_WRITE_GUIDANCE } from './editor-write-guidance'

export class OpenCodeBackend implements IAgentBackend {
  private sessionId: string | null = null
  private scope: AgentScope = { kind: 'all' }
  private listener?: AgentEventHandler
  private controller?: AbortController
  private pending?: Promise<void>
  private id?: string
  constructor(
    private readonly config: Extract<BackendConfig, { type: 'local-opencode' }>,
    private readonly host: McpToolHost,
  ) {}
  onEvent(handler: AgentEventHandler) {
    this.listener = handler
  }
  setScope(scope: AgentScope) {
    this.scope = scope
  }
  getStatus() {
    return { connected: !!this.controller, sessionId: this.sessionId }
  }
  getSessionId() {
    return this.sessionId
  }
  setSessionId(id: string | null) {
    this.sessionId = id
  }
  resetSession() {
    this.sessionId = null
    if (this.id) this.config.manager?.revoke(this.id)
  }
  async destroy() {
    await this.abort()
    this.resetSession()
  }
  async abort() {
    this.controller?.abort()
    await this.pending?.catch(() => {})
  }
  async waitForTerminalCleanup() {
    await this.pending?.catch(() => {})
  }
  async sendMessage(message: string, o: AgentSendOptions = {}) {
    if (this.controller) throw Error('OpenCode 正在运行')
    if (
      !o.interactiveLocalMessage ||
      !o.conversationId ||
      !ordinaryAgentChat(o.conversationId) ||
      !o.runId ||
      !backendWorkspacePath(o) ||
      o.ownerSession ||
      o.ownerExecutionId ||
      o.workTaskPolicy ||
      o.scheduledTaskPolicy ||
      o.imageResearchPolicy ||
      o.articlePublishingPolicy ||
      o.allowedTools ||
      o.disableBuiltinTools
    )
      throw Error('OpenCode 仅支持普通本地项目会话')
    this.id = o.conversationId
    const controller = new AbortController()
    this.controller = controller
    const run = this.turn(message, o, o.conversationId, controller.signal)
    this.pending = run
      .then((data) => {
        if (!controller.signal.aborted) {
          this.controller = undefined
          this.listener?.('complete', data)
        }
      })
      .catch((error) => {
        // abort() waits for cleanup. The runtime owns the cancelled terminal event.
        if (!controller.signal.aborted) throw error
      })
      .finally(() => {
        if (this.controller === controller) this.controller = undefined
      })
    return this.pending
  }
  private async turn(message: string, o: AgentSendOptions, id: string, signal: AbortSignal) {
    const { manager } = this.config
    if (!manager) throw Error('OpenCode 服务未就绪')
    const cwd = await realpath(backendWorkspacePath(o))
    const workspaceKey = o.resourceContext?.workspace.key ?? cwd
    signal.throwIfAborted()
    const lease = await manager.acquire(id, workspaceKey, this.config.selection, signal)
    let token: string | undefined
    let endpoint: Awaited<ReturnType<typeof openResponsesEndpoint>> | undefined
    let session: Awaited<ReturnType<typeof openCodeSession>> | undefined
    let usage: import('../../../shared/model-usage').ModelUsageObserver | undefined
    let complete = false
    let text = ''
    const stream = (event: unknown) =>
      this.listener?.('stream', { protocol: 'studio-agent-event-v1', event })
    const terminalCalls = new Set<string>()
    const update = ({ sessionId, update: u }: SessionNotification) => {
      if (!session || sessionId !== session.sessionId || signal.aborted) return
      if (
        (u.sessionUpdate === 'agent_message_chunk' || u.sessionUpdate === 'agent_thought_chunk') &&
        u.content.type === 'text'
      ) {
        const visible = u.sessionUpdate === 'agent_message_chunk'
        if (visible) text += u.content.text
        stream({
          type: visible ? 'text-delta' : 'thought-delta',
          messageId: u.messageId ?? null,
          text: u.content.text,
        })
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        if (
          isTerminalRead(u.name) ||
          isTerminalRead(u.title) ||
          (typeof u.rawOutput === 'string' &&
            u.rawOutput.slice(0, 240).includes('terminal_read_output'))
        )
          terminalCalls.add(u.toolCallId)
        stream({
          type: 'tool',
          action: u.sessionUpdate === 'tool_call' ? 'start' : 'update',
          toolCallId: u.toolCallId,
          name: u.name ?? u.title ?? u.kind ?? 'Studio 工具',
          title: u.title ?? null,
          kind: u.kind ?? null,
          status: u.status ?? null,
          input: u.rawInput ?? null,
          output:
            // ACP may put only truncation metadata in rawOutput and the MCP text in content.
            terminalCalls.has(u.toolCallId) && (u.content?.length || u.rawOutput)
              ? terminalToolSummary(u.content?.length ? u.content : u.rawOutput)
              : (u.rawOutput ?? null),
        })
      }
    }
    try {
      signal.throwIfAborted()
      const context: ToolExecutionContext = {
        agentBackend: 'opencode',
        conversationId: id,
        agentRunId: o.runId,
        pdfMounts: o.pdfMounts,
        terminalMounts: o.terminalMounts,
        permissionMode: o.permissionMode,
        agentGoal: o.agentGoal,
        workspaceKey,
        trustedWorkspace: {
          kind: 'local',
          rootPath: cwd,
          workspaceKey,
          machineAccess: o.machineAccess,
        },
        ownerExternalInput: o.ownerExternalInput,
        ...(o.forceVisibleBrowser ? { forceVisibleBrowser: true } : {}),
      }
      if (this.scope.kind === 'all' && !o.forceVisibleBrowser) {
        context.runOwnerCommand = async (command, _confirmed, callSignal) => {
          signal.throwIfAborted()
          if (this.host.hasFullLocalAccess(context) && !o.machineAccess)
            return runOwnerShellCommand(command, cwd, callSignal)
          const policy = macOwnerCommandPolicy(
            { cwd, writable: [cwd], protected: [...(o.machineAccess?.protectedRoots ?? [])] },
            process.env,
          )
          return runMacOwnerCommand(policy, ['/bin/sh', '-c', command], callSignal, 600000)
        }
      }
      const visible = filterToolsByScope(this.host.getToolsVisibleTo(context), this.scope)
      // Prefer project operations when the host exposes more tools than one request can carry.
      context.ownerAllowedTools = visible
        .map((t) => t.name)
        .sort(
          (a, b) =>
            Number(b === 'terminal_read_output') - Number(a === 'terminal_read_output') ||
            Number(/^(editor_|owner_command)/.test(b)) - Number(/^(editor_|owner_command)/.test(a)),
        )
        .slice(0, 128)
      if (!visible.length || !this.host.getPort()) throw Error('Studio 工具服务未就绪，未发送请求')
      token = this.host.createToolSession(context)
      endpoint = await openResponsesEndpoint(
        lease,
        new Set(context.ownerAllowedTools.map((name) => 'studio_' + name)),
        signal,
        (event) => usage?.observe(event),
      )
      session = await openCodeSession(lease, signal, {
        ...endpoint,
        mcp: 'http://127.0.0.1:' + this.host.getPort() + '/mcp?session=' + token,
        previous: this.sessionId,
        update,
      })
      const resumed = !!this.sessionId
      this.sessionId = session.sessionId
      try {
        usage = this.config.createUsageObserver?.({
          sessionId: this.sessionId,
          workspace: cwd,
          conversationId: id,
          runId: o.runId,
          provider: lease.label
            ? 'OpenCode · ' + lease.provider + ' · ' + lease.label
            : 'OpenCode · OpenAI API',
        })
      } catch {
        /* Optional usage ledger. */
      }
      this.listener?.('system', { type: 'system', subtype: 'init', session_id: this.sessionId })
      stream({ type: 'session', sessionId: this.sessionId, state: resumed ? 'resumed' : 'created' })
      const prompt = [
        o.agentProfile?.systemInstructions,
        '当前 Studio 项目根目录为 ' +
          cwd +
          '。只使用 studio_ 工具操作该项目。命令用 studio_owner_command，路径按项目根目录解析。',
        EDITOR_WRITE_GUIDANCE,
        !resumed && o.continuity
          ? '历史交接，仅供参考，不重复执行：' + JSON.stringify(o.continuity)
          : '',
        '用户消息：',
        message,
      ]
        .filter(Boolean)
        .join('\n')
      const result = await session.connection.agent
        .request<
          PromptResponse,
          PromptRequest
        >('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }, ...(o.images ?? []).map((image) => ({ type: 'image' as const, data: image.data, mimeType: image.mediaType }))] })
        .catch(() => {
          throw Error(endpoint?.failure() ?? 'OpenCode 对话中断，请检查运行环境和会话记录')
        })
      if (endpoint.failure() || result.stopReason === 'cancelled')
        throw Error(endpoint.failure() ?? 'OpenCode 已取消')
      complete = true
      return {
        protocol: 'studio-agent-event-v1',
        event: {
          type: 'complete',
          sessionId: this.sessionId,
          stopReason: result.stopReason,
          text,
          usage: result.usage ?? null,
        },
        result: text,
        session_id: this.sessionId,
        is_error: false,
      }
    } finally {
      try {
        usage?.finish(complete ? 'succeeded' : signal.aborted ? 'interrupted' : 'failed')
      } catch {
        /* Preserve terminal status. */
      }
      endpoint?.close()
      try {
        await Promise.all([
          session?.close(),
          token ? this.host.cancelToolSession(token) : undefined,
        ])
      } finally {
        lease.release()
      }
    }
  }
}
