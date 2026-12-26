import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFile, writeFile, rm, mkdtemp, realpath, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import { WorkTaskService } from './work-task-service'
import { FileService } from '../fs/file-service'
import { ProjectAffairHarness } from './project-affair-harness'
import type { GenerateAffair } from './project-research'
import type { ProjectAdvance, ProjectAffairSnapshot } from '../../shared/work-task/project-affair'
import { affairClockId } from '../../shared/scheduled-task/project-affair-clock'
import { parsePeriod, periodText } from './project-period'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))
let home: string,
  root: string,
  task: ProjectAffairSnapshot,
  scheduler: ScheduledTaskService,
  files: FileService,
  h: ProjectAffairHarness,
  now: number,
  dir: string,
  clock: string,
  off: () => void,
  issue: boolean
const worker = vi.fn<GenerateAffair>()
const fallback = vi.fn()
const access = <T>(fn: () => Promise<T>) =>
  files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, fn)
const quote = '实测可见光透过率百分之九十'
const day = 86400000
async function boot() {
  const ws = {
    resolveLocalWorkspace: async (path: string) => ({ valid: path === root, workspacePath: path }),
    getLocalProjectId: async () => 'local',
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'local' }],
  }
  scheduler = new ScheduledTaskService(ws as never, {
    userDataPath: home,
    homePath: home,
    now: () => now,
    runExecutor: { run: fallback, cancel: vi.fn() },
  })
  await scheduler.load()
  const service = new WorkTaskService(files)
  h = new ProjectAffairHarness(service.affairs, join(home, 'receipts'), worker, () => {}, scheduler)
  off = scheduler.registerAffairRunner((run, d, signal) => access(() => h.dispatch(run, d, signal)))
  await scheduler.startRuntime({} as never)
  return service
}
async function stop() {
  await scheduler.stopRuntime()
  off()
  await h.stop()
}
const active = () => access(() => h.read(root, task.path))
async function action(action: ProjectAdvance['action']) {
  const current = await active()
  await access(() =>
    h.command(root, {
      action,
      id: task.id,
      path: task.path,
      revision: current.execution!.revision,
    }),
  )
}
const runs = async () => (await scheduler.listRuns(root, clock)).runs
async function settled() {
  await vi.waitFor(
    async () => {
      const result = await runs()
      expect(result.length).toBeGreaterThan(0)
      expect(result.every((r) => !['running', 'queued'].includes(r.status))).toBe(true)
    },
    { timeout: 5000, interval: 30 },
  )
  return (await runs())[0]
}
async function tick() {
  await scheduler['handleDueOccurrences']()
  return settled()
}
beforeEach(async () => {
  now = Date.parse('2026-12-01T08:00:00Z')
  home = await realpath(await mkdtemp(join(tmpdir(), 'affair-clock-')))
  root = join(home, 'project')
  await mkdir(root, { recursive: true })
  files = new FileService({ getActiveWorkspace: () => root })
  const service = await boot()
  issue = false
  fallback.mockReset()
  worker.mockReset().mockImplementation(async (role, prompt) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!)
    return role === 'execute'
      ? JSON.stringify({ paragraphs: [{ text: '核验结果', source: '数据.md', quote }] })
      : JSON.stringify({
          checks: data.checks.map((_: unknown, index: number) => ({
            index,
            pass: true,
            reason: '已验证',
          })),
          issue: issue ? '超出预警阈值' : undefined,
        })
  })
  task = await access(() =>
    service.affairs.create(root, {
      root,
      title: '镜片周报',
      goal: '检查数据',
      acceptance: '逐字引证',
      schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
    }),
  )
  dir = dirname(task.path)
  clock = affairClockId(task.id)
  await writeFile(join(dir, '证据', '数据.md'), quote)
})
afterEach(async () => {
  await stop()
  await rm(home, { recursive: true, force: true })
})
it('round trips the shared weekly schedule fields and rejects invalid times', () => {
  const schedule = {
    kind: 'weekly' as const,
    weekdays: [1, 5],
    time: '09:00',
    timezone: 'Asia/Seoul',
  }
  expect(parsePeriod(periodText(schedule))).toEqual(schedule)
  expect(() => parsePeriod('## 周期\n每天 29:00 · UTC')).toThrow()
})
it('keeps trial offline from activation and uses the same runner and independent artifacts on the next occurrence', async () => {
  await action('trial')
  const first = await settled()
  expect(first, JSON.stringify(first)).toMatchObject({ trigger: 'manual', status: 'completed' })
  expect((await active()).execution?.period).toMatchObject({ round: 1, enabled: false })
  expect((await scheduler.runNow({ workspacePath: root, taskId: clock })).success).toBe(false)
  expect(
    (await scheduler.setEnabled({ workspacePath: root, taskId: clock, enabled: true })).success,
  ).toBe(false)
  await action('enable')
  expect((await active()).execution?.period?.nextRunAt).toBe(now + 3600000)
  await writeFile(join(dir, '证据', '数据.md'), '今日数据\n' + quote)
  now += 3600000
  expect(await tick()).toMatchObject({ trigger: 'scheduled', status: 'completed' })
  expect((await active()).execution?.period?.rounds).toHaveLength(2)
  expect(await readFile(join(dir, '轮次', 'R1', '报告.md'), 'utf8')).toContain('第 1 行')
  expect(await readFile(join(dir, '轮次', 'R2', '报告.md'), 'utf8')).toContain('第 2 行')
  await action('disable')
  now += day
  await tick()
  expect(await runs()).toHaveLength(2)
  expect(worker).toHaveBeenCalledTimes(4)
  expect(fallback).not.toHaveBeenCalled()
})
it('keeps one pending finding across restarts, skips the next occurrence and resumes only on acknowledgement', async () => {
  issue = true
  await action('enable')
  now += 3600000
  await tick()
  expect((await active()).execution).toMatchObject({
    status: 'decision',
    period: { issue: '超出预警阈值' },
  })
  await stop()
  await boot()
  expect((await access(() => h.list(root)))[0].activity).toBe('待你决定')
  await expect(action('trial')).rejects.toThrow(/上一轮/)
  now += day
  expect((await tick()).status).toBe('skipped')
  expect(worker).toHaveBeenCalledTimes(2)
  expect((await active()).execution?.period?.round).toBe(1)
  await writeFile(join(dir, '证据', '数据.md'), '明日数据\n' + quote)
  await action('resolve')
  issue = false
  now += day
  expect((await tick()).status).toBe('completed')
  expect((await active()).execution?.period?.round).toBe(2)
})
it('catches up exactly once, refuses replay of a stale activation and records out-of-window misses', async () => {
  await action('enable')
  const file = join(home, 'scheduled-tasks', 'activations.json')
  const activation = await readFile(file)
  await stop()
  now += 3600000 + 60000
  await boot()
  expect(await settled()).toMatchObject({ trigger: 'catch-up', status: 'completed' })
  await stop()
  await writeFile(file, activation)
  await boot()
  expect(await runs()).toHaveLength(1)
  await stop()
  now += day + 3600000
  await boot()
  expect((await runs())[0].status).toBe('missed')
  expect(worker).toHaveBeenCalledTimes(2)
})
it('does not grant new files or run periodic code through Markdown edits', async () => {
  await action('enable')
  await writeFile(join(dir, '证据', '额外.md'), 'unapproved')
  now += 3600000
  expect((await tick()).status).toBe('failed')
  expect((await active()).execution?.period?.changed).toBe(true)
  await writeFile(join(dir, '方案.md'), task.plan + '\n## 代码修改\n- test.js')
  now += day
  expect((await tick()).status).toBe('failed')
  expect(worker).not.toHaveBeenCalled()
  expect(fallback).not.toHaveBeenCalled()
})
it('retains an interrupted round without recurring automatically, and resumes only after confirmation', async () => {
  worker.mockImplementationOnce(
    async (_role, _prompt, signal) =>
      new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Error('stopped')), { once: true })
      }),
  )
  await action('enable')
  now += 3600000
  await scheduler['handleDueOccurrences']()
  await vi.waitFor(() => expect(worker).toHaveBeenCalledTimes(1))
  await stop()
  await boot()
  expect((await active()).execution).toMatchObject({ status: 'paused', period: { round: 1 } })
  now += day
  expect((await tick()).status).toBe('skipped')
  expect(worker).toHaveBeenCalledTimes(1)
  await action('auto')
  await h.settled(root, task.id)
  expect((await active()).execution).toMatchObject({ status: 'done', period: { round: 1 } })
  expect(worker).toHaveBeenCalledTimes(3)
})
it('does not transfer activation to another local device profile', async () => {
  await action('enable')
  await stop()
  const original = home
  try {
    home = join(original, 'device-b')
    await mkdir(home)
    now += 3600000
    await boot()
    expect((await active()).execution?.period).toMatchObject({ enabled: false, nextRunAt: null })
    expect(worker).not.toHaveBeenCalled()
  } finally {
    home = original
  }
})
