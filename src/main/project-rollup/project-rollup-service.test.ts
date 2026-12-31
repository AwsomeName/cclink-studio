import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { mkdtemp, realpath, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectRollupService } from './project-rollup-service'
import { RollupStore } from './rollup-store'
import { FileService } from '../fs/file-service'
import { projectRollupIpcContracts } from '../../shared/ipc/project-rollup-contract'
import { hash } from './rollup-document'
import { HubMirror, type Snapshot } from './hub-mirror'
import { GitExecutor } from '../git-backup/git-executor'
import {
  runText,
  TextRuntimeFailure,
  type TextResult,
  type TextRequest,
} from '../agent/text-runtime'
vi.mock('electron', () => ({ app: { getPath: () => root } }))
let root: string,
  source: string,
  workspace: string,
  service: ProjectRollupService,
  today: string,
  path: string,
  report: string,
  dirty: boolean
const base = '# 手写\n## app\n自由段落'
const reply = (text: string, extra: object = {}) =>
  JSON.stringify({ entries: [{ target: null, group: 'app', title: '进度', text, ...extra }] })
const complete = async (input: TextRequest): Promise<TextResult> => {
  const { markdown } = JSON.parse(input.prompt.split('\n').at(-1)!)
  // A rewrite keeps everything and only moves on to a new section.
  const text = markdown ? JSON.stringify({ markdown: markdown + '\n\n## 补充' }) : reply('完成验证')
  input.validate(text)
  return { text, engine: { slot: 'agy' as const, ms: 10 }, attempts: [] }
}
const generate = vi.fn(complete)
function setup(sync?: HubMirror['sync'], hasRunningReports = () => false) {
  return new ProjectRollupService({
    hasRunningReports,
    root,
    spaces: () =>
      ({
        hub: { workspacePath: workspace },
        ...(sync ? { hubRepository: source } : { hubDirectory: source }),
      }) as never,
    files: new FileService({ getActiveWorkspace: () => '/other' }),
    generate,
    editor: async () => ({ dirty, conflict: false, open: true }),
    changed: () => {},
    draftWaitMs: 0,
    order: () => ['agy', 'codex'],
    refresh: () => {},
    mirror: { sync: sync ?? vi.fn() },
  })
}
async function finish(id?: string) {
  await vi.waitFor(
    async () => {
      const run = (await service.getView({ source })).state.run
      if (id) expect(run?.id).toBe(id)
      expect(run?.endedAt).toBeTruthy()
    },
    { timeout: 5000 },
  )
  return service.getView({ source })
}
beforeEach(async () => {
  dirty = false
  generate.mockReset().mockImplementation(complete)
  root = await realpath(await mkdtemp(join(tmpdir(), 'rollup-')))
  workspace = join(root, 'ws')
  source = join(root, 'source')
  await mkdir(workspace)
  await mkdir(join(source, 'projects'), { recursive: true })
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({ projects: [{ id: 'app', scope: 'app', state: 'active', repo: null }] }),
  )
  service = setup()
  const c = await service.context(source)
  today = c.today
  path = c.docs.path(today)
  await c.docs.create(
    new Date(+new Date(today) - 86400000).toISOString().slice(0, 10),
    base,
    () => {},
  )
  await c.docs.create(today, base, () => {})
  await c.docs.createRules('仅写真实进展', () => {})
  report = join(source, 'reports/app', today + '.md')
  await mkdir(dirname(report), { recursive: true })
  await writeFile(report, '今天完成验证')
})
afterEach(async () => {
  await service.close()
  await rm(root, { recursive: true, force: true })
})
it('defaults off, validates IPC and uses a scoped FileService even after a workspace switch', async () => {
  expect(await service.flow.readSchedule()).toBeNull()
  expect(generate).not.toHaveBeenCalled()
  expect(() =>
    projectRollupIpcContracts.run.parseArgs([{ source, kind: 'incremental', path: '/tmp' }]),
  ).toThrow()
  await expect(service.run({ source: 'other', kind: 'incremental' })).rejects.toThrow()
  const image = Buffer.from('89504e470d0a1a0a00', 'hex')
  const dir = join(dirname(report), 'assets/2026-12')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'a.png'), image)
  await writeFile(report, '完成 ![图](assets/2026-12/a.png) ![坏](assets/2026-12/missing.jpg)')
  const id = await service.run({ source, kind: 'incremental' })
  expect(await service.run({ source, kind: 'incremental' })).toBe(id)
  const view = await finish()
  expect(view.state.run?.state, JSON.stringify(view.state.run)).toBe('partial')
  const body = await readFile(path, 'utf8')
  expect(body).toContain('（report/app）')
  expect(body).toContain('../../assets/' + hash(image) + '.png')
  expect(await readFile(join(dirname(path), '../../assets', hash(image) + '.png'))).toEqual(image)
  expect(generate.mock.calls[0][0].prompt).toContain('仅写真实进展')
  expect(view.last?.entries).toMatchObject([{ projectId: 'app', group: 'app', created: true }])
})
it('persists a draft-safe candidate, requires a fresh diff and consumes only after apply', async () => {
  dirty = true
  await service.run({ source, kind: 'incremental' })
  const pending = (await finish()).candidate!
  expect(pending).toBeTruthy()
  expect(await readFile(path, 'utf8')).toBe(base)
  await service.close()
  service = setup()
  const apply = { source, candidateId: pending.id, diffHash: pending.diffHash }
  await expect(service.apply(apply)).rejects.toThrow('草稿')
  dirty = false
  await writeFile(path, base + '新增手写')
  await expect(service.apply(apply)).rejects.toThrow('变化')
  const view = await service.getView({ source })
  await service.apply({ ...apply, diffHash: view.candidate!.diffHash })
  expect(await readFile(path, 'utf8')).toContain('新增手写')
  expect((await service.getView({ source })).candidate).toBeUndefined()
  await finish(await service.run({ source, kind: 'incremental' }))
  expect(generate).toHaveBeenCalledTimes(1)
})
it('stops on shutdown and never auto resends an interrupted run', async () => {
  generate.mockImplementationOnce(
    async ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('cancelled'))),
      ),
  )
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  expect(await service.flow.readSchedule()).toMatchObject({ time: '01:00', catchUp: true })
  await service.flow.trigger('scheduled', Date.now())
  await vi.waitFor(() => expect(generate).toHaveBeenCalled())
  await service.close()
  service = setup()
  expect(await service.flow.readSchedule()).toMatchObject({ catchUp: false })
  expect((await service.getView({ source })).state.run?.reason?.message).toBe('应用退出')
  expect(await readFile(path, 'utf8')).toBe(base)
})
it('checks late reports without writing and only merges after the manual action', async () => {
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'agy' })
  await finish(await service.run({ source, kind: 'incremental' }))
  const before = await readFile(path, 'utf8')
  await writeFile(report, '更新后的进展')
  service.flow.onWake!(Date.now() + 1900000)
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.late).toEqual(['app']),
  )
  expect(await readFile(path, 'utf8')).toBe(before)
  expect(generate).toHaveBeenCalledTimes(1)
  const id = await service.run({ source, kind: 'incremental' })
  expect((await finish(id)).state.late).toEqual([])
  expect(generate).toHaveBeenCalledTimes(2)
  expect((await readFile(path, 'utf8')).split('（report/app）')).toHaveLength(2)
})
it('restores rewrite candidates on restart and requires a second review after an edit', async () => {
  await finish(await service.run({ source, kind: 'rewrite' }))
  await service.close()
  service = setup()
  const pending = (await service.getView({ source })).candidate!
  expect(pending.mode).toBe('rewrite')
  // The preview already contains today's report, while the document and the ledger do not.
  expect(pending.diff.join('\n')).toContain('（report/app）')
  expect((await (await service.context()).store.state()).consumed).toEqual([])
  expect(hash(await readFile(path, 'utf8'))).toBe(hash(base))
  const args = { source, candidateId: pending.id, diffHash: pending.diffHash }
  await writeFile(path, base + '编辑')
  await expect(service.apply(args)).rejects.toThrow('重新核对')
  expect(await readFile(path, 'utf8')).toBe(base + '编辑')
  const updated = (await service.getView({ source })).candidate!
  expect(updated.changed).toBe(true)
  await service.apply({ ...args, diffHash: updated.diffHash })
  const text = await readFile(path, 'utf8')
  expect(text).toContain('## 补充')
  expect(text).toContain('（report/app）')
  const { state, last } = await service.getView({ source })
  expect(state.late).toEqual([])
  expect(last?.entries).toHaveLength(1)
  await service.undo({ source, runId: last!.runId })
  expect(await readFile(path, 'utf8')).toBe(base + '编辑')
})
it('waits on scheduler wakes for a late project during catch-up and skips a second firing', async () => {
  await service.close()
  let running = true
  service = setup(undefined, () => running)
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  await finish(await service.run({ source, kind: 'incremental' }))
  const c = await service.context(source)
  const state = await c.store.state()
  delete state.completed
  await c.store.saveState(state)
  const now = Date.now()
  await service.flow.trigger('catch-up', now)
  await vi.waitFor(() => expect(service.flow.nextWakeAt!()).toBeGreaterThanOrEqual(now + 120000))
  expect(generate).toHaveBeenCalledTimes(1)
  running = false
  await writeFile(report, '补跑汇报')
  service.flow.onWake!(service.flow.nextWakeAt!()!)
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2))
  const result = await finish()
  expect(result.state.run?.state).toBe('succeeded')
  await service.flow.trigger('scheduled', now)
  expect((await service.getView({ source })).state.run?.id).toBe(result.state.run?.id)
})
it('excludes a sensitive report and secret receipt but keeps an unrelated project', async () => {
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({
      projects: ['app', 'device'].map((id) => ({ id, scope: id, state: 'active', repo: null })),
    }),
  )
  await writeFile(report, 'password=DoNotSend123456')
  const dir = join(source, 'reports/device')
  await mkdir(dir)
  await writeFile(join(dir, today + '.md'), '实机验证')
  await writeFile(join(dir, 'latest.json'), JSON.stringify({ token: 'DoNotSend123456' }))
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(view.state.run?.state).toBe('partial')
  expect(JSON.stringify(view)).not.toContain('DoNotSend')
  expect(generate).toHaveBeenCalledTimes(1)
  expect(generate.mock.calls[0][0].prompt).not.toContain('DoNotSend')
  expect(await readFile(path, 'utf8')).toContain('（report/device）')
})

it('keeps both fallback slots per report and commits only successful reports', async () => {
  const ids = ['app', 'broken', 'third']
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({ projects: ids.map((id) => ({ id, scope: id, state: 'active', repo: null })) }),
  )
  for (const id of ids.slice(1)) {
    const dir = join(source, 'reports', id)
    await mkdir(dir)
    await writeFile(join(dir, today + '.md'), id)
  }
  const synthesize = (input: TextRequest) =>
    runText(
      input,
      async () => {},
      async (slot) => ({
        text:
          slot === 'agy' || input.prompt.includes('"projectId":"broken"') ? '{}' : reply('上线'),
      }),
    )
  for (const _ of ids) generate.mockImplementationOnce(synthesize)
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(view.state.run?.state).toBe('partial')
  expect(view.state.run?.reason?.message).toContain('成功 2 份，失败 1 份')
  expect(view.state.run?.attempts).toHaveLength(6)
  expect(view.state.run?.branches[1]).toMatchObject({
    projectId: 'broken',
    synthesisFailed: true,
    reason: expect.stringContaining('校验'),
  })
  const written = await readFile(path, 'utf8')
  expect(written).toContain('report/app')
  expect(written).toContain('report/third')
  expect(written).not.toContain('report/broken')
  const { store } = await service.context()
  expect((await store.state()).consumed.map((x) => x.projectId).sort()).toEqual(['app', 'third'])
  generate.mockImplementationOnce(synthesize)
  expect((await finish(await service.run({ source, kind: 'incremental' }))).state.run?.state).toBe(
    'failed',
  )
  expect((await store.state()).consumed).toHaveLength(2)
  await finish(await service.run({ source, kind: 'incremental' }))
  expect(await readFile(path, 'utf8')).toContain('report/broken')
  expect(generate).toHaveBeenCalledTimes(5)
})
it('propagates AbortError without fallback or writing', async () => {
  const invoke = vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError'))
  generate.mockImplementationOnce((input) => runText(input, async () => {}, invoke))
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(view.state.run?.reason?.code).toBe('cancelled')
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(await readFile(path, 'utf8')).toBe(base)
})
const stale: Snapshot = {
  snapshotAt: 1,
  archive: 'pending',
  files: [],
  branches: [],
  fetchWarning: 'GitHub 认证失效',
}
it.each(['incremental', 'archive', 'rewrite'] as const)(
  'gives %s the mirror only when it needs Git',
  async (kind) => {
    const sync = vi.fn<HubMirror['sync']>().mockImplementation(async (_repo, signal, archive) => {
      if (archive || sync.mock.calls.length > 1)
        return { ...stale, fetchWarning: undefined, archive: 'archived' }
      return new Promise<Snapshot>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    await service.close()
    service = setup(sync)
    await service.getView({ source, checkReports: true })
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1))
    const probe = sync.mock.calls[0][1]
    expect(probe.aborted).toBe(false)
    const id =
      kind === 'archive'
        ? await service.retryArchive({ source })
        : await service.run({ source, kind })
    expect(probe.aborted).toBe(true)
    const { state } = await finish(id)
    expect(state.run?.reason).toBeUndefined()
    expect(sync).toHaveBeenCalledTimes(2)
    // A rewrite reads the newest reports for its preview, but publishes nothing.
    expect(sync.mock.calls[1][2]).toBe(kind !== 'rewrite')
    expect(sync.mock.calls[1][1].aborted).toBe(false)
  },
)

it('cancels a queued run in under a second without letting the next run overtake the mirror owner', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let starts = 0
  const git = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(async (_dir, args) => {
    if (args[0] === 'init' && ++starts === 1) await gate
    const sha = 'a'.repeat(40)
    const stdout =
      args[0] === 'rev-parse'
        ? sha
        : args[0] === 'ls-tree' && args.at(-1) === 'projects/registry.json'
          ? '100644 blob ' + sha + ' 15\tprojects/registry.json\0'
          : ''
    return { stdout, stderr: '' }
  })
  const blob = vi
    .spyOn(GitExecutor.prototype, 'readPolicyBlob')
    .mockResolvedValue('{"projects":[]}')
  const mirror = new HubMirror(root, { authentication: async () => null, token: () => 'fixture' })
  const sync = vi.fn<HubMirror['sync']>((_repo, ...args) => mirror.sync('test/queue', ...args))
  const owner = mirror.sync('test/queue', new AbortController().signal, false)
  try {
    await vi.waitFor(() => expect(starts).toBe(1))
    await service.close()
    service = setup(sync)
    const id = await service.run({ source, kind: 'incremental' })
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1))
    const start = performance.now()
    await service.cancel({ source, runId: id })
    await vi.waitFor(
      async () => {
        const { run } = (await service.getView({ source })).state
        expect(run?.reason).toMatchObject({ code: 'cancelled', message: '已取消' })
        expect(run?.endedAt).toBeTruthy()
      },
      { timeout: 1000, interval: 10 },
    )
    expect(performance.now() - start).toBeLessThan(1000)
    const next = await service.run({ source, kind: 'incremental' })
    expect(next).not.toBe(id)
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2))
    expect(starts).toBe(1)
    release()
    await owner
    const { state } = await finish(next)
    expect(state.completed).toBe(today)
    expect(state.run?.step).toBe('没有新汇报')
    expect(starts).toBe(2)
  } finally {
    release()
    await owner
    await service.close()
    git.mockRestore()
    blob.mockRestore()
  }
})

it('persists a bounded fetch retry through startup, then completes despite a failed push', async () => {
  const sync = vi.fn<HubMirror['sync']>().mockResolvedValue(stale)
  await service.close()
  service = setup(sync)
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  await service.flow.trigger('scheduled', Date.now())
  const first = await finish()
  expect(first.state.completed).toBeUndefined()
  expect(first.state.run?.reason?.next).toBe('open-settings')
  const wake = service.flow.nextWakeAt!()!
  expect(wake).toBeGreaterThan(Date.now())
  await service.close()
  service = setup(sync)
  expect((await service.flow.readSchedule())?.catchUp).toBe(true)
  expect(service.flow.nextWakeAt!()).toBe(wake)
  sync.mockResolvedValue({ ...stale, fetchWarning: undefined, archiveWarning: '推送失败' })
  service.flow.onWake!(wake)
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.completed).toBe(today),
  )
  const { state } = await finish()
  expect(state.archive).toBe('pending')
  expect(state.run?.state).toBe('partial')
  expect(service.flow.nextWakeAt!()).toBeUndefined()
  expect((await service.flow.readSchedule())?.catchUp).toBe(false)
})
it('reserves the 01:00 occurrence and three retries even after pre-01:00 manual exhaustion', async () => {
  const sync = vi.fn<HubMirror['sync']>().mockResolvedValue(stale)
  await service.close()
  service = setup(sync)
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  const scheduled = Date.parse(today + 'T01:00:00+08:00')
  async function waitForFailure(count: number) {
    await vi.waitFor(async () => {
      const { state } = await service.getView({ source })
      expect(state.fetchRetry?.failures).toBe(count)
      expect(state.run?.endedAt).toBeTruthy()
      const next = count <= 3 ? state.run!.endedAt! + count * 300_000 : undefined
      expect(service.flow.nextWakeAt!()).toBe(next)
    })
  }
  async function exhaust(restartMidway = false) {
    await waitForFailure(1)
    for (let failures = 2; failures <= 4; failures++) {
      const wake = service.flow.nextWakeAt!()!
      vi.setSystemTime(wake)
      if (restartMidway && failures === 3) {
        await service.close()
        service = setup(sync)
        expect((await service.flow.readSchedule())?.catchUp).toBe(true)
        await service.flow.trigger('catch-up', wake)
      } else service.flow.onWake!(wake)
      await waitForFailure(failures)
    }
    expect(service.flow.nextWakeAt!()).toBeUndefined()
    await service.close()
    service = setup(sync)
    expect((await service.flow.readSchedule())?.catchUp).toBe(false)
    await service.flow.trigger('catch-up', Date.now())
    expect(service.flow.nextWakeAt!()).toBeUndefined()
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(scheduled - 55 * 60_000)
    await service.run({ source, kind: 'incremental' })
    await exhaust()
    expect(Date.now()).toBeLessThan(scheduled)
    expect(sync).toHaveBeenCalledTimes(4)
    vi.setSystemTime(scheduled)
    await service.flow.trigger('scheduled', scheduled)
    await exhaust(true)
    // Without active reports, catch-up can fetch and archive in one pass.
    expect(sync.mock.calls.filter(([, , archive]) => archive)).toHaveLength(8)
    expect(sync).toHaveBeenCalledTimes(8)
    expect((await service.getView({ source })).state.run?.trigger).toBe('scheduled')
  } finally {
    vi.useRealTimers()
  }
})

it('checks on open with auto off, never archives or generates, and hides yesterday', async () => {
  const sync = vi.fn<HubMirror['sync']>().mockResolvedValue({
    ...stale,
    fetchWarning: undefined,
    files: [{ path: 'reports/app/' + today + '.md', blob: 'v1', read: vi.fn() }],
  })
  await service.close()
  service = setup(sync)
  const { store } = await service.context()
  const state = await store.state()
  state.run = {
    id: 'yesterday',
    date: '2000-01-01',
    trigger: 'manual',
    state: 'succeeded',
    startedAt: 1,
    endedAt: 2,
    attempts: [],
    branches: [],
  }
  await store.saveState(state)
  const view = await service.getView({ source, checkReports: true })
  expect(view.state.run).toBeUndefined()
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.late).toEqual(['app']),
  )
  expect(sync).toHaveBeenCalledTimes(1)
  expect(sync.mock.calls[0][2]).toBe(false)
  expect(generate).not.toHaveBeenCalled()
  expect(await readFile(path, 'utf8')).toBe(base)
})
it('keeps reports new when a rewrite preview is discarded', async () => {
  const { candidate, state } = await finish(await service.run({ source, kind: 'rewrite' }))
  expect(state.late).toEqual(['app'])
  await service.discard({ source, candidateId: candidate!.id })
  expect(await readFile(path, 'utf8')).toBe(base)
  expect((await service.getView({ source })).state.late).toEqual(['app'])
  expect((await (await service.context()).store.state()).consumed).toEqual([])
})
const table = [
  '# 项目进度与计划',
  '我的总体判断',
  '## 产品',
  '| 事项 | 进展记录 | 计划 |',
  '| --- | --- | --- |',
  '| 手机端 | 旧进展 | 我的计划 |',
  '| 外壳 | — |  |',
  '## 研究',
  '',
].join('\n')
async function projects(...ids: string[]) {
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({ projects: ids.map((id) => ({ id, scope: id, state: 'active', repo: null })) }),
  )
  for (const id of ids) {
    await mkdir(join(source, 'reports', id), { recursive: true })
    await writeFile(join(source, 'reports', id, today + '.md'), id + ' 汇报')
  }
}
/** Answer by project, choosing existing rows by title from the prompt like a model would. */
function answer(replies: Record<string, (key: (title: string) => string) => object | Error>) {
  generate.mockImplementation(async (input) => {
    const data = JSON.parse(input.prompt.split('\n').at(-1)!)
    const value = replies[data.projectId](
      (title) => data.items.find((i: { title: string }) => i.title === title).key,
    )
    if (value instanceof Error)
      return runText(input, async () => {}, vi.fn().mockRejectedValue(value))
    const text = JSON.stringify(value)
    input.validate(text)
    return { text, engine: { slot: 'agy', ms: 1 }, attempts: [] }
  })
}
it('updates a manually edited document at once, by meaning, and takes back only its own lines', async () => {
  await projects('app', 'research', 'quiet')
  await writeFile(path, table)
  answer({
    app: (key) => ({
      entries: [
        { target: key('手机端'), text: '语音改完', plan: '真机验证' },
        { target: key('外壳'), text: '打样回来', plan: '装配' },
      ],
    }),
    research: () => ({
      entries: [{ target: null, group: '研究', title: '端侧视频', text: '方向调整', plan: '选型' }],
    }),
    quiet: () => ({ entries: [], skip: '未见新提交' }),
  })
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(view.state.run).toMatchObject({ state: 'succeeded' })
  expect(view.candidate).toBeUndefined()
  expect(view.state.late).toEqual([])
  expect(view.state.run?.branches.find((b) => b.projectId === 'quiet')).toMatchObject({
    skipped: true,
    reason: '未见新提交',
  })
  const written = await readFile(path, 'utf8')
  expect(written).toContain(
    `| 手机端 | ${today}：语音改完（report/app）<br>旧进展 | 我的计划 |\n| 外壳 | ${today}：打样回来（report/app） | 装配（来源：app） |`,
  )
  expect(written).toContain(
    `| 端侧视频 | ${today}：方向调整（report/research） | 选型（来源：research） |`,
  )
  expect(written).not.toContain('待归类')
  expect(view.last!.entries.map((e) => e.plan?.state).sort()).toEqual([
    'filled',
    'filled',
    'suggested',
  ])

  const suggested = view.last!.entries.find((e) => e.plan?.state === 'suggested')!
  await service.adoptPlan({ source, runId: view.last!.runId, entryId: suggested.id })
  expect(await readFile(path, 'utf8')).toContain('| 我的计划<br>真机验证 |')
  // Edits made after the update survive the undo, including inside a row it wrote.
  await writeFile(
    path,
    (await readFile(path, 'utf8'))
      .replace('我的总体判断', '改过的判断')
      .replace('装配', '我来装配'),
  )
  await service.undo({ source, runId: view.last!.runId })
  const undone = await readFile(path, 'utf8')
  expect(undone).toContain('改过的判断')
  expect(undone).toContain('| 手机端 | 旧进展 | 我的计划 |')
  expect(undone).toContain('打样回来（report/app） | 我来装配')
  expect(undone).not.toContain('端侧视频')
  const after = await service.getView({ source })
  expect(after.last).toMatchObject({ undone: true, kept: ['外壳'] })
  expect(after.state.late.sort()).toEqual(['quiet', 'research'])
  await expect(service.undo({ source, runId: view.last!.runId })).rejects.toThrow('变化')
})
it('retries one failed project and lets a single undo cover both writes', async () => {
  await projects('app', 'device')
  await writeFile(path, table)
  let broken = true
  answer({
    app: (key) => ({ entries: [{ target: key('手机端'), text: '甲' }] }),
    device: (key) =>
      broken ? Error('timeout') : { entries: [{ target: key('外壳'), text: '乙' }] },
  })
  const first = await finish(await service.run({ source, kind: 'incremental' }))
  expect(first.state.run?.state).toBe('partial')
  expect(first.state.late).toEqual(['device'])
  broken = false
  const calls = generate.mock.calls.length
  const next = await finish(
    await service.run({ source, kind: 'incremental', projectIds: ['device'] }),
  )
  expect(generate).toHaveBeenCalledTimes(calls + 1)
  expect(next.state.run?.state).toBe('succeeded')
  expect(next.last!.entries.map((e) => e.projectId)).toEqual(['app', 'device'])
  await service.undo({ source, runId: next.last!.runId })
  expect(await readFile(path, 'utf8')).toBe(table)
})
it('asks for a group once, writes there and offers it as the next default', async () => {
  await projects('app')
  await writeFile(path, table)
  answer({
    app: () => ({ entries: [{ target: null, group: null, title: '新方向', text: '调整' }] }),
  })
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(await readFile(path, 'utf8')).toBe(table)
  expect(view.undecided).toMatchObject([{ title: '新方向' }])
  expect(view.groups).toEqual(['产品', '研究'])
  const [{ id }] = view.undecided
  await expect(service.place({ source, id, group: '没有', remember: true })).rejects.toThrow('分组')
  await service.place({ source, id, group: '研究', remember: true })
  const placed = await service.getView({ source })
  expect(placed.undecided).toEqual([])
  expect(await readFile(path, 'utf8')).toContain('| 新方向 | ' + today + '：调整（report/app） |')
  await writeFile(report, '第二版')
  const again = await finish(await service.run({ source, kind: 'incremental' }))
  expect(generate.mock.calls.at(-1)![0].prompt).toContain('"lastChosenGroup":"研究"')
  expect(again.undecided[0].suggested).toBe('研究')
  await service.place({ source, id: again.undecided[0].id, remember: false })
  expect((await service.getView({ source })).undecided).toEqual([])
})
it('asks before replacing an entry the user has edited, and waits for a draft to settle', async () => {
  await projects('app')
  await writeFile(path, table)
  answer({ app: (key) => ({ entries: [{ target: key('外壳'), text: '打样', plan: '装配' }] }) })
  await finish(await service.run({ source, kind: 'incremental' }))
  await writeFile(report, '第二版')
  answer({ app: (key) => ({ entries: [{ target: key('外壳'), text: '装好', plan: '测试' }] }) })
  // An untouched entry and the plan it filled are refreshed in place.
  await finish(await service.run({ source, kind: 'incremental' }))
  const text = await readFile(path, 'utf8')
  expect(text).toContain(`| 外壳 | ${today}：装好（report/app） | 测试（来源：app） |`)
  await writeFile(path, text.replace('装好', '装好了，我看过'))
  await writeFile(report, '第三版')
  const { candidate } = await finish(await service.run({ source, kind: 'incremental' }))
  expect(candidate?.conflict).toBe(true)
  expect(await readFile(path, 'utf8')).toContain('装好了，我看过')
})
it('keeps a broken preview discardable and recovers corrupt files', async () => {
  dirty = true
  const { candidate } = await finish(await service.run({ source, kind: 'incremental' }))
  await writeFile(path, '~~~\n## app')
  const invalid = await service.getView({ source })
  expect(invalid.candidate?.previewError).toContain('代码块')
  await expect(
    service.apply({ source, candidateId: candidate!.id, diffHash: invalid.candidate!.diffHash }),
  ).rejects.toThrow('重新读取')
  await service.discard({ source, candidateId: candidate!.id })
  expect((await service.getView({ source })).candidate).toBeUndefined()
  // Finish the post-discard probe's atomic write before injecting disk corruption.
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.checkedAt!).toBeGreaterThan(
      invalid.state.checkedAt!,
    ),
  )
  const { key } = await service.context()
  const dir = join(root, 'project-panorama', key)
  await writeFile(join(dir, 'rollup/state.json'), '{')
  await writeFile(join(dir, 'pending', today + '.json'), '{}')
  const recovered = await service.getView({ source })
  expect(recovered.recoveryWarning).toContain('state.json.corrupt-')
  expect(recovered.recoveryWarning).toContain(today + '.json.corrupt-')
  expect(recovered.candidate).toBeUndefined()
  await writeFile(path, base)
  expect((await finish(await service.run({ source, kind: 'incremental' }))).candidate).toBeTruthy()
})
it('never baselines a failed older revision while applying a newer report for the same project', async () => {
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)
  const older = join(dirname(report), yesterday + '.md')
  await writeFile(older, '原版')
  dirty = true
  const { candidate } = await finish(await service.run({ source, kind: 'incremental' }))
  await service.discard({ source, candidateId: candidate!.id })
  dirty = false
  await writeFile(older, '修订版')
  generate.mockImplementationOnce((input) =>
    runText(
      input,
      async () => {},
      async () => ({ text: '{}' }),
    ),
  )
  const partial = await finish(await service.run({ source, kind: 'incremental' }))
  expect(partial.state.run?.state).toBe('partial')
  expect(partial.state.late).toEqual(['app'])
  const { store } = await service.context()
  expect((await store.state()).consumed.some((x) => x.blob === hash('修订版'))).toBe(false)
  await finish(await service.run({ source, kind: 'incremental' }))
  expect(await readFile(path, 'utf8')).toContain(yesterday + '：完成验证')
})

it('immediately rolls up new work alongside a project with no new changes', async () => {
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  await finish(await service.run({ source, kind: 'incremental' }))
  const context = await service.context()
  const state = await context.store.state()
  delete state.completed
  await context.store.saveState(state)
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({
      projects: ['app', 'second'].map((id) => ({ id, scope: id, state: 'active', repo: null })),
    }),
  )
  await mkdir(join(source, 'reports/second'))
  await writeFile(join(source, 'reports/second', today + '.md'), '新进展')
  await service.flow.trigger('catch-up', Date.now())
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2))
  expect((await finish()).state.completed).toBe(today)
  expect(service.flow.nextWakeAt!()).toBeUndefined()
})
it('bounds the catch-up wait even if a reporting job remains active', async () => {
  await service.close()
  service = setup(undefined, () => true)
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(Date.parse(today + 'T10:00:00+08:00'))
    const now = Date.now()
    await service.flow.trigger('catch-up', now)
    await vi.waitFor(() => expect(service.flow.nextWakeAt!()).toBeGreaterThanOrEqual(now + 120000))
    vi.setSystemTime(now + 900000)
    service.flow.onWake!(Date.now())
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1))
    expect((await finish()).state.completed).toBe(today)
  } finally {
    vi.useRealTimers()
  }
})
it('persists synthesis backoff after two failed engines, then succeeds on a wake', async () => {
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  const fail = (input: TextRequest) =>
    runText(
      input,
      async () => {},
      async () => {
        throw Error('timeout')
      },
    )
  generate.mockImplementationOnce(fail).mockImplementationOnce(fail)
  await service.flow.trigger('scheduled', Date.now())
  const first = (await finish()).state
  expect(first.run?.attempts).toHaveLength(2)
  expect(first.fetchRetry).toMatchObject({ failures: 1, at: first.run!.endedAt! + 300000 })
  await service.close()
  service = setup()
  await service.flow.readSchedule()
  expect(service.flow.nextWakeAt!()).toBe(first.fetchRetry!.at)
  await service.flow.trigger('catch-up', Date.now())
  expect(generate).toHaveBeenCalledTimes(1)
  service.flow.onWake!(first.fetchRetry!.at!)
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.fetchRetry?.failures).toBe(2),
  )
  const second = (await finish()).state
  expect(second.fetchRetry?.at).toBe(second.run!.endedAt! + 600000)
  service.flow.onWake!(second.fetchRetry!.at!)
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(3))
  expect((await finish()).state.completed).toBe(today)
  expect(service.flow.nextWakeAt!()).toBeUndefined()
})
it('continues thirty-minute read-only discovery on a failed day', async () => {
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  await writeFile(report, 'password=Private123456')
  await service.flow.trigger('scheduled', Date.now())
  const first = (await finish()).state
  expect(first.completed).toBeUndefined()
  expect(first.fetchRetry).toBeUndefined()
  expect((await service.flow.readSchedule())?.catchUp).toBe(false)
  const due = first.checkedAt! + 1800000
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({
      projects: ['app', 'late'].map((id) => ({ id, scope: id, state: 'active', repo: null })),
    }),
  )
  await mkdir(join(source, 'reports/late'))
  await writeFile(join(source, 'reports/late', today + '.md'), '晚到进展')
  service.flow.onWake!(due)
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.late).toContain('late'),
  )
  expect(generate).not.toHaveBeenCalled()
})
it('returns discarded projects to late and rechecks immediately', async () => {
  dirty = true
  const { candidate, state } = await finish(await service.run({ source, kind: 'incremental' }))
  expect(state.late).toEqual([])
  await service.discard({ source, candidateId: candidate!.id })
  expect((await service.getView({ source })).state.late).toEqual(['app'])
  await vi.waitFor(async () =>
    expect((await service.getView({ source })).state.checkedAt!).toBeGreaterThan(state.checkedAt!),
  )
})
it.each(['cancel', 'secret', 'rules'])('does not schedule AI retries after %s', async (mode) => {
  await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
  if (mode === 'cancel') generate.mockRejectedValueOnce(new DOMException('cancel', 'AbortError'))
  if (mode === 'rules') {
    const { docs } = await service.context()
    vi.spyOn(Object.getPrototypeOf(docs), 'readRules').mockResolvedValueOnce('')
  }
  if (mode === 'secret')
    generate.mockImplementationOnce((input) =>
      runText(
        input,
        async () => {},
        async () => ({ text: reply('password=Private123456') }),
      ),
    )
  try {
    await service.flow.trigger('scheduled', Date.now())
    expect((await finish()).state.fetchRetry).toBeUndefined()
    expect((await service.flow.readSchedule())?.catchUp).toBe(false)
  } finally {
    vi.restoreAllMocks()
  }
})

it('accepts one synthesis object wrapped in explanatory sentences', async () => {
  generate.mockImplementationOnce(async (input) => {
    const text = '整理如下。\n' + reply('更新成功') + '\n以上是进展。'
    input.validate(text)
    return { text, engine: { slot: 'agy', ms: 1 }, attempts: [] }
  })
  expect((await finish(await service.run({ source, kind: 'incremental' }))).state.run?.state).toBe(
    'succeeded',
  )
  expect(await readFile(path, 'utf8')).toContain('更新成功')
})

it('does not overwrite a completed run when a stale view finishes reading after the job exits', async () => {
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  generate.mockImplementationOnce(async () => {
    await gate
    return {
      text: reply('完成验证'),
      engine: { slot: 'agy', ms: 1 },
      attempts: [],
    }
  })
  const id = await service.run({ source, kind: 'incremental' })
  await vi.waitFor(() => expect(generate).toHaveBeenCalled())
  const { store } = await service.context(source)
  const inProgress = await store.state()
  expect(inProgress.run?.endedAt).toBeUndefined()
  const read = vi.spyOn(RollupStore.prototype, 'state').mockImplementationOnce(async () => {
    resume()
    expect((await finish(id)).state.run?.state).toBe('succeeded')
    return inProgress
  })
  try {
    expect((await service.getView({ source })).state.run?.state).toBe('succeeded')
    expect((await store.state()).run?.state).toBe('succeeded')
  } finally {
    resume()
    read.mockRestore()
  }
})
it('digests different projects side by side, keeps a failed one apart and writes once', async () => {
  const ids = ['app', 'b', 'c', 'd', 'e']
  await writeFile(
    join(source, 'projects/registry.json'),
    JSON.stringify({
      projects: ids.map((id) => ({ id, scope: 'app', state: 'active', repo: null })),
    }),
  )
  for (const id of ids) {
    await mkdir(join(source, 'reports', id), { recursive: true })
    await writeFile(join(source, 'reports', id, today + '.md'), id + ' 完成')
  }
  let running = 0
  let peak = 0
  generate.mockImplementation(async (input) => {
    const { projectId } = JSON.parse(input.prompt.split('\n').at(-1)!)
    peak = Math.max(peak, ++running)
    await new Promise((resolve) => setTimeout(resolve, 30))
    running--
    if (projectId === 'c')
      throw new TextRuntimeFailure([{ slot: 'agy', outcome: 'failed', reason: '执行失败' }])
    const text = reply(projectId + ' 进展', { title: '同一事项' })
    input.validate(text)
    return { text, engine: { slot: 'agy', ms: 1 }, attempts: [] }
  })
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(peak).toBe(3)
  expect(view.state.run).toMatchObject({ state: 'partial' })
  expect(view.state.late).toEqual(['c'])
  const text = await readFile(path, 'utf8')
  for (const id of ['app', 'b', 'd', 'e']) expect(text).toContain(`（report/${id}）`)
  expect(text).not.toContain('（report/c）')
  expect(text.match(/\| 同一事项 \|/g)).toHaveLength(1)
})

it('replays six already consumed reports through preview, undo and rewrite, keeping plans and images', async () => {
  const ids = ['app', 'cloud', 'shell', 'desk', 'voice', 'tools']
  await projects(...ids)
  const { store } = await service.context()
  const original = [
    '# 项目进度与计划',
    '总体判断：等待试用',
    '## Studio',
    '### 开发计划',
    '- 过期计划',
    '',
    '### 本周重点（12 月 21 日起）',
    '- 确认试用',
    '',
    '|事项|进展记录|',
    '|---|---|',
    ...ids.map((id) => '|' + id + '|手写|'),
    '',
    '## 待归类进展',
    '- 待合并事项',
  ].join('\n')
  await writeFile(path, original)
  const img = join(dirname(report), 'assets/2026-12')
  await mkdir(img, { recursive: true })
  await writeFile(join(img, 'a.png'), Buffer.from('89504e470d0a1a0a00', 'hex'))
  await writeFile(report, '试用 ![图](assets/2026-12/a.png)')
  let old = true
  generate.mockImplementation(async (input) => {
    const data = JSON.parse(input.prompt.split('\n').at(-1)!)
    const id = data.projectId
    const text = JSON.stringify(
      data.markdown
        ? {
            markdown: data.markdown
              .replace('12 月 21 日', '12 月 28 日')
              .replace('过期计划', '试用后扩展')
              .replace('\n## 待归类进展\n- 待合并事项', '')
              .replace('手写', '已合并事项 · 手写')
              .replaceAll(/（report\/[a-z]+）/g, ''),
          }
        : {
            entries: [
              {
                target: data.items.find((x: { title: string }) => x.title === id).key,
                text: (old ? '旧版' : '已可试用') + id,
                plan: old ? null : '跟进' + id,
              },
            ],
            suggestions:
              id === 'app' && !old
                ? [{ key: data.sections[0].key, text: '总体判断：等待反馈' }]
                : [],
          },
    )
    return runText(
      input,
      async (slot) => {
        if (slot === 'agy' && id === 'shell') throw Error('timeout')
      },
      async () => ({ text }),
    )
  })
  const start = (kind: 'incremental' | 'replay' | 'rewrite') =>
    service.run({ source, kind }).then(finish)
  const read = () => readFile(path, 'utf8')
  const accept = async (v: Awaited<ReturnType<typeof finish>>) => {
    expect(v.candidate, v.state.run?.reason?.message).toBeDefined()
    await service.apply({ source, candidateId: v.candidate!.id, diffHash: v.candidate!.diffHash })
  }
  await start('incremental')
  const saved = await read()
  const consumed = (await store.state()).consumed
  expect(consumed).toHaveLength(6)
  old = false
  await start('incremental')
  expect(generate).toHaveBeenCalledTimes(6)
  const preview = await start('replay')
  expect(preview.candidate?.mode).toBe('replay')
  expect(
    preview.state.run?.branches.find((b) => b.projectId === 'shell')?.executions?.[0],
  ).toMatchObject({ number: 3, engine: { slot: 'codex' } })
  expect(await read()).toBe(saved)
  expect((await store.state()).consumed).toEqual(consumed)
  await service.discard({ source, candidateId: preview.candidate!.id })
  expect(await read()).toBe(saved)
  expect((await store.state()).consumed).toEqual(consumed)
  const retry = await start('replay')
  await service.close()
  service = setup()
  await accept(retry)
  const replayed = await read()
  expect(replayed).not.toContain('旧版')
  expect(replayed.match(/下一步：跟进/g)).toHaveLength(6)
  expect(replayed.match(/手写/g)).toHaveLength(6)
  expect((await store.state()).consumed).toHaveLength(6)
  await service.undo({ source, runId: retry.state.run!.id })
  expect(await read()).toBe(saved)
  expect((await store.state()).consumed).toEqual(consumed)
  await accept(await start('replay'))
  await accept(await start('replay'))
  expect(await read()).toBe(replayed)
  const last = (await service.getView({ source })).last!
  await service.adoptPlan({
    source,
    runId: last.runId,
    entryId: last.entries.find((x) => x.section)!.id,
  })
  expect(await read()).toContain('总体判断：等待反馈')
  const rewrite = await start('rewrite')
  expect(rewrite.candidate?.warnings).toEqual([])
  expect(await read()).toContain('待归类进展')
  await accept(rewrite)
  const result = await read()
  expect(result).toContain('12 月 28 日')
  expect(result).toContain('试用后扩展')
  expect(result).not.toMatch(/待归类进展|过期计划|12 月 21 日|（report\//)
  expect(result.match(/下一步：跟进/g)).toHaveLength(6)
  expect(result).toContain('../../assets/')
  expect((await store.state()).consumed).toHaveLength(6)
})
it('retains failed and manually edited reports on replay and rejects stale previews', async () => {
  await projects('app', 'cloud', 'shell')
  answer(
    Object.fromEntries(
      ['app', 'cloud', 'shell'].map((id) => [
        id,
        (key: (t: string) => string) => ({
          entries: [{ target: key('手机端'), text: '完成验证' }],
        }),
      ]),
    ),
  )
  await writeFile(path, table)
  await finish(await service.run({ source, kind: 'incremental' }))
  const old = (await readFile(path, 'utf8')).replace(
    '完成验证（report/app）',
    '手动修改（report/app）',
  )
  await writeFile(path, old)
  answer({
    cloud: () => Error('timeout'),
    shell: (key) => ({ entries: [{ target: key('手机端'), text: '替换' }] }),
  })
  const replay = async () => finish(await service.run({ source, kind: 'replay' }))
  const v = await replay()
  expect(v.candidate?.warnings.map((x) => x.message).join()).toMatch(/原记录已改动/)
  const apply = (p: NonNullable<typeof v.candidate>) =>
    service.apply({ source, candidateId: p.id, diffHash: p.diffHash })
  await writeFile(path, old + '\n补写')
  await expect(apply((await service.getView({ source })).candidate!)).rejects.toThrow('正文已变化')
  await service.discard({ source, candidateId: v.candidate!.id })
  await apply((await replay()).candidate!)
  const text = await readFile(path, 'utf8')
  expect(text).toContain('手动修改（report/app）')
  expect(text).toContain('完成验证（report/cloud）')
  expect(text).toContain('替换（report/shell）')
  expect(text).toContain('补写')
  expect(text.match(/（report\//g)).toHaveLength(3)
})
