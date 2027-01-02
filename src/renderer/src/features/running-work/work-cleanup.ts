import { fixedSpaceRefs, isFixedSpacePath } from '@shared/fixed-spaces'
import { create } from 'zustand'
import { isOwnerConversationId } from '@shared/legacy-owner'
import {
  taskNeedsCleanup,
  webNeedsCleanup,
  type BackgroundWorkRequest,
} from '@shared/background-work'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { conversationOccurrence } from './background-work'
import {
  captureProjectOpening,
  recentClosedWorkspaces,
  useOpenProjectsStore,
} from '../../stores/open-projects-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { getWorkspaceStateOwnerKey, getWorkspaceOwnerRevision } from '../../utils/workspace-state'
import { conversationNeedsAttention } from '../agent-conversations/project-activity'
import { readProjectWork } from './use-project-work'

export type CleanupRequest = {
  path?: string
  disableOnly: boolean
  resolve: (completed: boolean) => void
}
// One acknowledged occurrence per conversation, separate from the transient 200-entry Ignore list.
const handledPreference = 'cclink.background-work.handled-conversations.v1'
function readHandled(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(handledPreference) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value))
      return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string'))
  } catch {
    /* Preferences may be unavailable in an isolated window. */
  }
  return {}
}
export const useCleanupStore = create<{
  request: CleanupRequest | null
  handled: Record<string, string>
}>(() => ({ request: null, handled: readHandled() }))
export function wasHandled(c: AgentConversationState, handled: Record<string, string>) {
  return (
    !c.activeRunId &&
    !c.loading &&
    ['failed', 'interrupted'].includes(c.runStatus ?? '') &&
    (handled[c.id] === conversationOccurrence(c) ||
      handled[c.id] === JSON.stringify([c.runtime.workspaceRef, c.lastRunId ?? c.updatedAt]))
  )
}
export function requestWorkCleanup(path?: string, disableOnly = false) {
  if (useCleanupStore.getState().request) return Promise.resolve(false)
  return new Promise<boolean>((resolve) =>
    useCleanupStore.setState({ request: { path, disableOnly, resolve } }),
  )
}
export function localConversations(path: string) {
  return Object.values(useAgentStore.getState().conversations).filter((c) => {
    const ref = c.runtime.workspaceRef
    return (
      ref?.kind === 'local' &&
      ref.path === path &&
      !isOwnerConversationId(c.id) &&
      !wasHandled(c, useCleanupStore.getState().handled) &&
      conversationNeedsAttention(c)
    )
  })
}
function checkOpen(path: string, closed: boolean) {
  const fixed = useFixedSpacesStore.getState().spaces
  if (isFixedSpacePath(fixed, path)) throw Error('固定空间不能批量清理')
  if (useOpenProjectsStore.getState().openProjectPaths.includes(path) === closed)
    throw Error('项目打开状态已变化，请重新检查')
}
export async function listCleanupRoots(request: CleanupRequest) {
  const known = await window.cclinkStudio.workspaceState.listLocalWorkspaces(
    getWorkspaceStateOwnerKey(),
  )
  // Closing an open project uses the same preview, without the closed-list filter.
  if (request.path) {
    const entry = known.find((w) => w.workspacePath === request.path)
    return entry
      ? [{ path: entry.workspacePath, workspaceId: entry.projectId, count: 0, reason: undefined }]
      : []
  }
  const fixed = useFixedSpacesStore.getState().spaces
  const excluded = new Set([
    ...useOpenProjectsStore.getState().openProjectPaths,
    ...fixedSpaceRefs(fixed).map((ref) => ref.workspacePath),
  ])
  const candidates = known.filter((w) => !excluded.has(w.workspacePath))
  const work = await Promise.all(candidates.map((w) => readProjectWork(w.workspacePath)))
  const recent = recentClosedWorkspaces()
  return candidates
    .flatMap(({ workspacePath: path, projectId }, index) => {
      const project = work[index]
      const count =
        (project?.tasks.filter(taskNeedsCleanup).length ?? 0) +
        (project?.affairs.filter(webNeedsCleanup).length ?? 0) +
        localConversations(path).length
      const reason = !project ? '目录暂不可用' : project.reason
      if (!count && !reason && !Object.hasOwn(recent, path)) return []
      return [{ path, workspaceId: projectId, count, reason }]
    })
    .sort((a, b) => b.count - a.count || (recent[b.path] ?? 0) - (recent[a.path] ?? 0))
}

export type CleanupRoot = Awaited<ReturnType<typeof listCleanupRoots>>[number]
type AgentItem = { id: string; runId?: string | null; occurrence: string; createdAt: number }
export type CleanupRow = {
  assertSource: () => void
  key: string
  title: string
  description: string
  blocked?: string
  command: Exclude<BackgroundWorkRequest, { action: 'summary' }>
  agent?: AgentItem
}
export async function previewCleanup(root: CleanupRoot, request: CleanupRequest) {
  const { path, workspaceId } = root
  const closed = !request.path
  checkOpen(path, closed)
  if (!workspaceId) throw Error('请先核验原目录身份，未更改任何工作')
  const scope = { path, workspaceId, closed }
  const owner = getWorkspaceOwnerRevision()
  const sameOpening = captureProjectOpening(path, closed ? 'closed' : 'open')
  const assertSource = () => {
    if (owner !== getWorkspaceOwnerRevision() || !sameOpening())
      throw Error('项目或用户已变化，请重新检查')
    checkOpen(path, closed)
  }
  const api = window.cclinkStudio
  const [web, tasks] = await Promise.all([
    api.workspaceState.backgroundWork({ ...scope, action: 'inspect' }),
    api.scheduledTasks.inspect(path).catch(() => null),
  ])
  if (!web.success) throw Error(web.error)
  assertSource()
  const rows: Omit<CleanupRow, 'assertSource'>[] = []
  const history: string[] = []
  const warnings: string[] = []
  if (!tasks?.success) warnings.push(tasks?.error?.message ?? '暂时读不到定时任务')
  if (tasks?.issues?.length) warnings.push('部分任务定义无法读取，未列出的任务保持原样。')
  for (const task of tasks?.tasks ?? []) {
    const { activation, definition, latestRun: run } = task
    if (run?.handledAt) history.push(definition.title + ' · 已处理上次失败，运行历史保留')
    if (request.disableOnly ? !activation.enabled : !taskNeedsCleanup(task)) continue
    const failed = run && !run.handledAt && ['failed', 'interrupted'].includes(run.status)
    const live = run && ['queued', 'running'].includes(run.status)
    const actions = [
      activation.enabled ? '停用本机计划' : '已停用',
      request.disableOnly
        ? '保留已有记录'
        : live
          ? '停止本次运行'
          : failed
            ? '清除这次失败提醒'
            : '',
    ].filter(Boolean)
    rows.push({
      key: 'task:' + definition.id,
      title: definition.title,
      description: '定时任务 · ' + actions.join('，'),
      blocked:
        activation.workspaceId !== workspaceId ||
        activation.workspaceRef.path !== path ||
        (run && run.workspaceId !== workspaceId)
          ? '任务归属不一致，请核验目录'
          : undefined,
      command: {
        ...scope,
        action: 'stop-task',
        id: definition.id,
        revision: definition.revision,
        digest: definition.executionDigest,
        enabled: activation.enabled,
        runId: run?.id ?? null,
        status: run?.status ?? null,
        clearFailure: !request.disableOnly,
      },
    })
  }
  if (!request.disableOnly) {
    if (!web.affairs) warnings.push('网页事务服务暂不可用')
    for (const item of web.affairs ?? []) {
      if (item.archivedAt)
        history.push(
          item.title +
            ' · 已归档 ' +
            new Date(item.archivedAt).toLocaleString() +
            (item.evidence ? ' · ' + item.evidence : ''),
        )
      if (!webNeedsCleanup(item)) continue
      const status = {
        active: item.live ? '执行中' : item.started ? '状态待核实' : '未开始',
        paused: '已暂停',
        'waiting-external': '等待外部结果',
        failed: '失败',
        'needs-attention': item.reviewLabel ?? '待处理',
        draft: '草稿',
        completed: '已完成',
        cancelled: '已取消',
      }[item.status]
      rows.push({
        key: 'web:' + item.id,
        title: item.title,
        blocked: item.blocked,
        description:
          (item.kind === 'article-publishing' ? '文章发布' : '网页事务') +
          ' · ' +
          status +
          (item.blocked ? '' : '，停止后续自动操作并归档'),
        command: { ...scope, action: 'archive', id: item.id, updatedAt: item.updatedAt },
      })
    }
    for (const c of localConversations(path)) {
      rows.push({
        key: 'agent:' + c.id,
        title: c.title,
        description:
          '本机会话 · ' +
          (c.activeRunId ? '停止本次运行，确认结束后归档' : '只清除这次失败提醒，保留会话'),
        blocked: c.queuedMessages?.length
          ? '请先处理会话中的待发消息'
          : !c.activeRunId && (c.loading || !['failed', 'interrupted'].includes(c.runStatus ?? ''))
            ? '等待取得运行状态'
            : undefined,
        command: { ...scope, action: 'check' },
        agent: {
          id: c.id,
          runId: c.activeRunId,
          createdAt: c.createdAt,
          occurrence: conversationOccurrence(c),
        },
      })
    }
  }
  return { rows: rows.map((row) => ({ ...row, assertSource })), history, warnings }
}

export async function applyCleanup(row: CleanupRow, options?: { keepConversation?: boolean }) {
  const { command, agent } = row
  if (row.blocked) throw Error(row.blocked)
  row.assertSource()
  const result = await window.cclinkStudio.workspaceState.backgroundWork(command)
  if (!result.success) throw Error(result.error)
  if (!agent) return
  const current = () => {
    row.assertSource()
    const live = useAgentStore.getState().conversations[agent.id]
    const ref = live?.runtime.workspaceRef
    if (
      !live ||
      live.createdAt !== agent.createdAt ||
      live.archivedAt != null ||
      ref?.kind !== 'local' ||
      ref.path !== command.path
    )
      throw Error('会话已变化，请重新检查')
    return live
  }
  const selected = current()
  if (
    !localConversations(command.path).includes(selected) ||
    selected.activeRunId !== agent.runId ||
    (!agent.runId && conversationOccurrence(selected) !== agent.occurrence) ||
    selected.queuedMessages?.length
  )
    throw Error('会话已变化，请重新检查')
  if (!agent.runId) {
    if (selected.loading || !['failed', 'interrupted'].includes(selected.runStatus ?? ''))
      throw Error('会话状态已变化，请重新检查')
    const handled = {
      ...useCleanupStore.getState().handled,
      [agent.id]: agent.occurrence,
    }
    localStorage.setItem(handledPreference, JSON.stringify(handled))
    useCleanupStore.setState({ handled })
    return
  }
  const { createConversationRunController } =
    await import('../agent-conversations/conversation-run-controller')
  const before = await window.cclinkStudio.agent.getRunStatus(agent.id, agent.runId)
  if (before?.workspaceKey !== command.path || current().activeRunId !== agent.runId)
    throw Error('运行归属或状态已变化，请重新检查')
  const abortResult = await createConversationRunController({ conversationId: agent.id }).abort()
  if (abortResult.status !== 'accepted') throw Error('停止未确认，已保留会话')
  for (let i = 0; i < 30 && current().activeRunId === agent.runId; i++) {
    const record = await window.cclinkStudio.agent.getRunStatus(agent.id, agent.runId)
    if (!record || record.workspaceKey !== command.path) break
    if (record.status === 'cancelled' && current().activeRunId === agent.runId) {
      useAgentStore.getState().applyRuntimeRunStatus(record)
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const settled = current()
  if (
    settled.activeRunId ||
    settled.loading ||
    settled.lastRunId !== agent.runId ||
    settled.runStatus !== 'cancelled'
  )
    throw Error('正在确认停止，稍后请重新检查')
  if (settled.queuedMessages?.length) throw Error('会话已变化，请重新检查')
  if (!options?.keepConversation) await useAgentStore.getState().archiveConversation(agent.id)
}
