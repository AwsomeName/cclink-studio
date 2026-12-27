import {
  chmod,
  stat,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { runPromotionAssets } from '../fs/promotion-assets'
import { TrustedIpcRegistrationScope } from '../ipc/trusted-renderer-guard'
import { registerPromotionTopics } from './topic-ipc'
import { promotionTopicsIpc, topicCommand, type TopicCommand } from '../../shared/promotion-topics'
import { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { TopicService } from './topic-service'

const ipc = vi.hoisted(() => ({ handle: vi.fn(), removeHandler: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '' }, ipcMain: ipc }))

let temp: string
let a: string
let b: string
let now: number
let files: FileService
let scheduler: ScheduledTaskService
let service: TopicService
const changed = vi.fn()
const scope = {
  getFixedSpaces: () => ({}),
  assertWorkspaceOrigin: async () => {},
} as unknown as WorkspaceStateService
const git = {
  run: vi.fn(async (root: string, args: string[]) => ({
    stdout: args[0] === 'rev-parse' ? root : '新增实时预览\n修复刷新问题',
    stderr: '',
  })),
}
function start() {
  return new TopicService(scope, scheduler, files, git, changed, () => now)
}
function run(cmd: TopicCommand, path = a) {
  return service.command(path, cmd, () => {})
}
const settings = { type: 'settings', enabled: true, time: '09:00' } as const
const read = { type: 'read' } as const
const planPath = () => join(a, '宣发', '选题与排期.json')

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'studio-topics-')))
  a = join(temp, 'a')
  b = join(temp, 'b')
  await mkdir(a)
  await mkdir(b)
  now = new Date(2026, 11, 31, 8, 59, 59).getTime()
  changed.mockClear()
  git.run.mockClear()
  files = new FileService({ getActiveWorkspace: () => a })
  scheduler = new ScheduledTaskService(scope, {
    userDataPath: temp,
    homePath: temp,
    now: () => now,
  })
  await scheduler.load()
  service = start()
})

afterEach(async () => {
  service.dispose()
  await scheduler.stopRuntime()
  vi.useRealTimers()
  await rm(temp, { recursive: true, force: true })
})

it('reads evidence only inside this workspace, durably adopts and skips, creates, edits and hands off without writing manuscripts', async () => {
  const library = join(a, '宣发素材库')
  const feature = join(library, '实时预览')
  await mkdir(feature, { recursive: true })
  await mkdir(join(a, '.git'))
  await writeFile(join(a, 'README.md'), '# 预览工具')
  for (const name of ['功能说明.md', '画面.png', '.hidden', '介绍.mov'])
    await writeFile(join(feature, name), 'test')
  await symlink(b, join(library, '其他项目'))
  await symlink(join(a, 'README.md'), join(feature, '参考'))
  const before = await readdir(feature)
  const batch = await run({ type: 'generate' })
  expect(batch.features).toMatchObject([{ name: '实时预览', count: 2 }])
  expect(batch.candidates.map((t) => t.reason).join()).toMatch(/近期提交.*README/)
  const [first, second] = batch.candidates
  await Promise.all([run({ type: 'adopt', id: first.id }), run({ type: 'skip', id: second.id })])
  await expect(run({ type: 'adopt', id: first.id })).rejects.toThrow('处理')
  const created = await run({
    type: 'create',
    topic: {
      title: '手动题目',
      angle: '实际体验',
      date: '2027-01-03',
      platforms: [],
      feature: null,
    },
  })
  expect(created.scheduled[0]).toMatchObject({
    id: first.id,
    date: '2027-01-01',
    status: 'ready',
    feature: '实时预览',
  })
  expect(created.candidates).toHaveLength(batch.candidates.length - 2)
  const id = created.scheduled[1].id
  await expect(run({ type: 'handoff', id })).rejects.toThrow('平台')
  await run({ type: 'edit', id, date: '2027-01-05', platforms: ['公众号', '掘金'] })
  const handed = await run({ type: 'handoff', id })
  expect(handed.scheduled[1]).toMatchObject({
    id,
    title: '手动题目',
    angle: '实际体验',
    date: '2027-01-05',
    platforms: ['公众号', '掘金'],
    status: 'handed',
  })
  service.dispose()
  service = start()
  expect(await run(read)).toEqual(handed)
  expect(await readdir(feature)).toEqual(before)
  expect(await readdir(join(a, '宣发'))).toEqual(['选题与排期.json'])
  expect(await run(read, b)).toMatchObject({
    enabled: false,
    scheduled: [],
    candidates: [],
    draftTopicId: null,
  })
  await expect(run({ type: 'remove', id }, b)).rejects.toThrow('移出')
  expect(await readdir(b)).toEqual([])
  expect(await run({ type: 'remove', id })).toMatchObject({ draftTopicId: null })
})

it('uses only current library media and refreshes a single feature without losing other topics', async () => {
  const feature = '01-预览'
  const dir = join(a, '宣发素材库', feature)
  await mkdir(dir, { recursive: true })
  await mkdir(join(a, '宣发素材库', '导出'))
  await writeFile(join(a, 'README.md'), '# 无关项目说明')
  for (const name of ['a.PNG', 'b.gif', 'c.mov', 'notes.txt', '功能说明.md'])
    await writeFile(join(dir, name), 'original')
  await symlink(join(dir, 'a.PNG'), join(dir, 'link.png'))
  const scan = await runPromotionAssets(
    files,
    { workspacePath: a, command: { action: 'scan', folder: feature } },
    async () => false,
    () => {},
  )
  if (!scan.success) throw Error(scan.error.message)
  const { name, revision } = scan.library!.selected!.assets.find((item) => item.name === 'b.gif')!
  await writeFile(
    join(dir, '.assets-meta.JSON'),
    JSON.stringify({ version: 1, outdated: [{ name, revision }] }),
  )
  const other = await run({ type: 'generate', feature: '导出' })
  const batch = await run({ type: 'generate', feature })
  expect(batch.features[0]).toMatchObject({
    name: feature,
    count: 2,
    available: { image: 1, gif: 0, video: 1 },
    outdatedCount: 1,
  })
  expect(batch.candidates.filter((t) => t.feature !== feature)).toEqual(other.candidates)
  const focused = batch.candidates.filter((t) => t.feature === feature)
  expect(focused).toHaveLength(3)
  for (const topic of focused) {
    expect(topic.reason).toContain('2 份可用素材')
    expect(topic.title).toContain(feature)
  }
  const adopted = await run({ type: 'adopt', id: focused[0].id })
  await writeFile(join(dir, 'b.gif'), 'replacement')
  const next = await run({ type: 'generate', feature })
  expect(next.scheduled).toEqual(adopted.scheduled)
  expect(next.features[0].count).toBe(3)
  expect(next.candidates.some((t) => t.title === focused[0].title)).toBe(false)
  expect(next.candidates.filter((t) => t.feature !== feature)).toEqual(other.candidates)
  expect(await run(read)).toEqual(next)
  await writeFile(join(dir, '.assets-meta.JSON'), '{broken')
  const corrupt = await run({ type: 'generate', feature })
  expect(corrupt.features.find((f) => f.name === feature)).toMatchObject({
    count: 0,
    metadataError: expect.any(String),
  })
  expect(corrupt.candidates[0].reason).toContain('未使用素材')
  await rm(dir, { recursive: true })
  await expect(run({ type: 'generate', feature })).rejects.toThrow('功能目录已变化')
  expect((await run(read)).candidates).toEqual(corrupt.candidates)
  expect(topicCommand.safeParse({ type: 'generate', feature: '../other' }).success).toBe(false)
})

it('rolls over the candidate pool and deduplicates concurrent daily generation, manual runs and restarts', async () => {
  await writeFile(join(a, 'README.md'), '# 离线设计')
  await run(settings)
  expect(await service.runDaily(a)).toBeNull()
  now += 1000
  const results = await Promise.all([service.runDaily(a), service.runDaily(a)])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(changed).toHaveBeenCalledTimes(1)
  const daily = await run(read)
  expect(daily).toMatchObject({
    lastGeneratedDate: '2026-12-31',
    lastSource: 'daily',
    generation: 1,
  })
  expect(daily.candidates[0].title).toContain('离线设计')
  service.dispose()
  service = start()
  await service.restore(a)
  expect(await service.runDaily(a)).toBeNull()
  expect(await run(read)).toEqual(daily)
  now += 86400000
  expect((await run(read)).candidates).toEqual([])
  expect((await service.runDaily(a))?.generation).toBe(2)
  now += 86400000
  const manual = await run({ type: 'generate' })
  expect(await service.runDaily(a)).toBeNull()
  expect(await run(read)).toEqual(manual)
  await run({ ...settings, enabled: false })
  now += 86400000
  expect(await service.runDaily(a)).toBeNull()
})

it('fires on the shared Studio scheduler after restore without a renderer and unregisters when disabled', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  await writeFile(join(a, 'README.md'), '# 定时选题')
  await run(settings)
  service.dispose()
  service = start()
  await service.restore(a)
  await scheduler.startRuntime({} as never)
  expect(scheduler.getRuntimeStatus().timerDueAt).toBe(now + 1000)
  now += 1000
  await vi.advanceTimersByTimeAsync(1000)
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(a))
  expect((await run(read)).lastSource).toBe('daily')
  await run({ ...settings, enabled: false })
  expect(scheduler.getRuntimeStatus().timerDueAt).toBeNull()
})

it('does not fabricate recommendations, create missing asset directories or read Git from a parent', async () => {
  const empty = await run(read)
  expect(empty.assetNotice).toContain('未找到')
  expect(await readdir(a)).toEqual([])
  const batch = await run({ type: 'generate' })
  expect(batch.candidates).toEqual([])
  expect(batch.summary).toContain('无可读 README')
  await writeFile(join(b, 'README.md'), '# 隔离内容')
  await symlink(join(b, 'README.md'), join(a, 'README.md'))
  await symlink(b, join(a, '宣发素材库'))
  expect((await run({ type: 'generate' })).candidates).toEqual([])
  expect(git.run).not.toHaveBeenCalled()
})

it('refuses damaged or linked plans, invalid dates and stale activations', async () => {
  await symlink(b, join(a, '宣发'))
  await expect(run(settings)).rejects.toThrow('符号链接')
  expect(await readdir(b)).toEqual([])
  await rm(join(a, '宣发'))
  await expect(
    service.command(a, settings, () => {
      throw Error('切换')
    }),
  ).rejects.toThrow('切换')
  await mkdir(join(a, '宣发'))
  await writeFile(planPath(), '{broken')
  await expect(run(settings)).rejects.toThrow('已保留')
  expect(await readFile(planPath(), 'utf8')).toBe('{broken')
  expect(topicCommand.safeParse({ ...settings, time: '24:00' }).success).toBe(false)
  expect(topicCommand.safeParse({ ...settings, publish: true }).success).toBe(false)
  expect(
    topicCommand.safeParse({
      type: 'create',
      topic: { title: '示例', angle: '', date: '2027-02-29', platforms: [], feature: null },
    }).success,
  ).toBe(false)
})

it('binds IPC to a trusted activation, rejects publishing fields and tears down listeners', async () => {
  const off = vi.fn()
  const activation = { workspacePath: a, generation: 7 }
  const workspace = {
    ...scope,
    getActiveLocalWorkspace: () => activation,
    onActiveWorkspaceChanged: () => off,
    listLocalWorkspaces: () => [],
  } as unknown as WorkspaceStateService
  const ipcRegistrations = new TrustedIpcRegistrationScope()
  const guard = {
    ipcRegistrations,
    workspaceActivation: () => activation,
    assert: (event: { sender: string }) => {
      if (event.sender !== 'main') throw Error('untrusted')
    },
    isTrusted: () => true,
  }
  registerPromotionTopics(workspace, scheduler, files, guard as never, {} as never, null)
  try {
    const [channel, invoke] = ipc.handle.mock.calls.at(-1)!
    expect(channel).toBe(promotionTopicsIpc.command.channel)
    const event = { sender: 'main' }
    expect(() => invoke({ sender: 'web' }, 7, a, settings)).toThrow('untrusted')
    expect(() => invoke(event, 6, a, settings)).toThrow('工作空间已变化')
    expect(() => invoke(event, 7, b, settings)).toThrow('当前本地项目')
    expect(await invoke(event, 7, a, { ...settings, publish: true })).toMatchObject({
      ok: false,
      code: 'invalid',
    })
    expect(await readdir(a)).toEqual([])
    expect(await invoke(event, 7, a, settings)).toMatchObject({ ok: true, data: { enabled: true } })
  } finally {
    ipcRegistrations.dispose()
  }
  expect(off).toHaveBeenCalledOnce()
  expect(ipc.removeHandler).toHaveBeenCalledWith(promotionTopicsIpc.command.channel)
})

it('rejects read-only schedule replacement and preserves private permissions when saving', async () => {
  await run(settings)
  const previous = await readFile(planPath(), 'utf8')
  await chmod(planPath(), 0o444)
  await expect(run({ ...settings, enabled: false })).rejects.toMatchObject({ code: 'EACCES' })
  expect(await readFile(planPath(), 'utf8')).toBe(previous)
  await chmod(planPath(), 0o600)
  await run({ ...settings, enabled: false })
  expect((await stat(planPath())).mode & 0o777).toBe(0o600)
})

it.each(['', '{"version":1,"scheduled":[]}', '{"version":1,"generation":'])(
  'never regenerates over a damaged plan (%s)',
  async (raw) => {
    await mkdir(join(a, '宣发'))
    await writeFile(planPath(), raw)
    await expect(run({ type: 'generate' })).rejects.toThrow('已保留原文件')
    expect(await readFile(planPath(), 'utf8')).toBe(raw)
  },
)
