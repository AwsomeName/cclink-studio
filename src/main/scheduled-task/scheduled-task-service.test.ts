import { computeScheduledTaskExecutionDigest } from './scheduled-task-definition-digest'
import { DEFAULT_POLICY, type WebSearchStatus } from '../../shared/web-search/web-search-types'
import type { ScheduledTaskSnapshot } from '../../shared/scheduled-task/scheduled-task-types'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { renderReminder } from '../../shared/scheduled-task/reminder'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '' },
}))

import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { ScheduledTaskService, ScheduledTaskStopWriteError } from './scheduled-task-service'
import { ScheduledTaskRunStore } from './scheduled-task-run-store'
import {
  ScheduledTaskAgentRunner,
  ScheduledTaskCancelledError,
} from './scheduled-task-agent-runner'
import { ScheduledTaskToolModule } from '../mcp/modules/scheduled-task'
import type {
  ScheduledTaskAgentRunInput,
  ScheduledTaskAgentRunResult,
  ScheduledTaskRunExecutor,
} from './scheduled-task-agent-runner'

let tempDir = ''
let workspacePath = ''
let userDataPath = ''

beforeEach(async () => {
  tempDir = await realpath(await mkdtemp(join(tmpdir(), 'cclink-studio-scheduled-task-')))
  workspacePath = join(tempDir, 'workspace')
  userDataPath = join(tempDir, 'user-data')
  await mkdir(join(workspacePath, '.git/info'), { recursive: true })
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

function cleanupTask(task: ScheduledTaskSnapshot) {
  const { definition: d, activation, latestRun } = task
  return {
    action: 'stop-task' as const,
    path: workspacePath,
    workspaceId: activation.workspaceId,
    closed: true,
    id: d.id,
    revision: d.revision,
    digest: d.executionDigest,
    enabled: activation.enabled,
    runId: latestRun?.id ?? null,
    status: latestRun?.status ?? null,
    clearFailure: true,
  }
}

// Recreate a second device which still has an inline confirmation. The migration
// changes only the on-disk pointer, never the revision or the confirmed text.
async function coldDevice() {
  let now = Date.parse('2026-07-29T00:00:00Z')
  const initial = createService(undefined, () => now)
  await initial.load()
  const saved = await initial.save({
    ...createInput(true),
    definitionSource: 'shared',
    schedule: { kind: 'daily', time: '00:01', timezone: 'UTC' },
  })
  const definition = saved.task!.definition
  const taskId = definition.id
  await writeFile(
    join(workspacePath, '.cclink-studio/project.json'),
    JSON.stringify({ projectId: 'project-1' }),
  )
  const file = join(workspacePath, '.cclink-studio/shared/scheduled-tasks', taskId + '.json')
  const moved = await readFile(file, 'utf8')
  const inline = { ...JSON.parse(moved), instruction: definition.instruction }
  const activationPath = join(userDataPath, 'scheduled-tasks/activations.json')
  const ledger = JSON.parse(await readFile(activationPath, 'utf8'))
  const key = 'project-1:' + taskId
  const digest = computeScheduledTaskExecutionDigest(inline)
  expect(digest).not.toBe(definition.executionDigest)
  ledger.activations[key].confirmedExecutionDigest = digest
  await writeFile(activationPath, JSON.stringify(ledger))
  await writeFile(file, JSON.stringify(inline))
  const run = vi.fn(async () => ({
    artifact: { relativePath: 'docs/周报/result.md', bytes: 1, sha256: 'a'.repeat(64) },
  }))
  const service = createService({ run, cancel: vi.fn() }, () => now)
  await service.load()
  return {
    service,
    taskId,
    run,
    definition,
    digest,
    advance: () => {
      now += 60000
    },
    migrate: () => writeFile(file, moved),
    activation: async () => JSON.parse(await readFile(activationPath, 'utf8')).activations[key],
  }
}

it('keeps an enabled historical affair registration read-only across restart and catch-up', async () => {
  const now = Date.parse('2026-07-29T00:00:00Z')
  const original = createService(undefined, () => now)
  await original.load()
  const saved = await original.save({
    ...createInput(true),
    schedule: { kind: 'daily', time: '00:01', timezone: 'UTC' },
  })
  const id = saved.task!.definition.id
  const taskId = id + '-aff'
  const dir = join(workspacePath, '.cclink-studio/scheduled-tasks')
  const file = join(dir, taskId + '.json')
  const definition = {
    ...JSON.parse(await readFile(join(dir, id + '.json'), 'utf8')),
    id: taskId,
    instruction: '旧交办内部周期指令',
  }
  const bytes = JSON.stringify(definition)
  await writeFile(file, bytes)
  await rm(join(dir, id + '.json'))
  const ledger = join(userDataPath, 'scheduled-tasks/activations.json')
  const state = JSON.parse(await readFile(ledger, 'utf8'))
  state.activations = {
    ['project-1:' + taskId]: {
      ...saved.task!.activation,
      taskId,
      confirmedTaskRevision: definition.revision,
      confirmedExecutionDigest: computeScheduledTaskExecutionDigest(definition),
    },
  }
  await writeFile(ledger, JSON.stringify(state))
  const run = vi.fn()
  const service = createService({ run, cancel: vi.fn() }, () => now + 61000)
  await service.load()
  const target = { workspacePath, taskId }
  try {
    await service.startRuntime({} as never)
    expect(service.getRuntimeStatus().state).toBe('ready')
    const result = await service.get(workspacePath, taskId)
    expect(result.task?.activation.enabled).toBe(false)
    expect((await service.listRuns(workspacePath, taskId)).runs).toEqual([])
    for (const operation of [
      service.runNow(target),
      service.setEnabled({ ...target, enabled: true }),
      service.save({ ...createInput(true), taskId }),
      service.delete({ ...target, expectedRevision: definition.revision }),
    ]) {
      expect((await operation).error?.message).toContain('历史周期交办只读')
    }
    expect(run).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe(bytes)
  } finally {
    await service.stopRuntime()
  }
})

it('isolates startup catch-up from timer wakes while keeping reminders and later tasks', async () => {
  let now = Date.parse('2026-07-29T00:00:00Z')
  const run = vi.fn(async () => ({
    artifact: { relativePath: 'docs/周报/once.md', bytes: 8, sha256: 'b'.repeat(64) },
  }))
  const service = createService({ run, cancel: vi.fn() }, () => now)
  await service.load()
  const save = async (runAt: number) =>
    (
      await service.save({
        ...createInput(true),
        schedule: { kind: 'once', runAt, timezone: 'UTC' },
        outputPolicy: { directory: 'docs/周报', fileNameTemplate: 'once.md', mode: 'create-only' },
      })
    ).task!.definition.id
  const expired = await save(now + 1000)
  const later = await save(now + 61000)
  now += 59000
  const store = service['definitionStore']
  const read = store.readDefinition.bind(store)
  let resume!: () => void, entered!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  const reading = new Promise<void>((resolve) => {
    entered = resolve
  })
  const spy = vi.spyOn(store, 'readDefinition').mockImplementationOnce(async (...args) => {
    entered()
    await gate
    return read(...args)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const send = vi.spyOn(service.reminders.notifications, 'send').mockReturnValue('已请求')
  await service.reminders.start()
  const raw = renderReminder({
    cclink: 'reminder/1',
    id: randomUUID(),
    title: '作息',
    timezone: 'Asia/Shanghai',
    rows: [{ id: '1', rule: '每天 08:01', text: '喝水' }],
  })
  expect(await service.reminders.command({ action: 'create', scope: null, raw })).toMatchObject({
    ok: true,
  })
  const startup = service.startRuntime({} as never)
  try {
    await reading
    await service.refreshBuiltInFlows()
    now += 2000
    await service['handleDueOccurrences']()
    expect(send).toHaveBeenCalledOnce()
    expect((await service.listRuns(workspacePath, expired)).runs).toEqual([])
    expect((await service.listRuns(workspacePath, later)).runs).toEqual([])
    resume()
    await startup
    expect(service.getRuntimeStatus().timerDueAt).toBe(now)
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(async () =>
      expect((await service.listRuns(workspacePath, later)).runs).toMatchObject([
        { trigger: 'scheduled', status: 'completed', scheduledFor: now },
      ]),
    )
    await service['handleDueOccurrences']()
    expect((await service.listRuns(workspacePath, expired)).runs).toMatchObject([
      { status: 'missed' },
    ])
    expect(run).toHaveBeenCalledOnce()
  } finally {
    resume()
    await startup
    spy.mockRestore()
    await service.stopReminders()
    await service.stopRuntime()
    vi.useRealTimers()
  }
})

it('rearms reminders after failed reconciliation and lets a subsequent startup dispatch', async () => {
  const now = Date.parse('2026-07-29T00:00:00Z')
  const service = createService(undefined, () => now)
  await service.load()
  await service.save({
    ...createInput(true),
    schedule: { kind: 'once', runAt: now + 10000, timezone: 'UTC' },
  })
  const due = vi.spyOn(service.reminders, 'dueAt', 'get').mockReturnValue(now + 20000)
  const reconcile = vi
    .spyOn(
      service as unknown as { reconcileMissedOccurrences(): Promise<void> },
      'reconcileMissedOccurrences',
    )
    .mockRejectedValueOnce(Error('startup failure'))
  try {
    await service.startRuntime({} as never)
    expect(service.getRuntimeStatus()).toMatchObject({ state: 'degraded', timerDueAt: now + 20000 })
    await service.startRuntime({} as never)
    expect(service.getRuntimeStatus()).toMatchObject({ state: 'ready', timerDueAt: now + 10000 })
  } finally {
    due.mockRestore()
    reconcile.mockRestore()
    await service.stopRuntime()
  }
})

it.each(['local', 'shared', 'reschedule', 'delete'] as const)(
  'abandons the selected catch-up after concurrent %s mutation',
  async (mode) => {
    let now = Date.parse('2026-07-29T00:00:00Z')
    const run = vi.fn(async () => ({
      artifact: { relativePath: 'docs/周报/result.md', bytes: 1, sha256: 'a'.repeat(64) },
    }))
    const service = createService({ run, cancel: vi.fn() }, () => now)
    await service.load()
    const definitionSource = mode === 'local' ? ('local' as const) : ('shared' as const)
    const input = {
      ...createInput(true),
      definitionSource,
      schedule: { kind: 'daily' as const, time: '00:01', timezone: 'UTC' },
    }
    const taskId = (await service.save(input)).task!.definition.id
    const other = await service.save({
      ...createInput(true),
      title: '独立任务',
      schedule: { ...input.schedule, time: '00:12' },
    })
    now += 10 * 60000
    const store = service['definitionStore']
    const read = store.readDefinition.bind(store)
    let resume!: () => void, entered!: () => void
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const reading = new Promise<void>((resolve) => {
      entered = resolve
    })
    const spy = vi.spyOn(store, 'readDefinition').mockImplementationOnce(async (...args) => {
      const old = mode === 'delete' ? null : await read(...args)
      entered()
      await gate
      return old ?? read(...args)
    })
    const startup = service.startRuntime({} as never)
    try {
      await reading
      if (mode === 'delete')
        expect((await service.delete({ workspacePath, taskId, expectedRevision: 1 })).success).toBe(
          true,
        )
      else if (mode === 'reschedule')
        expect(
          (
            await service.save({
              ...input,
              taskId,
              expectedRevision: 1,
              schedule: { ...input.schedule, time: '10:01' },
            })
          ).success,
        ).toBe(true)
      else
        for (const enabled of [false, true])
          expect((await service.setEnabled({ workspacePath, taskId, enabled })).success).toBe(true)
      resume()
      await startup
      expect(service.getRuntimeStatus().state).toBe('ready')
      expect((await service.listRuns(workspacePath, taskId)).runs).toEqual([])
      expect(run).not.toHaveBeenCalled()
      if (mode !== 'delete')
        expect((await service.get(workspacePath, taskId)).task?.activation).toMatchObject({
          enabled: true,
          suspensionReason: null,
          nextRunAt: Date.parse(
            mode === 'reschedule' ? '2026-07-29T10:01:00Z' : '2026-07-30T00:01:00Z',
          ),
        })
      now += 2 * 60000
      await service['handleDueOccurrences']()
      await vi.waitFor(async () =>
        expect(
          (await service.listRuns(workspacePath, other.task!.definition.id)).runs[0]?.status,
        ).toBe('completed'),
      )
      expect(run).toHaveBeenCalledOnce()
    } finally {
      resume()
      await startup
      spy.mockRestore()
      await service.stopRuntime()
    }
  },
)

it.each([1, 2])(
  'degrades without replacing either file for V%s array activations',
  async (schemaVersion) => {
    const file = join(userDataPath, 'scheduled-tasks/activations.json')
    await mkdir(join(userDataPath, 'scheduled-tasks'), { recursive: true })
    const broken = JSON.stringify({ schemaVersion, activations: [] })
    const backup = JSON.stringify({ schemaVersion: 2, activations: {} })
    await writeFile(file, broken)
    await writeFile(file + '.bak', backup)
    const service = createService()
    await service.load()
    try {
      await service.startRuntime({} as never)
      expect(service.getRuntimeStatus()).toMatchObject({
        state: 'degraded',
        lastError: { code: 'SCHEDULED_TASK_STORE_INVALID' },
      })
      expect(await readFile(file, 'utf8')).toBe(broken)
      expect(await readFile(file + '.bak', 'utf8')).toBe(backup)
    } finally {
      await service.stopRuntime()
    }
  },
)

describe('cold shared instruction migration', () => {
  it.each(['catch-up', 'scheduled', 'manual'])(
    'adopts before %s without listing',
    async (trigger) => {
      const d = await coldDevice()
      const { service, taskId, definition } = d
      try {
        await d.migrate()
        if (trigger === 'catch-up') d.advance()
        await service.startRuntime({} as never)
        if (trigger === 'scheduled') {
          d.advance()
          await service['handleDueOccurrences']()
        }
        if (trigger === 'manual')
          expect((await service.runNow({ workspacePath, taskId })).success).toBe(true)
        await vi.waitFor(async () =>
          expect((await service.listRuns(workspacePath, taskId)).runs[0]).toMatchObject({
            trigger,
            status: 'completed',
            taskExecutionDigest: definition.executionDigest,
          }),
        )
        expect(d.run).toHaveBeenCalledOnce()
        const a = (await service.get(workspacePath, taskId)).task!.activation
        expect(a).toMatchObject({
          enabled: true,
          suspensionReason: null,
          confirmedExecutionDigest: definition.executionDigest,
        })
        expect(a.nextRunAt).toBe(
          Date.parse(trigger === 'manual' ? '2026-07-29T00:01:00Z' : '2026-07-30T00:01:00Z'),
        )
      } finally {
        await service.stopRuntime()
      }
    },
  )
  it.each([2, 3])('keeps the queued digest pinned across a migration at read %i', async (step) => {
    const d = await coldDevice()
    const { service, taskId } = d
    await service.startRuntime({} as never)
    const read = service['readDefinition'].bind(service)
    let reads = 0
    service['readDefinition'] = async (...args) => {
      if (++reads === step) await d.migrate()
      return read(...args)
    }
    try {
      expect((await service.runNow({ workspacePath, taskId })).success).toBe(true)
      await vi.waitFor(async () =>
        expect((await service.listRuns(workspacePath, taskId)).runs[0]).toMatchObject({
          taskExecutionDigest: d.digest,
          status: 'cancelled',
          error: { code: 'SCHEDULED_TASK_REVISION_CONFLICT' },
        }),
      )
      expect(d.run).not.toHaveBeenCalled()
      expect((await service.inspect(workspacePath)).tasks[0].activation).toMatchObject({
        enabled: step === 2,
        suspensionReason: step === 2 ? null : 'definition-changed',
        confirmedExecutionDigest: d.definition.executionDigest,
      })
    } finally {
      await service.stopRuntime()
    }
  })
  it('persists adoption of A when saving B before any list, including after restart', async () => {
    const d = await coldDevice()
    await d.migrate()
    expect((await d.service.save({ ...createInput(false), title: 'B' })).success).toBe(true)
    expect(await d.activation()).toMatchObject({
      enabled: true,
      confirmedExecutionDigest: d.definition.executionDigest,
    })
    await writeFile(join(workspacePath, d.definition.instructionFile!), 'Changed after migration')
    const next = createService()
    await next.load()
    expect((await next.get(workspacePath, d.taskId)).task!.activation.enabled).toBe(true)
  })
  it('leaves confirmations untouched across all read-only operations', async () => {
    const d = await coldDevice()
    await d.migrate()
    const bundle = await d.service.exportBundle(workspacePath, [d.taskId])
    expect(bundle.success).toBe(true)
    expect((await d.service.importBundle(workspacePath, bundle.bundle!)).success).toBe(true)
    await d.service.readDiaryTemplate(workspacePath)
    expect(
      (await d.service.inspect(workspacePath)).tasks[0].activation.confirmedExecutionDigest,
    ).toBe(d.digest)
    expect((await d.activation()).confirmedExecutionDigest).toBe(d.digest)
  })
})

describe('ScheduledTaskService', () => {
  it('keeps grants on this device, refreshes services per run, and drops permission for externally edited instructions', async () => {
    let now = Date.now()
    const run = vi.fn(async (input: ScheduledTaskAgentRunInput) => {
      if (input.webSearch) {
        expect(input.webSearch.isGranted()).toBe(true)
        input.webSearch.observe('deepseek', 'used')
        input.webSearch.observe('deepseek', 'succeeded')
      }
      return { artifact: { relativePath: 'report.md', bytes: 12, sha256: 'abc' } }
    })
    const service = createService({ run, cancel: vi.fn() }, () => now)
    await service.load()
    const input = {
      ...createInput(true),
      definitionSource: 'shared' as const,
      allowWebSearch: true,
    }
    const saved = await service.save(input)
    const { id: taskId, instructionFile } = saved.task!.definition
    expect(saved.task!.activation.webSearchDigest).toBeTruthy()
    const portable = await readFile(
      join(workspacePath, '.cclink-studio/shared/scheduled-tasks', taskId + '.json'),
      'utf8',
    )
    expect(portable).not.toMatch(/webSearch|allowWebSearch/i)
    const status = {
      enabled: true,
      state: 'ready',
      backends: { codex: true },
      policy: DEFAULT_POLICY,
      providers: [
        { id: 'you', enabled: true, verifiedAt: 'ok' },
        { id: 'deepseek', enabled: true, verifiedAt: 'ok' },
      ],
    } as WebSearchStatus
    await service.startRuntime({} as never, () => status)
    async function execute() {
      now += 1000
      const result = await service.runNow({ workspacePath, taskId })
      expect(result.success).toBe(true)
      return vi.waitFor(async () => {
        const history = await service.listRuns(workspacePath, taskId)
        expect(history.runs[0]).toMatchObject({ status: 'completed', id: result.run!.id })
        return history.runs[0].webSearch
      })
    }
    try {
      expect(await execute()).toMatchObject({
        visible: ['you', 'deepseek'],
        used: ['deepseek'],
        succeeded: ['deepseek'],
      })
      expect(run.mock.calls[0][0].webSearch?.isGranted()).toBe(false)
      status.providers[0].enabled = false
      expect(await execute()).toMatchObject({ visible: ['deepseek'] })
      status.state = 'limit-reached'
      expect(await execute()).toMatchObject({ visible: [], used: [], reason: 'limit' })
      expect(run.mock.calls[2][0].webSearch).toBeUndefined()
      status.state = 'ready'
      await writeFile(join(workspacePath, instructionFile!), '新的外部内容')
      expect(
        (await service.get(workspacePath, taskId)).task?.activation.webSearchDigest,
      ).toBeUndefined()
      expect(await execute()).toMatchObject({ visible: [], used: [], reason: 'changed' })
      expect(run.mock.calls[3][0].webSearch).toBeUndefined()
      expect(
        (await service.save({ ...input, taskId, expectedInstruction: input.instruction })).success,
      ).toBe(false)
    } finally {
      await service.stopRuntime()
    }
    const restored = createService()
    await restored.load()
    expect((await restored.listRuns(workspacePath, taskId)).runs.at(-1)?.webSearch?.used).toEqual([
      'deepseek',
    ])
  })

  it.each([true, false])(
    'keeps the previous device state (%s) when the toggle cannot be persisted',
    async (enabled) => {
      const service = createService()
      await service.load()
      const saved = await service.save(createInput(enabled))
      const taskId = saved.task!.definition.id
      const blocked = join(userDataPath, 'scheduled-tasks', `activations.json.${process.pid}.tmp`)
      await mkdir(blocked)
      await expect(
        service.setEnabled({ workspacePath, taskId, enabled: !enabled }),
      ).resolves.toMatchObject({
        success: false,
        error: { code: 'SCHEDULED_TASK_WRITE_FAILED' },
      })
      expect((await service.list(workspacePath)).tasks[0].activation).toEqual(
        saved.task!.activation,
      )
      const reopened = createService()
      await reopened.load()
      expect((await reopened.list(workspacePath)).tasks[0].activation).toEqual(
        saved.task!.activation,
      )
      await rm(blocked, { recursive: true })
      await expect(
        service.setEnabled({ workspacePath, taskId, enabled: !enabled }),
      ).resolves.toMatchObject({
        success: true,
        task: { activation: { enabled: !enabled } },
      })
    },
  )

  it('requires a fresh confirmation when a local task becomes shared before the click arrives', async () => {
    const service = createService()
    await service.load()
    const saved = await service.save({ ...createInput(false), definitionSource: 'shared' })
    const { id: taskId, executionDigest: expectedExecutionDigest } = saved.task!.definition
    await expect(
      service.setEnabled({
        workspacePath,
        taskId,
        enabled: true,
        expectedExecutionDigest,
        expectedSource: 'local',
      }),
    ).resolves.toMatchObject({
      success: false,
      error: { code: 'SCHEDULED_TASK_REVISION_CONFLICT' },
    })
    expect((await service.list(workspacePath)).tasks[0].activation.enabled).toBe(false)
  })

  it('does not suspend other plans when reading one task or listing concurrently with save', async () => {
    const service = createService()
    await service.load()
    const first = await service.save(createInput(true))
    const [second] = await Promise.all([
      service.save({ ...createInput(true), title: '另一个计划' }),
      service.list(workspacePath),
    ])
    expect(
      (await service.get(workspacePath, first.task!.definition.id)).task?.activation.enabled,
    ).toBe(true)
    const all = await service.list(workspacePath)
    expect(
      all.tasks.find((t) => t.definition.id === second.task!.definition.id)?.activation.enabled,
    ).toBe(true)
    expect(all.tasks.filter((t) => t.activation.enabled)).toHaveLength(2)
  })

  it('stops only the reviewed plan, retains failure history and does not suppress the next failure', async () => {
    let now = Date.now()
    const executor = {
      run: vi.fn().mockRejectedValue(Error('test')),
      cancel: vi.fn(async () => {}),
    }
    const service = createService(executor, () => now)
    await service.load()
    const saved = await service.save(createInput(true))
    const taskId = saved.task!.definition.id
    await writeFile(
      join(workspacePath, '.cclink-studio/project.json'),
      JSON.stringify({ projectId: 'project-1' }),
    )
    const verify = vi.fn(async () => {})
    await service.startRuntime({} as never)
    try {
      await service.runNow({ workspacePath, taskId })
      await vi.waitFor(async () =>
        expect((await service.inspect(workspacePath)).tasks[0].latestRun?.status).toBe('failed'),
      )
      const stop = cleanupTask((await service.inspect(workspacePath)).tasks[0])
      await expect(
        service.stopWorkspaceTask({ ...stop, workspaceId: 'other' }, verify),
      ).rejects.toThrow()
      await expect(
        service.stopWorkspaceTask({ ...stop, digest: 'changed' }, verify),
      ).rejects.toThrow()
      await expect(
        service.stopWorkspaceTask(stop, async () => {
          throw Error('rebound')
        }),
      ).rejects.toThrow('rebound')
      expect((await service.inspect(workspacePath)).tasks[0].activation.enabled).toBe(true)
      await service.stopWorkspaceTask(stop, verify)
    } finally {
      await service.stopRuntime()
    }
    now += 8 * 86400000
    const next = createService(executor, () => now)
    await next.load()
    await next.startRuntime({} as never)
    try {
      const task = (await next.inspect(workspacePath)).tasks[0]
      expect(task.activation.enabled).toBe(false)
      expect(task.latestRun).toMatchObject({ status: 'failed', handledAt: now - 8 * 86400000 })
      expect(executor.run).toHaveBeenCalledTimes(1)
      await next.runNow({ workspacePath, taskId })
      await vi.waitFor(async () =>
        expect((await next.inspect(workspacePath)).tasks[0].latestRun?.status).toBe('failed'),
      )
      const runs = (await next.listRuns(workspacePath, taskId)).runs
      expect(runs).toHaveLength(2)
      expect(runs[0].handledAt).toBeUndefined()
    } finally {
      await next.stopRuntime()
    }
  })
  it('waits for the active executor to acknowledge cancellation before reporting success', async () => {
    let reject!: (error: Error) => void
    const run = vi.fn(
      () =>
        new Promise<never>((_, failed) => {
          reject = failed
        }),
    )
    const cancel = vi.fn(async () => reject(new ScheduledTaskCancelledError()))
    const service = createService({ run, cancel })
    await service.load()
    const taskId = (await service.save(createInput(true))).task!.definition.id
    await writeFile(
      join(workspacePath, '.cclink-studio/project.json'),
      JSON.stringify({ projectId: 'project-1' }),
    )
    await service.startRuntime({} as never)
    try {
      await service.runNow({ workspacePath, taskId })
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
      const stop = cleanupTask((await service.inspect(workspacePath)).tasks[0])
      await service.stopWorkspaceTask(stop, async () => {})
      expect(cancel).toHaveBeenCalledWith(stop.runId, true)
      expect((await service.inspect(workspacePath)).tasks[0]).toMatchObject({
        activation: { enabled: false },
        latestRun: { status: 'cancelled' },
      })
    } finally {
      await service.stopRuntime()
    }
  })

  it.each([true, false])(
    'keeps refused cancellation running until confirmed (keep plan = %s)',
    async (keepPlan) => {
      const send = vi.fn(async () => {})
      let emit!: (event: unknown) => void
      const abort = vi
        .fn()
        .mockResolvedValueOnce({ accepted: false })
        .mockImplementationOnce(async (conversationId: string, runId: string) => {
          emit({ type: 'error', conversationId, runId })
          return { accepted: true }
        })
      const service = createService(
        new ScheduledTaskAgentRunner({
          onRuntimeEvent: (listener: typeof emit) => {
            emit = listener
            return () => {}
          },
          sendScheduledTaskMessage: send,
          abort,
          getRunStatus: () => ({ status: 'cancelled' }),
        } as never),
      )
      await service.load()
      const taskId = (await service.save(createInput(true))).task!.definition.id
      await writeFile(
        join(workspacePath, '.cclink-studio/project.json'),
        JSON.stringify({ projectId: 'project-1' }),
      )
      await service.startRuntime({} as never)
      try {
        await service.runNow({ workspacePath, taskId })
        await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
        const stop = cleanupTask((await service.inspect(workspacePath)).tasks[0])
        const cancel = async () => {
          if (!keepPlan) return service.stopWorkspaceTask(stop, async () => {})
          const result = await service.cancelRun({ workspacePath, runId: stop.runId! })
          if (!result.success) throw Error(result.error?.message)
          expect(result.run?.status).toBe('cancelled')
        }
        await expect(cancel()).rejects.toThrow('尚未确认停止')
        expect((await service.inspect(workspacePath)).tasks[0]).toMatchObject({
          activation: { enabled: keepPlan },
          latestRun: { status: 'running' },
        })
        await cancel()
        expect((await service.inspect(workspacePath)).tasks[0].activation.enabled).toBe(keepPlan)
        expect(abort).toHaveBeenLastCalledWith(expect.any(String), stop.runId, true)
        expect((await service.inspect(workspacePath)).tasks[0].latestRun?.status).toBe('cancelled')
      } finally {
        await service.stopRuntime()
      }
    },
  )

  it('cancels the reviewed queued run without aborting another active task', async () => {
    const executor = {
      run: vi.fn(() => new Promise<never>(() => {})),
      cancel: vi.fn(async () => {}),
    }
    const service = createService(executor)
    await service.load()
    const one = await service.save(createInput(false))
    const two = await service.save({ ...createInput(true), title: '排队' })
    await writeFile(
      join(workspacePath, '.cclink-studio/project.json'),
      JSON.stringify({ projectId: 'project-1' }),
    )
    await service.startRuntime({} as never)
    try {
      await service.runNow({ workspacePath, taskId: one.task!.definition.id })
      await vi.waitFor(() => expect(executor.run).toHaveBeenCalledTimes(1))
      const taskId = two.task!.definition.id
      await service.runNow({ workspacePath, taskId })
      const task = (await service.inspect(workspacePath)).tasks.find(
        (t) => t.definition.id === taskId,
      )!
      expect(task.latestRun?.status).toBe('queued')
      await service.stopWorkspaceTask(cleanupTask(task), async () => {})
      expect((await service.listRuns(workspacePath, taskId)).runs[0].status).toBe('cancelled')
      expect(executor.cancel).not.toHaveBeenCalled()
    } finally {
      await service.stopRuntime()
    }
  })
  it('uses the Studio clock even if the Agent cannot start', async () => {
    let now = Date.parse('2026-12-18T10:29:59+08:00')
    const service = createService(undefined, () => now)
    const send = vi.spyOn(service.reminders.notifications, 'send').mockReturnValue('已请求')
    await mkdir(userDataPath, { recursive: true })
    await service.load()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await service.reminders.start()
      const raw = renderReminder({
        cclink: 'reminder/1',
        id: randomUUID(),
        title: '作息',
        timezone: 'Asia/Shanghai',
        rows: [{ id: '1', rule: '每天 10:30', text: '喝水' }],
      })
      expect(await service.reminders.command({ action: 'create', scope: null, raw })).toMatchObject(
        {
          ok: true,
        },
      )
      await service.markRuntimeUnavailable('离线')
      expect(send).not.toHaveBeenCalled()
      now += 1000
      await vi.advanceTimersByTimeAsync(1000)
      await service.reminders.command({ action: 'list', scope: null })
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(
        'notifySchedule',
        '喝水',
        '作息',
        expect.anything(),
        expect.any(Function),
      )
    } finally {
      await service.stopReminders()
      vi.useRealTimers()
    }
  })

  it('notifies only after the referenced task has a persistent failure', async () => {
    const run = vi.fn().mockRejectedValue(new Error('Agent 运行超时'))
    const service = createService({ run, cancel: vi.fn(async () => {}) })
    await service.load()
    const saved = await service.save(createInput(false))
    const taskId = saved.task!.definition.id
    await writeFile(
      join(workspacePath, '.cclink-studio/project.json'),
      JSON.stringify({ projectId: 'project-1' }),
    )
    const send = vi.spyOn(service.reminders.notifications, 'send').mockReturnValue('已请求')
    await service.reminders.start()
    try {
      const raw = renderReminder({
        cclink: 'reminder/1',
        id: randomUUID(),
        taskId,
        title: '周报',
        timezone: 'Asia/Shanghai',
        rows: [{ id: '1', rule: '每周工作总结 · 运行失败', text: '周报失败' }],
      })
      const result = await service.reminders.command({
        action: 'create',
        scope: workspacePath,
        raw,
      })
      expect(result).toMatchObject({ ok: true, items: [{ enabled: true }] })
      await service.startRuntime({} as never)
      expect((await service.runNow({ workspacePath, taskId })).success).toBe(true)
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 10000 })
      expect(send).toHaveBeenCalledWith(
        'notifyCondition',
        '周报失败',
        '周报',
        expect.objectContaining({ scope: workspacePath }),
        expect.any(Function),
      )
      const reloaded = createService()
      await reloaded.load()
      expect((await reloaded.listRuns(workspacePath, taskId)).runs[0].status).toBe('failed')
    } finally {
      await service.stopReminders()
      await service.stopRuntime()
    }
  })

  it('distinguishes a missing known folder from missing identity without creating either', async () => {
    const gone = join(tempDir, 'gone')
    const service = createService(
      undefined,
      undefined,
      new Map([
        [workspacePath, 'project-1'],
        [gone, 'project-2'],
      ]),
    )
    await service.load()
    expect((await service.inspect(gone)).error?.code).toBe('SCHEDULED_TASK_WORKSPACE_MISSING')
    expect((await service.inspect(workspacePath)).error?.code).toBe(
      'SCHEDULED_TASK_WORKSPACE_UNAVAILABLE',
    )
    await expect(realpath(gone)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      realpath(join(workspacePath, '.cclink-studio/project.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('exports original definitions unchanged and imports identities once without enabling or overwriting', async () => {
    const service = createService()
    await service.load()
    const saved = await service.save(createInput(false))
    await writeFile(
      join(workspacePath, '.cclink-studio/project.json'),
      JSON.stringify({ projectId: 'project-1' }),
    )
    const original = join(
      workspacePath,
      '.cclink-studio/scheduled-tasks',
      saved.task!.definition.id + '.json',
    )
    const bytes = await readFile(original, 'utf8')
    const exported = await service.exportBundle(workspacePath, [saved.task!.definition.id])
    expect(exported.success).toBe(true)
    expect(await readFile(original, 'utf8')).toBe(bytes)
    expect(exported.bundle).not.toContain(workspacePath)
    const same = await service.importBundle(workspacePath, exported.bundle!)
    expect(same.success).toBe(true)
    const raw = JSON.parse(exported.bundle!)
    raw.tasks[0].id = '12345678-1234-4234-8234-123456789abc'
    const bundle = JSON.stringify(raw)
    expect((await service.importBundle(workspacePath, bundle)).success).toBe(true)
    expect((await service.importBundle(workspacePath, bundle)).success).toBe(true)
    const tasks = await service.list(workspacePath)
    expect(tasks.tasks).toHaveLength(2)
    expect(
      tasks.tasks.find((task) => task.definition.id === raw.tasks[0].id)?.activation.enabled,
    ).toBe(false)
    raw.tasks[0].instruction = 'different content'
    expect((await service.importBundle(workspacePath, JSON.stringify(raw))).success).toBe(false)
    expect(await readFile(original, 'utf8')).toBe(bytes)
    expect(
      (await service.get(workspacePath, raw.tasks[0].id)).task?.definition.instruction,
    ).not.toBe('different content')
  })

  it('inspects original tasks without changing definitions or activation and refuses pending migration', async () => {
    const service = createService()
    await service.load()
    const saved = await service.save(createInput(true))
    await writeFile(
      join(workspacePath, '.cclink-studio/project.json'),
      JSON.stringify({ projectId: 'project-1' }),
    )
    const definitionPath = join(
      workspacePath,
      '.cclink-studio/scheduled-tasks',
      saved.task!.definition.id + '.json',
    )
    const before = await readFile(definitionPath, 'utf8')
    const result = await service.inspect(workspacePath)
    expect(result.success).toBe(true)
    expect(result.tasks[0].definition.id).toBe(saved.task!.definition.id)
    expect(result.tasks[0].activation).toEqual(saved.task!.activation)
    expect(await readFile(definitionPath, 'utf8')).toBe(before)
    const migrations = join(workspacePath, '.cclink-studio/scheduled-task-migrations')
    await mkdir(migrations)
    await writeFile(join(migrations, 'pending.json'), '{}')
    expect((await service.inspect(workspacePath)).success).toBe(false)
    expect(await readFile(join(migrations, 'pending.json'), 'utf8')).toBe('{}')
    expect(await readFile(definitionPath, 'utf8')).toBe(before)
  })

  it('keeps the real fallback file openable on a failed run after reloading', async () => {
    const executor = new ScheduledTaskAgentRunner({
      onRuntimeEvent: () => () => {},
      sendScheduledTaskMessage: async () => {
        throw new Error('API Error: [1301][系统检测到输入或生成内容可能包含不安全或敏感内容]')
      },
    } as never)
    const service = createService(executor)
    await service.load()
    const input = createInput(false)
    const saved = await service.save({
      ...input,
      outputPolicy: { ...input.outputPolicy, failureTemplate: '今日体重：\n\n## 昨日总结\n' },
    })
    const taskId = saved.task!.definition.id
    await service.startRuntime({} as never)
    try {
      await service.runNow({ workspacePath, taskId })
      await vi.waitFor(async () => {
        expect((await service.listRuns(workspacePath, taskId)).runs[0]).toMatchObject({
          status: 'failed',
          currentStep: '模板已保存，AI 补充失败；可打开文件继续填写',
          error: { code: 'SCHEDULED_TASK_CONTENT_REJECTED' },
          artifact: { relativePath: expect.any(String) },
        })
      })
      await service.flush()
      const reloaded = createService()
      await reloaded.load()
      const history = await reloaded.listRuns(workspacePath, taskId)
      const artifact = history.runs[0].artifact!
      expect(await readFile(join(workspacePath, artifact.relativePath), 'utf8')).toContain(
        '今日体重：',
      )
      expect(
        (await reloaded.get(workspacePath, taskId)).task?.definition.outputPolicy.failureTemplate,
      ).toBe('今日体重：\n\n## 昨日总结\n')
    } finally {
      await service.stopRuntime()
    }
  })

  it('continues other tasks and the next daily occurrence after a provider rejection', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-07-29T00:00:00.000Z')
    vi.setSystemTime(now)
    const run = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('API Error: [1301][系统检测到输入或生成内容可能包含不安全或敏感内容]'),
      )
      .mockResolvedValue({
        artifact: { relativePath: 'docs/周报/result.md', bytes: 1, sha256: 'a'.repeat(64) },
      })
    const service = createService({ run, cancel: vi.fn(async () => {}) }, () => now)
    try {
      await service.load()
      const saved = await service.save({
        ...createInput(true),
        schedule: { kind: 'daily', time: '00:01', timezone: 'UTC' },
      })
      const other = await service.save({ ...createInput(false), title: '另一份简报' })
      const taskId = saved.task!.definition.id
      await service.startRuntime({} as never)
      now += 60_000
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(async () => {
        expect((await service.listRuns(workspacePath, taskId)).runs[0]?.status).toBe('failed')
      })
      expect((await service.get(workspacePath, taskId)).task?.activation).toMatchObject({
        enabled: true,
        nextRunAt: now + 86_400_000,
      })
      await service.runNow({ workspacePath, taskId: other.task!.definition.id })
      await vi.waitFor(async () => {
        expect(
          (await service.listRuns(workspacePath, other.task!.definition.id)).runs[0]?.status,
        ).toBe('completed')
      })
      now += 86_400_000
      await vi.advanceTimersByTimeAsync(86_400_000)
      await vi.waitFor(async () => {
        expect((await service.listRuns(workspacePath, taskId)).runs.map((r) => r.status)).toEqual([
          'completed',
          'failed',
        ])
      })
      expect(run).toHaveBeenCalledTimes(3)
    } finally {
      await service.stopRuntime()
      vi.useRealTimers()
    }
  })

  it.each([
    [
      'API Error: [1301][系统检测到输入或生成内容可能包含不安全或敏感内容，请您避免输入易产生敏感内容的提示语，感谢您的配合。][request-id]',
      'SCHEDULED_TASK_CONTENT_REJECTED',
    ],
    [
      'API Error: 系统检测到输入或生成内容可能包含不安全或敏感内容（Markdown 输出）',
      'SCHEDULED_TASK_CONTENT_REJECTED',
    ],
    ['API Error: [1301] connection failed', 'SCHEDULED_TASK_AGENT_UNAVAILABLE'],
    ['Agent 运行超时', 'SCHEDULED_TASK_AGENT_UNAVAILABLE'],
    ['Agent 未返回可写入的 Markdown', 'SCHEDULED_TASK_OUTPUT_INVALID'],
    ['输出文件已存在，create-only', 'SCHEDULED_TASK_OUTPUT_EXISTS'],
  ])('persists the failure category for %s', async (message, code) => {
    const run = vi.fn().mockRejectedValue(new Error(message))
    const service = createService({ run, cancel: vi.fn(async () => {}) })
    await service.load()
    const saved = await service.save(createInput(false))
    const taskId = saved.task!.definition.id
    await service.startRuntime({} as never)
    try {
      expect((await service.runNow({ workspacePath, taskId })).success).toBe(true)
      await vi.waitFor(async () => {
        const history = await service.listRuns(workspacePath, taskId)
        expect(history.runs[0]).toMatchObject({ status: 'failed', error: { code } })
        expect(history.runs[0].artifact).toBeUndefined()
      })
      const reloaded = createService()
      await reloaded.load()
      const history = await reloaded.listRuns(workspacePath, taskId)
      expect(history.runs[0].error?.code).toBe(code)
      if (code === 'SCHEDULED_TASK_CONTENT_REJECTED') {
        expect(history.runs[0].error?.message).toBe(message)
        expect(history.runs[0].error?.recovery).toContain('联系模型服务商')
        expect(history.runs[0].error?.recovery).not.toContain('网络后重试')
      }
      expect(run).toHaveBeenCalledTimes(1)
    } finally {
      await service.stopRuntime()
    }
  })

  it('persists workspace definitions separately from local activation state', async () => {
    const service = createService()
    await service.load()
    const saved = await service.save(createInput(true))

    expect(saved).toMatchObject({
      success: true,
      task: {
        definition: { revision: 1, title: '每周工作总结' },
        activation: { workspaceId: 'project-1', enabled: true },
      },
    })
    const taskId = saved.task!.definition.id
    const definitionText = await readFile(
      join(workspacePath, '.cclink-studio/scheduled-tasks', `${taskId}.json`),
      'utf-8',
    )
    const activationText = await readFile(
      join(userDataPath, 'scheduled-tasks/activations.json'),
      'utf-8',
    )
    expect(definitionText).toContain('"revision": 1')
    expect(definitionText).not.toContain('"enabled"')
    expect(activationText).toContain('"enabled": true')
    const localExclude = await readFile(join(workspacePath, '.git/info/exclude'), 'utf-8')
    expect(localExclude).toContain('/.cclink-studio/scheduled-tasks/')
    expect(localExclude).toContain('/.cclink-studio/scheduled-task-results/')

    const listed = await service.list(workspacePath)
    expect(listed.tasks).toHaveLength(1)
    expect(listed.tasks[0]).toMatchObject({
      definition: { id: taskId },
      activation: { enabled: true },
    })
  })

  it('rejects a stale revision without overwriting the current definition', async () => {
    const service = createService()
    await service.load()
    const first = await service.save(createInput(false))
    const taskId = first.task!.definition.id
    const second = await service.save({
      ...createInput(false),
      taskId,
      expectedRevision: 1,
      title: '第二版名称',
    })
    expect(second.task?.definition.revision).toBe(2)

    const stale = await service.save({
      ...createInput(false),
      taskId,
      expectedRevision: 1,
      title: '不应覆盖',
    })
    expect(stale).toMatchObject({
      success: false,
      error: { code: 'SCHEDULED_TASK_REVISION_CONFLICT' },
    })
    expect((await service.get(workspacePath, taskId)).task?.definition.title).toBe('第二版名称')
  })

  it('rejects a stale content digest even when an external edit keeps the same revision', async () => {
    const service = createService()
    await service.load()
    const first = await service.save(createInput(false))
    const taskId = first.task!.definition.id
    const definitionPath = join(workspacePath, '.cclink-studio/scheduled-tasks', `${taskId}.json`)
    const external = JSON.parse(await readFile(definitionPath, 'utf-8'))
    external.instruction = '外部修改但错误地保留 revision。'
    await writeFile(definitionPath, `${JSON.stringify(external, null, 2)}\n`, 'utf-8')

    const stale = await service.save({
      ...createInput(false),
      taskId,
      expectedRevision: 1,
      expectedExecutionDigest: first.task!.definition.executionDigest,
    })

    expect(stale).toMatchObject({
      success: false,
      error: { code: 'SCHEDULED_TASK_REVISION_CONFLICT' },
    })
    expect((await service.get(workspacePath, taskId)).task?.definition.instruction).toBe(
      '外部修改但错误地保留 revision。',
    )
  })

  it('blocks writes when local activation state is damaged', async () => {
    await mkdir(join(userDataPath, 'scheduled-tasks'), { recursive: true })
    const activationPath = join(userDataPath, 'scheduled-tasks/activations.json')
    await writeFile(activationPath + '.bak', JSON.stringify({ schemaVersion: 2, activations: {} }))
    await writeFile(activationPath, '{not-json', 'utf-8')
    const service = createService()
    await service.load()

    const result = await service.save(createInput(true))

    expect(result).toMatchObject({
      success: false,
      error: { code: 'SCHEDULED_TASK_STORE_INVALID' },
    })
    await service.startRuntime({} as never)
    await expect(service.getWorkspaceRuntimeStatus(workspacePath)).resolves.toMatchObject({
      success: true,
      runtime: {
        state: 'degraded',
        lastError: { code: 'SCHEDULED_TASK_STORE_INVALID' },
      },
    })
    expect(await readFile(activationPath, 'utf-8')).toBe('{not-json')
  })

  it('runs a saved revision once and records a verified Markdown artifact', async () => {
    const run = vi.fn(async () => ({
      artifact: {
        relativePath: 'docs/周报/weekly-2026-07-29.md',
        bytes: 12,
        sha256: 'a'.repeat(64),
      },
    }))
    const service = createService({ run, cancel: vi.fn(async () => {}) })
    await service.load()
    const saved = await service.save(createInput(false))
    await service.startRuntime({} as never)

    const first = await service.runNow({
      workspacePath,
      taskId: saved.task!.definition.id,
    })
    const duplicate = await service.runNow({
      workspacePath,
      taskId: saved.task!.definition.id,
    })

    expect(duplicate.run?.id).toBe(first.run?.id)
    await vi.waitFor(async () => {
      const history = await service.listRuns(workspacePath, saved.task!.definition.id)
      expect(history.runs[0]).toMatchObject({
        status: 'completed',
        taskRevision: 1,
        artifact: { relativePath: 'docs/周报/weekly-2026-07-29.md' },
      })
    })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps the written draft so later edits can be told apart, and drops it with its run', async () => {
    const draft =
      '# 1129\n\n| 事项 | 进展记录 | 计划 |\n| --- | --- | --- |\n| 喇叭 | 到了 | 试听 |\n'
    const relativePath = 'docs/周报/weekly-2026-07-29.md'
    const sha256 = createHash('sha256').update(draft).digest('hex')
    const run = vi.fn(async () => ({
      artifact: { relativePath, bytes: Buffer.byteLength(draft), sha256 },
      draft,
    }))
    const service = createService({ run, cancel: vi.fn(async () => {}) })
    await service.load()
    const saved = await service.save(createInput(false))
    await service.startRuntime({} as never)
    await service.runNow({ workspacePath, taskId: saved.task!.definition.id })
    await vi.waitFor(async () => {
      const history = await service.listRuns(workspacePath, saved.task!.definition.id)
      expect(history.runs[0]?.status).toBe('completed')
    })

    const result = await service.readDrafts(workspacePath, [relativePath, 'docs/none.md'])
    expect(result).toMatchObject({ success: true, drafts: [{ relativePath, markdown: draft }] })

    // A snapshot that no longer matches the recorded artifact is not offered as the draft.
    const file = join(userDataPath, 'scheduled-tasks/drafts', `${result.drafts[0].runId}.md`)
    await writeFile(file, draft + '改过')
    expect((await service.readDrafts(workspacePath, [relativePath])).drafts).toEqual([])

    // Drafts of runs that left the ledger are removed on load.
    const orphan = join(userDataPath, 'scheduled-tasks/drafts/gone.md')
    await writeFile(orphan, 'x')
    await service.stopRuntime()
    await service.load()
    await expect(readFile(orphan, 'utf8')).rejects.toThrow()
    await expect(readFile(file, 'utf8')).resolves.toBe(draft + '改过')
  })

  it('serves the same task and run facts through the read-only Agent module', async () => {
    const executor: ScheduledTaskRunExecutor = {
      run: vi.fn(async () => ({
        artifact: {
          relativePath: 'docs/周报/agent-query.md',
          bytes: 12,
          sha256: 'd'.repeat(64),
        },
      })),
      cancel: vi.fn(async () => {}),
    }
    const service = createService(executor)
    await service.load()
    const saved = await service.save(createInput(true))
    await service.startRuntime({} as never)
    await service.runNow({ workspacePath, taskId: saved.task!.definition.id })
    await vi.waitFor(async () => {
      const history = await service.listRuns(workspacePath, saved.task!.definition.id)
      expect(history.runs[0]?.status).toBe('completed')
    })

    const sidebarSnapshot = await service.list(workspacePath)
    const sidebarRuns = await service.listRuns(workspacePath, saved.task!.definition.id)
    const sidebarRuntime = (await service.getWorkspaceRuntimeStatus(workspacePath)).runtime!
    const module = new ScheduledTaskToolModule(service)
    const context = {
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath: workspacePath,
        workspaceKey: workspacePath,
      },
    }
    const toolList = (await module.execute('scheduled_task_list', {}, context)) as {
      tasks: Array<{
        taskId: string
        title: string
        revision: number
        enabled: boolean
        nextRunAt: number | null
        latestRun: { runId: string; status: string } | null
      }>
    }
    const toolRuns = (await module.execute(
      'scheduled_task_list_runs',
      { taskId: saved.task!.definition.id, limit: 20 },
      context,
    )) as {
      runs: Array<{ runId: string; taskRevision: number; status: string }>
    }
    const toolRuntime = (await module.execute(
      'scheduled_task_get_runtime_status',
      {},
      context,
    )) as { runtime: typeof sidebarRuntime }

    expect(toolList.tasks[0]).toMatchObject({
      taskId: sidebarSnapshot.tasks[0].definition.id,
      title: sidebarSnapshot.tasks[0].definition.title,
      revision: sidebarSnapshot.tasks[0].definition.revision,
      enabled: sidebarSnapshot.tasks[0].activation.enabled,
      nextRunAt: sidebarSnapshot.tasks[0].activation.nextRunAt,
      latestRun: {
        runId: sidebarSnapshot.tasks[0].latestRun?.id,
        status: sidebarSnapshot.tasks[0].latestRun?.status,
      },
    })
    expect(toolRuns.runs[0]).toMatchObject({
      runId: sidebarRuns.runs[0].id,
      taskRevision: sidebarRuns.runs[0].taskRevision,
      status: sidebarRuns.runs[0].status,
    })
    expect(toolRuntime.runtime).toEqual(sidebarRuntime)
    const serialized = JSON.stringify({ toolList, toolRuns, toolRuntime })
    expect(serialized).not.toContain('读取工作空间资料并生成 Markdown 周报')
    expect(serialized).not.toContain('agent-query.md')
    expect(serialized).not.toContain('d'.repeat(64))
    await service.stopRuntime()
  })

  it('projects Agent runtime counts to the bound workspace without a second state owner', async () => {
    const otherWorkspacePath = join(tempDir, 'other-workspace')
    await mkdir(join(otherWorkspacePath, '.git/info'), { recursive: true })
    const workspaceProjectIds = new Map([
      [workspacePath, 'project-1'],
      [otherWorkspacePath, 'project-2'],
    ])
    const service = createService(
      undefined,
      () => Date.parse('2026-07-29T00:00:00.000Z'),
      workspaceProjectIds,
    )
    await service.load()
    await service.save(createInput(true))
    await service.save({
      ...createInput(true),
      workspacePath: otherWorkspacePath,
      title: '其他项目任务',
    })
    await service.startRuntime({} as never)

    expect(service.getRuntimeStatus().enabledCount).toBe(2)
    await expect(service.getWorkspaceRuntimeStatus(workspacePath)).resolves.toMatchObject({
      success: true,
      runtime: { scope: 'workspace', enabledCount: 1 },
    })
    await expect(service.getWorkspaceRuntimeStatus(otherWorkspacePath)).resolves.toMatchObject({
      success: true,
      runtime: { scope: 'workspace', enabledCount: 1 },
    })
    await service.stopRuntime()
  })

  it('does not project another workspace activation error into the bound workspace', async () => {
    const otherWorkspacePath = join(tempDir, 'other-workspace')
    await mkdir(join(otherWorkspacePath, '.git/info'), { recursive: true })
    const workspaceProjectIds = new Map([
      [workspacePath, 'project-1'],
      [otherWorkspacePath, 'project-2'],
    ])
    const now = Date.parse('2026-07-29T00:00:00.000Z')
    const writer = createService(undefined, () => now, workspaceProjectIds)
    await writer.load()
    await writer.save(createInput(true))
    const other = await writer.save({
      ...createInput(true),
      workspacePath: otherWorkspacePath,
      title: '损坏的其他项目任务',
    })
    await writer.flush()

    const activationPath = join(userDataPath, 'scheduled-tasks/activations.json')
    const activationFile = JSON.parse(await readFile(activationPath, 'utf-8')) as {
      activations: Record<string, { taskId: string; nextRunAt: number | null }>
    }
    const otherActivation = Object.values(activationFile.activations).find(
      (activation) => activation.taskId === other.task!.definition.id,
    )
    expect(otherActivation).toBeDefined()
    otherActivation!.nextRunAt = now - 1
    await writeFile(activationPath, JSON.stringify(activationFile), 'utf-8')
    await rm(
      join(
        otherWorkspacePath,
        '.cclink-studio/scheduled-tasks',
        `${other.task!.definition.id}.json`,
      ),
    )

    const service = createService(undefined, () => now, workspaceProjectIds)
    await service.load()
    await service.startRuntime({} as never)
    await service.stopRuntime()

    const primaryRuntime = await service.getWorkspaceRuntimeStatus(workspacePath)
    expect(primaryRuntime.success).toBe(true)
    expect(primaryRuntime.runtime).not.toHaveProperty('lastError')
    await expect(service.getWorkspaceRuntimeStatus(otherWorkspacePath)).resolves.toMatchObject({
      success: true,
      runtime: { lastError: { code: 'SCHEDULED_TASK_NOT_FOUND' } },
    })
  })

  it('uses one App timer to claim a due occurrence without opening the task tab', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-07-29T00:00:00.000Z')
    vi.setSystemTime(now)
    const run = vi.fn(async () => ({
      artifact: {
        relativePath: 'docs/周报/once.md',
        bytes: 8,
        sha256: 'b'.repeat(64),
      },
    }))
    const service = createService({ run, cancel: vi.fn(async () => {}) }, () => now)
    await service.load()
    const saved = await service.save({
      ...createInput(true),
      schedule: { kind: 'once', runAt: now + 1_000, timezone: 'UTC' },
      outputPolicy: {
        directory: 'docs/周报',
        fileNameTemplate: 'once.md',
        mode: 'create-only',
      },
    })
    await service.startRuntime({} as never)

    expect(service.getRuntimeStatus()).toMatchObject({
      state: 'ready',
      timerDueAt: now + 1_000,
      systemScheduler: 'none',
    })
    now += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    const history = await service.listRuns(workspacePath, saved.task!.definition.id)
    expect(history.runs[0]).toMatchObject({
      trigger: 'scheduled',
      scheduledFor: now,
      status: 'completed',
    })
    await service.stopRuntime()
    vi.useRealTimers()
  })

  it.each([false, true])(
    'stops the active runner and recovers unfinished runs after ledger writes fail (queued = %s)',
    async (queueAnother) => {
      const listeners = new Set<unknown>()
      const send = vi.fn(async () => {})
      const abort = vi.fn(async () => ({ accepted: true }))
      const service = createService()
      await service.load()
      const first = await service.save(createInput(true))
      const second = queueAnother
        ? await service.save({ ...createInput(false), title: '排队' })
        : null
      await service.startRuntime({
        onRuntimeEvent(listener: unknown) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        sendScheduledTaskMessage: send,
        abort,
      } as never)
      const active = await service.runNow({ workspacePath, taskId: first.task!.definition.id })
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
      const queued = second
        ? await service.runNow({ workspacePath, taskId: second.task!.definition.id })
        : null
      expect(service.getRuntimeStatus()).toMatchObject({
        queuedCount: queueAnother ? 1 : 0,
        timerDueAt: expect.any(Number),
      })
      expect(listeners.size).toBe(1)

      // Block the atomic temporary write without changing the last durable snapshot.
      const blocked = join(userDataPath, 'scheduled-tasks', `runs.json.${process.pid}.tmp`)
      await mkdir(blocked)
      try {
        const error = await service.stopRuntime(queueAnother).catch((error: unknown) => error)
        expect(abort).toHaveBeenCalledWith(active.run!.conversationId, active.run!.id)
        expect(listeners.size).toBe(0)
        expect(send).toHaveBeenCalledOnce()
        expect(service.getRuntimeStatus()).toMatchObject({
          state: 'stopped',
          startedAt: null,
          timerDueAt: null,
          queuedCount: 0,
          runningRunId: null,
          lastError: { code: 'SCHEDULED_TASK_WRITE_FAILED' },
        })
        expect(error).toBeInstanceOf(ScheduledTaskStopWriteError)
        expect((error as AggregateError).errors).toHaveLength(queueAnother ? 3 : 2)
        await service.stopRuntime()
        expect(abort).toHaveBeenCalledOnce()
      } finally {
        await rm(blocked, { recursive: true })
      }

      const restarted = createService()
      await restarted.load()
      for (const run of [active.run, queued?.run]) {
        if (!run) continue
        expect((await restarted.listRuns(workspacePath, run.taskId)).runs).toMatchObject([
          { id: run.id, status: 'interrupted', error: { code: 'SCHEDULED_TASK_STOPPING' } },
        ])
      }
    },
  )

  it('waits for the old executor on rebuild and ignores its late output', async () => {
    let release!: (result: ScheduledTaskAgentRunResult) => void
    const executor = {
      run: vi.fn(
        () =>
          new Promise<ScheduledTaskAgentRunResult>((resolve) => {
            release = resolve
          }),
      ),
      cancel: vi.fn(async () => {}),
    }
    const service = createService(executor)
    await service.load()
    const taskId = (await service.save(createInput(false))).task!.definition.id
    await service.startRuntime({} as never)
    const { run } = await service.runNow({ workspacePath, taskId })
    await vi.waitFor(() => expect(executor.run).toHaveBeenCalledOnce())
    const stopping = service.stopRuntime(true)
    expect(service.stopRuntime(true)).toBe(stopping)
    await vi.waitFor(() => expect(executor.cancel).toHaveBeenCalledOnce())
    expect(service.getRuntimeStatus().state).toBe('stopping')
    release({
      draft: 'late output',
      artifact: { relativePath: 'late.md', bytes: 11, sha256: 'a'.repeat(64) },
    })
    await stopping
    expect((await service.listRuns(workspacePath, taskId)).runs).toMatchObject([
      { id: run!.id, status: 'interrupted' },
    ])
    await expect(
      readFile(join(userDataPath, 'scheduled-tasks/drafts', run!.id + '.md')),
    ).rejects.toMatchObject({ code: 'ENOENT' })

    const send = vi.fn(async () => {})
    await service.startRuntime({
      onRuntimeEvent: () => () => {},
      sendScheduledTaskMessage: send,
      abort: vi.fn(async () => ({ accepted: true })),
    } as never)
    try {
      await service.runNow({ workspacePath, taskId })
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
      expect(executor.run).toHaveBeenCalledOnce()
    } finally {
      await service.stopRuntime(true)
    }
  })

  it('reports executor cancellation and final flush failures together', async () => {
    const executor = {
      run: vi.fn(() => new Promise<never>(() => {})),
      cancel: vi.fn(async () => {
        throw Error('cancel failed')
      }),
    }
    const service = createService(executor)
    await service.load()
    const saved = await service.save(createInput(false))
    await service.startRuntime({} as never)
    await service.runNow({ workspacePath, taskId: saved.task!.definition.id })
    await vi.waitFor(() => expect(executor.run).toHaveBeenCalledOnce())
    vi.spyOn(service, 'flush').mockRejectedValueOnce(Error('flush failed'))
    const error = await service.stopRuntime().catch((error: unknown) => error)
    expect(service.getRuntimeStatus().state).toBe('stopped')
    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors.map((error) => error.cause.message)).toEqual([
      'cancel failed',
      'flush failed',
    ])
  })

  it('cancels the active Agent run and persists interrupted on App shutdown', async () => {
    let rejectRun: ((error: Error) => void) | null = null
    const executor: ScheduledTaskRunExecutor = {
      run: vi.fn(
        (_input: ScheduledTaskAgentRunInput) =>
          new Promise<never>((_resolve, reject) => {
            rejectRun = reject
          }),
      ),
      cancel: vi.fn(async () => {
        rejectRun?.(new Error('cancelled'))
      }),
    }
    const service = createService(executor)
    await service.load()
    const saved = await service.save(createInput(false))
    await service.startRuntime({} as never)
    const started = await service.runNow({
      workspacePath,
      taskId: saved.task!.definition.id,
    })
    await vi.waitFor(() => expect(service.getRuntimeStatus().runningRunId).toBe(started.run?.id))

    await service.stopRuntime()

    const history = await service.listRuns(workspacePath, saved.task!.definition.id)
    expect(history.runs[0]).toMatchObject({
      status: 'interrupted',
      error: { code: 'SCHEDULED_TASK_STOPPING' },
    })
    expect(executor.cancel).toHaveBeenCalledWith(started.run?.id)
    expect(service.getRuntimeStatus()).toMatchObject({
      state: 'stopped',
      timerDueAt: null,
      runningRunId: null,
    })
  })

  it('catches up only the latest recurring occurrence inside the 30 minute window', async () => {
    const initialNow = Date.parse('2026-07-29T00:00:00.000Z')
    const first = createService(undefined, () => initialNow)
    await first.load()
    const saved = await first.save({
      ...createInput(true),
      schedule: { kind: 'daily', time: '00:01', timezone: 'UTC' },
      outputPolicy: {
        directory: 'docs/周报',
        fileNameTemplate: 'catch-up.md',
        mode: 'create-only',
      },
    })
    await first.flush()

    const run = vi.fn(async () => ({
      artifact: {
        relativePath: 'docs/周报/catch-up.md',
        bytes: 8,
        sha256: 'c'.repeat(64),
      },
    }))
    const restarted = createService(
      { run, cancel: vi.fn(async () => {}) },
      () => initialNow + 10 * 60_000,
    )
    await restarted.load()
    await restarted.startRuntime({} as never)

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    const history = await restarted.listRuns(workspacePath, saved.task!.definition.id)
    expect(history.runs).toHaveLength(1)
    expect(history.runs[0]).toMatchObject({
      trigger: 'catch-up',
      scheduledFor: initialNow + 60_000,
      status: 'completed',
    })
    await restarted.stopRuntime()
  })

  it('catches up a missed daily diary draft later the same day, but not the next day', async () => {
    const initialNow = Date.parse('2026-07-29T00:00:00.000Z')
    const first = createService(undefined, () => initialNow)
    await first.load()
    const saved = await first.save({
      ...createInput(true),
      schedule: { kind: 'daily', time: '00:01', timezone: 'UTC' },
      outputPolicy: {
        directory: '个人计划/{year}/{month}',
        fileNameTemplate: '{monthDay}_{weekday}.md',
        mode: 'create-only',
      },
    })
    await first.flush()
    const run = vi.fn(async () => ({
      artifact: { relativePath: '个人计划/2026/07/0729_周三.md', bytes: 8, sha256: 'd'.repeat(64) },
    }))
    const sameDay = createService(
      { run, cancel: vi.fn(async () => {}) },
      () => initialNow + 9 * 3600_000,
    )
    await sameDay.load()
    await sameDay.startRuntime({} as never)
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(
      (await sameDay.listRuns(workspacePath, saved.task!.definition.id)).runs[0],
    ).toMatchObject({
      trigger: 'catch-up',
      status: 'completed',
    })
    await sameDay.stopRuntime()
    // Just after midnight the latest due draft belongs to yesterday: recorded as missed.
    const nextDayRun = vi.fn()
    const nextDay = createService(
      { run: nextDayRun, cancel: vi.fn(async () => {}) },
      () => initialNow + 2 * 86_400_000 + 30_000,
    )
    await nextDay.load()
    await nextDay.startRuntime({} as never)
    await vi.waitFor(async () =>
      expect(
        (await nextDay.listRuns(workspacePath, saved.task!.definition.id)).runs[0],
      ).toMatchObject({
        status: 'missed',
      }),
    )
    expect(nextDayRun).not.toHaveBeenCalled()
    await nextDay.stopRuntime()
  })

  it('reports an enabled task and notifies the list even if the first catch-up cannot start', async () => {
    const service = createService(undefined, () => Date.parse('2026-07-29T10:00:00.000Z'))
    await service.load()
    await service.startRuntime({} as never)
    const conflict = vi.spyOn(ScheduledTaskRunStore.prototype, 'hasOccurrenceConflict')
    try {
      const saved = await service.save({
        ...createInput(false),
        schedule: { kind: 'daily', time: '07:30', timezone: 'UTC' },
        outputPolicy: {
          directory: '个人计划/{year}/{month}',
          fileNameTemplate: '{monthDay}_{weekday}.md',
          mode: 'create-only',
        },
      })
      const changed = vi.fn()
      service.onChanged(changed)
      conflict.mockReturnValueOnce(true)
      const taskId = saved.task!.definition.id
      const result = await service.setEnabled({ workspacePath, taskId, enabled: true })
      expect(result.error?.message).toContain('任务已启用，今天的起草补跑失败')
      expect(changed).toHaveBeenCalledWith(workspacePath)
      expect((await service.get(workspacePath, taskId)).task?.activation.enabled).toBe(true)
    } finally {
      conflict.mockRestore()
      await service.stopRuntime()
    }
  })

  it('drafts today once when the daily diary task is enabled after its time', async () => {
    const now = Date.parse('2026-07-29T10:00:00.000Z')
    const run = vi.fn(async () => ({
      artifact: { relativePath: '个人计划/2026/07/0729_周三.md', bytes: 8, sha256: 'e'.repeat(64) },
    }))
    const service = createService({ run, cancel: vi.fn(async () => {}) }, () => now)
    await service.load()
    await service.startRuntime({} as never)
    const saved = await service.save({
      ...createInput(true),
      schedule: { kind: 'daily', time: '07:30', timezone: 'UTC' },
      outputPolicy: {
        directory: '个人计划/{year}/{month}',
        fileNameTemplate: '{monthDay}_{weekday}.md',
        mode: 'create-only',
      },
    })
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    // Re-enabling the same day does not queue a second draft.
    await service.setEnabled({ workspacePath, taskId: saved.task!.definition.id, enabled: true })
    const history = await service.listRuns(workspacePath, saved.task!.definition.id)
    expect(history.runs).toHaveLength(1)
    expect(history.runs[0]).toMatchObject({ trigger: 'catch-up' })
    await service.stopRuntime()
  })

  it('shares only a portable definition and requires device B to reconfirm only execution changes', async () => {
    const workspaceB = join(tempDir, 'workspace-b')
    const userDataB = join(tempDir, 'user-data-b')
    await mkdir(join(workspaceB, '.git/info'), { recursive: true })
    const serviceA = createService()
    await serviceA.load()
    const local = await serviceA.save(createInput(true))
    const first = await serviceA.save({
      ...createInput(true),
      taskId: local.task!.definition.id,
      expectedRevision: 1,
      definitionSource: 'shared',
    })
    const taskId = first.task!.definition.id
    const sharedRelativePath = join('.cclink-studio', 'shared', 'scheduled-tasks', `${taskId}.json`)
    const sharedA = join(workspacePath, sharedRelativePath)
    const sharedB = join(workspaceB, sharedRelativePath)
    await mkdir(join(workspaceB, '.cclink-studio/shared/scheduled-tasks'), { recursive: true })
    const mdA = join(workspacePath, first.task!.definition.instructionFile!)
    const mdB = join(workspaceB, first.task!.definition.instructionFile!)
    await mkdir(join(workspaceB, '定时任务'))
    await copyFile(sharedA, sharedB)
    await copyFile(mdA, mdB)
    expect(await readFile(sharedA, 'utf-8')).not.toContain('workspaceRef')
    expect(await readFile(sharedA, 'utf-8')).not.toContain(workspacePath)

    const workspaceStateB = {
      resolveLocalWorkspace: vi.fn(async (path: string) => ({
        valid: path === workspaceB,
        workspacePath: path === workspaceB ? workspaceB : null,
      })),
      getLocalProjectId: vi.fn(async (path: string) => (path === workspaceB ? 'project-b' : null)),
    } as unknown as WorkspaceStateService
    const serviceB = new ScheduledTaskService(workspaceStateB, {
      userDataPath: userDataB,
      homePath: tempDir,
      runExecutor: { run: vi.fn(), cancel: vi.fn(async () => {}) },
    })
    await serviceB.load()
    const discovered = await serviceB.list(workspaceB)
    expect(discovered.tasks[0]).toMatchObject({
      definition: { source: 'shared', workspaceRef: { path: workspaceB }, revision: 2 },
      activation: {
        enabled: false,
        confirmedTaskRevision: null,
        confirmedExecutionDigest: null,
      },
    })
    await serviceB.startRuntime({} as never)
    await expect(serviceB.runNow({ workspacePath: workspaceB, taskId })).resolves.toMatchObject({
      success: false,
      error: { code: 'SCHEDULED_TASK_CONFIRMATION_REQUIRED' },
    })
    const confirmed = await serviceB.setEnabled({
      workspacePath: workspaceB,
      taskId,
      enabled: true,
    })
    expect(confirmed.task?.activation).toMatchObject({
      enabled: true,
      confirmedTaskRevision: 2,
      confirmedExecutionDigest: first.task!.definition.executionDigest,
    })

    // Pausing here is the user's choice: reading the task again must not call it changed elsewhere.
    await serviceB.setEnabled({ workspacePath: workspaceB, taskId, enabled: false })
    const paused = await serviceB.list(workspaceB)
    expect(paused.tasks[0].activation).toMatchObject({ enabled: false, suspensionReason: null })
    await serviceB.setEnabled({ workspacePath: workspaceB, taskId, enabled: true })

    // A title-only edit bumps the revision without changing what runs: B stays enabled.
    await serviceA.save({
      ...createInput(true),
      taskId,
      expectedRevision: 2,
      definitionSource: 'shared',
      title: '改名后的周报',
    })
    await copyFile(sharedA, sharedB)
    const renamed = await serviceB.list(workspaceB)
    expect(renamed.tasks[0]).toMatchObject({
      definition: { revision: 3, title: '改名后的周报' },
      activation: { enabled: true, suspensionReason: null },
    })

    await serviceA.save({
      ...createInput(true),
      taskId,
      expectedRevision: 3,
      definitionSource: 'shared',
      instruction: '读取工作空间资料并生成新版 Markdown 周报。',
    })
    await copyFile(sharedA, sharedB)
    await copyFile(mdA, mdB)
    // New text alone keeps B enabled; a new time, scope or output place does not.
    expect((await serviceB.list(workspaceB)).tasks[0]).toMatchObject({
      definition: { revision: 4, instruction: '读取工作空间资料并生成新版 Markdown 周报。' },
      activation: { enabled: true, suspensionReason: null },
    })
    await serviceA.save({
      ...createInput(true),
      taskId,
      expectedRevision: 4,
      definitionSource: 'shared',
      schedule: { ...createInput(true).schedule, time: '10:00' },
    })
    await copyFile(sharedA, sharedB)
    const refreshed = await serviceB.list(workspaceB)
    expect(refreshed.tasks[0]).toMatchObject({
      definition: { revision: 5 },
      activation: { enabled: false, suspensionReason: 'definition-changed' },
    })
    // The definition changed while the device confirmation was open.
    await expect(
      serviceB.setEnabled({
        workspacePath: workspaceB,
        taskId,
        enabled: true,
        expectedExecutionDigest: renamed.tasks[0].definition.executionDigest,
      }),
    ).resolves.toMatchObject({
      success: false,
      error: { code: 'SCHEDULED_TASK_REVISION_CONFLICT' },
    })
    expect((await serviceB.list(workspaceB)).tasks[0].activation.enabled).toBe(false)
    await serviceB.stopRuntime()
  })

  it('preserves both definitions when either conversion hash mismatches', async () => {
    const service = createService()
    await service.load()
    const saved = await service.save(createInput(false))
    const taskId = saved.task!.definition.id
    const localPath = join(workspacePath, '.cclink-studio/scheduled-tasks', `${taskId}.json`)
    const sharedPath = join(
      workspacePath,
      '.cclink-studio/shared/scheduled-tasks',
      `${taskId}.json`,
    )
    const migrationDirectory = join(workspacePath, '.cclink-studio/scheduled-task-migrations')
    await mkdir(join(workspacePath, '.cclink-studio/shared/scheduled-tasks'), { recursive: true })
    await mkdir(migrationDirectory, { recursive: true })
    const sourceContents = await readFile(localPath, 'utf-8')
    const targetRecord = { ...JSON.parse(sourceContents), revision: 2, updatedAt: 2 }
    const targetContents = `${JSON.stringify(targetRecord, null, 2)}\n`
    await writeFile(sharedPath, targetContents, 'utf-8')
    await writeFile(join(migrationDirectory, `${taskId}.source.bak`), sourceContents, 'utf-8')
    await writeFile(
      join(migrationDirectory, `${taskId}.json`),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          operationId: '12345678-1234-1234-1234-123456789abc',
          workspaceId: 'project-1',
          taskId,
          from: 'local',
          to: 'shared',
          sourceRelativePath: `.cclink-studio/scheduled-tasks/${taskId}.json`,
          sourceBackupRelativePath: `.cclink-studio/scheduled-task-migrations/${taskId}.source.bak`,
          targetRelativePath: `.cclink-studio/shared/scheduled-tasks/${taskId}.json`,
          sourceRevision: 1,
          sourceFileSha256: '0'.repeat(64),
          targetRevision: 2,
          targetFileSha256: createHash('sha256').update(targetContents).digest('hex'),
          phase: 'target-written',
          createdAt: 1,
        },
        null,
        2,
      )}\n`,
      'utf-8',
    )

    const listed = await service.list(workspacePath)
    expect(listed).toMatchObject({
      success: true,
      tasks: [],
      issues: [{ taskId, kind: 'migration-conflict' }],
    })
    await expect(readFile(localPath, 'utf-8')).resolves.toBe(sourceContents)
    await expect(readFile(sharedPath, 'utf-8')).resolves.toBe(targetContents)
  })

  it('cancels a queued run when its task is deleted but lets the running snapshot finish', async () => {
    let finishFirst!: (value: {
      artifact: { relativePath: string; bytes: number; sha256: string }
    }) => void
    const run = vi.fn(
      () =>
        new Promise<{ artifact: { relativePath: string; bytes: number; sha256: string } }>(
          (resolve) => {
            finishFirst = resolve
          },
        ),
    )
    const service = createService({ run, cancel: vi.fn(async () => {}) })
    await service.load()
    const first = await service.save({ ...createInput(false), title: '第一个任务' })
    const second = await service.save({ ...createInput(false), title: '第二个任务' })
    await service.startRuntime({} as never)
    await service.runNow({ workspacePath, taskId: first.task!.definition.id })
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    const queued = await service.runNow({ workspacePath, taskId: second.task!.definition.id })
    expect(queued.run?.status).toBe('queued')

    await expect(
      service.delete({
        workspacePath,
        taskId: second.task!.definition.id,
        expectedRevision: 1,
      }),
    ).resolves.toMatchObject({ success: true })
    await expect(
      service.listRuns(workspacePath, second.task!.definition.id),
    ).resolves.toMatchObject({
      success: true,
      runs: [{ status: 'cancelled', error: { code: 'SCHEDULED_TASK_DEFINITION_REMOVED' } }],
    })

    await service.delete({
      workspacePath,
      taskId: first.task!.definition.id,
      expectedRevision: 1,
    })
    finishFirst({
      artifact: { relativePath: 'docs/周报/running.md', bytes: 1, sha256: 'f'.repeat(64) },
    })
    await vi.waitFor(async () => {
      const history = await service.listRuns(workspacePath, first.task!.definition.id)
      expect(history.runs[0]?.status).toBe('completed')
    })
    await service.stopRuntime()
  })

  it('disables an externally removed shared task and keeps its local history', async () => {
    const service = createService({
      run: vi.fn(async () => ({
        artifact: {
          relativePath: '.cclink-studio/scheduled-task-results/removed.md',
          bytes: 1,
          sha256: 'a'.repeat(64),
        },
      })),
      cancel: vi.fn(async () => {}),
    })
    await service.load()
    const saved = await service.save({
      ...createInput(true),
      definitionSource: 'shared',
    })
    const taskId = saved.task!.definition.id
    await service.startRuntime({} as never)
    await service.runNow({ workspacePath, taskId })
    await vi.waitFor(async () => {
      expect((await service.listRuns(workspacePath, taskId)).runs[0]?.status).toBe('completed')
    })
    await rm(join(workspacePath, '.cclink-studio/shared/scheduled-tasks', `${taskId}.json`))

    const listed = await service.list(workspacePath)

    expect(listed).toMatchObject({
      success: true,
      tasks: [],
      issues: [
        {
          taskId,
          kind: 'definition-removed',
          message: expect.stringContaining('运行历史仍保留'),
        },
      ],
    })
    await expect(service.listRuns(workspacePath, taskId)).resolves.toMatchObject({
      success: true,
      runs: [{ status: 'completed' }],
    })
    expect(
      JSON.parse(await readFile(join(userDataPath, 'scheduled-tasks/activations.json'), 'utf-8'))
        .activations[`project-1:${taskId}`],
    ).toMatchObject({ enabled: false, suspensionReason: 'definition-removed' })
  })
})

describe('ScheduledTaskService built-in daily flows (ADR 0029)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('catches up today 30 s after startup, then fires daily on the shared timer', async () => {
    vi.useFakeTimers()
    // 2026-11-28 23:22 in Shanghai; today's 06:10 has passed.
    let now = Date.parse('2026-11-28T15:22:00.000Z')
    vi.setSystemTime(now)
    const trigger = vi.fn(async () => {})
    const service = createService(undefined, () => now)
    await service.load()
    service.registerBuiltInFlow({
      id: 'techdaily',
      readSchedule: async () => ({ time: '06:10', timezone: 'Asia/Shanghai', catchUp: true }),
      trigger,
    })
    await service.startRuntime({} as never)
    try {
      expect(service.getBuiltInFlowPlan('techdaily')).toMatchObject({ trigger: 'catch-up' })
      now += 29_000
      await vi.advanceTimersByTimeAsync(29_000)
      expect(trigger).not.toHaveBeenCalled()
      now += 1_000
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() =>
        expect(trigger).toHaveBeenCalledWith('catch-up', Date.parse('2026-11-27T22:10:00.000Z')),
      )
      // Next: tomorrow 06:10 Shanghai, reached through 5-minute wall-clock checks.
      expect(service.getBuiltInFlowPlan('techdaily')).toMatchObject({
        trigger: 'scheduled',
        dueAt: Date.parse('2026-11-28T22:10:00.000Z'),
      })
      const target = Date.parse('2026-11-28T22:10:00.000Z')
      while (now < target) {
        const step = Math.min(5 * 60_000, target - now)
        now += step
        await vi.advanceTimersByTimeAsync(step)
      }
      await vi.waitFor(() => expect(trigger).toHaveBeenCalledTimes(2))
      expect(trigger).toHaveBeenLastCalledWith('scheduled', target)
    } finally {
      await service.stopRuntime()
    }
  })

  it('does not catch up when the flow is off, and re-plans after a settings change', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-11-28T15:22:00.000Z')
    vi.setSystemTime(now)
    let schedule: { time: string; timezone: string; catchUp: boolean } | null = null
    const trigger = vi.fn(async () => {})
    const service = createService(undefined, () => now)
    await service.load()
    service.registerBuiltInFlow({ id: 'techdaily', readSchedule: async () => schedule, trigger })
    await service.startRuntime({} as never)
    try {
      expect(service.getBuiltInFlowPlan('techdaily')).toBeNull()
      schedule = { time: '23:30', timezone: 'Asia/Shanghai', catchUp: true }
      await service.refreshBuiltInFlows()
      // Turned on before today's 23:30: plans it (nothing to catch up yet).
      expect(service.getBuiltInFlowPlan('techdaily')).toMatchObject({
        trigger: 'scheduled',
        dueAt: Date.parse('2026-11-28T15:30:00.000Z'),
      })
      now += 8 * 60_000
      await vi.advanceTimersByTimeAsync(8 * 60_000)
      await vi.waitFor(() => expect(trigger).toHaveBeenCalledWith('scheduled', now))
    } finally {
      await service.stopRuntime()
    }
  })

  it('picks up a flow that turns on later by itself and catches up today', async () => {
    vi.useFakeTimers()
    // 17:36 Shanghai: settings arrive by sync (or My Space appears) after the scheduler started.
    let now = Date.parse('2026-11-30T09:36:00.000Z')
    vi.setSystemTime(now)
    let schedule: { time: string; timezone: string; catchUp: boolean } | null = null
    const trigger = vi.fn(async () => {})
    const service = createService(undefined, () => now)
    await service.load()
    service.registerBuiltInFlow({ id: 'techdaily', readSchedule: async () => schedule, trigger })
    await service.startRuntime({} as never)
    try {
      expect(service.getBuiltInFlowPlan('techdaily')).toBeNull()
      schedule = { time: '06:10', timezone: 'Asia/Shanghai', catchUp: true }
      now += 5 * 60_000
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(service.getBuiltInFlowPlan('techdaily')).toMatchObject({ trigger: 'catch-up' })
      now += 30_000
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() =>
        expect(trigger).toHaveBeenCalledWith('catch-up', Date.parse('2026-11-29T22:10:00.000Z')),
      )
      // Moving the time of a planned flow never starts another catch-up.
      schedule = { time: '07:00', timezone: 'Asia/Shanghai', catchUp: true }
      await service.refreshBuiltInFlows()
      expect(service.getBuiltInFlowPlan('techdaily')).toMatchObject({
        trigger: 'scheduled',
        dueAt: Date.parse('2026-11-30T23:00:00.000Z'),
      })
    } finally {
      await service.stopRuntime()
    }
  })
})

function createService(
  runExecutor?: ScheduledTaskRunExecutor,
  now: () => number = () => Date.parse('2026-07-29T00:00:00.000Z'),
  workspaceProjectIds = new Map([[workspacePath, 'project-1']]),
): ScheduledTaskService {
  const workspaceStateService = {
    resolveLocalWorkspace: vi.fn(async (path: string) => ({
      valid: workspaceProjectIds.has(path),
      workspacePath: workspaceProjectIds.has(path) ? path : null,
    })),
    listLocalWorkspaces: () =>
      [...workspaceProjectIds].map(([workspacePath, projectId]) => ({ workspacePath, projectId })),
    getLocalProjectId: vi.fn(async (path: string) => workspaceProjectIds.get(path) ?? null),
  } as unknown as WorkspaceStateService
  return new ScheduledTaskService(workspaceStateService, {
    userDataPath,
    homePath: tempDir,
    now,
    runExecutor,
  })
}

function createInput(enable: boolean) {
  return {
    workspacePath,
    title: '每周工作总结',
    instruction: '读取工作空间资料并生成 Markdown 周报。',
    schedule: {
      kind: 'weekly' as const,
      time: '09:00',
      weekdays: [1],
      timezone: 'Asia/Shanghai',
    },
    resources: [{ kind: 'workspace' as const }],
    outputPolicy: {
      directory: 'docs/周报',
      fileNameTemplate: 'weekly-{date}.md',
      mode: 'create-only' as const,
    },
    enable,
  }
}
