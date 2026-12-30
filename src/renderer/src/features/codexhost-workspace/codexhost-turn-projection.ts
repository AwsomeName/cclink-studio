import { editableRemoteText } from '../agent-conversations/bound-tab-context'
import type { CodexHostItemView, CodexHostTurnView } from '@shared/codexhost-session'
import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'
import type { AgentMessage } from '../../types'
import { editMessageBody } from '@shared/message-parts'

const TURN_TEXT: Record<CodexHostTurnView['state'], string> = {
  running: '执行中',
  'running-elsewhere': '可能正在另一端执行',
  'waiting-question': '待回答',
  'waiting-approval': '待审批',
  stopping: '正在停止',
  completed: '已完成',
  interrupted: '已中断',
  failed: '执行失败',
  unknown: '结果未知',
}

const INTERRUPT_TEXT = {
  stopped: '已中断（手动停止）',
  denied: '已中断（拒绝审批终止本轮）',
  'host-restart': '已中断（CodexHost 重启）',
} as const

const ITEM_STATUS_TEXT: Record<string, string> = {
  inProgress: '执行中',
  completed: '完成',
  failed: '失败',
  declined: '已拒绝',
  cancelled: '已取消',
  interrupted: '已中断',
}
const itemStatus = (status: string): string => ITEM_STATUS_TEXT[status] ?? status

export const ACTIVE_CODEXHOST_TURN_STATES = new Set([
  'running',
  'waiting-question',
  'waiting-approval',
  'stopping',
])

const QUIET_STATES = new Set(['completed', 'waiting-question', 'waiting-approval'])

/** All projected assistant groups, with a separate anchor for navigation and creation. */
export type TurnReplies = { ids: string[]; anchor?: string }

/**
 * Turns become the same message stream the local panel renders: each user prompt is a message,
 * steps folded into one「执行过程」group, and only an ending worth knowing gets a status line.
 */
export function projectTurns(
  turns: CodexHostTurnView[],
  conversationId: string,
  workspaceKey: string | null,
  synced?: string[],
  replies?: Map<string, TurnReplies>,
  scope?: string,
): AgentPanelTimelineItem[] {
  const timeline: AgentPanelTimelineItem[] = []
  for (const [index, turn] of turns.entries()) {
    if (turns[index - 1]?.summaryOnly && !turn.summaryOnly) timeline.push(summaryNotice(turn.id))
    const running =
      ACTIVE_CODEXHOST_TURN_STATES.has(turn.state) || turn.state === 'running-elsewhere'
    let reply: AgentMessage | undefined
    const ids: string[] | undefined = replies ? [] : undefined
    const push = (message: AgentMessage): AgentMessage => {
      if (message.role === 'assistant') ids?.push(message.id)
      timeline.push({
        kind: 'message',
        detached: true,
        id: message.id,
        conversationId,
        workspaceKey,
        message,
      })
      return message
    }
    for (const item of turn.items) {
      const id = JSON.stringify([turn.id, item.id])
      if (item.kind === 'user') {
        const text = editableRemoteText(item.text, scope)
        reply = undefined
        const resources = item.imageAssetIds?.map((imageAssetId, index) => ({
          id: id + ':image:' + index,
          kind: 'image' as const,
          label: '图片 ' + (index + 1),
          ref: { type: 'image' as const, imageAssetId: imageAssetId ?? undefined },
        }))
        const unavailable = (item.images ?? 0) - (resources?.length ?? 0)
        push({
          ...(resources?.length ? { resources } : {}),
          id,
          role: 'user',
          timestamp: turn.startedAt ?? 0,
          content: [
            {
              type: 'text',
              text: editMessageBody(
                text,
                (body) =>
                  (synced?.includes(id) ? '同步追加 · ' : '') +
                  body +
                  (unavailable > 0
                    ? (body ? '\n\n' : '') + unavailable + ' 张图片不可用，远端未返回可预览的图片'
                    : ''),
              ),
            },
          ],
          // What the user typed: copying and the ↑ history must not pick up our own marks.
          rawText: text,
        })
        continue
      }
      reply ??= push({
        id,
        role: 'assistant',
        timestamp: turn.startedAt ?? 0,
        content: [],
        rawText: '',
      })
      if (item.kind === 'assistant') {
        reply.content.push({ type: 'text', text: item.text })
        reply.rawText += (reply.rawText ? '\n\n' : '') + item.text
      } else if (item.kind === 'reasoning') {
        reply.content.push({ type: 'thinking', thinking: item.text })
      } else {
        reply.content.push(...projectStep(id, item, running && item === turn.items.at(-1)))
      }
    }
    if (ids?.length)
      replies?.set(turn.id, {
        ids,
        anchor: reply?.rawText.trim() && turn.state === 'completed' ? reply.id : undefined,
      })
    if (running && reply && timeline.at(-1)?.id === reply.id) reply.isStreaming = true
    if (QUIET_STATES.has(turn.state) || turn.state === 'running') continue
    timeline.push({
      kind: 'status',
      id: 'turn:' + turn.id,
      label:
        turn.state === 'interrupted' && turn.interruptReason
          ? INTERRUPT_TEXT[turn.interruptReason]
          : TURN_TEXT[turn.state],
      detail:
        turn.state === 'unknown'
          ? '本轮已结束，但无法确认结果，请先检查项目文件改动后再继续。'
          : turn.error,
    })
  }
  if (turns.at(-1)?.summaryOnly) timeline.push(summaryNotice('end'))
  return timeline
}

/** Stands below the turns that were too large to read in full. */
function summaryNotice(id: string): AgentPanelTimelineItem {
  return {
    kind: 'status',
    id: 'summary:' + id,
    label: '以上内容较多，已精简：执行过程和部分追加提问未显示',
  }
}

const ENDED_STEP = new Set(['completed', 'failed', 'declined', 'cancelled', 'interrupted'])

function projectStep(
  id: string,
  item: Extract<CodexHostItemView, { kind: 'command' | 'file-change' | 'other' }>,
  pending: boolean,
): AgentMessage['content'] {
  // Some steps report no status: they are over once the AI has moved on.
  const status = item.status || (pending ? 'inProgress' : 'completed')
  const exitCode =
    item.kind === 'command' && item.exitCode !== undefined ? ' · 退出码 ' + item.exitCode : ''
  const output = item.kind === 'command' && item.output ? '\n' + item.output : ''
  const use = {
    type: 'tool_use' as const,
    id,
    name:
      item.kind === 'command' ? '执行命令' : item.kind === 'file-change' ? '修改文件' : item.label,
    input: {
      ...(item.kind === 'command'
        ? { command: item.command }
        : item.kind === 'file-change'
          ? { paths: item.paths }
          : item.detail
            ? { 内容: item.detail }
            : {}),
      // Output so far; once the step ends it belongs to the result.
      ...(!ENDED_STEP.has(status) && output ? { 输出: output.trim() } : {}),
    },
  }
  if (!ENDED_STEP.has(status)) return [use]
  return [
    use,
    {
      type: 'tool_result',
      tool_use_id: id,
      content: itemStatus(status) + exitCode + output,
      is_error: status !== 'completed',
    },
  ]
}
