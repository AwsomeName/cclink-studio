import type { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import type {
  ScheduledTaskRun,
  ScheduledTaskSnapshot,
} from '../../shared/scheduled-task/scheduled-task-types'
import {
  parseSaveScheduledTaskInput,
  parseScheduledTaskSchedule,
} from '../../shared/scheduled-task/scheduled-task-schema'
import { affairClockId } from '../../shared/scheduled-task/project-affair-clock'
import { computeScheduledTaskExecutionDigest } from '../scheduled-task/scheduled-task-definition-digest'
import {
  longtermSchedule,
  describeLongtermSchedule,
  type LongtermSchedule,
} from '../../shared/work-task/longterm-task-file'
import type {
  AffairPeriod,
  AffairRound,
  ProjectAffairSnapshot,
} from '../../shared/work-task/project-affair'
import type { Loaded, Checkpoint } from './project-affair-journal'
import { createHash } from 'node:crypto'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'

export type PeriodScheduler = Pick<
  ScheduledTaskService,
  'save' | 'runNow' | 'setEnabled' | 'get' | 'registerAffairRunner' | 'onChanged'
>
export function periodText(schedule: LongtermSchedule) {
  return '## 周期\n\n' + describeLongtermSchedule(schedule) + ' · ' + schedule.timezone + '\n\n'
}
export function parsePeriod(plan: string) {
  const parts = plan.split(/^## 周期[ \t]*\r?$/gm)
  if (parts.length === 1) return
  const line = parts[1].split(/^#{1,2}\s/m)[0].trim()
  const m =
    /^(每天|工作日|每周[一二三四五六日](?:、周[一二三四五六日])*) (\d\d:\d\d) · (\S+)$/.exec(line)
  if (parts.length !== 2 || !m) throw Error('周期格式示例：每周一 09:00 · Asia/Shanghai')
  const when = { time: m[2], timezone: m[3] }
  return longtermSchedule.parse(
    parseScheduledTaskSchedule(
      m[1] === '每天'
        ? { ...when, kind: 'daily' }
        : m[1] === '工作日'
          ? { ...when, kind: 'weekdays' }
          : {
              ...when,
              kind: 'weekly',
              weekdays: m[1]
                .slice(1)
                .split('、')
                .map((day) => '日一二三四五六'.indexOf(day[1])),
            },
    ),
  )
}
export interface RoundRecord {
  number: number
  key: string
  trigger: ScheduledTaskRun['trigger']
  time: number
  lastDue: number
  history: AffairRound[]
  issue?: string
}
export function summary(state: Checkpoint): AffairRound {
  const round = state.round!
  return {
    number: round.number,
    trigger: round.trigger,
    time: round.time,
    status:
      state.phase === 'done'
        ? 'done'
        : state.phase === 'decision'
          ? 'decision'
          : state.phase === 'pause'
            ? 'paused'
            : 'active',
    message: (round.issue ?? state.message).slice(0, 180),
    output: state.output?.key,
  }
}
export function startRound(run: ScheduledTaskRun, state?: Checkpoint): RoundRecord {
  const prior = state?.round
  return {
    number: (prior?.number ?? 0) + 1,
    key: createHash('sha256').update(run.occurrenceKey).digest('hex'),
    trigger: run.trigger,
    time: run.scheduledFor ?? run.createdAt,
    lastDue: run.scheduledFor ?? prior?.lastDue ?? 0,
    history: prior && state ? [summary(state), ...prior.history].slice(0, 29) : [],
  }
}
export const triggerLabel = { manual: '手动试跑', scheduled: '定时触发', 'catch-up': '启动补跑' }
export function registration(
  root: string,
  task: ProjectAffairSnapshot,
  schedule: LongtermSchedule,
  names: string[],
) {
  const identity = workspaceDirectoryIdentity(root, { allowAlias: true })
  if (!identity) throw Error('原项目已变化')
  // Authorize the named local sources across rounds, never future additions.
  const grant = createHash('sha256')
    .update(JSON.stringify([identity, task.id, task.title, task.goal, task.hash, names]))
    .digest('hex')
  const dir = task.relativePath.slice(0, -'事务.md'.length)
  const input = parseSaveScheduledTaskInput({
    workspacePath: root,
    title: '交办 · ' + task.title,
    instruction: '项目交办 · ' + task.id + ' · ' + grant,
    schedule,
    resources: [{ kind: 'workspace' }, { kind: 'file', path: task.relativePath }],
    outputPolicy: {
      directory: dir + '轮次',
      fileNameTemplate: '{date}-{time}.md',
      mode: 'create-only',
    },
    definitionSource: 'local',
    enable: false,
  })
  const id = affairClockId(task.id)
  return { input, id, digest: computeScheduledTaskExecutionDigest({ ...input, id }) }
}
async function getClock(scheduler: PeriodScheduler, root: string, id: string) {
  const result = await scheduler.get(root, id)
  if (!result.success && result.error?.code !== 'SCHEDULED_TASK_NOT_FOUND')
    throw Error(result.error?.message ?? '定时服务不可用')
  return result.task
}
function busy(task?: ScheduledTaskSnapshot) {
  return task?.latestRun?.status === 'queued' || task?.latestRun?.status === 'running'
}
export async function configurePeriod(
  scheduler: PeriodScheduler,
  root: string,
  loaded: Loaded,
  action: 'trial' | 'enable',
) {
  const { task, schedule } = loaded
  const id = affairClockId(task.id)
  if (!schedule || loaded.code) throw Error('请先保存周期调研方案')
  const config = registration(
    root,
    task,
    schedule,
    loaded.sources.map((s) => s.name),
  )
  const prior = await getClock(scheduler, root, id)
  if (busy(prior)) throw Error('已有一轮在队列中或正在执行')
  const old = prior?.definition
  if (old && old.source !== 'local') throw Error('周期登记与本机定义冲突')
  if (
    !old ||
    old.executionDigest !== config.digest ||
    (action === 'enable' && !prior.activation.enabled)
  ) {
    const result = await scheduler.save(
      {
        ...config.input,
        enable: action === 'enable',
        ...(old
          ? {
              taskId: id,
              expectedRevision: old.revision,
              expectedExecutionDigest: old.executionDigest,
            }
          : {}),
      },
      id,
    )
    if (!result.success || result.task?.definition.executionDigest !== config.digest)
      throw Error(result.error?.message ?? '周期登记失败')
  }
  if (action === 'trial') {
    const result = await scheduler.runNow({ workspacePath: root, taskId: id }, config.digest)
    if (!result.success) throw Error(result.error?.message ?? '试跑未开始')
  }
}
export function periodDetails(input: Loaded): AffairPeriod | undefined {
  if (!input.schedule) return
  const state = input.state
  const round = state?.round
  return {
    schedule: input.schedule,
    enabled: false,
    nextRunAt: null,
    issue: round?.issue,
    round: round?.number,
    rounds: state && round ? [summary(state), ...round.history] : [],
  }
}
export async function projectClock(
  scheduler: PeriodScheduler,
  root: string,
  task: ProjectAffairSnapshot,
) {
  const run = task.execution
  const period = run?.period
  if (!run || !period) return task
  try {
    const clock = await getClock(scheduler, root, affairClockId(task.id))
    if (clock) {
      period.enabled = clock.activation.enabled
      period.nextRunAt = clock.activation.nextRunAt
      period.pending = busy(clock)
      period.changed =
        clock.definition.executionDigest !==
          registration(root, task, period.schedule, run.sources).digest ||
        !!clock.activation.suspensionReason
      if (period.changed && run.status !== 'running') {
        run.status = 'decision'
        run.message = '方案、时间或资料范围已变，确认新版本后才能继续定时执行。'
      }
      const last = clock.latestRun
      if (last) period.latest = last.currentStep + (last.error ? ' · ' + last.error.message : '')
    }
  } catch (e) {
    run.blocked = e instanceof Error ? e.message : '定时服务不可用'
  }
  return task
}
