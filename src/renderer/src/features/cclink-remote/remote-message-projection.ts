import { editableRemoteText } from '../agent-conversations/bound-tab-context'
import type { CclinkRemoteMessage } from '@shared/cclink-runtime'
import type { AgentMessage } from '../../types'

export function toUnifiedRemoteMessage(
  message: Exclude<CclinkRemoteMessage, { type: 'userQuestion' }>,
  scope?: string,
): AgentMessage {
  if (message.type === 'agentTool') {
    const stateLabels = {
      pending: '等待执行',
      executing: '正在执行',
      completed: '执行完成',
      failed: '执行失败',
      denied: '已拒绝',
    } as const
    const result =
      message.tool.error ||
      message.tool.output ||
      (message.tool.state === 'completed' ||
      message.tool.state === 'failed' ||
      message.tool.state === 'denied'
        ? stateLabels[message.tool.state]
        : null)
    return {
      id: message.id,
      role: 'assistant',
      timestamp: message.timestamp,
      rawText: `${message.tool.name}${result ? `\n${result}` : ''}`,
      isStreaming: message.tool.state === 'pending' || message.tool.state === 'executing',
      content: [
        {
          type: 'tool_use',
          id: message.tool.id,
          name: message.tool.name,
          input: message.tool.input ?? {},
        },
        ...(result
          ? [
              {
                type: 'tool_result' as const,
                tool_use_id: message.tool.id,
                content: result,
                is_error: message.tool.state === 'failed' || message.tool.state === 'denied',
              },
            ]
          : []),
      ],
    }
  }
  const text =
    message.type === 'user' ? editableRemoteText(message.content, scope) : message.content
  return {
    id: message.id,
    role: message.type === 'agentText' ? 'assistant' : message.type,
    timestamp: message.timestamp,
    rawText: text,
    content: [{ type: 'text', text }],
    ...(message.type === 'user' && message.images?.length
      ? {
          resources: message.images.map((sourceUrl, index) => ({
            id: `${message.id}:image:${index + 1}`,
            kind: 'image' as const,
            label: `图片 ${index + 1}`,
            detail: sourceUrl,
            ref: { type: 'image' as const, sourceUrl },
          })),
        }
      : {}),
  }
}
