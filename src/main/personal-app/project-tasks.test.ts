import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { frontendSchema } from '../../shared/ipc/personal-app-contract'
import { AppChoice } from './personal-project'
import { ProjectTasks } from './project-tasks'

type BuiltinId = 'report' | 'index'
let dir: string, root: string, store: AppChoice, tasks: ProjectTasks
const verify = async () => {}
const base = () => ({ instance: randomUUID(), workspacePath: root })
const list = async (id = 'workspace') =>
  (await tasks.handle({ ...base(), action: 'listTasks' }, 1, id, verify)).items
const command = (action: 'addTask' | 'runTask', taskId: BuiltinId = 'report') => ({
  ...base(),
  generation: 1,
  action,
  taskId,
})
const add = async (taskId: BuiltinId = 'report') =>
  tasks.handle(command('addTask', taskId), 1, 'workspace', verify)
const start = async (taskId: BuiltinId = 'report') =>
  tasks.handle(command('runTask', taskId), 1, 'workspace', verify)
const cancel = async (runId: string) =>
  tasks.handle(
    { ...base(), generation: 1, taskId: 'report', action: 'cancelTask', runId },
    1,
    'workspace',
    verify,
  )
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'local-task-')))
  root = join(dir, 'project')
  await mkdir(root)
  store = new AppChoice(join(dir, 'settings'))
  tasks = new ProjectTasks(store)
})
afterEach(async () => {
  tasks.leave(null, 'exit')
  await tasks.drain()
  await rm(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})
it('accepts only fixed task IDs, no shell parameters, persistence policy or unscoped cancellation', () => {
  const input = command('runTask')
  expect(frontendSchema.safeParse(input).success).toBe(true)
  for (const extra of [
    { taskId: 'shell' },
    { command: 'anything' },
    { keepAlive: true },
    { action: 'cancelTask' },
    { generation: undefined },
  ])
    expect(frontendSchema.safeParse({ ...input, ...extra }).success).toBe(false)
})
it('does not start on add and preserves bounded project-local summaries only', async () => {
  await expect(start()).rejects.toThrow('先添加')
  await add()
  expect(await list()).toEqual([{ taskId: 'report', runs: [] }])
  await mkdir(join(root, 'docs'))
  await mkdir(join(root, 'node_modules'))
  await writeFile(join(root, 'docs', 'private.txt'), 'abc')
  await writeFile(join(root, 'node_modules', 'skip'), 'abc')
  await writeFile(join(root, '.hidden'), 'abc')
  if (process.platform !== 'win32') await symlink(dir, join(root, 'outside'))
  for (let n = 0; n < 6; n++) {
    await start()
    await tasks.drain()
  }
  tasks = new ProjectTasks(store)
  expect(await list('another-identity')).toEqual([])
  const [{ runs }] = await list()
  expect(runs).toHaveLength(5)
  expect(runs[0]).toMatchObject({ phase: 'completed', files: 1, bytes: 3, folders: 1 })
  expect(JSON.stringify(runs)).not.toContain('private')
  root = dir
  expect(await list()).toEqual([])
})
it('discards a partial index on switch and uses the previous complete index after restart', async () => {
  await add('index')
  await writeFile(join(root, 'secret-name.md'), 'first')
  await writeFile(join(root, 'remove.txt'), 'remove')
  await start('index')
  await tasks.drain()
  await writeFile(join(root, 'secret-name.md'), 'changed')
  await rm(join(root, 'remove.txt'))
  await writeFile(join(root, 'new.md'), 'new')
  await start('index')
  tasks.leave(root, 'switch')
  await tasks.drain()
  tasks = new ProjectTasks(store)
  expect((await list())[0].runs[0]).toMatchObject({ phase: 'cancelled', reason: 'switch' })
  await start('index')
  await tasks.drain()
  const [{ runs }] = await list()
  expect(runs[0].diff).toEqual({ added: 1, changed: 1, removed: 1 })
  expect(runs[1].diff).toBeUndefined()
  expect(runs[2].diff).toEqual({ added: 2, changed: 0, removed: 0 })
  const dirPath = join(dir, 'settings')
  const record = await readFile(join(dirPath, (await readdir(dirPath))[0]), 'utf8')
  expect(record).not.toContain('secret-name')
})
it('rejects duplicate starts and stale cancel requests, and accepts only the current run', async () => {
  await add()
  for (let i = 0; i < 50; i++) await writeFile(join(root, String(i)), 'test')
  const [{ runs }] = (await start()).items
  await expect(start()).rejects.toThrow('正在运行')
  await expect(cancel(randomUUID())).rejects.toThrow('已结束')
  await cancel(runs[0].runId)
  await tasks.drain()
  expect((await list())[0].runs[0]).toMatchObject({ phase: 'cancelled', reason: 'manual' })
})
it('cancels on exit even while the initial running marker is being saved', async () => {
  await add()
  const save = store.set.bind(store)
  vi.spyOn(store, 'set').mockImplementationOnce(async (key, value) => {
    tasks.leave(null, 'exit')
    await save(key, value)
  })
  await start()
  await tasks.drain()
  tasks = new ProjectTasks(store)
  expect((await list())[0].runs[0]).toMatchObject({ phase: 'cancelled', reason: 'exit', files: 0 })
})
it('reports failed saves without a successful result and treats orphaned runs as interrupted', async () => {
  await add()
  const save = store.set.bind(store)
  vi.spyOn(store, 'set').mockImplementationOnce(save).mockRejectedValueOnce(Error('disk'))
  await start()
  await tasks.drain()
  expect((await list())[0].runs[0]).toMatchObject({ phase: 'failed', reason: 'storage' })
  tasks = new ProjectTasks(store)
  expect((await list())[0].runs[0]).toMatchObject({ phase: 'failed', reason: 'interrupted' })
})

const release = {
  id: 'release',
  name: '交付检查',
  checks: [
    { name: '文档', directory: 'docs', suffixes: ['.md'], minFiles: 1, maxBytes: 4 },
    { name: '临时文件', suffixes: ['.tmp'], maxFiles: 0 },
  ],
}
const manifest = () => join(root, 'studio.tasks.json')
const declare = (...definitions: unknown[]) =>
  writeFile(manifest(), JSON.stringify({ schemaVersion: 1, tasks: definitions }))
const runDeclared = (revision: string) =>
  tasks.handle(
    { ...base(), generation: 1, action: 'runTask', taskId: 'workspace:release', revision },
    1,
    'workspace',
    verify,
  )
it('discovers multiple project definitions without adding, running, or trusting renderer parameters', async () => {
  await declare(release, { ...release, id: 'index', name: '另一项检查' })
  const items = await list()
  expect(items.map((t) => t.taskId)).toEqual(['workspace:release', 'workspace:index'])
  expect(items.every((t) => !t.runs.length)).toBe(true)
  const request = {
    ...command('runTask'),
    taskId: 'workspace:release',
    revision: items[0].definition!.revision,
  }
  expect(frontendSchema.safeParse(request).success).toBe(true)
  for (const extra of [
    { revision: undefined },
    { action: 'addTask' },
    { checks: [] },
    { taskId: 'workspace:../release' },
    { keepAlive: true },
  ])
    expect(frontendSchema.safeParse({ ...request, ...extra }).success).toBe(false)
  await declare({ ...release, checks: [{ name: '改过的检查' }] })
  await expect(runDeclared(request.revision)).rejects.toThrow('任务已变化')
  expect((await list())[0].runs).toEqual([])
})
it('evaluates project predicates with actual counts and retains the reviewed rules per run', async () => {
  await declare(release)
  await mkdir(join(root, 'docs', 'nested'), { recursive: true })
  await writeFile(join(root, 'docs', 'nested', 'a.md'), '1234')
  await writeFile(join(root, 'a.md'), 'ignored')
  await writeFile(join(root, 'docs', 'notes.txt'), 'ignored')
  const revision = (await list())[0].definition!.revision
  await runDeclared(revision)
  await tasks.drain()
  await writeFile(join(root, 'docs', 'b.md'), '1')
  await writeFile(join(root, 'draft.tmp'), 'bad')
  await runDeclared(revision)
  await tasks.drain()
  tasks = new ProjectTasks(store)
  expect((await list('other'))[0].runs).toEqual([])
  const [{ runs }] = await list()
  expect(runs[0]).toMatchObject({
    phase: 'failed',
    reason: 'checks',
    results: [
      { files: 2, bytes: 5, passed: false },
      { files: 1, bytes: 3, passed: false },
    ],
  })
  expect(runs[1]).toMatchObject({
    phase: 'completed',
    definition: release,
    results: [
      { files: 1, bytes: 4, passed: true },
      { files: 0, bytes: 0, passed: true },
    ],
  })
  await declare({ ...release, name: '更新后的检查' })
  expect((await list())[0].runs[0].definition?.name).toBe(release.name)
})
it('preserves cancellation across switches even if a checkout removes the task', async () => {
  await declare(release)
  const revision = (await list())[0].definition!.revision
  await runDeclared(revision)
  tasks.leave(root, 'switch')
  await tasks.drain()
  await rm(manifest())
  tasks = new ProjectTasks(store)
  const [archived] = await list()
  expect(archived.definition).toBeUndefined()
  expect(archived.runs[0]).toMatchObject({
    phase: 'cancelled',
    reason: 'switch',
    definition: release,
  })
  expect(archived.runs[0].results).toBeUndefined()
  await expect(runDeclared(revision)).rejects.toThrow('任务已变化')
})
it('fails closed on unsupported operations, duplicate tasks, links, large or invalid manifests without blocking built-ins', async () => {
  await add()
  const invalid = async () => {
    const result = await tasks.handle({ ...base(), action: 'listTasks' }, 1, 'workspace', verify)
    expect(result.issue).toMatch(/studio.tasks.json/)
    expect(result.items).toEqual([{ taskId: 'report', runs: [] }])
  }
  for (const field of [
    { command: 'run' },
    { env: {} },
    { keepAlive: true },
    { checks: [{ name: 'escape', directory: '../docs' }] },
    { checks: [{ name: 'ignored', directory: 'foo/dist' }] },
    { checks: [{ name: 'url', url: 'https://example.invalid' }] },
    { checks: [{ name: 'missing', minFiles: 2, maxFiles: 1 }] },
  ]) {
    await declare({ ...release, ...field })
    await invalid()
  }
  await declare(release, release)
  await invalid()
  for (const text of [
    '{',
    JSON.stringify({ schemaVersion: 2, tasks: [release] }),
    ' '.repeat(65537),
  ]) {
    await writeFile(manifest(), text)
    await invalid()
  }
  if (process.platform !== 'win32') {
    await rm(manifest())
    await writeFile(join(dir, 'outside'), JSON.stringify({ schemaVersion: 1, tasks: [release] }))
    await symlink(join(dir, 'outside'), manifest())
    await invalid()
  }
  await start()
  await tasks.drain()
  expect((await list())[0].runs[0].phase).toBe('completed')
})
it('indexes the union of checked files once and never advances a baseline on failed checks', async () => {
  const definition = {
    ...release,
    trackChanges: true,
    checks: [...release.checks, { name: '所有文档', suffixes: ['.md'] }],
  }
  await declare(definition)
  await mkdir(join(root, 'docs'))
  const doc = join(root, 'docs', 'manual.md')
  const scan = async () => {
    await runDeclared((await list())[0].definition!.revision)
    await tasks.drain()
    return (await list())[0].runs[0]
  }
  await writeFile(doc, 'a')
  expect((await scan()).diff).toEqual({ added: 1, changed: 0, removed: 0 })
  await writeFile(doc, 'ab')
  await writeFile(join(root, 'ignored.log'), 'ignore')
  await writeFile(join(root, 'bad.tmp'), 'bad')
  expect((await scan()).diff).toBeUndefined()
  await rm(join(root, 'bad.tmp'))
  expect((await scan()).diff).toEqual({ added: 0, changed: 1, removed: 0 })
  await declare({ ...definition, name: '新规则' })
  expect((await scan()).diff).toEqual({ added: 1, changed: 0, removed: 0 })
})

const aggregate = {
  total: 3,
  passed: 1,
  failed: 1,
  pending: 1,
  blocked: 0,
  skipped: 0,
  na: 0,
  p0Open: 2,
  passRate: 33,
}
const business = { id: 'test-quality', name: '生成测试质量报告', operation: 'tests.quality' }
async function generate(run?: import('./quality-report').QualityRun) {
  const revision = (await list())[0].definition!.revision
  await tasks.handle(
    { ...base(), generation: 1, action: 'runTask', taskId: 'workspace:test-quality', revision },
    1,
    'workspace',
    verify,
    run,
  )
  await tasks.drain()
  return (await list())[0].runs[0]
}
it('requires a running compatible service and keeps only validated quality aggregates', async () => {
  await declare(business)
  await expect(generate()).rejects.toThrow('请先启动')
  for (const error of ['no_batch', 'denied', 'timeout'] as const) {
    expect(await generate(async () => ({ error }))).toMatchObject({
      phase: 'failed',
      reason: error,
    })
  }
  for (const extra of [{ total: 4 }, { passRate: 100 }, { p0Open: 3 }, { detail: 'private' }]) {
    const run = await generate(async () => ({ report: { ...aggregate, ...extra } }))
    expect(run).toMatchObject({ phase: 'failed', reason: 'service' })
    expect(run.report).toBeUndefined()
  }
  expect(await generate(async () => ({ report: aggregate }))).toMatchObject({
    phase: 'completed',
    report: aggregate,
  })
  tasks = new ProjectTasks(store)
  expect((await list())[0].runs[0].report).toEqual(aggregate)
  expect((await list('another'))[0].runs).toEqual([])
})
it('rejects stale quality results after a switch or a change of the task definition', async () => {
  await declare(business)
  const switched = await generate(async () => {
    tasks.leave(root, 'switch')
    return { report: aggregate }
  })
  expect(switched).toMatchObject({ phase: 'cancelled', reason: 'switch' })
  expect(switched.report).toBeUndefined()
  const stale = await generate(async () => {
    await declare({ ...business, name: '新任务' })
    return { report: aggregate }
  })
  expect(stale.phase).toBe('failed')
  expect(stale.report).toBeUndefined()
})
