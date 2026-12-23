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
    expect.any(Function),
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
    expect.any(Function),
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
  ).rejects.toThrow('缺少本次工具授权')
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
  await expect(tool.execute('notify_user', { body: '第一版完成' }, ctx)).rejects.toThrow(
    '缺少本次工具授权',
  )
  expect(send).not.toHaveBeenCalled()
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

it('records native failure without replacing a later pause with a late OS result', async () => {
  const item = await create()
  now = at('10:30')
  await store.tick()
  const report = vi.mocked(store.notifications.send).mock.calls.at(-1)![4]!
  report('系统通知发送失败')
  const result = await store.command({ action: 'list', scope })
  expect(result).toMatchObject({
    ok: true,
    items: [{ last: expect.stringContaining('系统通知发送失败') }],
  })
  await store.command({ action: 'enable', ...ref(item), value: false })
  report('系统已接收通知')
  expect(await store.command({ action: 'list', scope })).toMatchObject({
    ok: true,
    items: [{ last: '已暂停' }],
  })
})

it('on wake delivers only the current minute per row, even across multiple days', async () => {
  await create(source())
  await create(source('2026-12-18 至 2026-12-21 10:30'), null)
  await create(source('每天 10:29'))
  now = at('10:30', '20') + 10_000
  await store.tick()
  await store.tick()
  expect(send).toHaveBeenCalledTimes(2)
  expect(await store.command({ action: 'list', scope: null })).toMatchObject({
    items: [{ upcoming: [{ at: at('10:30', '21') }] }],
  })
})

it('keeps skipped occurrences and startup suppression when catching up', async () => {
  const i = await create()
  now = at('11:00', '18')
  await store.command({ action: 'skip', ...ref(i), row: 'a' })
  now = at('10:30', '19')
  await store.tick()
  expect(send).not.toHaveBeenCalled()
  await store.stop()
  now = at('10:30', '21')
  store = setup()
  await store.start()
  await store.tick()
  expect(send).not.toHaveBeenCalled()
})

it('cannot report a phantom enabled plan or orphan its Markdown if the first state write fails', async () => {
  const path = join(root, 'reminder-state.json')
  await mkdir(path)
  const raw = source()
  expect(await store.command({ action: 'create', scope, raw })).toMatchObject({ ok: false })
  await rm(path, { recursive: true })
  expect(await store.command({ action: 'list', scope })).toMatchObject({ ok: true, items: [] })
  expect(store.dueAt).toBeNull()
  await create(raw)
  now = at('10:30')
  await store.tick()
  expect(send).toHaveBeenCalledOnce()
})

it('does not change files, enabled state or the armed deadline on state write failure', async () => {
  const i = await create()
  const wake = store.dueAt
  const path = join(root, 'reminder-state.json')
  await rm(path)
  await mkdir(path)
  for (const command of [
    { action: 'save', ...ref(i), raw: i.raw.replace('10:30', '10:00') },
    { action: 'remove', ...ref(i) },
    { action: 'enable', ...ref(i), value: false },
    { action: 'skip', ...ref(i), row: 'a' },
  ] as const)
    expect(await store.command(command)).toMatchObject({ ok: false })
  await rm(path, { recursive: true })
  expect(await readFile(join(scope, '提醒/本机', i.file), 'utf8')).toBe(i.raw)
  expect(store.dueAt).toBe(wake)
  expect(await store.command({ action: 'list', scope })).toMatchObject({
    items: [{ enabled: true, upcoming: [{ at: at('10:30') }] }],
  })
  now = at('10:30')
  await store.tick()
  expect(send).toHaveBeenCalledOnce()
})

it('rolls back the staged state if creating the Markdown file fails', async () => {
  const i = await create()
  const before = await readFile(join(root, 'reminder-state.json'), 'utf8')
  const raw = source()
  const doc = parseReminder(raw)
  const file = join(scope, '提醒/本机', doc.title + '-' + doc.id.slice(0, 8) + '.reminder.md')
  await writeFile(file, '已有文件')
  expect(await store.command({ action: 'create', scope, raw })).toMatchObject({ ok: false })
  expect(await readFile(file, 'utf8')).toBe('已有文件')
  expect(await readFile(join(root, 'reminder-state.json'), 'utf8')).toBe(before)
  now = at('10:30')
  await store.tick()
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]).toContainEqual(expect.objectContaining({ file: i.file }))
})

it('rejects an Agent write until the draft is discarded or the renderer is replaced', async () => {
  const i = await create()
  const save = { action: 'save' as const, ...ref(i), raw: i.raw.replace('10:30', '10:15') }
  await store.command({ action: 'editing', ...ref(i), value: true })
  expect(await store.command(save, true)).toMatchObject({
    ok: false,
    error: expect.stringContaining('未保存'),
  })
  store.clearEditing()
  expect(await store.command(save, true)).toMatchObject({ ok: true })
  expect(await store.command({ action: 'remove', ...ref(i) })).toMatchObject({ ok: false })
  expect(await readFile(join(scope, '提醒/本机', i.file), 'utf8')).toBe(save.raw)
})

it('shows and saves the same final row when the preceding notes exceed the old preview limit', async () => {
  const i = await create(source().replace('## 提醒', '保留的备注。'.repeat(2400) + '\n## 提醒'))
  const raw = i.raw.replace('10:30', '10:25')
  const tool = new ReminderToolModule(
    store,
    async () => undefined,
    () => null,
  )
  const params = { file: i.file, revision: i.revision, raw }
  const ctx = {
    agentRunId: 'run',
    conversationId: 'chat',
    trustedWorkspace: { kind: 'local' as const, rootPath: scope, workspaceKey: scope },
  }
  const policy = tool.getExecutionPolicy('reminder_save', params, ctx)
  expect(policy?.summary?.at(-1)?.value).toBe(raw)
  await expect(tool.execute('reminder_save', params, ctx)).rejects.toThrow('缺少本次工具授权')
  expect(await readFile(join(scope, '提醒/本机', i.file), 'utf8')).toBe(i.raw)
  await expect(
    tool.execute('reminder_save', params, { ...ctx, confirmationGranted: true }),
  ).resolves.toMatchObject({ enabled: true, rows: [{ rule: '每天 10:25' }] })
  expect(await readFile(join(scope, '提醒/本机', i.file), 'utf8')).toBe(raw)
})

it('persists the exact task ID shown for a new conditional reminder', async () => {
  const tool = new ReminderToolModule(
    store,
    async () => undefined,
    () => null,
  )
  const params = {
    title: '周报',
    taskId: 'task',
    rows: [{ id: 'weekly', rule: '周报 · 运行成功', text: '周报可查看' }],
  }
  const ctx = {
    agentRunId: 'run',
    conversationId: 'chat',
    trustedWorkspace: { kind: 'local' as const, rootPath: scope, workspaceKey: scope },
  }
  const summary = tool.getExecutionPolicy('reminder_save', params, ctx)?.summary
  const approved = summary?.find((row) => row.label === '关联任务 ID')?.value
  expect(approved).toBe('task')
  await tool.execute('reminder_save', params, { ...ctx, confirmationGranted: true })
  expect(await store.command({ action: 'list', scope })).toMatchObject({
    items: [{ enabled: true, doc: { taskId: approved } }],
  })
})
