import { queueFull, type QueueMessage } from './conversation-queue'
import { MAX_SUPPLEMENT_LENGTH } from '@shared/agent-protocol'
import type { ContextTarget } from '../context-actions/context-target'
import { useCommandStore } from '../../stores/command-store'
import { isTransientMount, resolveAgentMessageText } from './payload'
import { conversationQueueContextKey, type AgentConversationState } from './conversation-state'
import { imageImportBlockReason } from './image-import-jobs'

export const AGENT_FOLLOW_UP = {
  supplement: { id: 'agent.supplementCurrentRun', label: '补充当前任务' },
  replace: { id: 'agent.stopAndSend', label: '停止并执行这条' },
} as const

export type FollowUpAction = keyof typeof AGENT_FOLLOW_UP

export function followUpButtons(
  target: Extract<ContextTarget, { kind: 'thread' | 'codexhost-thread' }>,
  unavailable: (action: FollowUpAction) => string | null,
  onError: (message: string) => void,
  supplementDescription = '补充当前任务，已有队列保持不变',
) {
  return (Object.keys(AGENT_FOLLOW_UP) as FollowUpAction[]).map((action) => {
    const definition = AGENT_FOLLOW_UP[action]
    const reason = unavailable(action)
    return {
      ...definition,
      description:
        action === 'supplement' ? supplementDescription : '确认停止后执行这条，原队列暂停',
      capability: reason ? { state: 'disabled' as const, reason } : { state: 'enabled' as const },
      async onExecute() {
        const result = await useCommandStore.getState().executeCommand(definition.id, {
          source: 'toolbar',
          target,
        })
        if (!result.ok) onError(result.message ?? '操作未执行，请检查当前任务')
      },
    }
  })
}

export function followUpBlock(input: {
  action: FollowUpAction
  items?: QueueMessage[]
  viaRestart?: boolean
  stopping: boolean
  images: boolean
  content: string
  hasAttachments: boolean
  awaitingReceipt: boolean
  unavailable?: string
  contextChanged?: () => boolean
}): string | null {
  const text = input.content.trim()
  if (input.stopping) return '正在等待停止确认'
  if (!text && !input.images) return '请先输入消息'
  if (input.items?.some((item) => item.afterCancellation)) return '请先处理已有的停止后执行消息'
  if ((input.action === 'replace' || input.viaRestart) && queueFull(input.items))
    return '待发送队列已满'
  if (input.awaitingReceipt) return '上一条补充仍未确认，请核对任务状态'
  if (input.action === 'replace') return null
  if (text.length > MAX_SUPPLEMENT_LENGTH)
    return `补充内容最多 ${MAX_SUPPLEMENT_LENGTH} 个字符，请精简后发送`
  if (input.unavailable) return input.unavailable
  if (input.images || input.hasAttachments) return '补充当前任务暂只支持文字，附件可排队发送'
  if (input.contextChanged?.()) return '执行上下文已变化，请排队或停止后发送'
  return null
}

export function followUpUnavailableReason(
  conversation: AgentConversationState | undefined,
  action: FollowUpAction,
): string | null {
  if (!conversation || conversation.archivedAt) return '会话已不存在或已归档'
  const imageBlock = imageImportBlockReason(
    `local:${conversation.id}`,
    conversation.pendingImages ?? [],
  )
  if (imageBlock) return imageBlock
  if (conversation.runtime.location !== 'local') return '此远程会话暂不支持此操作'
  if (conversation.runtimeBinding?.kind === 'acp')
    return '此 ACP 会话尚未提供已验证的补充和停止确认能力'
  if (!conversation.activeRunId || !conversation.loading) return '原任务已结束'
  if (conversation.runStatus === 'starting') return '正在启动任务，请稍候'
  if (conversation.contextCompaction.status === 'compacting') return '上下文压缩期间暂不可用'
  return followUpBlock({
    action,
    items: conversation.queuedMessages,
    viaRestart: conversation.supplementViaRestart,
    stopping: conversation.runStatus === 'cancelling',
    images: !!conversation.pendingImages?.length,
    content:
      action === 'replace'
        ? resolveAgentMessageText(
            conversation.input,
            conversation.mountedResources,
            conversation.pendingImages,
          )
        : conversation.input,
    hasAttachments: conversation.mountedResources.some(isTransientMount),
    unavailable:
      !conversation.supplementSupported && !conversation.supplementViaRestart
        ? '当前任务尚未就绪，暂不能改变方向'
        : conversation.supplementViaRestart &&
            (conversation.handoff?.pending || conversation.handoff?.switching)
          ? '请先处理已安排的运行环境切换'
          : undefined,
    contextChanged: () =>
      conversation.activeRunSupplementContextKey !==
      JSON.stringify([conversationQueueContextKey(conversation), conversation.mountedResources]),
    awaitingReceipt: conversation.messages.some(
      (message) =>
        message.supplement &&
        message.supplement.runId === conversation.activeRunId &&
        (message.supplement.status === 'pending' || message.supplement.status === 'unknown'),
    ),
  })
}
