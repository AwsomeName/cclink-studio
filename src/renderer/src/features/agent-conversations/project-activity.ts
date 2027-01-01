import { ordinaryAgentChat } from '@shared/agent-handoff'
import type { AgentConversationState } from '../../stores/agent-store'
import { conversationBusyStatus, unseenCompletionAt } from './conversation-state'

export interface ProjectActivityItem {
  workspaceKey: string
  running: boolean
  waiting: boolean
  unread: boolean
  primary: boolean
}

export interface ProjectActivity {
  unread: number
  running: number
  waiting: number
}

export function summarizeProjectActivity(items: Iterable<ProjectActivityItem>) {
  const totals = new Map<string, ProjectActivity>()
  for (const { workspaceKey, running, waiting, unread, primary } of items) {
    if (!running && !waiting && !(unread && primary)) continue
    const total = totals.get(workspaceKey) ?? { unread: 0, running: 0, waiting: 0 }
    if (primary && unread) total.unread++
    if (running || waiting) total.running++
    if (waiting) total.waiting++
    totals.set(workspaceKey, total)
  }
  return totals
}

export function projectStatusDot(activity: ProjectActivity | undefined, affairPending: boolean) {
  if (affairPending || activity?.unread) return 'unread'
  return activity?.running ? 'running' : null
}

export function projectStatusTitle(
  name: string,
  activity: ProjectActivity | undefined,
  affairPending: boolean,
) {
  const parts = [name]
  if (activity?.unread) parts.push(activity.unread + ' 个原生主会话待查看')
  if (activity?.running)
    parts.push(
      activity.running +
        ' 个会话运行中' +
        (activity.waiting ? '（其中 ' + activity.waiting + ' 个待确认）' : ''),
    )
  if (affairPending) parts.push('有项目事务待处理')
  return parts.join(' · ')
}

export function* localProjectActivity(
  conversations: Record<string, AgentConversationState>,
  pending: Parameters<typeof conversationBusyStatus>[1] = [],
  hubPath?: string,
  hubSource?: string,
): Generator<ProjectActivityItem> {
  for (const chat of Object.values(conversations)) {
    const ref = chat.runtime.workspaceRef
    if (chat.archivedAt || ref?.kind !== 'local') continue
    const waiting = conversationBusyStatus(chat, pending) === '待确认'
    // The close dialog counts only runs, independently of panel selection and read state.
    const running =
      chat.loading || ['starting', 'running', 'cancelling'].includes(chat.runStatus ?? '')
    const unread =
      !!unseenCompletionAt(chat) &&
      ordinaryAgentChat(chat.id) &&
      (ref.path !== hubPath || (chat.hubSource ?? null) === (hubSource ?? null))
    if (running || waiting || unread)
      yield {
        workspaceKey: ref.path,
        running: running || waiting,
        waiting,
        unread,
        primary: !chat.delegationParentId && !chat.branch,
      }
  }
}

export function getRunningProjectCounts(conversations: Record<string, AgentConversationState>) {
  const counts = new Map<string, number>()
  for (const [key, value] of summarizeProjectActivity(localProjectActivity(conversations))) {
    if (value.running) counts.set(key, value.running)
  }
  return counts
}

/** Pending work includes failed/interrupted runs without misreporting them as running. */
export function conversationNeedsAttention(conversation: AgentConversationState): boolean {
  return (
    !conversation.archivedAt &&
    (conversation.loading ||
      ['starting', 'running', 'cancelling', 'interrupted', 'failed'].includes(
        conversation.runStatus ?? '',
      ))
  )
}
