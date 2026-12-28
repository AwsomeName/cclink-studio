import { DelegationRefusal } from '../../../session-delegation/delegation'
import { isOwnerConversationId } from '../../../../shared/owner/profile'
import { CodexHostSessionError } from '../../../codexhost/codexhost-session-service'
import { isInteractiveRun } from '../../../agent-core/tools/run-access'

import {
  buildDelegatedTaskPrompt,
  CHAT_REQUIRED,
  DEFAULT_DELEGATE_WAIT_MS,
  MAX_DELEGATE_PARALLEL_SESSIONS,
  MAX_DELEGATE_TASK_LENGTH,
  MAX_DELEGATE_WAIT_MS,
  type CodexHostDelegationService,
} from '../../../codexhost/codexhost-delegation-service'
import { ToolPreviewRefusal } from '../../types'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionPolicy,
  ToolModule,
} from '../../types'

export const CODEXHOST_DELEGATE_TOOL_NAMES = [
  'codexhost_hosts_list',
  'codexhost_projects_list',
  'codexhost_delegate_start',
  'codexhost_delegate_send',
  'codexhost_delegate_read',
  'codexhost_delegate_wait',
  'codexhost_delegate_interrupt',
] as const

const TOOLS: ToolDefinition[] = [
  {
    name: 'codexhost_hosts_list',
    description:
      '列出可申请的 CodexHost 主机名称、用途和不含地址的 machineId。项目列表须单独按次申请，用户拒绝后本轮不得再申请同一主机。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'codexhost_projects_list',
    description:
      '按次申请查看指定 CodexHost 远程主机上的项目列表（名称、路径、会话数），可选按关键词筛选并附带项目内最近会话摘要，仅供选择目标项目，不能凭会话编号读取、续写或中断。',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: '目标远程主机名称、别名或 machineId（如“副 Mac”或 UUID）',
        },
        query: {
          type: 'string',
          description: '可选项目名称或路径关键词过滤',
        },
        includeSessions: {
          type: 'boolean',
          description:
            '是否在匹配项目 ≤ 5 个时附带最近会话列表（用于复用或追问已有会话），默认 false',
        },
      },
      required: ['host'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'codexhost_delegate_start',
    description:
      '按次申请在指定的 CodexHost 远程主机与项目目录上，启动远程 Codex 或其他 Agent（如 claude-code / agy）执行任务，不依赖 SSH。' +
      '默认 wait=true 同步等待完成并返回结果摘要；若需多主机并行协作，可传 wait=false 依次在多台主机上发起任务，再统一调用 codexhost_delegate_wait 并行等待并汇总。' +
      '若远端需要人工审批或提问，会立即返回待确认内容，禁止本地代替用户审批。',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: '目标远程主机名称、别名或 machineId',
        },
        project: {
          type: 'string',
          description: '远程项目名称（如 cclink-studio）或远程完整目录路径（以 / 或 ~/ 开头）',
        },
        reason: { type: 'string', description: '向用户解释为何需要这台主机执行此任务' },
        task: {
          type: 'string',
          description: `要交给远程 Agent 执行的清晰任务说明（1–${MAX_DELEGATE_TASK_LENGTH} 字符）`,
        },
        harness: {
          type: 'string',
          description:
            '远程 AI 运行时，默认 codex；也支持该主机已就绪的 claude-code、antigravity（agy）等',
        },
        reuseSession: {
          type: 'boolean',
          description:
            '是否尝试复用本会话此前已完成的同项目、同运行时任务线程，默认 false（新建独立会话）',
        },
        wait: {
          type: 'boolean',
          description: '是否同步等待本次任务完成或需要人工介入，默认 true；多主机并行时传 false',
        },
        timeoutMs: {
          type: 'number',
          description: `等待超时毫秒数（1000–${MAX_DELEGATE_WAIT_MS}），默认 ${DEFAULT_DELEGATE_WAIT_MS}`,
        },
      },
      required: ['host', 'project', 'task', 'reason'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'codexhost_delegate_send',
    description:
      '为本会话此前创建的 CodexHost 线程重新申请一项追加任务，旧授权不能续写，默认同步等待本轮完成并返回最新结果。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: '本会话先前 codexhost_delegate_start 返回的远程 sessionId',
        },
        reason: { type: 'string', description: '向用户解释为何需要追加指令' },
        message: {
          type: 'string',
          description: `要继续发送的追问或补充指令（1–${MAX_DELEGATE_TASK_LENGTH} 字符）`,
        },
        wait: {
          type: 'boolean',
          description: '是否同步等待完成，默认 true',
        },
        timeoutMs: {
          type: 'number',
          description: `等待超时毫秒数（1000–${MAX_DELEGATE_WAIT_MS}），默认 ${DEFAULT_DELEGATE_WAIT_MS}`,
        },
      },
      required: ['sessionId', 'message', 'reason'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'codexhost_delegate_read',
    description:
      '读取指定远程 CodexHost 会话的最新状态（running/completed/waiting_approval/waiting_question/interrupted/failed/offline）、执行步骤、回复摘要与待审批项。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: '远程会话 sessionId',
        },
      },
      required: ['sessionId'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'codexhost_delegate_wait',
    description:
      '等待一个或多个远程 CodexHost 会话（支持跨多台主机并行任务）完成、失败或进入需要用户审批/回答的状态，然后汇总返回各会话结果。超时时返回当前实时进度，可继续等待或中断。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionIds: {
          type: 'array',
          items: { type: 'string' },
          description: `要等待的一个或多个 sessionId（最多 ${MAX_DELEGATE_PARALLEL_SESSIONS} 个）`,
        },
        timeoutMs: {
          type: 'number',
          description: `最长等待毫秒数（1000–${MAX_DELEGATE_WAIT_MS}），默认 ${DEFAULT_DELEGATE_WAIT_MS}`,
        },
      },
      required: ['sessionIds'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'codexhost_delegate_interrupt',
    description: '中断指定远程 CodexHost 会话正在执行的当前任务，并返回中断后的状态。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: '要中断的远程会话 sessionId',
        },
      },
      required: ['sessionId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

function callerFor(context?: ToolExecutionContext) {
  if (
    !context?.agentBackend ||
    !context.agentRunId ||
    !context.conversationId ||
    !isInteractiveRun(context) ||
    context.ownerSession ||
    context.ownerDeskFiles ||
    isOwnerConversationId(context.conversationId) ||
    !context.trustedWorkspace ||
    context.trustedWorkspace.kind === 'remote'
  )
    return
  return {
    id: context.conversationId,
    runId: context.agentRunId,
    path: context.trustedWorkspace.workspaceKey ?? '',
  }
}

function required(params: Record<string, unknown>, key: string, limit = 1024) {
  const value = params[key]
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    value.trim().length > limit
  )
    throw Error(key + ' 不能为空或内容过长')
  return value.trim()
}

interface Prepared {
  toolName: string
  caller: NonNullable<ReturnType<typeof callerFor>>
  prompt?: string
  check(sessionId?: string): void
  afterSubmit: ReturnType<CodexHostDelegationService['request']>['afterSubmit']
  query?: string
  source?: 'once' | 'full'
  signal: AbortSignal
  expected?: Awaited<ReturnType<CodexHostDelegationService['resolveStart']>>
}

export class CodexHostDelegateToolModule implements ToolModule {
  readonly name = 'codexhost-delegate'
  readonly tools = TOOLS
  private readonly prepared = new WeakMap<object, Prepared>()
  constructor(private readonly service: CodexHostDelegationService) {}

  onDisabled() {
    this.service.dispose()
  }

  isVisible(context?: ToolExecutionContext): boolean {
    return !!callerFor(context)
  }

  unavailableReason(context: ToolExecutionContext): string | undefined {
    if (callerFor(context)) return undefined
    if (context.trustedWorkspace?.kind === 'remote') {
      return 'CODEXHOST_DELEGATE_REMOTE_LOOP_BLOCKED: 当前会话本身就在远程主机上运行，禁止再次跨主机委派以防止循环。'
    }
    return 'CODEXHOST_DELEGATE_UNAVAILABLE: 仅普通本地交互式会话支持 CodexHost 跨主机协作。'
  }

  getExecutionPolicy(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): ToolExecutionPolicy {
    const caller = callerFor(context)
    if (!caller) throw Error('跨主机协作仅适用于本地交互会话')
    const start = toolName === 'codexhost_delegate_start'
    const send = toolName === 'codexhost_delegate_send'
    const projects = toolName === 'codexhost_projects_list'
    const interrupt = toolName === 'codexhost_delegate_interrupt'
    if (!start && !send && !projects && !interrupt)
      return { requireConfirmation: false, authorizationSatisfied: true, riskLevel: 'read' }

    const reason =
      start || send
        ? required(params, 'reason')
        : projects
          ? '选择远程任务的目标项目'
          : '停止本会话委派的任务'
    const project = start ? required(params, 'project', 4096) : ''
    const harness = start && params.harness !== undefined ? required(params, 'harness') : undefined
    const query = projects && params.query ? required(params, 'query') : undefined
    const task = start
      ? buildDelegatedTaskPrompt(required(params, 'task', MAX_DELEGATE_TASK_LENGTH))
      : send
        ? required(params, 'message', MAX_DELEGATE_TASK_LENGTH)
        : projects
          ? '查看项目列表' +
            (params.includeSessions === true ? '（含最近会话摘要）' : '') +
            (query ? '，筛选条件：' + query : '')
          : '中断远程正在执行的任务'
    const args = JSON.stringify(params)
    const target =
      start || projects
        ? { host: required(params, 'host') }
        : { sessionId: required(params, 'sessionId'), interrupt }
    const req = this.service.request(
      caller,
      target,
      context?.sessionEndSignal ?? context?.abortSignal,
    )
    if (!projects && !req.chat) {
      req.dispose()
      throw Error(CHAT_REQUIRED)
    }
    if (interrupt && req.task?.result) {
      req.dispose()
      throw Error('任务已结束，不能中断')
    }
    const production = req.policy.production
    const prepared: Prepared = {
      caller,
      toolName,
      prompt: start ? task : undefined,
      signal: req.signal,
      afterSubmit: req.afterSubmit,
      query,
      check: (sessionId) => {
        req.check(sessionId)
        if (JSON.stringify(params) !== args) throw Error('申请内容已变化，未执行')
      },
    }
    this.prepared.set(params, prepared)
    const guard = production
      ? '生产主机 · 完全访问也须逐次由本人确认'
      : req.revoked
        ? '本会话已撤销过该主机，完全访问也须重新申请'
        : '仅限本次，由你本人决定'
    return {
      requireConfirmation: true,
      userConfirmation: true,
      confirmEvenInFull: production || req.revoked,
      authorizationSatisfied: interrupt && !production,
      riskLevel: production ? 'destructive' : projects ? 'read' : 'write',
      guard,
      reason: guard,
      allowAlways: false,
      singleUse: {
        target: req.id,
        signal: req.signal,
        dispose: () => {
          this.prepared.delete(params)
          req.dispose()
        },
        grant: (source) => {
          prepared.source = source
        },
        describe: async () => {
          prepared.check()
          if (send && req.task) await this.service.requireCompleted(req.task.sessionId, caller)
          const checkPreview = (reuse: boolean, id?: string) => {
            try {
              this.service.checkPreview(caller, req.id, reuse, id)
            } catch (error) {
              if (!(error instanceof DelegationRefusal)) throw error
              throw new ToolPreviewRefusal({
                ok: false,
                code: 'CODEXHOST_DELEGATE_FAILED',
                reason: error.reason,
                message: error.message,
              })
            }
          }
          if (send) checkPreview(false, req.task?.sessionId)
          if (start) {
            checkPreview(params.reuseSession === true)
            try {
              prepared.expected = await this.service.resolveStart(
                req.id,
                project,
                harness,
                params.reuseSession === true,
                caller,
                { check: prepared.check },
              )
            } catch {
              throw Error('无法核实唯一目标项目和运行时，请指定完整路径或单独申请查看项目列表')
            }
            checkPreview(false, prepared.expected.sessionId)
          }
          prepared.check()
          const path =
            prepared.expected?.workspacePath ?? req.task?.workspacePath ?? '仅查看项目列表'
          const runtime = prepared.expected?.harness ?? req.task?.harness
          const thread = prepared.expected?.sessionId ?? req.task?.sessionId
          const rows = [
            { label: '主机', value: req.name + ' · ' + (req.policy.note || '未填写用途') },
            ...(req.duplicateName ? [{ label: '主机标识', value: req.id }] : []),
            { label: '项目', value: path, monospace: true },
            ...(runtime ? [{ label: '运行时', value: runtime }] : []),
            ...(thread ? [{ label: '远程会话', value: thread }] : []),
            { label: '任务内容', value: task, monospace: true },
            { label: '申请理由', value: reason },
            {
              label: '授权范围',
              value: projects
                ? '仅本次读取，不授权执行任务。'
                : interrupt
                  ? '仅中断本会话的这一次任务。'
                  : production
                    ? '仅本会话的本次任务，可查进度和等待。中断、追加和新任务均须重新确认。'
                    : '仅本会话的本次任务，可查进度、等待和中断。追加指令或新任务须另行授权。',
            },
          ]
          if (
            rows.some(
              (row) =>
                row.value.includes('\0') || row.value.length > (row.monospace ? 22000 : 1024),
            )
          )
            throw Error('申请内容过长，未执行')
          return rows
        },
      },
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const caller = callerFor(context)
    if (!caller)
      return {
        ok: false,
        code: 'CODEXHOST_DELEGATE_UNAVAILABLE_CONTEXT',
        message: '仅普通本地交互会话可用',
      }
    const prepared = this.prepared.get(params)
    this.prepared.delete(params)
    const signal = prepared?.signal ?? context?.sessionEndSignal ?? context?.abortSignal
    const submission = () => {
      if (
        !prepared?.source ||
        !context?.confirmationGranted ||
        prepared.toolName !== toolName ||
        prepared.caller.id !== caller.id ||
        prepared.caller.path !== caller.path ||
        prepared.caller.runId !== caller.runId
      )
        throw Error('缺少本次授权')
      prepared.check()
      return {
        caller,
        source: prepared.source,
        permissionMode: context.permissionMode,
        check: prepared.check,
        signal,
        afterSubmit: prepared.afterSubmit,
      }
    }
    try {
      switch (toolName) {
        case 'codexhost_hosts_list': {
          const hosts = this.service.listHosts()
          return { ok: true, count: hosts.length, hosts }
        }

        case 'codexhost_projects_list': {
          if (typeof params.host !== 'string' || !params.host.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 host 必须是非空字符串' }
          }
          const result = await this.service.listRemoteProjects({
            check: submission().check,
            host: params.host,
            query: prepared?.query,
            includeSessions: params.includeSessions === true,
            signal,
          })
          return { ok: true, ...result }
        }

        case 'codexhost_delegate_start': {
          if (typeof params.host !== 'string' || !params.host.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 host 必须是非空字符串' }
          }
          if (typeof params.project !== 'string' || !params.project.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 project 必须是非空字符串' }
          }
          if (typeof params.task !== 'string' || !params.task.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 task 必须是非空字符串' }
          }
          const snapshot = await this.service.startTask({
            ...submission(),
            expected: prepared?.expected,
            approvedPrompt: prepared?.prompt,
            host: params.host,
            project: params.project,
            task: params.task,
            harness: typeof params.harness === 'string' ? params.harness : undefined,
            reuseSession: params.reuseSession === true,
            wait: params.wait === false ? false : true,
            timeoutMs: typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined,
            signal,
          })
          return { ok: true, ...snapshot }
        }

        case 'codexhost_delegate_send': {
          if (typeof params.sessionId !== 'string' || !params.sessionId.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 sessionId 必须是非空字符串' }
          }
          if (typeof params.message !== 'string' || !params.message.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 message 必须是非空字符串' }
          }
          const snapshot = await this.service.sendFollowUp({
            ...submission(),
            sessionId: params.sessionId,
            message: params.message,
            wait: params.wait === false ? false : true,
            timeoutMs: typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined,
            signal,
          })
          return { ok: true, ...snapshot }
        }

        case 'codexhost_delegate_read': {
          if (typeof params.sessionId !== 'string' || !params.sessionId.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 sessionId 必须是非空字符串' }
          }
          const snapshot = await this.service.readSessionSnapshot({
            caller,
            sessionId: params.sessionId,
            signal,
          })
          return { ok: true, ...snapshot }
        }

        case 'codexhost_delegate_wait': {
          if (
            !Array.isArray(params.sessionIds) ||
            !params.sessionIds.every((item) => typeof item === 'string')
          ) {
            return {
              ok: false,
              code: 'INVALID_INPUT',
              message: '参数 sessionIds 必须是字符串数组',
            }
          }
          const results = await this.service.waitSessions({
            caller,
            sessionIds: params.sessionIds,
            timeoutMs: typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined,
            signal,
          })
          return {
            ok: true,
            count: results.length,
            allSettled: results.every((r) => !['running', 'offline', 'unknown'].includes(r.status)),
            sessions: results,
          }
        }

        case 'codexhost_delegate_interrupt': {
          if (typeof params.sessionId !== 'string' || !params.sessionId.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 sessionId 必须是非空字符串' }
          }
          const snapshot = await this.service.interruptSession({
            ...submission(),
            sessionId: params.sessionId,
            signal,
          })
          return { ok: true, ...snapshot }
        }

        default:
          return { ok: false, code: 'UNKNOWN_TOOL', message: `未知工具 ${toolName}` }
      }
    } catch (error) {
      const remote = error instanceof CodexHostSessionError ? error : undefined
      const unconfirmed = remote?.code === 'DELIVERY_UNKNOWN' || remote?.code === 'THREAD_UNKNOWN'
      return {
        ok: false,
        code: 'CODEXHOST_DELEGATE_FAILED',
        ...(remote ? { reason: remote.code } : {}),
        ...(error instanceof DelegationRefusal ? { reason: error.reason } : {}),
        message: error instanceof Error ? error.message : String(error),
        ...(remote?.delivery?.createdSessionId
          ? { sessionId: remote.delivery.createdSessionId }
          : {}),
        ...(unconfirmed
          ? { actionHint: '远端可能已收到这次任务。先核对远端会话，不要直接重新发起。' }
          : {}),
      }
    }
  }
}
