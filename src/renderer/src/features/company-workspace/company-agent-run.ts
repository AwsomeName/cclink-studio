import { ownerChoiceBinding } from '@shared/ipc/owner-research'
import { useAgentStore } from '../../stores/agent-store'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'

/**
 * 「我的公司」各模块交给 Bot 的单次委托：派工、按一次性 ticket 取回回复、校验 JSON、用运行记录对账。
 * 只负责这一条通用链路；业务状态（决策记录、创作任务）由各模块自己保存。
 */

export interface AgentRunSpec {
  /** 会话 id；不存在时新建。决策沿用记录里的 id，创作每次新建。 */
  conversationId: string
  /** 新建会话时使用的标题。 */
  title: string
  /** 报错时指代这次委托，例如“这条决策”“这次创作”。 */
  subject: string
  prompt: string
}

async function prepareConversation(spec: AgentRunSpec): Promise<void> {
  const id = spec.conversationId
  const existing = useAgentStore.getState().conversations[id]
  if (existing?.archivedAt) throw Error(`${spec.subject}的 Bot 会话已归档，请先在 Agent 面板恢复。`)
  if (existing) return
  const choice = await window.cclinkStudio.ownerResearch.selectAgent()
  if (!choice.ok) throw Error('没有可用的 Agent：' + choice.error)
  const store = useAgentStore.getState()
  if (store.conversations[id]) return
  store.createConversation({
    id,
    activate: false,
    runtime: createConversationRuntimeForWorkspace({ kind: 'global' }),
    runtimeBinding: ownerChoiceBinding(choice.kind),
  })
  store.renameConversation(id, spec.title)
}

/**
 * 发出一次委托并返回 runId。失败一律抛出带原因的 Error，不自动重试。
 * 调用方负责防重复派工和记录 runId。
 */
export async function startAgentRun(spec: AgentRunSpec): Promise<string> {
  await prepareConversation(spec)
  const conversation = useAgentStore.getState().conversations[spec.conversationId]
  if (conversation?.loading || conversation?.activeRunId)
    throw Error(`${spec.subject}的 Bot 会话还在运行，请等它结束。`)
  const result = await createConversationRunController({
    conversationId: spec.conversationId,
  }).send(spec.prompt)
  if (result.status !== 'accepted' || !result.runId)
    throw Error(
      result.status === 'failed' ? result.error : 'Bot 会话没有接受这次委托：' + result.status,
    )
  return result.runId
}

/** 请求停止会话里正在跑的委托。返回失败原因；成功返回 null。 */
export async function stopAgentRun(conversationId: string): Promise<string | null> {
  const result = await createConversationRunController({ conversationId }).abort()
  if (result.status === 'accepted') return null
  if (result.status === 'failed') return result.error
  return result.status === 'ignored' && result.reason === 'no-active-run'
    ? null
    : '没能停止这次运行：' + (result.status === 'ignored' ? result.reason : result.status)
}

export function parseJson(text: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^`{3}(?:json)?\s*/i, '')
    .replace(/\s*`{3}$/, '')
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      return null
    }
  }
}

/** 从 Bot 的回复文本里（最新的优先）找出带这次 ticket 的 JSON 对象。 */
export function findTicketReply(texts: string[], ticket: string): Record<string, unknown> | null {
  for (const text of [...texts].reverse()) {
    const value = parseJson(text) as { ticket?: unknown } | null
    if (!value || typeof value !== 'object' || value.ticket !== ticket) continue
    return value as Record<string, unknown>
  }
  return null
}

export type AgentReplyCheck<T> = { ok: true; value: T } | { ok: false; problem: string }

export interface AgentRunLabels {
  /** 找不到运行记录时的动作名，例如“思考”“创作”。 */
  action: string
  /** 失败后的出路，例如“请点“重新思考”。” */
  retry: string
  /** 回复格式不对时的出路，接在“可打开会话查看或”之后。 */
  retryShort: string
}

export type AgentRunOutcome<T> =
  | { status: 'pending' }
  | { status: 'failed'; issue: string; runStatus?: string }
  | { status: 'done'; value: T }

/**
 * 只读取已记录的这次运行：先查运行状态，再从会话里按 ticket 取回复并校验。
 * 永远不派工；会话尚未加载完时返回 pending，下次再对账。
 */
export async function readAgentRun<T>(input: {
  conversationId: string
  runId: string
  ticket: string
  labels: AgentRunLabels
  validate: (reply: Record<string, unknown>) => AgentReplyCheck<T>
}): Promise<AgentRunOutcome<T>> {
  const { conversationId, runId, ticket, labels } = input
  const run = await window.cclinkStudio.agent.getRunStatus(conversationId, runId)
  if (!run || run.runId !== runId || run.conversationId !== conversationId)
    return {
      status: 'failed',
      issue: `找不到这次${labels.action}的运行记录，未重复派工；${labels.retry}。`,
    }
  if (['starting', 'running', 'cancelling'].includes(run.status)) return { status: 'pending' }
  if (run.status !== 'succeeded')
    return {
      status: 'failed',
      issue: 'Bot 这次没有完成：' + (run.errorMessage || run.status),
      runStatus: run.status,
    }
  const conversation = useAgentStore.getState().conversations[conversationId]
  if (!conversation || conversation.loading) return { status: 'pending' }
  const texts = conversation.messages
    .filter((message) => message.role === 'assistant')
    .map((message) =>
      message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(''),
    )
  const reply = findTicketReply(texts, ticket)
  if (!reply)
    return { status: 'failed', issue: 'Bot 的回复里没有这次委托的结果，未采用；可打开会话查看。' }
  const checked = input.validate(reply)
  if (!checked.ok)
    return {
      status: 'failed',
      issue:
        `Bot 的回复格式不符合要求（${checked.problem}），未采用；可打开会话查看或${labels.retryShort}。`.slice(
          0,
          1000,
        ),
    }
  return { status: 'done', value: checked.value }
}
