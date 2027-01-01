import type { MissingAttachments } from './remote-draft-recovery'
import type { TransientImageAttachment } from '@shared/image-attachment'
import type { AgentMessage, AgentMountedResource } from '../../types'
import { queueMessage, type QueueMessage } from './conversation-queue'
import { editMessageBody } from '@shared/message-parts'
import { useImageImportJobs } from './image-import-jobs'

export interface ConversationDraft extends MissingAttachments {
  text: string
  images: TransientImageAttachment[]
}

/** A projection can outlive the request without retaining attachment bytes. */
export interface SubmissionPreview {
  id: string
  text: string
  images: number
  accepted?: boolean
}

export function submissionPreview(item: QueueMessage): SubmissionPreview {
  return { id: item.id, text: item.content, images: item.pendingImages.length }
}

/** Commit the cleared composer and its destination in one provider-store update.
 * The local transcript owns the message immediately. Host-owned transcripts
 * keep only a preview until their corresponding history row arrives. */
export function submitConversationDraft(draft: ConversationDraft) {
  const item = queueMessage(draft.text.trim(), draft.images)
  const cleared: ConversationDraft = { text: '', images: [] }
  return { item, cleared, preview: submissionPreview(item) }
}

/** Sparse composer stores represent an empty draft by removing its key. */
export function omitKey<T>(drafts: Record<string, T>, key: string) {
  const next = { ...drafts }
  delete next[key]
  return next
}

export function submissionMessage(
  preview: SubmissionPreview,
  recorded?: { resources?: AgentMountedResource[] },
): AgentMessage {
  const { id, text, images, accepted } = preview
  const label = accepted ? '已接收，正在同步' : '发送中'
  const display = recorded
    ? text
    : editMessageBody(
        text,
        (body) =>
          label +
          ' · ' +
          [body, images ? '🖼 ' + images + ' 张图片' : ''].filter(Boolean).join('\n\n'),
      )
  return {
    id,
    role: 'user',
    timestamp: recorded ? Date.now() : 0,
    content: [{ type: 'text', text: display }],
    rawText: text,
    ...(recorded?.resources?.length ? { resources: recorded.resources } : {}),
  }
}

/** Rejection is not a new send. Restore an empty, unchanged composer or
 * put the original ahead of later messages for manual review. */
export function recoverConversationDraft<T extends QueueMessage>(
  item: T,
  current: { text?: string; images?: TransientImageAttachment[] } | undefined,
  items: T[] = [],
  options: { imageScope: string; contextChanged?: boolean },
) {
  if (
    !current?.text &&
    !current?.images?.length &&
    !options.contextChanged &&
    !items.length &&
    // A finished import error still blocks sending, but cannot append a late image.
    !useImageImportJobs.getState().jobs[options.imageScope]?.busy
  )
    return { draft: { text: item.content, images: item.pendingImages }, items }
  return { draft: undefined, items: [item, ...items] }
}
