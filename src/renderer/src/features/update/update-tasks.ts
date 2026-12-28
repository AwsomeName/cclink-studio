import type { UpdateInstallPreparation, UpdateRun } from '@shared/update'
import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import { globalWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useScheduledTaskStore } from '../scheduled-tasks/scheduled-task-store'
import { useAgentStore } from '../../stores/agent-store'
import { getWorkspaceOwnerRevision, getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import {
  createConversationRunController,
  waitForSendAcceptance,
} from '../agent-conversations/conversation-run-controller'

export type UpdateTask = {
  run: UpdateRun
  title: string
  owner: number
  createdAt?: number
  task?: ScheduledTaskSnapshot
  reason?: string
  state: '运行中' | '可重试停止' | '正在停止' | '已停止' | '已结束' | '未确认停止'
}

export type PanelPreparation = UpdateInstallPreparation & { tasks?: UpdateTask[] }

function conversation(run: UpdateRun) {
  const c = useAgentStore.getState().conversations[run.conversationId]
  const ref = c?.runtime.workspaceRef ?? globalWorkspaceRef()
  if (
    !c ||
    c.archivedAt != null ||
    ref.kind === 'remote' ||
    workspaceRefKey(ref) !== run.workspaceKey ||
    c.runtime.location !== 'local' ||
    c.remoteReview ||
    c.handoff?.switching ||
    c.activeRunId !== run.runId
  )
    return
  return c
}

function sameOwner(owner: number) {
  return !!getWorkspaceStateOwnerKey() && owner === getWorkspaceOwnerRevision()
}

async function bounded<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('核验超时')), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function describeTask(
  run: UpdateRun,
  owner = getWorkspaceOwnerRevision(),
): Promise<UpdateTask> {
  let task: ScheduledTaskSnapshot | undefined
  if (run.source === 'scheduled' && run.workspaceKey && sameOwner(owner)) {
    const path = run.workspaceKey
    const result = await bounded(window.cclinkStudio.scheduledTasks.inspect(path), 4000).catch(
      () => null,
    )
    if (result?.success)
      task = result.tasks.find(
        ({ definition, activation, latestRun: r }) =>
          r?.id === run.runId &&
          r.status === 'running' &&
          r.conversationId === run.conversationId &&
          r.taskId === definition.id &&
          r.workspaceId === activation.workspaceId &&
          r.workspaceRef.path === path &&
          activation.workspaceRef.path === path,
      )
  }
  const c = run.source !== 'scheduled' ? conversation(run) : undefined
  const reason =
    run.status === 'cancelling' && !run.canStop
      ? '等待停止确认，请稍后重新检查'
      : !run.canStop
        ? '无法单独停止，请在原任务中处理或等待结束'
        : !sameOwner(owner) || (!task && !c)
          ? '未核实任务归属，请重新检查'
          : undefined
  return {
    run,
    owner,
    task,
    createdAt: c?.createdAt,
    title: task?.definition.title || c?.title || run.conversationId,
    state: run.status === 'running' ? '运行中' : run.canStop && !reason ? '可重试停止' : '正在停止',
    reason,
  }
}

export async function preparePanel(): Promise<PanelPreparation> {
  const owner = getWorkspaceOwnerRevision()
  const preparation = await bounded(window.cclinkStudio.update.prepareInstall(), 15000)
  const runs = preparation.impacts.flatMap((i) => (i.run ? [i.run] : []))
  if (!runs.length) return preparation
  return { ...preparation, tasks: await Promise.all(runs.map((run) => describeTask(run, owner))) }
}

export function canStopTasks(p: PanelPreparation | null): boolean {
  return (
    !!p?.tasks?.length &&
    p.tasks.length === p.impacts.length &&
    p.tasks.every(
      (t) => t.run.canStop && !t.reason && (t.state === '运行中' || t.state === '可重试停止'),
    )
  )
}

function sameRun(
  a: UpdateRun,
  b: Pick<UpdateRun, 'conversationId' | 'runId' | 'workspaceKey' | 'startedAt'>,
) {
  return (
    a.conversationId === b.conversationId &&
    a.runId === b.runId &&
    a.workspaceKey === b.workspaceKey &&
    a.startedAt === b.startedAt
  )
}

function current(t: UpdateTask) {
  return (
    sameOwner(t.owner) &&
    (t.task ? true : t.createdAt != null && conversation(t.run)?.createdAt === t.createdAt)
  )
}

export async function viewUpdateTask(t: UpdateTask) {
  if (!sameOwner(t.owner)) throw Error('工作空间已变化，请重新检查')
  if (t.task && t.run.workspaceKey) {
    const { visitScheduledTask } = await import('../scheduled-tasks/visit-scheduled-task')
    if (!sameOwner(t.owner)) throw Error('工作空间已变化，请重新检查')
    return visitScheduledTask(t.run.workspaceKey, t.task)
  }
  const { visitConversation } = await import('../agent-conversations/visit-conversation')
  if (!sameOwner(t.owner)) throw Error('工作空间已变化，请重新检查')
  return visitConversation(t.run.conversationId, {
    workspaceKey: t.run.workspaceKey,
    runId: t.run.runId,
    createdAt: t.createdAt,
  })
}

async function readRun(run: UpdateRun) {
  const record = await window.cclinkStudio.agent.getRunStatus(run.conversationId, run.runId)
  if (!record || !sameRun(run, record)) throw Error('运行归属已变化')
  return record
}

function ended(status: string) {
  return status === 'cancelled' || status === 'succeeded' || status === 'failed'
}

// Recheck the whole selection before dispatching any cancellation. A disappeared run
// may be skipped only if the ledger confirms that exact occurrence has finished.
export async function verifySelection(rows: UpdateTask[], fresh: PanelPreparation) {
  if (fresh.impacts.length ? !canStopTasks(fresh) : !fresh.ok) return false
  const active = fresh.tasks ?? []
  if (
    !active.every((t) =>
      rows.some(
        (old) =>
          sameRun(old.run, t.run) &&
          old.run.source === t.run.source &&
          old.run.status === t.run.status &&
          old.owner === t.owner &&
          old.createdAt === t.createdAt &&
          old.task?.activation.workspaceId === t.task?.activation.workspaceId,
      ),
    )
  )
    return false
  const missing = rows.filter((t) => !active.some((a) => sameRun(t.run, a.run)))
  const settled = await bounded(
    Promise.all(missing.map(async (t) => ended((await readRun(t.run)).status))),
    4000,
  )
  return settled.every(Boolean) && rows.every((t) => sameOwner(t.owner)) && active.every(current)
}

async function stopOne(t: UpdateTask, signal: AbortSignal): Promise<UpdateTask['state']> {
  if (!current(t)) throw Error('任务已变化')
  const { conversationId, runId, workspaceKey } = t.run
  if (t.task && workspaceKey) {
    const run = await useScheduledTaskStore.getState().cancelRun(workspaceKey, runId)
    if (
      run.id !== runId ||
      run.conversationId !== conversationId ||
      run.workspaceId !== t.task.activation.workspaceId ||
      run.workspaceRef.path !== workspaceKey ||
      !['cancelled', 'completed', 'failed'].includes(run.status)
    )
      throw Error('定时任务未确认停止')
  } else {
    const result = await createConversationRunController({ conversationId }).abort()
    if (result.status !== 'accepted' && !ended((await readRun(t.run)).status))
      throw Error('停止被拒绝')
  }
  while (!signal.aborted && sameOwner(t.owner)) {
    const record = await readRun(t.run)
    if (signal.aborted || !sameOwner(t.owner)) break
    if (ended(record.status)) {
      if (!t.task && current(t)) useAgentStore.getState().applyRuntimeRunStatus(record)
      await waitForSendAcceptance(conversationId)
      return record.status === 'cancelled' ? '已停止' : '已结束'
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw Error('停止未确认')
}

export async function stopSelectedTasks(
  rows: UpdateTask[],
  progress: (tasks: UpdateTask[]) => void,
) {
  const tasks: UpdateTask[] = rows.map((t) => ({ ...t, state: '正在停止' }))
  progress([...tasks])
  await Promise.all(
    rows.map(async (t, i) => {
      const controller = new AbortController()
      try {
        const state = await bounded(stopOne(t, controller.signal), 12000)
        tasks[i] = { ...t, state }
      } catch {
        tasks[i] = { ...t, state: '未确认停止', reason: '请查看任务状态后重新检查' }
      } finally {
        controller.abort()
        progress([...tasks])
      }
    }),
  )
  return tasks.every((t) => t.state !== '未确认停止' && sameOwner(t.owner))
}
