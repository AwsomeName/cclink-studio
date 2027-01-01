import { killWindowsProcessTree } from '../runtime/windows-agent-cli'
import { localDelegationPrompt } from '../runtime/local-delegation-guidance'
import { sanitizedAgentError, unwrapRemoteIpcErrorMessage } from '../../../shared/agent-error'
import type { ToolAuthorizationResult } from '../tools/agent-tool-authorization-broker'
import type {
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionRequest,
  ResumeSessionResponse,
  SessionNotification,
} from '@agentclientprotocol/sdk'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, rmdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { agyPoolId, isWindowStale } from '../../../shared/compute-slots'
import type { McpToolHost } from '../tools/tool-host'
import type { ToolExecutionContext } from '../tools/types'
import { AcpChatBackend, AcpTurnFailure } from './acp-chat-backend'
import { agyMcpCall, agyToolRequest, agyMcpName, agyTargetPaths } from './agy-tool-request'
import {
  AGY_PROFILE,
  acpAccessError,
  agyModelPool,
  AgySessionConfig,
  connectAcp,
  classifyAcpSessionOpenError,
  resolveAcpExecutable,
  type AcpConnection,
} from './local-acp-backend'
import { resolveWorkspaceToolInput } from './local-claude-code-backend'
import { canInheritNativeMcp } from './native-mcp'
import {
  PromptSuggestionLine,
  SUGGESTION_INSTRUCTION,
  publishSuggestion,
} from './prompt-suggestion'
import { needsQuotaReview } from './quota-handoff'
import type { AgentSendOptions, BackendConfig } from './types'
import { backendWorkspacePath } from './workspace-path'

const MCP_CACHE = join(homedir(), '.gemini', 'antigravity-cli', 'mcp')
/** Corrections after a denial the user did not make, so agy can change course (see Codex). */
const MAX_CORRECTIONS = 3

export { agyModelPool }

/**
 * agy as an ordinary local chat (ADR 0092). It runs in its default mode, and every permission
 * request it sends is decided by the same broker, mode and turn snapshot as other agents.
 */
export class AgyBackend extends AcpChatBackend {
  constructor(
    private readonly config: Extract<BackendConfig, { type: 'local-agy' }>,
    host: McpToolHost,
    private readonly resolveExecutable = () => resolveAcpExecutable(AGY_PROFILE),
  ) {
    super('本机 agy', 'agy', host)
  }

  private readonly configuration = new AgySessionConfig()
  override setSessionId(id: string | null) {
    if (!id || id !== this.sessionId) this.configuration.reset()
    super.setSessionId(id)
  }

  protected async turn(message: string, o: AgentSendOptions, id: string, signal: AbortSignal) {
    const executable = await this.resolveExecutable()
    if (!executable) throw Error('未找到 agy，请先在本机安装并登录')
    const project = backendWorkspacePath(o)
    const key = createHash('sha256').update(id).digest('hex').slice(0, 10)
    // Without a project the chat keeps one directory, so files written there survive the turn.
    const scratch = project ? undefined : join(this.config.agy.workspaceRoot, 'agy-chat-' + key)
    if (scratch) await mkdir(scratch, { recursive: true, mode: 0o700 })
    const cwd = await realpath(project || scratch!)
    // agy caches tool descriptions per server name; chats must not overwrite each other's.
    const server = 'cclink_studio_' + key
    const cache = join(MCP_CACHE, server)
    // agy writes inside TMPDIR without asking. Give it a directory of its own, so files elsewhere
    // in the system temp folder (including a project there) still reach the permission check.
    let temporary: string | undefined
    const context: ToolExecutionContext = {
      ...this.toolContext(o, cwd),
      abortSignal: signal,
      ...(canInheritNativeMcp(o, this.scope, 'message') ? { nativeMcp: true as const } : {}),
    }
    if (o.workspaceAccess) this.bindWorkspaceCommand(context, o, cwd, signal)
    const startedAt = Date.now()
    const target =
      o.promptSuggestion && !o.promptSuggestion.signal.aborted ? o.promptSuggestion : undefined
    const resumedChat = Boolean(this.sessionId && o.interactiveLocalMessage)
    let suggestionLine = target || resumedChat ? new PromptSuggestionLine() : undefined
    let lastMessageId: string | null = null
    let model = ''
    let text = ''
    const flushSuggestionLine = (reset: boolean) => {
      if (!suggestionLine) return
      const tail = suggestionLine.finish()
      if (tail) {
        this.stream({ type: 'text-delta', messageId: lastMessageId, text: tail })
        text += tail
      }
      if (reset) {
        lastMessageId = null
        suggestionLine = new PromptSuggestionLine({ allowStandalone: Boolean(text.trim()) })
      }
    }
    const map = this.createUpdateMapper(
      () => model || null,
      (chunk, messageId) => {
        if (!suggestionLine) return chunk
        if (lastMessageId !== null && messageId !== null && messageId !== lastMessageId) {
          flushSuggestionLine(true)
        }
        if (messageId !== null) lastMessageId = messageId
        return suggestionLine.push(chunk)
      },
    )
    const denials: ToolAuthorizationResult[] = []
    const hidden = new Set<string>()
    const names = new Map<string, string>()
    let studioTools = new Set<string>()
    let token: string | undefined
    let acp: AcpConnection | undefined
    let sessionId: string | undefined
    let usedTool = needsQuotaReview(o)
    let settled = false
    let commands: Promise<number[] | null> | undefined
    const cancel = () => {
      // Record them while agy is still their parent; afterwards they can no longer be traced.
      commands ??= acp?.child.pid ? commandGroups(acp.child.pid) : undefined
      if (acp && sessionId)
        void acp.connection.agent.notify('session/cancel', { sessionId }).catch(() => {})
      acp?.connection.close(Error('agy 已取消'))
    }

    const update = ({ sessionId: from, update: u }: SessionNotification) => {
      // Resuming replays nothing into the visible reply.
      if (!sessionId || from !== sessionId || signal.aborted || !settled) return
      if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        // agy reads its own description files before calling an MCP tool; not a user-visible step.
        if (u.locations?.some((l) => l.path.startsWith(cache + sep))) hidden.add(u.toolCallId)
        if (hidden.has(u.toolCallId)) return
        if (u.sessionUpdate === 'tool_call') flushSuggestionLine(true)
        usedTool = true
        const mcp = agyMcpCall(u)
        if (mcp) names.set(u.toolCallId, agyMcpName(mcp.server, mcp.tool, server))
        map(u, names.get(u.toolCallId))
        return
      }
      // Mapping a new message can flush the previous message's buffered suffix into text.
      const delta = map(u)
      text += delta
    }
    const permission = async (p: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
      const option = (kind: 'allow_once' | 'reject_once') =>
        p.options.find((candidate) => candidate.kind === kind)
      const cancelled = { outcome: { outcome: 'cancelled' as const } }
      if (signal.aborted || !sessionId || p.sessionId !== sessionId) return cancelled
      const decision: ToolAuthorizationResult = await this.authorize(
        p,
        context,
        server,
        studioTools,
        cwd,
      ).catch((error: unknown) => ({
        behavior: 'deny' as const,
        reason: error instanceof Error ? unwrapRemoteIpcErrorMessage(error) : '无法核对本次操作',
      }))
      if (signal.aborted) return cancelled
      const allow = option('allow_once')
      if (decision.behavior === 'allow' && allow)
        return { outcome: { outcome: 'selected', optionId: allow.optionId } }
      const reason = decision.reason ?? '本次操作未获批准'
      denials.push({ ...decision, reason })
      const reject = option('reject_once')
      return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : cancelled
    }

    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      temporary = await mkdtemp(join(tmpdir(), server + '-tmp-'))
      signal.throwIfAborted()
      if (!this.host.getPort()) throw Error('Studio 工具服务未就绪，未发送请求')
      token = this.host.createToolSession(context)
      if (context.nativeMcp) await this.host.prepareExternalTools(token)
      const tools = this.host.getToolSessionTools(token)
      studioTools = new Set(tools.map((tool) => tool.name))
      acp = await connectAcp(
        AGY_PROFILE,
        executable,
        cwd,
        { onPermission: permission, onUpdate: update, onExit: () => {} },
        { signal, detached: true, environment: { TMPDIR: temporary } },
      )
      signal.throwIfAborted()
      const { agent } = acp.connection
      const mcpServers = [
        {
          type: 'http' as const,
          name: server,
          url: `http://127.0.0.1:${this.host.getPort()}/mcp?session=${token}`,
          headers: [],
        },
      ]
      const previous = this.sessionId
      const opened = await (
        previous
          ? agent.request<ResumeSessionResponse, ResumeSessionRequest>('session/resume', {
              sessionId: previous,
              cwd,
              mcpServers,
            })
          : agent.request<NewSessionResponse, NewSessionRequest>('session/new', { cwd, mcpServers })
      ).catch((error) => {
        signal.throwIfAborted()
        throw classifyAcpSessionOpenError(
          error,
          previous ? 'resume' : 'new',
          'agy',
          AGY_PROFILE.loginHint,
        )
      })
      sessionId = previous ?? ('sessionId' in opened ? String(opened.sessionId) : '')
      if (!sessionId) throw Error('agy 会话标识无效')
      model = await this.configuration.apply(agent, sessionId, opened, !previous, o.modelId, signal)
      signal.throwIfAborted()
      this.announceSession(sessionId, !!previous)
      settled = true
      const first = [
        o.studioInstructions,
        project
          ? o.execution === 'capability-definition'
            ? '当前 Studio 项目根目录为 ' +
              o.resourceContext?.workspace.key +
              '，本轮工作目录为 ' +
              cwd +
              '。'
            : `当前 Studio 项目根目录为 ${cwd}。`
          : `当前会话没有绑定项目，工作目录为 ${cwd}。访问其他位置请使用绝对路径。`,
        `Studio 的浏览器、编辑器、提醒等能力由 MCP 服务器 ${server} 提供，需要时直接调用。`,
        localDelegationPrompt(tools),
        o.workspaceAccess && studioTools.has('owner_command')
          ? '工作目录内的命令通过 Studio owner_command 执行，使用本轮工作目录沙箱。'
          : '',
        this.scope.kind !== 'all' || o.forceVisibleBrowser
          ? '本轮用户限定了操作目标，只使用该 MCP 服务器提供的工具。'
          : this.host.hasFullLocalAccess(context)
            ? '本轮完全访问，可按任务跨项目读写、联网和执行命令。'
            : '',
        !previous && o.continuity
          ? '历史交接，仅供参考，不重复执行：' + JSON.stringify(o.continuity)
          : '',
        target && !target.signal.aborted
          ? SUGGESTION_INSTRUCTION
          : resumedChat
            ? '本轮关闭了输入建议。仅输出正文，不要附加此前的建议元数据行。'
            : '',
        '用户消息：',
        message,
      ]
        .filter(Boolean)
        .join('\n')
      const ask = async (prompt: string, withImages: boolean) => {
        try {
          const result = await agent.request<PromptResponse, PromptRequest>('session/prompt', {
            sessionId: sessionId!,
            prompt: [{ type: 'text', text: prompt }, ...(withImages ? this.imageBlocks(o) : [])],
          })
          if (result.stopReason === 'cancelled') throw Error('agy 已取消本轮')
          return result
        } catch (error) {
          throw signal.aborted ? error : await this.classify(error, model, usedTool || !!text)
        }
      }
      let result = await ask(first, true)
      // agy ends the turn silently after any denial. Tell it when the user was not the one.
      for (let round = 0; !signal.aborted; round++) {
        const last = denials.splice(0)
        if (!last.length) break
        const stopped = last.some((d) => d.byUser || d.nonRetryable)
        if (stopped || round >= MAX_CORRECTIONS) {
          flushSuggestionLine(false)
          this.stream({
            type: 'notice',
            text: last.some((d) => d.byUser)
              ? '已拒绝，本轮已结束，可以继续发消息。'
              : stopped
                ? '本次操作未获确认，本轮已结束。'
                : '纠正次数已用完，操作未执行。' +
                  unwrapRemoteIpcErrorMessage(last.map((d) => d.reason).join('；')).slice(0, 1000),
          })
          return { sessionId, text, stopReason: result.stopReason, usage: result.usage }
        }
        flushSuggestionLine(true)
        result = await ask(
          `[Studio 权限提示，不是用户消息] 刚才的操作未执行，也不是用户拒绝的。${last
            .map((d) => d.reason)
            .join('；')}。请换成符合用户要求的做法，或向用户说明原因；不要绕过。`,
          false,
        )
      }
      flushSuggestionLine(false)
      if (!text && !usedTool)
        throw await this.classify(Error('agy 没有返回内容，请重试'), model, false)
      const suggestion = suggestionLine?.suggestion
      const afterComplete =
        target && result.stopReason === 'end_turn'
          ? () => {
              if (signal.aborted || target.signal.aborted) return
              const reason = publishSuggestion(target, suggestion)
              console.info('[AgentSuggestion]', {
                stage: 'backend',
                provider: 'agy',
                reason,
                elapsedMs: Date.now() - startedAt,
              })
            }
          : undefined
      return { sessionId, text, stopReason: result.stopReason, usage: result.usage, afterComplete }
    } finally {
      signal.removeEventListener('abort', cancel)
      if ((!settled || signal.aborted) && acp?.child.pid) commands ??= commandGroups(acp.child.pid)
      try {
        await this.closeTurn(token, acp && stopProcess(acp, signal.aborted, await commands))
      } finally {
        if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {})
        await rm(cache, { recursive: true, force: true }).catch(() => {})
        // Only removes it when empty.
        if (scratch) await rmdir(scratch).catch(() => {})
      }
    }
  }

  private async authorize(
    p: RequestPermissionRequest,
    context: ToolExecutionContext,
    server: string,
    studioTools: ReadonlySet<string>,
    cwd: string,
  ) {
    const request = agyToolRequest(p.toolCall, server)
    // The Studio host authorizes the call itself when it arrives over MCP.
    if (request.via === 'studio')
      return studioTools.has(request.tool)
        ? { behavior: 'allow' as const, reason: undefined }
        : { behavior: 'deny' as const, reason: '本轮没有这个 Studio 工具' }
    // The user chose this turn's target; other agents run such a turn without native tools too.
    if (context.forceVisibleBrowser || this.scope.kind !== 'all')
      return {
        behavior: 'deny' as const,
        reason: `本轮用户限定了操作目标，请只使用 MCP 服务器 ${server} 提供的工具，失败时如实说明`,
      }
    const workspace = context.trustedWorkspace
    const machine = workspace?.kind === 'local' ? workspace.machineAccess : undefined
    const full = !machine && this.host.hasFullLocalAccess(context)
    const check = (name: string, params: Record<string, unknown>) =>
      resolveWorkspaceToolInput(name, params, cwd, machine, full)
    const deny = (policy: Awaited<ReturnType<typeof check>>) => ({
      behavior: 'deny' as const,
      reason: policy.error
        ? '无法安全验证文件路径'
        : machine
          ? '不能修改 Studio 自己的数据目录：' + policy.escapedPath
          : '当前权限档只允许访问' +
            (workspace?.kind === 'local' ? '本项目' : '本会话工作目录') +
            '内的文件：' +
            policy.escapedPath,
    })
    const paths = agyTargetPaths(p.toolCall)
    const read =
      request.via === 'classified' ? request.riskLevel === 'read' : request.toolName === 'Read'
    const fileTool =
      request.via === 'classified' || ['Read', 'Write', 'Edit'].includes(request.toolName)
    // Keep the original order, including aliases. Comparing a set would miss a swap.
    const resolveTargets = async () => {
      const targets: string[] = []
      for (const path of paths) {
        const policy = await check(read ? 'Read' : 'Write', { file_path: path })
        if (policy.error || policy.escapedPath) return deny(policy)
        targets.push(String(policy.updatedInput?.file_path ?? path))
      }
      return targets
    }
    const before = await resolveTargets()
    if (!Array.isArray(before)) return before
    let decision: ToolAuthorizationResult
    if (request.via === 'classified' || (fileTool && paths.length > 1)) {
      const fileTargets = [...new Set(before)]
      decision = await this.host.authorizeClassifiedTool({
        context,
        toolName: request.toolName,
        riskLevel: request.via === 'classified' ? request.riskLevel : read ? 'read' : 'write',
        params: fileTargets.length ? { ...request.params, paths: fileTargets } : request.params,
        ...(fileTargets.length ? { fileTargets } : {}),
      })
    } else {
      const policy =
        fileTool && before.length
          ? { updatedInput: { ...request.params, file_path: before[0] } }
          : await check(request.toolName, request.params)
      if (policy.error || policy.escapedPath) return deny(policy)
      decision = await this.host.authorizeSdkTool({
        toolName: request.toolName,
        params: policy.updatedInput ?? request.params,
        context,
        authorizationId: p.toolCall.toolCallId,
      })
    }
    if (decision.behavior === 'allow' && paths.length) {
      const after = await resolveTargets()
      if (!Array.isArray(after) || before.some((path, index) => after[index] !== path))
        return {
          behavior: 'deny' as const,
          reason: '审批期间文件目标发生变化，整批操作未执行。请重新核对目标。',
          nonRetryable: true,
        }
    }
    return decision
  }

  /**
   * agy reports exhaustion only as text. Relay therefore needs two facts: this turn failed, and a
   * live usage check shows the pool of the model it used at 100 %.
   */
  private async classify(error: unknown, model: string, review: boolean): Promise<Error> {
    const access = acpAccessError(error, 'agy', AGY_PROFILE.loginHint)
    if (access) return access
    const failure = sanitizedAgentError(error)
    const slot = await this.config.agy
      .probeQuota?.(AbortSignal.timeout(15_000))
      .catch(() => undefined)
    const now = Date.now()
    const exhausted = slot?.accounts.some((account) =>
      account.windows.some(
        (w) =>
          agyPoolId(w) === agyModelPool(model) &&
          !isWindowStale(w, now) &&
          w.usedPercent !== null &&
          w.usedPercent >= 100,
      ),
    )
    return model && exhausted
      ? new AcpTurnFailure(
          review ? 'quota_exhausted_review' : 'quota_exhausted',
          'agy 当前模型的额度已耗尽。',
        )
      : failure
  }
}

/** Lets a cancelled turn finish its own cleanup, then ends the whole process group. */
async function stopProcess(
  { child, connection }: AcpConnection,
  cancelled: boolean,
  commands: number[] | null = [],
) {
  const running = () => child.exitCode === null && child.signalCode === null
  const closed = running()
    ? new Promise<void>((resolve) => child.once('close', () => resolve()))
    : Promise.resolve()
  const kill = (signal: NodeJS.Signals) => {
    for (const group of [child.pid, ...(commands ?? [])]) {
      try {
        if (group) process.kill(-group, signal)
      } catch {
        /* the group is already gone */
      }
    }
  }
  if (cancelled) await Promise.race([closed, delay(1_500)])
  if (process.platform === 'win32') {
    // taskkill /T 会一并结束命令子进程，不需要按进程组逐个核对。
    killWindowsProcessTree(child)
    connection.close()
    await closed
    return
  }
  connection.close()
  kill('SIGTERM')
  await Promise.race([closed, delay(2_000)])
  kill('SIGKILL')
  await closed
  if (!commands) throw Error('未能核对 agy 命令进程')
  // A detached command can outlive the ACP process. SIGKILL alone is not exit proof.
  const deadline = Date.now() + 2_000
  for (const group of commands) {
    while (true) {
      try {
        process.kill(-group, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') break
        throw error
      }
      if (Date.now() >= deadline) throw Error('agy 命令仍在退出')
      await delay(50)
    }
  }
}

/** agy runs every command in a process group of its own, so ending agy's group misses them. */
async function commandGroups(agy: number): Promise<number[] | null> {
  const output = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], {
    timeout: 1_000,
  }).catch(() => null)
  if (!output?.stdout.trim()) return null
  const rows = output.stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const tree = new Set([agy])
  for (let size = 0; size !== tree.size; ) {
    size = tree.size
    for (const [pid, parent] of rows) if (tree.has(parent)) tree.add(pid)
  }
  // Only groups that a descendant leads, never one shared with an unrelated process.
  return rows
    .filter(([pid, , group]) => pid !== agy && tree.has(pid) && pid === group)
    .map(([pid]) => pid)
}
