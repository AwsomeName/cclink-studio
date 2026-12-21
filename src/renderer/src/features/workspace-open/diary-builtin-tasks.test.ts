import { afterEach, expect, it, vi } from 'vitest'
import { defaultBuiltInChoice, ensureBuiltInDiaryTasks, planOutputs } from './diary-builtin-tasks'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps existing tasks off on automatic repair and only applies opt-ins in setup', async () => {
  const tasks = [
    ['每日起草', '日记/{year}/{month}', '{monthDay}_{weekday}.md'],
    ...Object.values(planOutputs),
  ].map(([title, directory, fileNameTemplate], index) => ({
    definition: {
      id: title,
      source: 'shared',
      executionDigest: String(index).repeat(64),
      schedule: { kind: ['daily', 'weekly', 'monthly', 'yearly'][index] },
      outputPolicy: { directory, fileNameTemplate },
    },
    activation: { enabled: false, suspensionReason: index === 1 ? 'definition-changed' : null },
  }))
  const api = {
    list: vi.fn(async () => ({ success: true, tasks })),
    save: vi.fn(),
    setEnabled: vi.fn(async () => ({ success: true })),
  }
  vi.stubGlobal('window', { cclinkStudio: { scheduledTasks: api } })
  const args = ['/space', '日记', 'Asia/Shanghai', defaultBuiltInChoice] as const
  await ensureBuiltInDiaryTasks(...args)
  expect(api.save).not.toHaveBeenCalled()
  expect(api.setEnabled).not.toHaveBeenCalled()
  await ensureBuiltInDiaryTasks(...args, 'setup')
  expect(api.setEnabled).not.toHaveBeenCalled()
  await ensureBuiltInDiaryTasks(
    '/space',
    '日记',
    'Asia/Shanghai',
    {
      daily: { ...defaultBuiltInChoice.daily, enable: true },
      weekly: { ...defaultBuiltInChoice.weekly, enable: true },
    },
    'setup',
  )
  expect(api.setEnabled).toHaveBeenCalledTimes(1)
  expect(api.setEnabled).toHaveBeenCalledWith({
    workspacePath: '/space',
    taskId: '每日起草',
    enabled: true,
    expectedSource: 'shared',
    expectedExecutionDigest: tasks[0].definition.executionDigest,
  })
})
