import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  nextReminder,
  parseReminder,
  patchReminder,
  renderReminder,
  reminderCommand,
  type ReminderView,
} from '../../shared/scheduled-task/reminder'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { ScheduledTaskRun } from '../../shared/scheduled-task/scheduled-task-types'
import type { StudioNotifications } from './studio-notifications'
import { ReminderToolModule } from '../mcp/modules/reminders'
import { ReminderStore } from './reminder-store'

const send = vi.fn(() => '已请求')
const notifications = {
  send,
  emit: vi.fn(),
  dispose: vi.fn(),
  message: vi.fn(),
} as unknown as StudioNotifications
const projectId = randomUUID()
let root: string, scope: string, now: number, store: ReminderStore
const at = (time: string, day = '18') => Date.parse('2026-12-' + day + 'T' + time + ':00+08:00')
function setup() {
  return new ReminderStore(
    root,
    {
      projects: async () => [{ workspacePath: scope, projectId }],
      busy: async () => false,
      tasks: async () => ['task'],
      exclude: async () => {},
      now: () => now,
      rearm: () => {},
    },
    notifications,
  )
}
beforeEach(async () => {
  vi.clearAllMocks()
  now = at('09:00')
  root = await realpath(await mkdtemp(join(tmpdir(), 'studio-reminders-')))
  scope = join(root, 'project')
  await mkdir(join(scope, '.cclink-studio'), { recursive: true })
  await writeFile(join(scope, '.cclink-studio', 'project.json'), JSON.stringify({ projectId }))
  store = setup()
  await store.start()
})
afterEach(async () => {
  await store.stop()
  await rm(root, { recursive: true, force: true })
})
function source(rule = '每天 10:30') {
  return (
    renderReminder({
      cclink: 'reminder/1',
      id: randomUUID(),
      timezone: 'Asia/Shanghai',
      title: '作息',
      ...(rule.includes('运行') ? { taskId: 'task' } : {}),
      rows: [{ id: 'a', rule, text: '喝水 | 活动' }],
    }) + '\n我的备注\n'
  )
}
async function create(raw = source(), path: string | null = scope) {
  const res = await store.command({ action: 'create', scope: path, raw })
  if (!res.ok) throw Error(res.error)
  return res.items.find((i) => i.file === res.saved)!
}
const ref = (i: ReminderView) => ({ scope: i.scope, file: i.file, revision: i.revision })
it('only reads the dedicated table, handles date limits and skips weekends', () => {
  const raw = source()
  expect(parseReminder(raw).rows[0].text).toBe('喝水 | 活动')
  expect(() => parseReminder(raw.replace('10:30', '25:30'))).toThrow(/第/)
  expect(nextReminder('2026-12-18 至 2026-12-20 09:00', 'Asia/Shanghai', now)).toBe(
    at('09:00', '19'),
  )
  expect(nextReminder('工作日 09:00', 'Asia/Shanghai', now)).toBe(at('09:00', '21'))
  expect(nextReminder('2026-12-18 09:00', 'Asia/Shanghai', now)).toBeNull()
})
it('replaces a rule, keeps notes and rejects stale or dirty writes before restart', async () => {
  const i = await create()
  const raw = patchReminder(i.raw, 'a', { ...i.doc!.rows[0], rule: '每天 10:25' })
  const cmd = { action: 'save' as const, ...ref(i), raw }
  await store.command({ action: 'editing', ...ref(i), value: true })
  expect(await store.command(cmd, true)).toMatchObject({ ok: false })
  await store.command({ action: 'editing', ...ref(i), value: false })
  expect(await store.command(cmd, true)).toMatchObject({ ok: true })
  expect(await store.command(cmd)).toMatchObject({ ok: false })
  expect(await readFile(join(scope, '提醒/本机', i.file), 'utf8')).toContain('我的备注')
  await store.stop()
  store = setup()
  await store.start()
  now = at('10:25')
  await store.tick()
  await store.tick()
  now = at('10:30')
  await store.tick()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(
    'notifySchedule',
    '喝水 | 活动',
    '作息',
    expect.objectContaining({ row: 'a', file: i.file, scope }),
  )
})
it('ignores mismatched tasks, other projects, success and replay', async () => {
  const i = await create(source('周报 · 运行失败'))
  const run = {
    workspaceRef: { kind: 'local', path: scope },
    workspaceId: projectId,
    id: 'one',
    status: 'failed',
    taskId: 'task',
    finishedAt: now,
  } as ScheduledTaskRun
  await store.tick({ ...run, workspaceId: 'other' })
  await store.tick({ ...run, taskId: 'other' })
  await store.tick({ ...run, id: 'two', status: 'completed' })
  expect(send).not.toHaveBeenCalled()
  await store.tick(run)
  await store.stop()
  store = setup()
  await store.start()
  await store.tick(run)
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(
    'notifyCondition',
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ file: i.file }),
  )
})
it('pauses broken files, skips one occurrence, never replays a missed minute', async () => {
  const i = await create()
  const personal = await create(source(), null)
  await store.command({ action: 'skip', ...ref(personal), row: 'a' })
  await writeFile(join(scope, '提醒/本机', i.file), 'invalid')
  now = at('10:30')
  await store.tick()
  expect(send).not.toHaveBeenCalled()
  now = at('10:35', '19')
  await store.tick()
  expect(send).not.toHaveBeenCalled()
  now = at('10:30', '20')
  await store.tick()
  expect(send).toHaveBeenCalledTimes(1)
  const list = await store.command({ action: 'list', scope })
  expect(list).toMatchObject({ ok: true, items: [{ enabled: false, problem: expect.any(String) }] })
})
it('anchors relative times to the start of the turn, not when the user approves', async () => {
  const run = { startedAt: now, status: 'running' } as AgentRuntimeRunRecord
  const tool = new ReminderToolModule(
    store,
    async () => undefined,
    () => run,
  )
  const ctx = {
    agentRunId: 'run',
    conversationId: 'chat',
    trustedWorkspace: { kind: 'global' as const, workspaceKey: null },
    confirmationGranted: true,
  }
  now += 10 * 60000
  const result = await tool.execute('reminder_save', { title: '看构建', minutesFromNow: 30 }, ctx)
  expect(result).toMatchObject({
    enabled: true,
    upcoming: [{ at: new Date(run.startedAt + 30 * 60000).toString() }],
  })
  run.status = 'cancelled'
  await expect(tool.execute('notify_user', { body: '完成' }, ctx)).rejects.toThrow('已结束')
})

it('rejects links, path traversal and unauthorized cross-scope access', async () => {
  await symlink(root, join(scope, '提醒'))
  expect(await store.command({ action: 'create', raw: source(), scope })).toMatchObject({
    ok: false,
  })
  const i = await create(source(), null)
  expect(
    reminderCommand.safeParse({ action: 'remove', ...ref(i), file: '../x.reminder.md' }).success,
  ).toBe(false)
  const tool = new ReminderToolModule(
    store,
    async () => undefined,
    () => null,
  )
  const ctx = {
    conversationId: 'chat',
    agentRunId: 'run',
    trustedWorkspace: { kind: 'local' as const, rootPath: scope, workspaceKey: scope },
  }
  await expect(
    tool.execute('reminder_list', { scope: 'personal', file: i.file }, ctx),
  ).rejects.toThrow(/确认/)
  await expect(
    tool.execute('reminder_list', { scope: 'personal' }, { ...ctx, confirmationGranted: true }),
  ).rejects.toThrow(/选择/)
  await expect(
    tool.execute(
      'reminder_list',
      { scope: 'personal', file: i.file },
      { ...ctx, confirmationGranted: true },
    ),
  ).resolves.toMatchObject({ items: [{ raw: i.raw }] })
  await expect(tool.execute('notify_user', { body: '第一版完成' }, ctx)).rejects.toThrow(/确认/)
  await expect(
    tool.execute(
      'reminder_save',
      {
        scope: 'personal',
        file: i.file,
        revision: i.revision,
        raw: i.raw.replace('10:30', '10:20'),
      },
      { ...ctx, confirmationGranted: true },
    ),
  ).resolves.toMatchObject({ enabled: true, rows: [{ rule: '每天 10:20' }] })
})
