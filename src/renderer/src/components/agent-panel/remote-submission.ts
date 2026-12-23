import type { AgentPanelTimelineItem } from './agent-panel-view'

/** A display-only row. Never add it to remote history or infer a running turn from it. */
export function remoteSubmission(
  conversationId: string,
  workspaceKey: string | null,
  id: string,
  text: string,
  images: number,
  accepted = false,
): AgentPanelTimelineItem {
  const label = accepted ? '已接收，正在同步' : '发送中'
  const body = [text, images ? '🖼 ' + images + ' 张图片' : ''].filter(Boolean).join('\n\n')
  return {
    kind: 'message',
    detached: true,
    id,
    conversationId,
    workspaceKey,
    message: {
      id,
      role: 'user',
      timestamp: 0,
      content: [{ type: 'text', text: label + ' · ' + body }],
      rawText: text,
    },
  }
}
