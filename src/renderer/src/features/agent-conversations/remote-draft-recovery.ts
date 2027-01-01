import type { SavedRemoteDraft } from '@shared/ipc/remote-conversation-drafts'
import type { TerminalQueueMessage } from './conversation-queue'

export type MissingAttachments = Omit<SavedRemoteDraft, 'text'>
export const RESTORED_PAUSE = '已恢复待发送消息，请确认内容后继续队列'
export const REVIEW_PAUSE = '送达待核对，请先查看历史。已收到请删除，未收到请编辑后重新发送。'

export function attachmentWarning(value?: MissingAttachments) {
  return [value?.missingImages && '图片需重新添加', value?.missingTerminal && '终端需重新挂载']
    .filter(Boolean)
    .join('，')
}

export function recoveryNotice(value: MissingAttachments | undefined, discard: () => void) {
  const title = attachmentWarning(value)
  return title
    ? [
        {
          id: 'missing-attachments',
          tone: 'warning' as const,
          title,
          actions: [{ id: 'discard', label: '放弃缺失的附件', onInvoke: discard }],
        },
      ]
    : []
}

export function queueBlock(items: TerminalQueueMessage[], item?: TerminalQueueMessage) {
  if (items.some((row) => row.needsReview)) return REVIEW_PAUSE
  const warning = attachmentWarning(item)
  if (warning) return warning + '，请编辑这条消息'
}
