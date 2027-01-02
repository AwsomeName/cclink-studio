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
import { runText, type TextResult, type TextRequest } from '../agent/text-runtime'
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
const reply = (text: string) =>
  JSON.stringify({
    markdown: '# ' + text,
    sources: [{ projectId: 'app', targets: [text] }],
    review: [],
  })
const complete = async (input: TextRequest): Promise<TextResult> => {
  const { markdown, reports } = JSON.parse(input.prompt.split('\n').at(-1)!)
  const ids = new Set<string>(reports.map((r: { projectId: string }) => r.projectId))
  const images = reports
    .flatMap((r: { images: string[] }) => r.images)
    .map((p: string) => '![图](' + p + ')')
  const text =
    input.purpose === 'project-rollup-review'
      ? '{"issues":[]}'
      : JSON.stringify({
          markdown: [markdown.split('## 补充')[0].trim(), '## 补充', ...images].join('\n'),
          sources: [...ids].map((projectId) => ({ projectId, targets: ['补充'] })),
          review: [],
        })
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
  await c.store.saveState({
    ...(await c.store.state()),
    written: { date: today, hash: hash(base) },
  })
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
  expect(body).toBe(base)
  await service.apply({
    source,
    candidateId: view.candidate!.id,
    diffHash: view.candidate!.diffHash,
  })
  const saved = await readFile(path, 'utf8')
  expect(saved).not.toContain('report/app')
  expect(saved).not.toContain('../../assets/')
  expect(view.state.run?.branches[0].images).toContain('../../assets/' + hash(image) + '.png')
  expect(await readFile(join(dirname(path), '../../assets', hash(image) + '.png'))).toEqual(image)
  expect(generate.mock.calls[0][0].prompt).toContain('仅写真实进展')
  expect((await service.getView({ source })).last?.entries).toMatchObject([
    { projectId: 'app', title: '补充' },
  ])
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
  await expect(service.apply({ ...apply, diffHash: view.candidate!.diffHash })).rejects.toThrow(
    '变化',
  )
  expect(await readFile(path, 'utf8')).toContain('新增手写')
  await service.discard({ source, candidateId: pending.id })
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
  expect(generate).toHaveBeenCalledTimes(2)
  const id = await service.run({ source, kind: 'incremental' })
  expect((await finish(id)).state.late).toEqual([])
  expect(generate).toHaveBeenCalledTimes(4)
  expect((await readFile(path, 'utf8')).split('## 补充')).toHaveLength(2)
})
it('restores rewrite candidates on restart and requires a second review after an edit', async () => {
  await finish(await service.run({ source, kind: 'rewrite' }))
  await service.close()
  service = setup()
  const pending = (await service.getView({ source })).candidate!
  expect(pending.mode).toBe('rewrite')
  // The preview already contains today's report, while the document and the ledger do not.
  expect(pending.diff.join('\n')).toContain('## 补充')
  expect((await (await service.context()).store.state()).consumed).toEqual([])
  expect(await readFile(path, 'utf8')).toBe(base)
  const args = { source, candidateId: pending.id, diffHash: pending.diffHash }
  await writeFile(path, base + '编辑')
  await expect(service.apply(args)).rejects.toThrow('变化')
  const updated = (await service.getView({ source })).candidate!
  expect(updated.changed).toBe(true)
  await expect(service.apply({ ...args, diffHash: updated.diffHash })).rejects.toThrow('变化')
  await writeFile(path, base)
  await service.apply(args)
  expect(await readFile(path, 'utf8')).toContain('## 补充')
  const { state, last } = await service.getView({ source })
  expect(state.late).toEqual([])
  await service.undo({ source, runId: last!.runId })
  expect(await readFile(path, 'utf8')).toBe(base)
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
  expect(generate).toHaveBeenCalledTimes(2)
  running = false
  await writeFile(report, '补跑汇报')
  service.flow.onWake!(service.flow.nextWakeAt!()!)
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(4))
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
  expect(generate.mock.calls[0][0].prompt).not.toContain('DoNotSend')
  expect(generate.mock.calls[0][0].prompt).toContain('实机验证')
  expect(await readFile(path, 'utf8')).toBe(base)
  expect(view.candidate).toBeTruthy()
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
    expect(state.run?.step).toBe('已更新全文')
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
it('keeps a broken preview discardable and recovers corrupt files', async () => {
  dirty = true
  const { candidate } = await finish(await service.run({ source, kind: 'incremental' }))
  await writeFile(path, '~~~\n## app')
  const invalid = await service.getView({ source })
  expect(invalid.candidate?.changed).toBe(true)
  await expect(
    service.apply({ source, candidateId: candidate!.id, diffHash: invalid.candidate!.diffHash }),
  ).rejects.toThrow('变化')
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
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2))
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
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(4))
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
  expect(state.late).toEqual(['app'])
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
it('reconsiders the full document and all sources even with no new reports, and deduplicates unchanged inputs', async () => {
  await projects('app', 'other')
  const profile = join(source, 'products', 'product')
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'README.md'), '正式决定：暂缓海外市场')
  const project = join(source, 'projects', 'app')
  await mkdir(project)
  await writeFile(join(project, 'STUDIO_HOME.md'), '研发方向改为线下体验')
  await writeFile(report, '详'.repeat(51000) + '原始依据末尾')
  const { store } = await service.context()
  const state = await store.state()
  const manual = table + '\n## 待归类进展\n原材料'
  await writeFile(path, manual)
  await store.saveState({
    ...state,
    undecided: [
      {
        id: 'p',
        projectId: 'app',
        reportDate: today,
        reportBlob: 'old',
        text: '待归档材料',
        images: [],
        evidenceRefs: [],
        target: { kind: 'unclassified' },
      },
    ],
  })
  const body =
    '# 产品\n## 本周重点\n线下体验\n## 手机端\n保留手写判断，暂缓海外市场\n## 外壳\n样品已到'
  const sources = [
    { projectId: 'app', targets: ['手机端', '外壳'] },
    { projectId: 'other', targets: ['手机端'] },
  ]
  const answer = async (input: TextRequest) => {
    if (input.purpose === 'project-rollup-review') return complete(input)
    const text = JSON.stringify({ markdown: body, sources, review: [] })
    input.validate(text)
    return { text, engine: { slot: 'agy' as const, ms: 1 }, attempts: [] }
  }
  generate.mockImplementation(answer)
  const first = await finish(await service.run({ source, kind: 'incremental' }))
  const prompt = generate.mock.calls[0][0].prompt
  for (const fragment of [
    '研发方向改为线下体验',
    '原始依据末尾',
    'other 汇报',
    '待归档材料',
    '原材料',
    '正式决定：暂缓海外市场',
    '我的计划',
  ])
    expect(prompt).toContain(fragment)
  expect(first.candidate).toBeTruthy()
  expect(await readFile(path, 'utf8')).toBe(manual)
  await service.apply({
    source,
    candidateId: first.candidate!.id,
    diffHash: first.candidate!.diffHash,
  })
  expect((await store.state()).undecided).toEqual([])
  expect((await store.last())?.entries).toHaveLength(3)
  await finish(await service.run({ source, kind: 'incremental' }))
  expect(generate).toHaveBeenCalledTimes(2)
  await writeFile(join(profile, 'README.md'), '重新评估渠道')
  const second = await finish(await service.run({ source, kind: 'incremental' }))
  expect(second.state.run?.state).toBe('succeeded')
  expect(generate.mock.calls[2][0].prompt).toContain('重新评估渠道')
  expect(generate.mock.calls[2][0].prompt).toContain('原始依据末尾')
  expect((await store.state()).consumed).toHaveLength(2)
  const replay = await finish(await service.run({ source, kind: 'replay' }))
  expect(replay.candidate?.mode).toBe('replay')
  expect(generate.mock.calls[4][0].prompt).toContain('原始依据末尾')
})
it('revisits a project without a recent report and ignores future reports', async () => {
  await writeFile(report, '最近进展')
  await projects('old')
  await writeFile(join(source, 'reports/old', today + '.md'), '')
  await writeFile(join(source, 'reports/old/2020-01-01.md'), '上次有效汇报')
  await writeFile(join(source, 'reports/old/2099-01-01.md'), '不应提前读取')
  await finish(await service.run({ source, kind: 'rewrite' }))
  expect(generate.mock.calls[0][0].prompt).toContain('上次有效汇报')
  expect(generate.mock.calls[0][0].prompt).not.toContain('不应提前读取')
})
it('holds a candidate on semantic review failure, engine failure or concurrent editing', async () => {
  generate.mockImplementationOnce(complete).mockImplementationOnce(async (input) => {
    expect(input.purpose).toBe('project-rollup-review')
    return { text: '{"issues":["丢失了暂缓条件"]}', engine: { slot: 'codex', ms: 1 }, attempts: [] }
  })
  const first = await finish(await service.run({ source, kind: 'incremental' }))
  expect(first.candidate?.warnings[0].message).toContain('暂缓条件')
  expect(await readFile(path, 'utf8')).toBe(base)
  await service.discard({ source, candidateId: first.candidate!.id })
  generate.mockImplementationOnce(complete).mockRejectedValueOnce(Error('timeout'))
  const second = await finish(await service.run({ source, kind: 'incremental' }))
  expect(second.candidate?.warnings[0].message).toContain('独立核对')
  await service.discard({ source, candidateId: second.candidate!.id })
  generate.mockImplementationOnce(async (input) => {
    await writeFile(path, '最新手写')
    return complete(input)
  })
  const third = await finish(await service.run({ source, kind: 'incremental' }))
  expect(third.candidate?.changed).toBe(true)
  expect(await readFile(path, 'utf8')).toBe('最新手写')
})

it('refreshes a carried document on Monday without reports and never consumes a stale rules preview', async () => {
  const { store, docs } = await service.context(source)
  const state = await store.state()
  const monday = '2027-01-04'
  const previous = '2027-01-03'
  const manual = '# 文档\n本周重点 2026-12-28\n我决定暂缓采购'
  await docs.create(previous, manual, () => {})
  await store.saveState({ ...state, written: { date: previous, hash: hash(manual) } })
  await writeFile(join(source, 'projects/registry.json'), '{"projects":[]}')
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date(monday + 'T10:00:00+08:00'))
    await service.saveSettings({ source, autoEnabled: true, preferredEngine: 'follow' })
    generate.mockImplementationOnce(async (input) => {
      const data = JSON.parse(input.prompt.split('\n').at(-1)!)
      expect(data.weekStart).toBe(monday)
      expect(data.reports).toEqual([])
      expect(data.markdown).toBe(manual)
      const text = JSON.stringify({
        markdown: manual.replace('2026-12-28', monday),
        sources: [],
        review: [],
      })
      input.validate(text)
      return { text, engine: { slot: 'codex', ms: 1 }, attempts: [] }
    })
    await service.flow.trigger('scheduled', Date.now())
    const result = await finish()
    expect(result.state.run?.state).toBe('succeeded')
    expect(await docs.read(monday)).toContain('本周重点 ' + monday)
    expect(await docs.read(previous)).toBe(manual)
    const { candidate } = await finish(await service.run({ source, kind: 'rewrite' }))
    await writeFile(docs.rulesPath(), '切换规则')
    await expect(
      service.apply({ source, candidateId: candidate!.id, diffHash: candidate!.diffHash }),
    ).rejects.toThrow('规则已变化')
  } finally {
    vi.useRealTimers()
  }
})

it.each(['incremental', 'rewrite'] as const)(
  'revises the full draft once and checks it independently for %s',
  async (kind) => {
    const correction = '评审未完成，暂缓采购'
    const firstIssue = '漏掉了暂缓采购的决定'
    generate
      .mockImplementationOnce(complete)
      .mockImplementationOnce(async () => ({
        text: JSON.stringify({ issues: [firstIssue] }),
        engine: { slot: 'agy', ms: 1 },
        attempts: [],
      }))
      .mockImplementationOnce(async (request) => {
        const data = JSON.parse(request.prompt.split('\n').at(-1)!)
        expect(data.markdown).toEqual(base)
        expect(data.draft.markdown).toContain('## 补充')
        expect(data.concerns).toEqual([firstIssue])
        const text = reply(correction)
        request.validate(text)
        return { text, engine: { slot: 'agy', ms: 1 }, attempts: [] }
      })
    const view = await finish(await service.run({ source, kind }))
    expect(generate).toHaveBeenCalledTimes(4)
    const review = JSON.parse(generate.mock.calls[3][0].prompt.split('\n').at(-1)!)
    expect(review.markdown).toBe(base)
    expect(review.candidate).toContain(correction)
    expect(review.concerns).toBeUndefined()
    if (kind === 'rewrite') {
      expect(view.candidate?.diff.join('')).toContain(correction)
      expect(await readFile(path, 'utf8')).toBe(base)
    } else {
      expect(view.candidate).toBeUndefined()
      expect(await readFile(path, 'utf8')).toContain(correction)
    }
  },
)
it('never writes an unresolved second draft or starts a third draft', async () => {
  const issue = async () => ({
    text: '{"issues":["错误的上线时间"]}',
    engine: { slot: 'agy' as const, ms: 1 },
    attempts: [],
  })
  generate
    .mockImplementationOnce(complete)
    .mockImplementationOnce(issue)
    .mockImplementationOnce(async () => ({
      text: reply('修订稿'),
      engine: { slot: 'agy', ms: 1 },
      attempts: [],
    }))
    .mockImplementationOnce(issue)
  const view = await finish(await service.run({ source, kind: 'incremental' }))
  expect(generate).toHaveBeenCalledTimes(4)
  expect(view.candidate?.warnings[0].message).toContain('错误的上线时间')
  expect(view.candidate?.diff.join('')).toContain('修订稿')
  expect(await readFile(path, 'utf8')).toBe(base)
})

it('removes legacy upload exercises on rewrite and apply while preserving manual references and original evidence', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a00', 'hex')
  const dir = join(dirname(report), 'assets/2026-12')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'example.png'), bytes)
  const raw = [
    '采集截至 2026-12-31 03:11',
    '供远程日报上传和预览测试使用。',
    '![项目进展](assets/2026-12/example.png)',
    '采集截至 2026-12-31 11:00',
    '样机结构改进',
  ].join('\n')
  await writeFile(report, raw)
  const src = '../../assets/' + hash(bytes) + '.png'
  const manual = '![手工保留的参考](' + src + ')'
  const { docs, store } = await service.context(source)
  await writeFile(
    path,
    base +
      '\n' +
      manual +
      '\n日报上传和同日多图预览保留了两张图标，检查漏图。\n![应用图标](' +
      src +
      ')',
  )
  const view = await finish(await service.run({ source, kind: 'rewrite' }))
  const request = generate.mock.calls[0][0]
  expect(request.prompt).not.toContain('预览测试使用')
  expect(request.prompt).not.toContain('应用图标')
  expect(request.prompt).not.toContain('检查漏图')
  expect(request.prompt).toContain('样机结构改进')
  expect(request.images).toBeUndefined()
  expect(view.state.run?.branches[0].images).toEqual([src])
  expect(view.state.run?.branches[0].imageReasons?.[src]).toContain('测试附件')
  await service.apply({
    source,
    candidateId: view.candidate!.id,
    diffHash: view.candidate!.diffHash,
  })
  const saved = await docs.read(today)
  expect(saved).toContain(manual)
  expect(saved).not.toContain('应用图标')
  expect(await readFile(report, 'utf8')).toBe(raw)
  expect(await readFile(join(dirname(path), src))).toEqual(bytes)
  expect((await store.last())?.before).toContain('应用图标')
})
it('does not copy an automatic photo on the first background update of the day', async () => {
  const { docs, store } = await service.context(source)
  const previous = (await docs.dates())[0]
  const src = '../../assets/' + '1'.repeat(64) + '.jpg'
  const automatic = '![样机结构展示](' + src + ')'
  const manual = '![人工记录](' + src + ')'
  await rm(path)
  const body = base + '\n' + automatic + '\n' + manual
  await writeFile(docs.path(previous), body)
  await store.saveState({
    ...(await store.state()),
    written: { date: previous, hash: hash(body), automaticImages: [automatic] },
  })
  await finish(await service.run({ source, kind: 'incremental' }))
  expect(await docs.read(today)).toContain(manual)
  expect(await docs.read(today)).not.toContain(automatic)
  expect(await docs.read(previous)).toBe(body)
})
it('migrates a previous writer addition only when corroborated by branch evidence', async () => {
  const { docs, store } = await service.context(source)
  const previous = (await docs.dates())[0]
  const path = '../../assets/' + 'c'.repeat(64) + '.jpg'
  const auto = '![应用图标](' + path + ')'
  const manual = '![人工参考](' + path + ')'
  const after = [base, '', '日报上传和同日多图预览测试图标', '', auto, '', '进展'].join('\n')
  await writeFile(docs.path(previous), after + '\n' + manual)
  await store.saveLast({
    date: previous,
    at: 1,
    runId: 'x',
    before: base,
    after,
    consumed: [],
    undecided: [],
    entries: [],
  })
  await store.saveState({
    ...(await store.state()),
    written: { date: previous, hash: hash(after) },
    run: {
      id: 'x',
      date: previous,
      trigger: 'manual',
      state: 'succeeded',
      startedAt: 1,
      attempts: [],
      branches: [{ projectId: 'app', result: 'accepted', images: [path] }],
    },
  })
  expect(await store.carry(docs, previous, today)).toBe([base, '', '进展', manual].join('\n'))
  expect(await docs.read(previous)).toContain(auto)
})
