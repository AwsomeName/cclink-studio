import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { mkdtemp, realpath, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectRollupService } from './project-rollup-service'
import { FileService } from '../fs/file-service'
import { projectRollupIpcContracts } from '../../shared/ipc/project-rollup-contract'
import { hash } from './rollup-document'
import type { TextRequest } from '../agent/text-runtime'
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
const generate = vi.fn(async (input: TextRequest) => {
  const text = JSON.stringify({ target: null, text: '完成验证' })
  input.validate(text)
  return { text, engine: { slot: 'agy' as const, ms: 10 }, attempts: [] }
})
function setup() {
  return new ProjectRollupService({
    root,
    spaces: () => ({ hub: { workspacePath: workspace }, hubDirectory: source }) as never,
    files: new FileService({ getActiveWorkspace: () => '/other' }),
    generate,
    editor: async () => ({ dirty, conflict: false, open: true }),
    changed: () => {},
    order: () => ['agy'],
    refresh: () => {},
    mirror: { sync: vi.fn() },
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
  generate.mockClear()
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
  expect(view.documentState).toBe('synthesized')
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
  const id = await service.run({ source, kind: 'late' })
  expect((await finish(id)).state.late).toEqual([])
  expect(generate).toHaveBeenCalledTimes(2)
  expect((await readFile(path, 'utf8')).split('（report/app）')).toHaveLength(2)
})
it('restores rewrite candidates on restart and requires a second review after an edit', async () => {
  const markdown = base + '\n\n## 补充'
  generate.mockResolvedValueOnce({
    engine: { slot: 'agy', ms: 20 },
    attempts: [],
    text: JSON.stringify({ markdown }),
  })
  await finish(await service.run({ source, kind: 'rewrite' }))
  await service.close()
  service = setup()
  const pending = (await service.getView({ source })).candidate!
  expect(pending.mode).toBe('rewrite')
  expect(hash(await readFile(path, 'utf8'))).toBe(hash(base))
  const args = { source, candidateId: pending.id, diffHash: pending.diffHash }
  await writeFile(path, base + '编辑')
  await expect(service.apply(args)).rejects.toThrow('重新核对')
  expect(await readFile(path, 'utf8')).toBe(base + '编辑')
  const updated = (await service.getView({ source })).candidate!
  expect(updated.changed).toBe(true)
  await service.apply({ ...args, diffHash: updated.diffHash })
  expect(await readFile(path, 'utf8')).toBe(markdown)
})
it('waits on scheduler wakes for a late project during catch-up and skips a second firing', async () => {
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
  expect(await readFile(path, 'utf8')).toContain('## 待归类进展')
})
