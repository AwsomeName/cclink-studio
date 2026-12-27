import { localDelegationPrompt } from '../runtime/local-delegation-guidance'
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
import { mkdir, realpath, rm, rmdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { agyPoolId, isWindowStale } from '../../../shared/compute-slots'
import type { McpToolHost } from '../tools/tool-host'
import type { ToolExecutionContext } from '../tools/types'
import { AcpChatBackend, AcpTurnFailure } from './acp-chat-backend'
import { agyMcpCall, agyToolRequest } from './agy-tool-request'
import {
  AGY_PROFILE,
  connectAcp,
  resolveAcpExecutable,
  type AcpConnection,
} from './local-acp-backend'
import { resolveWorkspaceToolInput } from './local-claude-code-backend'
import { canInheritNativeMcp } from './native-mcp'
import { needsQuotaReview } from './quota-handoff'
import type { AgentSendOptions, BackendConfig } from './types'
import { backendWorkspacePath } from './workspace-path'

const MCP_CACHE = join(homedir(), '.gemini', 'antigravity-cli', 'mcp')
/** Corrections after a denial the user did not make, so agy can change course (see Codex). */
const MAX_CORRECTIONS = 3

export function agyModelPool(model: string) {
  return /^gemini/i.test(model) ? 'gemini' : 'claude-gpt'
}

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
    const temporary = join(tmpdir(), server)
    await mkdir(temporary, { recursive: true, mode: 0o700 })
    const context: ToolExecutionContext = {
      ...this.toolContext(o, cwd),
      abortSignal: signal,
      ...(canInheritNativeMcp(o, this.scope, 'message') ? { nativeMcp: true as const } : {}),
    }
    if (o.workspaceAccess) this.bindWorkspaceCommand(context, o, cwd, signal)
    let model = ''
    const map = this.createUpdateMapper(() => model || null)
    const denials: { reason: string; byUser: boolean }[] = []
    const hidden = new Set<string>()
    const names = new Map<string, string>()
    let studioTools = new Set<string>()
    let token: string | undefined
    let acp: AcpConnection | undefined
    let sessionId: string | undefined
    let text = ''
    let usedTool = needsQuotaReview(o)
    let settled = false
    let commands: Promise<number[]> | undefined
    const cancel = () => {
      // Record them while agy is still their parent; afterwards they can no longer be traced.
      commands ??= acp?.child.pid ? commandGroups(acp.child.pid) : undefined
      if (acp && sessionId)
        void acp.connection.agent.notify('session/cancel', { sessionId }).catch(() => {})
    }

    const update = ({ sessionId: from, update: u }: SessionNotification) => {
      // Resuming replays nothing into the visible reply.
      if (!sessionId || from !== sessionId || signal.aborted || !settled) return
      if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        // agy reads its own description files before calling an MCP tool; not a user-visible step.
        if (u.locations?.some((l) => l.path.startsWith(cache + sep))) hidden.add(u.toolCallId)
        if (hidden.has(u.toolCallId)) return
        usedTool = true
        const mcp = agyMcpCall(u)
        if (mcp)
          names.set(
            u.toolCallId,
            `mcp__${mcp.server === server ? 'cclink_studio' : mcp.server}__${mcp.tool}`,
          )
        map(u, names.get(u.toolCallId))
        return
      }
      text += map(u)
    }
    const permission = async (p: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
      const option = (kind: 'allow_once' | 'reject_once') =>
        p.options.find((candidate) => candidate.kind === kind)
      const cancelled = { outcome: { outcome: 'cancelled' as const } }
      if (signal.aborted || !sessionId || p.sessionId !== sessionId) return cancelled
      const decision = await this.authorize(p, context, server, studioTools, cwd).catch(
        (error: unknown) => ({
          behavior: 'deny' as const,
          reason: error instanceof Error ? error.message : '无法核对本次操作',
        }),
      )
      if (signal.aborted) return cancelled
      const allow = option('allow_once')
      if (decision.behavior === 'allow' && allow)
        return { outcome: { outcome: 'selected', optionId: allow.optionId } }
      const reason = decision.reason ?? '本次操作未获批准'
      denials.push({ reason, byUser: /^用户拒绝|\bUSER_DECLINED\b/.test(reason) })
      const reject = option('reject_once')
      return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : cancelled
    }

    signal.addEventListener('abort', cancel, { once: true })
    try {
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
        { detached: true, environment: { TMPDIR: temporary } },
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
      const opened = previous
        ? await agent
            .request<
              ResumeSessionResponse,
              ResumeSessionRequest
            >('session/resume', { sessionId: previous, cwd, mcpServers })
            .catch(() => {
              throw Error('agy 原生会话恢复失败，已保留历史，可切换算力位后从新会话段继续')
            })
        : await agent
            .request<NewSessionResponse, NewSessionRequest>('session/new', { cwd, mcpServers })
            .catch((error: unknown) => {
              const reason = error instanceof Error ? error.message : String(error)
              throw Error(
                /sign in|auth|login|unauthenticated/i.test(reason)
                  ? 'agy 未登录。' + AGY_PROFILE.loginHint
                  : reason,
              )
            })
      sessionId = previous ?? ('sessionId' in opened ? String(opened.sessionId) : '')
      if (!sessionId) throw Error('agy 会话标识无效')
      // The user's own agy default may be a self-approving mode; Studio's mode decides instead.
      const mode = opened.configOptions?.find((c) => c.id === 'mode')
      if (mode && mode.currentValue !== 'default')
        await agent.request('session/set_config_option', {
          sessionId,
          configId: 'mode',
          value: 'default',
        })
      const requestedModel = o.modelId?.trim() || ''
      model = String(opened.configOptions?.find((c) => c.id === 'model')?.currentValue ?? '')
      if (requestedModel && requestedModel !== model) {
        const updated = await agent
          .request<{ configOptions?: Array<{ id?: string; currentValue?: unknown }> } | undefined>(
            'session/set_config_option',
            {
              sessionId,
              configId: 'model',
              value: requestedModel,
            },
          )
          .catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error)
            throw Error(
              `切换 agy 模型失败（${requestedModel}）：${reason}。可在输入框模型选择器中改选其他模型或恢复“跟随工具默认”。`,
            )
          })
        const updatedModel = updated?.configOptions?.find((c) => c.id === 'model')?.currentValue
        if (
          typeof updatedModel === 'string' &&
          updatedModel.trim() &&
          updatedModel.trim() !== requestedModel
        ) {
          throw Error(
            `agy 未接受所选模型（${requestedModel}），当前仍为 ${updatedModel}。可在输入框模型选择器中改选其他模型或恢复“跟随工具默认”。`,
          )
        }
        model = String(updatedModel ?? requestedModel)
      }
      signal.throwIfAborted()
      this.announceSession(sessionId, !!previous)
      settled = true
      const first = [
        o.agentProfile?.systemInstructions,
        project
          ? `当前 Studio 项目根目录为 ${cwd}。`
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
      for (let round = 0; round < MAX_CORRECTIONS && !signal.aborted; round++) {
        const last = denials.splice(0)
        if (!last.length) break
        if (last.some((d) => d.byUser)) {
          this.stream({ type: 'notice', text: '已拒绝，本轮已结束，可以继续发消息。' })
          return { sessionId, text, stopReason: result.stopReason, usage: result.usage }
        }
        result = await ask(
          `[Studio 权限提示，不是用户消息] 刚才的操作未执行，也不是用户拒绝的。${last
            .map((d) => d.reason)
            .join('；')}。请换成符合用户要求的做法，或向用户说明原因；不要绕过。`,
          false,
        )
      }
      if (!text && !usedTool)
        throw await this.classify(Error('agy 没有返回内容，请重试'), model, false)
      return { sessionId, text, stopReason: result.stopReason, usage: result.usage }
    } finally {
      signal.removeEventListener('abort', cancel)
      if (acp) await stopProcess(acp, signal.aborted, await commands)
      if (token) await this.host.cancelToolSession(token)
      await rm(cache, { recursive: true, force: true }).catch(() => {})
      // Only removes it when empty.
      if (scratch) await rmdir(scratch).catch(() => {})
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
    if (request.via === 'classified')
      return this.host.authorizeClassifiedTool({ ...request, context })
    let { params } = request
    const workspace = context.trustedWorkspace
    const machineAccess = workspace?.kind === 'local' ? workspace.machineAccess : undefined
    // Applies without a project as well: only full access reaches beyond the working directory.
    const policy = await resolveWorkspaceToolInput(
      request.toolName,
      params,
      cwd,
      undefined,
      machineAccess,
      !machineAccess && this.host.hasFullLocalAccess(context),
    )
    if (policy.escapedPath || policy.error)
      return {
        behavior: 'deny' as const,
        reason: policy.error
          ? '无法安全验证文件路径'
          : machineAccess
            ? `不能修改 Studio 自己的数据目录：${policy.escapedPath}`
            : `当前权限档只允许访问${workspace?.kind === 'local' ? '本项目' : '本会话工作目录'}内的文件：${policy.escapedPath}`,
      }
    params = policy.updatedInput ?? params
    return this.host.authorizeSdkTool({
      toolName: request.toolName,
      params,
      context,
      authorizationId: p.toolCall.toolCallId,
    })
  }

  /**
   * agy reports exhaustion only as text. Relay therefore needs two facts: this turn failed, and a
   * live usage check shows the pool of the model it used at 100 %.
   */
  private async classify(error: unknown, model: string, review: boolean): Promise<Error> {
    const failure = error instanceof Error ? error : Error(String(error))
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
  commands: number[] = [],
) {
  const running = () => child.exitCode === null && child.signalCode === null
  const closed = running()
    ? new Promise<void>((resolve) => child.once('close', () => resolve()))
    : Promise.resolve()
  const kill = (signal: NodeJS.Signals) => {
    for (const group of [child.pid, ...commands]) {
      try {
        if (group) process.kill(-group, signal)
      } catch {
        /* the group is already gone */
      }
    }
  }
  if (cancelled) await Promise.race([closed, delay(1_500)])
  connection.close()
  kill('SIGTERM')
  await Promise.race([closed, delay(2_000)])
  kill('SIGKILL')
  await Promise.race([closed, delay(2_000)])
}

/** agy runs every command in a process group of its own, so ending agy's group misses them. */
async function commandGroups(agy: number): Promise<number[]> {
  const output = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], {
    timeout: 1_000,
  }).catch(() => ({ stdout: '' }))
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
