import { z } from 'zod'
import { memoryKind } from '../../../../shared/owner/memory'
import type { OwnerMemoryService } from '../../../owner/owner-memory'
import type { OwnerSession } from '../../../owner/owner-identity-context'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

export const OWNER_MEMORY_TOOLS = ['owner_memory_search', 'owner_memory_propose'] as const
export function isOwnerMemoryConversation(context?: ToolExecutionContext): boolean {
  const session = context?.ownerSession
  if (!session || context?.ownerExecutionId) return false
  const id = context?.conversationId
  if (!session.affairId) return id === 'owner-desk-' + session.ownerId
  return (
    id === 'owner-' + session.affairId + '-main' || id === 'owner-' + session.affairId + '-chat'
  )
}

const search = z.object({ query: z.string().trim().min(1).max(300) }).strict()
const propose = z.object({ kind: memoryKind, text: z.string().trim().min(1).max(300) }).strict()

export class OwnerMemoryTools implements ToolModule {
  readonly name = 'owner-memory'
  readonly tools: ToolDefinition[] = [
    {
      name: 'owner_memory_search',
      description: '按关键词查找本 Bot 已生效的记忆，可查询本轮笔记之外的条目。',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', maxLength: 300 } },
        required: ['query'],
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    {
      name: 'owner_memory_propose',
      description:
        '用户提出长期偏好或习惯时，用 rule 提议记住。客观事实用 fact。用户确认候选后生效，勿记秘密、权限或交办进度。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['rule', 'fact'] },
          text: { type: 'string', maxLength: 300 },
        },
        required: ['kind', 'text'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
  ]
  constructor(
    private readonly memory: OwnerMemoryService,
    private readonly stillAssigned: (session: OwnerSession) => Promise<boolean>,
  ) {}

  isVisible(context?: ToolExecutionContext) {
    return isOwnerMemoryConversation(context)
  }

  async execute(name: string, params: Record<string, unknown>, context?: ToolExecutionContext) {
    const session = context?.ownerSession
    if (
      !session ||
      !this.isVisible(context) ||
      !context.agentRunId ||
      !(await this.stillAssigned(session))
    )
      throw Error('当前会话没有可用的 Bot 记忆')
    if (name === 'owner_memory_search') {
      const { query } = search.parse(params)
      const terms = query.toLowerCase().split(/\s+/)
      const entries = await this.memory.listForSession(session.ownerId)
      return entries
        .filter(
          (e) =>
            e.status === 'active' &&
            terms.some((t) => e.text.toLowerCase().includes(t) || e.id.toLowerCase() === t),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 20)
        .map(({ id, version, kind, text }) => ({ id, version, kind, text }))
    }
    if (name !== 'owner_memory_propose') throw Error('未知记忆工具')
    // The model cannot attest that its candidate came only from the user's words.
    return this.memory.propose(session.ownerId, {
      ...propose.parse(params),
      trust: 'external',
      source: { affairId: session.affairId, note: context.agentRunId.slice(0, 120) },
    })
  }
}
