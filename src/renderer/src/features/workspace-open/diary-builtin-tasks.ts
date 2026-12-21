import type {
  ScheduledTaskDefinition,
  ScheduledTaskSnapshot,
} from '@shared/scheduled-task/scheduled-task-types'

import {
  composeDiaryInstruction,
  isDailyDiaryDraft,
  previousDailyDraftInstruction,
} from '@shared/scheduled-task/task-instruction-file'

/** Built-in tasks use ordinary shared definitions. */
export const isDailyDraftTask = isDailyDiaryDraft

export function isWeeklyReviewTask(definition: ScheduledTaskDefinition): boolean {
  return (
    definition.schedule.kind === 'weekly' &&
    (/周计划$/.test(definition.outputPolicy.directory) ||
      definition.outputPolicy.directory === planOutputs.weekly[1])
  )
}

/** Prefer a device-enabled definition so the home page reflects what will actually run. */
export function findDailyDraft(tasks: ScheduledTaskSnapshot[]): ScheduledTaskSnapshot | undefined {
  const daily = tasks.filter((task) => isDailyDraftTask(task.definition))
  return daily.find((task) => task.activation.enabled) ?? daily[0]
}

export interface BuiltInTaskChoice {
  daily: { enable: boolean; time: string }
  weekly: { enable: boolean; time: string; weekday: number }
}

export const defaultBuiltInChoice: BuiltInTaskChoice = {
  daily: { enable: false, time: '01:00' },
  weekly: { enable: false, time: '21:00', weekday: 0 },
}

/**
 * Creates missing built-in tasks as shared definitions and applies the device choice. Existing
 * definitions keep their device settings unless the user opted in during setup.
 * The automatic check on Today can run before the first task list has arrived.
 */
export async function ensureBuiltInDiaryTasks(
  workspacePath: string,
  directory: string,
  timezone: string,
  choice: BuiltInTaskChoice,
  mode: 'fill-missing' | 'setup' = 'fill-missing',
): Promise<void> {
  const api = window.cclinkStudio.scheduledTasks
  const listed = await api.list(workspacePath)
  if (!listed.success) throw Error(listed.error?.message || '任务读取失败')
  const resources = [
    { kind: 'workspace' as const },
    { kind: 'directory' as const, path: directory },
  ]
  const daily = findDailyDraft(listed.tasks)
  if (daily) {
    if (mode === 'setup' && choice.daily.enable) await enableExisting(workspacePath, daily)
  } else {
    const created = await api.save({
      workspacePath,
      title: '每日起草',
      instruction: composeDiaryInstruction(
        previousDailyDraftInstruction(directory),
        directory,
        null,
      ),
      schedule: { kind: 'daily', time: choice.daily.time, timezone },
      resources,
      outputPolicy: {
        directory: `${directory}/{year}/{month}`,
        fileNameTemplate: '{monthDay}_{weekday}.md',
        mode: 'create-only',
      },
      definitionSource: 'shared',
      enable: choice.daily.enable,
    })
    if (!created.success) throw Error(created.error?.message || '内置任务创建失败')
  }
  for (const kind of ['weekly', 'monthly', 'yearly'] as const) {
    await ensurePlanTask(workspacePath, directory, timezone, kind, choice.weekly, mode)
  }
}

async function enableExisting(workspacePath: string, task: ScheduledTaskSnapshot) {
  if (
    task.activation.enabled ||
    task.activation.suspensionReason ||
    task.definition.instructionProblem
  )
    return
  const result = await window.cclinkStudio.scheduledTasks.setEnabled({
    workspacePath,
    taskId: task.definition.id,
    enabled: true,
    expectedSource: task.definition.source,
    expectedExecutionDigest: task.definition.executionDigest,
  })
  if (!result.success) throw Error(result.error?.message || '任务启用失败')
}

export type PlanTaskKind = 'weekly' | 'monthly' | 'yearly'
export const planOutputs = {
  weekly: ['周度计划', '{planRoot}/周/{nextWeekYear}', '{nextWeekYear}-W{nextWeek}.md'],
  monthly: ['月度计划', '{planRoot}/月/{nextMonthYear}', '{nextMonth}.md'],
  yearly: ['年度计划', '{planRoot}/年', '{nextYear}.md'],
} as const

export async function ensurePlanTask(
  workspacePath: string,
  directory: string,
  timezone: string,
  kind: PlanTaskKind,
  weekly = defaultBuiltInChoice.weekly,
  mode: 'fill-missing' | 'setup' = 'fill-missing',
): Promise<void> {
  const api = window.cclinkStudio.scheduledTasks
  const listed = await api.list(workspacePath)
  if (!listed.success) throw Error(listed.error?.message || '读取计划任务失败')
  const [title, output, fileNameTemplate] = planOutputs[kind]
  const existing = listed.tasks.find(
    (task) =>
      task.definition.outputPolicy.directory === output &&
      task.definition.outputPolicy.fileNameTemplate === fileNameTemplate,
  )
  if (existing) {
    if (mode === 'setup' && kind === 'weekly' && weekly.enable)
      await enableExisting(workspacePath, existing)
    return
  }
  const result = await api.save({
    workspacePath,
    title,
    instruction: `根据上一期计划、待办完成情况和 ${directory} 内该期日记，生成下一期${title}。依次写上期回顾、本期目标、待办与备注，待办使用 Markdown 任务清单。未知事实写待核实。`,
    schedule:
      kind === 'weekly'
        ? { kind, time: weekly.time, timezone, weekdays: [weekly.weekday] }
        : { kind, time: '21:00', timezone },
    resources: [{ kind: 'workspace' }],
    outputPolicy: { directory: output, fileNameTemplate, mode: 'create-only' },
    definitionSource: 'shared',
    enable: kind === 'weekly' && weekly.enable,
  })
  if (!result.success) throw Error(result.error?.message || '创建计划任务失败')
}
