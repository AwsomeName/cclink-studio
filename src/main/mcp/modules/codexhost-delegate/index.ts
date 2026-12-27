import { localCaller } from '../../../session-delegation/local'
import { CodexHostSessionError } from '../../../codexhost/codexhost-session-service'
import { isInteractiveRun } from '../../../agent-core/tools/run-access'
import { productionCodexHost } from '../../../hosts/host-agent-exposure'
import {
  DEFAULT_DELEGATE_WAIT_MS,
  MAX_DELEGATE_PARALLEL_SESSIONS,
  MAX_DELEGATE_TASK_LENGTH,
  MAX_DELEGATE_WAIT_MS,
  type CodexHostDelegationService,
} from '../../../codexhost/codexhost-delegation-service'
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

const WRITE_TOOLS = new Set<string>([
  'codexhost_delegate_start',
  'codexhost_delegate_send',
  'codexhost_delegate_interrupt',
])

const TOOLS: ToolDefinition[] = [
  {
    name: 'codexhost_hosts_list',
    description:
      '列出当前已授权「交给 AI 使用」的 CodexHost 远程主机（名称、machineId、是否生产主机、备注，以及可选的可用 AI 运行时如 codex / claude-code / agy）。不含任何凭证。当用户要求让另一台电脑（如“副 Mac”）执行任务时，可先调用此工具确认目标主机。',
    inputSchema: {
      type: 'object',
      properties: {
        includeHarnesses: {
          type: 'boolean',
          description:
            '是否同时探测每台远程主机上可用的 AI 运行时（codex / claude-code / agy 等），默认 false',
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'codexhost_projects_list',
    description:
      '列出指定已授权 CodexHost 远程主机上的项目列表（名称、路径、会话数），可选按关键词筛选并附带项目内最近会话摘要，用于选择目标项目或决定是否复用已有会话。',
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
      '在指定的已授权 CodexHost 远程主机与项目目录上，启动远程 Codex 或其他 Agent（如 claude-code / agy）执行任务，不依赖 SSH。' +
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
          description: '是否尝试复用该项目下同运行时的空闲已有会话，默认 false（新建独立会话）',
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
      required: ['host', 'project', 'task'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'codexhost_delegate_send',
    description:
      '向已存在的远程 CodexHost 会话（sessionId）继续追问或发送后续指令，默认同步等待本轮完成并返回最新结果。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description:
            '先前 codexhost_delegate_start 或 codexhost_projects_list 返回的远程 sessionId',
        },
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
      required: ['sessionId', 'message'],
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

/** Limits of the confirmation card; a larger row or list would be dropped before it is shown. */
const ROW_CHARS = 1_000
const CONTENT_ROWS = 10
const clip = (value: string, max = ROW_CHARS): string =>
  value.length > max ? value.slice(0, max - 1) + '…' : value

const writeContent = (toolName: string, params: Record<string, unknown>): string => {
  const content =
    toolName === 'codexhost_delegate_start'
      ? params.task
      : toolName === 'codexhost_delegate_send'
        ? params.message
        : undefined
  return typeof content === 'string' ? content.trim() : ''
}

function summarizeWriteCall(
  toolName: string,
  params: Record<string, unknown>,
  hostLabel?: string,
): Array<{ label: string; value: string; monospace?: boolean }> {
  const rows: Array<{ label: string; value: string; monospace?: boolean }> = []
  const host = hostLabel ?? (typeof params.host === 'string' ? params.host.trim() : '')
  if (host) rows.push({ label: '远程主机', value: clip(host) })
  if (typeof params.project === 'string' && params.project.trim()) {
    rows.push({ label: '远程项目', value: clip(params.project.trim()), monospace: true })
  }
  if (typeof params.harness === 'string' && params.harness.trim()) {
    rows.push({ label: '运行时', value: clip(params.harness.trim()) })
  }
  if (typeof params.sessionId === 'string' && params.sessionId.trim()) {
    rows.push({ label: '会话', value: clip(params.sessionId.trim()), monospace: true })
  }
  const content = clip(writeContent(toolName, params), ROW_CHARS * CONTENT_ROWS)
  for (let at = 0; at < content.length; at += ROW_CHARS)
    rows.push({
      label: at ? '续' : toolName === 'codexhost_delegate_send' ? '追问内容' : '委派任务',
      value: content.slice(at, at + ROW_CHARS),
    })
  if (toolName === 'codexhost_delegate_interrupt') {
    rows.push({ label: '操作', value: '中断远程正在执行的任务' })
  }
  return rows
}

function isEligibleContext(context?: ToolExecutionContext): boolean {
  if (!context?.agentBackend) return false
  if (!isInteractiveRun(context)) return false
  if (context.trustedWorkspace?.kind === 'remote') return false
  return true
}

export class CodexHostDelegateToolModule implements ToolModule {
  readonly name = 'codexhost-delegate'
  readonly tools = TOOLS

  /** Which production target the user was asked about, per call. Waiting for an answer takes time. */
  private readonly asked = new WeakMap<object, string>()

  constructor(private readonly service: CodexHostDelegationService) {}

  private target(params: Record<string, unknown>) {
    const machineId = this.service.resolveTargetMachineId(params)
    const prod = machineId
      ? productionCodexHost(machineId)
      : { known: true, production: false, hostName: undefined }
    return { machineId, prod, needsUser: !prod.known || prod.production }
  }

  isVisible(context?: ToolExecutionContext): boolean {
    return isEligibleContext(context)
  }

  unavailableReason(context: ToolExecutionContext): string | undefined {
    if (isEligibleContext(context)) return undefined
    if (context.trustedWorkspace?.kind === 'remote') {
      return 'CODEXHOST_DELEGATE_REMOTE_LOOP_BLOCKED: 当前会话本身就在远程主机上运行，禁止再次跨主机委派以防止循环。'
    }
    return 'CODEXHOST_DELEGATE_UNAVAILABLE: 仅普通本地交互式会话支持 CodexHost 跨主机协作。'
  }

  getExecutionPolicy(
    toolName: string,
    params: Record<string, unknown>,
  ): ToolExecutionPolicy | null {
    if (!WRITE_TOOLS.has(toolName)) {
      return { requireConfirmation: false, riskLevel: 'read' }
    }
    const { machineId, prod, needsUser } = this.target(params)
    const summary = summarizeWriteCall(toolName, params, prod.hostName)
    if (needsUser) {
      if (writeContent(toolName, params).length > ROW_CHARS * CONTENT_ROWS)
        throw new Error('生产主机的任务内容过长，无法完整展示给用户确认，请精简或拆分后重试')
      this.asked.set(params, machineId ?? '')
      const label = prod.hostName ?? (typeof params.host === 'string' ? params.host : '生产主机')
      const reason = !prod.known
        ? '跨主机协作：主机列表无法读取，不能排除生产主机，每次操作需要本人确认'
        : `跨主机协作：生产主机 ${label}，每次发起、追问或中断任务都需要本人确认`
      return {
        requireConfirmation: true,
        confirmEvenInFull: true,
        riskLevel: 'destructive',
        allowAlways: false,
        reason,
        guard: reason,
        summary,
      }
    }
    return {
      requireConfirmation: false,
      riskLevel: 'write',
      summary,
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    if (!isEligibleContext(context)) {
      return {
        ok: false,
        code: 'CODEXHOST_DELEGATE_UNAVAILABLE_CONTEXT',
        message:
          context?.trustedWorkspace?.kind === 'remote'
            ? '当前会话本身位于远程主机，禁止再次跨主机委派以防止循环。'
            : 'CodexHost 跨主机协作仅在普通本地交互式会话中可用。',
      }
    }

    if (WRITE_TOOLS.has(toolName)) {
      const { machineId, needsUser } = this.target(params)
      if (needsUser && this.asked.get(params) !== machineId)
        return {
          ok: false,
          code: 'CODEXHOST_DELEGATE_TARGET_CHANGED',
          message: '目标主机或它的生产标注在确认期间已变化，本次操作未执行，请重新发起。',
        }
    }

    const signal = context?.abortSignal
    try {
      switch (toolName) {
        case 'codexhost_hosts_list': {
          const includeHarnesses = params.includeHarnesses === true
          const hosts = await this.service.listAuthorizedHosts({ includeHarnesses, signal })
          return {
            ok: true,
            count: hosts.length,
            hosts,
            ...(hosts.length === 0
              ? {
                  actionHint:
                    '当前没有已授权「交给 AI 使用」的 CodexHost 远程主机。请引导用户前往 Studio 左上角「主机」中选中对应远程主机并打开「交给 AI 使用」。',
                }
              : {}),
          }
        }

        case 'codexhost_projects_list': {
          if (typeof params.host !== 'string' || !params.host.trim()) {
            return { ok: false, code: 'INVALID_INPUT', message: '参数 host 必须是非空字符串' }
          }
          const result = await this.service.listRemoteProjects({
            host: params.host,
            query: typeof params.query === 'string' ? params.query : undefined,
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
            caller: localCaller(context),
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
            caller: localCaller(context),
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
            caller: localCaller(context),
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
            caller: localCaller(context),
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
            caller: localCaller(context),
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
