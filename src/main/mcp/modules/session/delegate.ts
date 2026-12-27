import { z } from 'zod'
import { ordinaryAgentChat } from '../../../../shared/agent-handoff'
import { normalizeAgentOpenSessionHarness } from '../../../../shared/ipc/agent-session-open'
import { isLocalProjectRun } from '../../../agent-core/tools/run-access'
import {
  MAX_DELEGATE_TASK_LENGTH,
  MAX_DELEGATE_PARALLEL_SESSIONS,
  isTerminalOrActionable,
} from '../../../session-delegation/delegation'
import type { LocalDelegation } from '../../../session-delegation/local'
import type { ToolDefinition, ToolExecutionContext } from '../../types'

const sessionId = z.string().trim().min(1).max(512)
const message = z.string().trim().min(1).max(MAX_DELEGATE_TASK_LENGTH)
const timeoutMs = z.number().finite().optional()
const wait = z.boolean().optional()
const schemas = {
  studio_delegate_start: z.strictObject({
    task: message,
    harness: z
      .enum(['codex', 'claude-code', 'claude-local', 'agy', 'antigravity', 'opencode'])
      .optional(),
    reuseSession: z.boolean().optional(),
    wait,
    timeoutMs,
  }),
  studio_delegate_send: z.strictObject({ sessionId, message, wait, timeoutMs }),
  studio_delegate_read: z.strictObject({ sessionId }),
  studio_delegate_wait: z.strictObject({
    sessionIds: z.array(sessionId).min(1).max(MAX_DELEGATE_PARALLEL_SESSIONS),
    timeoutMs,
  }),
  studio_delegate_interrupt: z.strictObject({ sessionId }),
}
type Name = keyof typeof schemas
const descriptions: Record<Name, string> = {
  studio_delegate_start:
    '在发起会话的本地项目委派普通子会话，默认 Codex，reuseSession 可复用空闲子会话。默认等待完成或用户处理，wait=false 后台执行，保留 sessionId。等待默认 300000 毫秒，最多 600000。',
  studio_delegate_send: '在同一项目向已有会话追问，忙时不插队。默认等待，wait=false 后台执行。',
  studio_delegate_read: '读取本项目会话当前状态和最新回复。审批或提问请用户在子会话处理。',
  studio_delegate_wait: '等待一个或多个本项目会话完成或进入待用户处理状态，超时返回当前进度。',
  studio_delegate_interrupt: '中断本项目指定会话的当前运行。',
}
export const delegateNames = Object.keys(schemas) as Name[]
export const delegateTools: ToolDefinition[] = delegateNames.map((name) => {
  const { properties, required } = z.toJSONSchema(schemas[name])
  return {
    name,
    description: descriptions[name],
    inputSchema: { type: 'object', properties: properties ?? {}, required },
    annotations: {
      readOnlyHint: name === 'studio_delegate_read' || name === 'studio_delegate_wait',
      destructiveHint: false,
    },
  }
})
export function localCaller(context?: ToolExecutionContext) {
  const ws = context?.trustedWorkspace
  if (
    !context?.agentBackend ||
    !context.agentRunId ||
    !context.conversationId ||
    !ordinaryAgentChat(context.conversationId) ||
    !isLocalProjectRun(context) ||
    ws?.kind !== 'local' ||
    !ws.rootPath ||
    ws.rootPath !== ws.workspaceKey
  )
    return
  return {
    path: ws.rootPath,
    id: context.conversationId,
    runId: context.agentRunId,
    signal: context.abortSignal,
  }
}
export async function delegate(
  service: LocalDelegation,
  name: string,
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
) {
  const c = localCaller(context)
  if (!c)
    return {
      ok: false,
      code: 'NO_WORKSPACE',
      message: '仅同一项目普通用户会话可委派，拒绝 Bot 和专用会话',
    }
  try {
    switch (name) {
      case 'studio_delegate_start': {
        const input = schemas[name].parse(params)
        return {
          ok: true,
          ...(await service.submit(c, {
            ...input,
            harness: normalizeAgentOpenSessionHarness(input.harness),
          })),
        }
      }
      case 'studio_delegate_send':
        return { ok: true, ...(await service.submit(c, schemas[name].parse(params))) }
      case 'studio_delegate_read':
        return { ok: true, ...(await service.read(c, schemas[name].parse(params).sessionId)) }
      case 'studio_delegate_interrupt':
        return { ok: true, ...(await service.interrupt(c, schemas[name].parse(params).sessionId)) }
      case 'studio_delegate_wait': {
        const input = schemas[name].parse(params)
        const sessions = await service.wait(c, input.sessionIds, input)
        return {
          ok: true,
          count: sessions.length,
          allSettled: sessions.every((s) => isTerminalOrActionable(s.status)),
          sessions,
        }
      }
      default:
        throw Error('未知委派工具')
    }
  } catch (error) {
    const invalid = error instanceof z.ZodError
    console.info('[SessionDelegation]', {
      parent: c.id,
      origin: 'local',
      operation: name,
      reason: invalid ? 'invalid-input' : 'rejected',
    })
    return {
      ok: false,
      code: invalid ? 'INVALID_INPUT' : 'STUDIO_DELEGATE_FAILED',
      message: invalid
        ? '参数无效，项目与身份只由主进程指定'
        : error instanceof Error
          ? error.message
          : '委派失败',
    }
  }
}
