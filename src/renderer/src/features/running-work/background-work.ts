import type { BrowserTaskRun } from '@shared/ipc/browser'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isOwnerConversationId } from '@shared/owner/profile'
import type { Affair } from '@shared/owner/affair'
import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import type { WebWork } from '@shared/background-work'
import type { AgentConversationState } from '../../stores/agent-store'

export type ProjectWork = {
  path: string
  tasks: ScheduledTaskSnapshot[]
  affairs: WebWork[]
  reason?: string
}
type Conversation = Pick<
  AgentConversationState,
  | 'id'
  | 'createdAt'
  | 'title'
  | 'hubSource'
  | 'lastRunId'
  | 'updatedAt'
  | 'runStatus'
  | 'loading'
  | 'archivedAt'
  | 'runtime'
>
type OwnerItem = {
  affair: Affair
  title: string
  path: string
  bot: string
  current: boolean
  notifyOutsideDesk: boolean
}
type Bot = { id: string; name: string; path: string; missing: boolean; updatedAt: number }
type Target =
  | { conversation: Conversation }
  | { task: ScheduledTaskSnapshot }
  | { web: ProjectWork['affairs'][number] }
  | { owner: Affair }
  | { repair: string }
export const labels = {
  pending: '待决',
  failed: '失败',
  running: '进行中',
  waiting: '等待外部结果',
  paused: '已暂停',
  idle: '未开始',
  unknown: '状态待核实',
}
export type Group = keyof typeof labels
export type WorkRow = {
  key: string
  group: Group
  title: string
  path: string
  bot?: string
  time: number
  failure?: string
  target: Target
}
export function conversationOccurrence(c: Conversation) {
  const ref = c.runtime.workspaceRef
  return JSON.stringify([
    c.id,
    ref ? workspaceRefKey(ref) : null,
    ref?.kind === 'remote' ? ref.path : null,
    c.hubSource,
    c.createdAt,
    c.lastRunId ?? c.updatedAt,
  ])
}
export function rememberFailure(previous: string[], key: string) {
  return [...previous.filter((id) => id !== key), key].slice(-200)
}
export function classifyWork(
  input: {
    conversations: Conversation[]
    browserTasks?: BrowserTaskRun[]
    accountWaits?: ReadonlySet<string>
    projects: ProjectWork[]
    owners: OwnerItem[]
    bots: Bot[]
  },
  ignored: readonly string[] = [],
) {
  const rows: WorkRow[] = []
  for (const { affair, title, path, bot, current, notifyOutsideDesk } of input.owners) {
    if (!current && notifyOutsideDesk)
      rows.push({
        key: 'owner:' + affair.id,
        group: 'pending',
        title,
        path,
        bot,
        time: affair.updated,
        target: { owner: affair },
      })
  }
  for (const bot of input.bots) {
    if (bot.missing)
      rows.push({
        key: 'bot:' + bot.id,
        group: 'pending',
        title: bot.name + ' 需修复归属',
        path: bot.path,
        bot: bot.name,
        time: bot.updatedAt,
        target: { repair: bot.id },
      })
  }
  const pages = new Map<string, BrowserTaskRun>()
  for (const task of input.browserTasks ?? []) {
    const ref = task.correlation
    if (ref?.agentRunId && !ref.affairId && (task.status === 'running' || task.status === 'paused'))
      pages.set(JSON.stringify([ref.workspaceKey, ref.conversationId, ref.agentRunId]), task)
  }
  for (const c of input.conversations) {
    if (c.archivedAt != null || isOwnerConversationId(c.id)) continue
    const failed = c.runStatus === 'failed' || c.runStatus === 'interrupted'
    if (!failed && !c.loading && !['starting', 'running', 'cancelling'].includes(c.runStatus ?? ''))
      continue
    const ref = c.runtime.workspaceRef
    const choosing =
      !failed &&
      ref?.kind === 'local' &&
      input.accountWaits?.has(JSON.stringify([ref.path, c.id, c.lastRunId]))
    const page =
      !failed && ref?.kind === 'local'
        ? pages.get(JSON.stringify([ref.path, c.id, c.lastRunId]))
        : undefined
    const paused = page?.status === 'paused'
    const key = 'conversation:' + c.id
    rows.push({
      key,
      group: failed
        ? 'failed'
        : choosing
          ? 'pending'
          : paused
            ? page.takeoverReason
              ? 'pending'
              : 'paused'
            : 'running',
      title: choosing
        ? c.title + ' · 请选择网站账号'
        : page
          ? c.title +
            (paused ? (page.takeoverReason ? ' · 网页待处理' : ' · 网页已暂停') : ' · 正在操作网页')
          : c.title,
      path: c.hubSource ? '项目管理' : ref && ref.kind !== 'global' ? ref.path : '未归档',
      time: c.updatedAt,
      failure: failed ? conversationOccurrence(c) : undefined,
      target: { conversation: c },
    })
  }
  for (const { path, tasks, affairs } of input.projects) {
    for (const task of tasks) {
      const run = task.latestRun
      if (!run || run.handledAt) continue
      const failed = run.status === 'failed' || run.status === 'interrupted'
      if (!failed && run.status !== 'queued' && run.status !== 'running') continue
      rows.push({
        key: JSON.stringify(['task', path, task.definition.id]),
        group: failed ? 'failed' : 'running',
        title: task.definition.title,
        path,
        time: run.finishedAt ?? run.startedAt ?? run.createdAt,
        failure: failed ? JSON.stringify(['run', run.workspaceId, run.id]) : undefined,
        target: { task },
      })
    }
    for (const web of affairs) {
      if (web.archivedAt) continue
      const group =
        web.status === 'needs-attention'
          ? 'pending'
          : web.status === 'failed'
            ? 'failed'
            : web.status === 'paused'
              ? 'paused'
              : web.status === 'waiting-external'
                ? 'waiting'
                : web.status === 'active'
                  ? web.live
                    ? 'running'
                    : web.blocked || web.started || web.live === undefined
                      ? 'unknown'
                      : 'idle'
                  : null
      if (!group) continue
      rows.push({
        key: 'web:' + web.id,
        group,
        title: web.title,
        path,
        time: Date.parse(web.updatedAt),
        failure: group === 'failed' ? JSON.stringify(['web', web.id, web.updatedAt]) : undefined,
        target: { web },
      })
    }
  }
  const rank = { pending: 0, failed: 1, running: 2, waiting: 3, paused: 4, idle: 5, unknown: 6 }
  return rows
    .filter((row) => !row.failure || !ignored.includes(row.failure))
    .sort((a, b) => rank[a.group] - rank[b.group] || b.time - a.time)
}
