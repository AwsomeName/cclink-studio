import type { ReactElement } from 'react'
import { editableBoundText } from './bound-tab-context'
import { waitingForStop, type TerminalQueueMessage } from './conversation-queue'
import { parseMessageParts, parseProductMessage, productTargetLabel } from '@shared/message-parts'
import { IconSend } from '../../components/common/Icons'
import './queued-message-list.css'

export interface QueueFacts {
  conversationId?: string
  items: TerminalQueueMessage[]
  pauseReason?: string | null
  waitReason?: string
  dispatchId?: string | null
  sendNow?: {
    reason(id: string): string | null
    mayStop?(id: string): boolean
    send(id: string): void
  }
  reply?: { canReply(id: string): boolean; onReply(id: string): void }
  onEdit(id: string): boolean
  onRemove(id: string): void
  onResume(): void
  onPause(reason: string): void
}

export interface QueuedMessageListModel extends Omit<QueueFacts, 'onEdit' | 'onPause'> {
  canEdit: boolean
  resumeDisabledReason?: string
  onEdit(id: string): void
  onPause(): void
}

export function QueuedMessageList({
  model,
}: {
  model: QueuedMessageListModel
}): ReactElement | null {
  if (!model.items.length) return null
  const blocked = model.pauseReason
    ? waitingForStop(model.items)
      ? '正在等待停止确认'
      : model.dispatchId
        ? '正在等待发送确认'
        : model.resumeDisabledReason
    : undefined
  return (
    <section className="agent-message-queue" aria-label="待发送消息">
      <div className="agent-message-queue-heading">
        <span role="status" aria-live="polite">
          待发送 · {model.items.length} 条{model.pauseReason ? ' · 已暂停' : ''}
        </span>
        <button
          type="button"
          disabled={Boolean(blocked)}
          title={blocked}
          onClick={model.pauseReason ? model.onResume : model.onPause}
        >
          {model.pauseReason ? '继续队列' : '暂停队列'}
        </button>
      </div>
      {model.pauseReason || model.waitReason ? (
        <p role="status">{model.pauseReason || model.waitReason}</p>
      ) : null}
      <ol>
        {model.items.map((item, index) => {
          const { text, target } = parseProductMessage(
            editableBoundText(item.content, model.conversationId ?? ''),
          )
          const { body, files } = parseMessageParts(text)
          const reason =
            model.resumeDisabledReason ||
            (model.dispatchId ? '正在等待上一条消息确认' : model.sendNow?.reason(item.id))
          return (
            <li key={item.id}>
              <span className="agent-message-queue-number">{index + 1}</span>
              <div className="agent-message-queue-content">
                <span title={body}>{body || (files.length ? '文本附件' : '图片消息')}</span>
                {files.length > 0 && <small>{files.length} 个文本附件</small>}
                {target && <small title={target.path}>{productTargetLabel(target)}</small>}
                {item.afterCancellation ? (
                  <small>
                    {item.afterCancellation.phase === 'waiting'
                      ? '停止后执行 · 等待停止确认'
                      : item.afterCancellation.phase === 'ready'
                        ? '停止已确认 · 即将执行'
                        : '切换未执行 · 请检查后继续'}
                  </small>
                ) : null}
                {model.dispatchId === item.id ? <small>正在发送</small> : null}
                {item.needsReview && <small>送达待核对</small>}
                {item.missingTerminal && <small>终端需重新挂载</small>}
                {item.pendingImages.length || item.missingImages ? (
                  <small>
                    {item.missingImages ? '图片需重新添加' : `${item.pendingImages.length} 张图片`}
                  </small>
                ) : null}
              </div>
              <div className="agent-message-queue-actions">
                {model.sendNow && !model.reply && (
                  <button
                    type="button"
                    className="agent-queue-send-now"
                    disabled={Boolean(reason)}
                    title={
                      reason ||
                      (model.sendNow.mayStop?.(item.id)
                        ? '立即发送这一条，可能会停止当前任务，其他消息保留并暂停'
                        : '只发送这一条，其他消息保持原顺序和暂停状态')
                    }
                    onClick={() => model.sendNow?.send(item.id)}
                  >
                    <IconSend size={14} />
                    立即发送
                  </button>
                )}
                {model.reply ? (
                  <button
                    type="button"
                    disabled={model.dispatchId === item.id || !model.reply.canReply(item.id)}
                    onClick={() => model.reply?.onReply(item.id)}
                    title="将这条文字作为当前提问的回复，收到确认后移出队列"
                  >
                    用此消息回复
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={model.dispatchId === item.id || !model.canEdit}
                  onClick={() => model.onEdit(item.id)}
                  title={
                    model.canEdit ? '移回输入框编辑，重新发送后排到队尾' : '请先处理输入框中的草稿'
                  }
                >
                  编辑
                </button>
                <button
                  type="button"
                  disabled={model.dispatchId === item.id}
                  onClick={() => model.onRemove(item.id)}
                >
                  删除
                </button>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
