import { macOwnerCommandPolicy, runMacOwnerCommand } from './macos-owner-command'
import { runOwnerShellCommand } from './owner-shell-command'
import { hostEnvironmentForAgent } from '../../hosts/host-agent-exposure'
import { sanitizedAgentError, unwrapRemoteIpcErrorMessage } from '../../../shared/agent-error'
import { workerId } from '../../../shared/bot-supervisor/bot-supervisor-types'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { ordinaryAgentChat } from '../../../shared/agent-handoff'
import type { AgentContextUsageSnapshot } from '../../../shared/agent-protocol'
import type { AgentScope } from '../runtime/scope'
import type { McpToolHost } from '../tools/tool-host'
import type { ToolExecutionContext } from '../tools/types'
import { isTerminalRead, terminalToolSummary } from './terminal-tool-summary'
import type { AgentEventHandler, AgentSendOptions, IAgentBackend } from './types'
import { backendWorkspacePath } from './workspace-path'

function nonNegativeFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * ACP `usage_update` (`used` / `size`) → Studio context window snapshot.
 * Without a positive window `size` there is no honest percentage, so return null.
 */
export function acpContextUsageSnapshot(
  update: { used?: unknown; size?: unknown },
  model: string | null = null,
  now = Date.now(),
): AgentContextUsageSnapshot | null {
  const used = nonNegativeFinite(update.used)
  const size = nonNegativeFinite(update.size)
  if (used === null || !size) return null
  return {
    totalTokens: used,
    maxTokens: size,
    rawMaxTokens: size,
    percentage: Math.min(100, Math.round((used / size) * 1000) / 10),
    model: model ?? '',
    categories: [],
    autoCompactThreshold: null,
    isAutoCompactEnabled: null,
    capturedAt: now,
  }
}

/** Ends a turn with a typed code the runtime records on the run (e.g. quota_exhausted). */
export class AcpTurnFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface AcpTurnResult {
  sessionId: string
  text: string
  stopReason: string
  usage?: unknown
  afterComplete?: () => void
}

/**
 * Turn lifecycle shared by the ACP agents that work in ordinary chats (OpenCode, agy): one turn at
 * a time, cancel waits for cleanup, one host-issued tool context, one event mapping. Subclasses
 * only launch their runtime and answer its protocol differences.
 */
export abstract class AcpChatBackend implements IAgentBackend {
  private usage: AgentContextUsageSnapshot | null = null
  async getContextUsage() {
    return this.usage
  }
  protected sessionId: string | null = null
  protected scope: AgentScope = { kind: 'all' }
  protected conversationId?: string
  private listener?: AgentEventHandler
  private controller?: AbortController
  private pending?: Promise<void>
  private cleanupError?: Error

  constructor(
    protected readonly label: string,
    private readonly backendId: NonNullable<ToolExecutionContext['agentBackend']>,
    protected readonly host: McpToolHost,
  ) {}

  protected abstract turn(
    message: string,
    options: AgentSendOptions,
    conversationId: string,
    signal: AbortSignal,
  ): Promise<AcpTurnResult>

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
    this.updateSession(id)
  }
  private updateSession(id: string | null) {
    if (id !== this.sessionId) this.usage = null
    this.sessionId = id
  }
  resetSession() {
    this.setSessionId(null)
  }
  async destroy() {
    await this.abort()
    this.resetSession()
  }
  async abort() {
    this.controller?.abort()
    await this.waitForTerminalCleanup()
  }
  async waitForTerminalCleanup() {
    await this.pending?.catch(() => {})
    if (this.cleanupError) throw this.cleanupError
  }

  /** Drain both even if one fails. Never turn an unconfirmed stop into cancelled. */
  protected async closeTurn(token: string | undefined, stopped?: Promise<void>) {
    const results = await Promise.allSettled([
      stopped,
      token ? this.host.cancelToolSession(token) : undefined,
    ])
    if (results.some((result) => result.status === 'rejected')) {
      this.cleanupError = Error(this.label + ' 未能确认进程或工具已停止')
      throw this.cleanupError
    }
  }

  /** Only ordinary local turns and main-verified workers can use these chat runtimes. */
  protected accepts(o: AgentSendOptions): boolean {
    return !!(
      o.interactiveLocalMessage &&
      o.conversationId &&
      (ordinaryAgentChat(o.conversationId) ||
        (o.verifiedBotWorker && workerId.safeParse(o.conversationId).success)) &&
      o.runId &&
      !o.affairDiscussion &&
      !o.scheduledTaskPolicy &&
      !o.imageResearchPolicy &&
      !o.articlePublishingPolicy &&
      !o.allowedTools &&
      !o.disableBuiltinTools
    )
  }

  async sendMessage(message: string, o: AgentSendOptions = {}) {
    if (this.controller) throw Error(this.label + ' 正在运行')
    if (!this.accepts(o)) throw Error(this.label + ' 仅支持普通本地会话')
    const id = o.conversationId!
    this.conversationId = id
    const controller = new AbortController()
    this.controller = controller
    this.cleanupError = undefined
    this.pending = this.turn(message, o, id, controller.signal)
      .then(async (result) => {
        if (controller.signal.aborted) return
        this.controller = undefined
        const delivery = this.listener?.('complete', {
          protocol: 'studio-agent-event-v1',
          event: {
            type: 'complete',
            sessionId: result.sessionId,
            stopReason: result.stopReason,
            text: result.text,
            usage: result.usage ?? null,
          },
          result: result.text,
          session_id: result.sessionId,
          is_error: false,
        })
        if (result.afterComplete) {
          await delivery
          result.afterComplete()
        }
      })
      .catch((error) => {
        // abort() waits for cleanup. The runtime owns the cancelled terminal event.
        if (controller.signal.aborted) return
        if (!(error instanceof AcpTurnFailure)) throw sanitizedAgentError(error)
        this.controller = undefined
        this.listener?.('error', {
          type: 'error',
          code: error.code,
          message: unwrapRemoteIpcErrorMessage(error),
        })
      })
      .finally(() => {
        if (this.controller === controller) this.controller = undefined
      })
    return this.pending
  }

  protected stream(event: unknown) {
    this.listener?.('stream', { protocol: 'studio-agent-event-v1', event })
  }

  protected announceSession(sessionId: string, resumed: boolean) {
    this.updateSession(sessionId)
    this.listener?.('system', { type: 'system', subtype: 'init', session_id: sessionId })
    this.stream({ type: 'session', sessionId, state: resumed ? 'resumed' : 'created' })
  }

  protected emitContextUsage(snapshot: AgentContextUsageSnapshot) {
    this.usage = snapshot
    this.listener?.('system', {
      type: 'system',
      subtype: 'context_usage',
      session_id: this.sessionId ?? undefined,
      contextUsage: snapshot,
    })
  }

  protected bindWorkspaceCommand(
    context: ToolExecutionContext,
    o: AgentSendOptions,
    cwd: string,
    signal: AbortSignal,
  ) {
    if (this.scope.kind === 'all' && !o.forceVisibleBrowser) {
      context.runOwnerCommand = async (command, _confirmed, callSignal) => {
        signal.throwIfAborted()
        // Windows 没有 Seatbelt；命令是否需要确认仍由 ToolHost 按用户权限档位统一决定。
        if (process.platform === 'win32' || this.host.hasFullLocalAccess(context))
          return runOwnerShellCommand(command, cwd, callSignal)
        const policy = macOwnerCommandPolicy(
          { cwd, writable: [cwd], protected: [...(o.machineAccess?.protectedRoots ?? [])] },
          { ...process.env, ...hostEnvironmentForAgent() },
        )
        return runMacOwnerCommand(policy, ['/bin/sh', '-c', command], callSignal, 600000)
      }
    }
  }
  /** Host-issued identity of this turn. Every backend is authorized from the same facts. */
  protected toolContext(o: AgentSendOptions, cwd: string): ToolExecutionContext {
    const local = !!backendWorkspacePath(o)
    const workspaceKey = o.resourceContext?.workspace.key ?? cwd
    return {
      agentBackend: this.backendId,
      allowedTools: o.allowedTools,
      conversationId: o.conversationId,
      agentRunId: o.runId,
      pdfMounts: o.pdfMounts,
      terminalMounts: o.terminalMounts,
      permissionMode: o.permissionMode,
      workspaceAccess: o.workspaceAccess,
      agentGoal: o.agentGoal,
      workspaceKey: local ? workspaceKey : null,
      trustedWorkspace: local
        ? {
            kind: 'local',
            rootPath: cwd,
            workspaceKey,
            machineAccess: o.machineAccess,
            ...(o.execution ? { execution: o.execution } : {}),
          }
        : { kind: 'global', workspaceKey: null },
      agentScope: this.scope,
      browserAttachment: o.browserAttachment,
      ...(o.forceVisibleBrowser ? { forceVisibleBrowser: true } : {}),
    }
  }

  /** Maps ACP updates to Studio stream events; returns the visible text it added. */
  protected createUpdateMapper(
    getModel?: () => string | null,
    transformVisibleText?: (text: string, messageId: string | null) => string,
  ) {
    const terminalCalls = new Set<string>()
    const turn = this.controller
    let canOfferRestart = !!this.conversationId && ordinaryAgentChat(this.conversationId)
    return (u: SessionNotification['update'], toolName?: string): string => {
      if (!turn || turn !== this.controller || turn.signal.aborted) return ''
      // session/new and resume precede session/prompt. Stopping on init alone can
      // kill the process before it has even seen the user's first message.
      if (
        canOfferRestart &&
        (u.sessionUpdate === 'agent_message_chunk' ||
          u.sessionUpdate === 'agent_thought_chunk' ||
          u.sessionUpdate === 'tool_call' ||
          u.sessionUpdate === 'tool_call_update')
      ) {
        canOfferRestart = false
        this.listener?.('system', {
          type: 'system',
          subtype: 'supplement_ready',
          supplementViaRestart: true,
        })
      }
      if (u.sessionUpdate === 'usage_update') {
        const snapshot = acpContextUsageSnapshot(u, getModel?.() ?? null)
        if (snapshot) this.emitContextUsage(snapshot)
        return ''
      }
      if (
        (u.sessionUpdate === 'agent_message_chunk' || u.sessionUpdate === 'agent_thought_chunk') &&
        u.content.type === 'text'
      ) {
        const visible = u.sessionUpdate === 'agent_message_chunk'
        const messageId = u.messageId ?? null
        const out =
          visible && transformVisibleText
            ? transformVisibleText(u.content.text, messageId)
            : u.content.text
        if (!visible || out) {
          this.stream({
            type: visible ? 'text-delta' : 'thought-delta',
            messageId,
            text: out,
          })
        }
        return visible ? out : ''
      }
      if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        if (
          isTerminalRead(toolName ?? u.name) ||
          isTerminalRead(u.title) ||
          (typeof u.rawOutput === 'string' &&
            u.rawOutput.slice(0, 240).includes('terminal_read_output'))
        )
          terminalCalls.add(u.toolCallId)
        this.stream({
          type: 'tool',
          action: u.sessionUpdate === 'tool_call' ? 'start' : 'update',
          toolCallId: u.toolCallId,
          name: toolName ?? u.name ?? u.title ?? u.kind ?? 'Studio 工具',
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
      return ''
    }
  }

  /** Image blocks in the ACP shape. */
  protected imageBlocks(o: AgentSendOptions) {
    return (o.images ?? []).map((image) => ({
      type: 'image' as const,
      data: image.data,
      mimeType: image.mediaType,
    }))
  }
}
