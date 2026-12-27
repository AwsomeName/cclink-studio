import { localDelegationPrompt } from '../runtime/local-delegation-guidance'
import { realpath } from 'node:fs/promises'
import type { SessionNotification, PromptRequest, PromptResponse } from '@agentclientprotocol/sdk'
import { AcpChatBackend } from './acp-chat-backend'
import type { AgentSendOptions, BackendConfig } from './types'
import { filterToolsByScope } from '../runtime/scope'
import type { McpToolHost } from '../tools/tool-host'
import { openCodeSession } from './opencode-acp'
import { openResponsesEndpoint } from './opencode-openai'
import { backendWorkspacePath } from './workspace-path'
import { macOwnerCommandPolicy, runMacOwnerCommand } from './macos-owner-command'
import { runOwnerShellCommand } from './owner-shell-command'
import { hostEnvironmentForAgent } from '../../hosts/host-agent-exposure'
import { EDITOR_WRITE_GUIDANCE } from './editor-write-guidance'

export class OpenCodeBackend extends AcpChatBackend {
  constructor(
    private readonly config: Extract<BackendConfig, { type: 'local-opencode' }>,
    host: McpToolHost,
  ) {
    super('OpenCode', 'opencode', host)
  }
  resetSession() {
    super.resetSession()
    if (this.conversationId) this.config.manager?.revoke(this.conversationId)
  }
  protected accepts(o: AgentSendOptions) {
    return super.accepts(o) && !!backendWorkspacePath(o)
  }
  protected async turn(message: string, o: AgentSendOptions, id: string, signal: AbortSignal) {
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
    const map = this.createUpdateMapper(() => lease.model)
    const update = ({ sessionId, update: u }: SessionNotification) => {
      if (!session || sessionId !== session.sessionId || signal.aborted) return
      text += map(u)
    }
    try {
      signal.throwIfAborted()
      const context = this.toolContext(o, cwd)
      if (this.scope.kind === 'all' && !o.forceVisibleBrowser) {
        context.runOwnerCommand = async (command, _confirmed, callSignal) => {
          signal.throwIfAborted()
          if (this.host.hasFullLocalAccess(context))
            return runOwnerShellCommand(command, cwd, callSignal)
          const policy = macOwnerCommandPolicy(
            { cwd, writable: [cwd], protected: [...(o.machineAccess?.protectedRoots ?? [])] },
            { ...process.env, ...hostEnvironmentForAgent() },
          )
          return runMacOwnerCommand(policy, ['/bin/sh', '-c', command], callSignal, 600000)
        }
      }
      const visible = filterToolsByScope(this.host.getToolsVisibleTo(context), this.scope)
      // Scope is selected by the user. A transport inventory must not change the run identity.
      context.backendToolNames = visible.map((t) => t.name)
      if (!visible.length || !this.host.getPort()) throw Error('Studio 工具服务未就绪，未发送请求')
      token = this.host.createToolSession(context)
      endpoint = await openResponsesEndpoint(
        lease,
        new Set(context.backendToolNames.map((name) => 'studio_' + name)),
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
      const sessionId = session.sessionId
      try {
        usage = this.config.createUsageObserver?.({
          sessionId,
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
      this.announceSession(sessionId, resumed)
      const prompt = [
        o.agentProfile?.systemInstructions,
        '当前 Studio 项目根目录为 ' + cwd + '。使用本轮列出的 studio_ 工具，路径按项目根目录解析。',
        context.runOwnerCommand && context.backendToolNames.includes('owner_command')
          ? '命令用 studio_owner_command。' +
            (this.host.hasFullLocalAccess(context)
              ? '本轮完全访问，可按任务跨项目读写和联网。'
              : '')
          : '',
        EDITOR_WRITE_GUIDANCE,
        localDelegationPrompt(visible, 'studio_'),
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
        >('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }, ...this.imageBlocks(o)] })
        .catch(() => {
          throw Error(endpoint?.failure() ?? 'OpenCode 对话中断，请检查运行环境和会话记录')
        })
      if (endpoint.failure() || result.stopReason === 'cancelled')
        throw Error(endpoint.failure() ?? 'OpenCode 已取消')
      complete = true
      return { sessionId, text, stopReason: result.stopReason, usage: result.usage }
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
