import { parseMessageParts } from '@shared/message-parts'
import { isSelection } from './payload'
import { queueFull, type QueueMessage } from './conversation-queue'
import { MAX_SUPPLEMENT_LENGTH, MAX_AGENT_MESSAGE_LENGTH } from '@shared/agent-protocol'
import type { ContextTarget } from '../context-actions/context-target'
import { useCommandStore } from '../../stores/command-store'
import { isTransientMount, resolveAgentMessageText } from './payload'
import {
  acpFollowUpBlock,
  conversationQueueContextKey,
  type AgentConversationState,
  type QueuedAgentMessage,
} from './conversation-state'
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
  maxLength?: number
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
  if (input.action === 'replace')
    return text.length > (input.maxLength ?? MAX_AGENT_MESSAGE_LENGTH)
      ? '消息过长，请精简后再停止并发送'
      : null
  if (parseMessageParts(text).refs.some((r) => !isSelection(r)))
    return '补充仅支持文字和选区，可改为排队发送'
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
  queued?: QueuedAgentMessage,
): string | null {
  if (!conversation || conversation.archivedAt) return '会话已不存在或已归档'
  const imageBlock = imageImportBlockReason(`local:${conversation.id}`)
  if (imageBlock) return imageBlock
  if (conversation.runtime.location !== 'local') return '此远程会话暂不支持此操作'
  const acpBlock = acpFollowUpBlock(conversation)
  if (acpBlock) return acpBlock
  if (!conversation.activeRunId || !conversation.loading) return '原任务已结束'
  if (conversation.runStatus === 'starting') return '正在启动任务，请稍候'
  if (conversation.contextCompaction.status === 'compacting') return '上下文压缩期间暂不可用'
  const mounts = queued?.mountedResources ?? conversation.mountedResources
  return followUpBlock({
    action,
    items: conversation.queuedMessages,
    viaRestart: conversation.supplementViaRestart,
    stopping: conversation.runStatus === 'cancelling',
    images: !!(queued ? queued.pendingImages : conversation.pendingImages)?.length,
    content:
      action === 'replace'
        ? resolveAgentMessageText(
            conversation.input,
            conversation.mountedResources,
            conversation.pendingImages,
          )
        : (queued?.content ?? conversation.input),
    hasAttachments: mounts.some(isTransientMount),
    unavailable:
      !conversation.supplementSupported && !conversation.supplementViaRestart
        ? '当前任务尚未就绪，暂不能改变方向'
        : conversation.supplementViaRestart &&
            (conversation.handoff?.pending || conversation.handoff?.switching)
          ? '请先处理已安排的运行环境切换'
          : undefined,
    contextChanged: () =>
      conversation.activeRunSupplementContextKey !==
      JSON.stringify([conversationQueueContextKey(conversation), mounts]),
    awaitingReceipt: conversation.messages.some(
      (message) =>
        message.supplement &&
        message.supplement.runId === conversation.activeRunId &&
        (message.supplement.status === 'pending' || message.supplement.status === 'unknown'),
    ),
  })
}

export function queuedSendReason(
  c: AgentConversationState,
  item?: QueuedAgentMessage,
): string | null {
  if (!item || c.archivedAt || c.runtime.location !== 'local') return '消息或会话不可用'
  if (c.queuedMessageDispatchId) return '正在等待发送确认'
  if (c.handoff?.pending || c.handoff?.switching || c.remoteReview)
    return '请先处理运行环境切换或远端评审'
  if (c.contextCompaction.status === 'compacting') return '上下文压缩期间暂不可用'
  if (c.queuedMessages?.some((entry) => entry.afterCancellation)) return '请先处理停止后执行的消息'
  if (item.missingImages) return '图片附件需重新添加'
  if (item.browserTargetLost) return '目标网页已关闭，请编辑后重新发送'
  if (item.contextKey !== conversationQueueContextKey(c)) return '执行配置已变化，请编辑后重新发送'
  if (!c.loading && !c.activeRunId) return null
  if (c.supplementViaRestart) return '当前会话需要先停止任务，不能直接补充'
  return followUpUnavailableReason(c, 'supplement', item)
}
