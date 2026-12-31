import { projectAffairIpcContracts } from '../../shared/ipc/project-affair-contract'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cp, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { FileService } from '../fs/file-service'
import { WorkTaskService } from '../work-task/work-task-service'
import { WorkTaskAgentBinding } from '../work-task/work-task-agent-binding'
import { workTaskDenialFor } from '../agent-core/tools/work-task-write-policy'
import { workTaskIpcContracts } from '../../shared/ipc/work-task-contract'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))
let root: string, service: WorkTaskService, binding: WorkTaskAgentBinding
beforeEach(async () => {
  root = profile.path = await realpath(await mkdtemp(join(tmpdir(), 'project-affair-')))
  restart()
})
function restart() {
  const files = new FileService({ getActiveWorkspace: () => root })
  service = new WorkTaskService(files)
  binding = new WorkTaskAgentBinding({
    storePath: join(root, 'profile', 'sessions.json'),
    service,
    files,
  })
}
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
const run = <T>(fn: () => Promise<T>) => binding.withRoot(root, fn)
const create = () =>
  binding.affairFiles.create(root, {
    root,
    title: '镜片透过率',
    goal: '比较实测值',
    acceptance: '依据可查',
  })
it('creates a visible project folder without a Bot and preserves arbitrary Markdown on save', () =>
  run(async () => {
    const a = await create()
    const dir = dirname(a.path)
    expect(a.plan).toContain('依据可查')
    expect((await create()).path).not.toBe(a.path)
    expect(await binding.affairFiles.list(root)).toHaveLength(2)
    await expect(readFile(join(dir, '.owner.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const plan = '---\ntitle: plan\n---\n<!-- 说明 -->\n\n  一行  \n\n'
    const next = await binding.affairFiles.save(root, {
      path: a.path,
      id: a.id,
      expectedHash: a.hash,
      plan,
    })
    expect(next.history).toContain(next.hash)
    expect(await readFile(join(dir, '方案.md'), 'utf8')).toBe(plan)
    await writeFile(join(dir, '方案.md'), '外部改动')
    await expect(
      binding.affairFiles.save(root, { path: a.path, id: a.id, expectedHash: next.hash, plan }),
    ).rejects.toThrow(/外部/)
    expect(await readFile(join(dir, '方案.md'), 'utf8')).toBe('外部改动')
  }))
it('reuses the task session, refreshes discussion context and refuses replaced documents or other roots', () =>
  run(async () => {
    const a = await create()
    await binding.bindSession(a, root, 'chat')
    const prepare = (workspacePath = root) =>
      binding.prepareRun({ workspacePath, conversationId: 'chat', runId: 'r1' })
    await expect(prepare('/another')).rejects.toThrow()
    const first = await prepare()
    expect(first?.contextText).toContain('依据可查')
    expect(
      workTaskDenialFor({ workTaskPolicy: first!.policy } as never, 'editor_write', {
        path: a.path,
      }),
    ).toBeTruthy()
    await binding.finishRun({ runId: 'r1', failed: false })
    await writeFile(join(dirname(a.path), '方案.md'), '新版目标')
    expect((await prepare())?.contextText).toContain('新版目标')
    const moved = join(root, '交办', '改名')
    await rename(dirname(a.path), moved)
    const b = await binding.affairFiles.read(root, join(moved, '事务.md'))
    expect(await binding.getSession(b)).toBe('chat')
    await cp(moved, join(root, '交办', '副本'), { recursive: true })
    await expect(prepare()).rejects.toThrow(/重复/)
    await expect(
      binding.affairFiles.save(root, { path: b.path, id: b.id, expectedHash: b.hash, plan: 'x' }),
    ).rejects.toThrow(/重复/)
  }))
it('rejects out-of-project paths, links and competing legacy journals', () =>
  run(async () => {
    const a = await create()
    await expect(
      binding.affairFiles.read(root, join(root, '..', '交办', '伪造', '事务.md')),
    ).rejects.toThrow()
    await expect(
      binding.affairFiles.create(root, { root: '/another', title: 'x', goal: 'x', acceptance: '' }),
    ).rejects.toThrow()
    const dir = dirname(a.path)
    const path = join(dir, '方案.md')
    await rename(path, join(root, 'outside.md'))
    await symlink(join(root, 'outside.md'), path)
    await expect(binding.affairFiles.read(root, a.path)).rejects.toThrow(/独立文件/)
    await writeFile(join(dir, '.owner.json'), '{}')
    expect(await binding.affairFiles.list(root)).toEqual([])
  }))
it('limits the new task format to dedicated operations and the shared conversation binding', () => {
  const path = '/p/交办/a/事务.md'
  expect(() => workTaskIpcContracts.getSession.parseArgs([{ path }])).toThrow()
  expect(projectAffairIpcContracts.getSession.parseArgs([{ path }])).toEqual([{ path }])
  expect(() => workTaskIpcContracts.complete.parseArgs([{ path }])).toThrow()
  expect(() =>
    projectAffairIpcContracts.readProjectAffair.parseArgs([{ path: '/p/other.md' }]),
  ).toThrow()
})

it('only accepts one concurrent edit of a version and appends without reformatting history', () =>
  run(async () => {
    const a = await create()
    const path = join(dirname(a.path), '记录.md')
    const text = a.history + '手写保留  \r\n\r\n'
    await writeFile(path, text)
    const results = await Promise.allSettled(
      ['第一版', '第二版'].map((plan) =>
        binding.affairFiles.save(root, { path: a.path, id: a.id, expectedHash: a.hash, plan }),
      ),
    )
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    const latest = await binding.affairFiles.read(root, a.path)
    expect(latest.plan).toBe('第一版')
    expect(latest.history.startsWith(text)).toBe(true)
    expect(latest.history.match(/用户保存方案/g)).toHaveLength(1)
  }))

it('keeps old journal folders separate and refuses a new id at an existing conversation path', () =>
  run(async () => {
    const a = await create()
    await binding.bindSession(a, root, 'bound')
    const b = await create()
    await rename(dirname(a.path), join(root, 'backup'))
    await rename(dirname(b.path), dirname(a.path))
    await expect(
      binding.prepareRun({ workspacePath: root, conversationId: 'bound', runId: 'r1' }),
    ).rejects.toThrow(/替换/)
    await expect(
      binding.affairFiles.save(root, {
        id: a.id,
        path: a.path,
        expectedHash: a.hash,
        plan: '不要写入',
      }),
    ).rejects.toThrow()
    expect(await binding.getSession(await binding.affairFiles.read(root, a.path))).toBeNull()
  }))

it('restores a discussion after restart with no writable paths or execution authority', () =>
  run(async () => {
    const task = await create()
    await binding.bindSession(task, root, 'discussion')
    restart()
    expect(await binding.getSession(task)).toBe('discussion')
    const turn = await binding.prepareRun({
      workspacePath: root,
      conversationId: 'discussion',
      runId: 'after-restart',
    })
    expect(turn?.policy).toMatchObject({ writablePaths: [], writableLabels: [], taskId: task.id })
    const context = { workTaskPolicy: turn!.policy } as never
    const path = join(dirname(task.path), '方案.md')
    expect(workTaskDenialFor(context, 'Read', { path })).toBeNull()
    expect(workTaskDenialFor(context, 'Write', { file_path: path })).toBeTruthy()
    expect(workTaskDenialFor(context, 'Codex 文件修改', { changes: [{ path }] })).toBeTruthy()
    expect(workTaskDenialFor(context, 'Bash', { command: 'touch plan' })).toBeTruthy()
    await binding.finishRun({ runId: 'after-restart', failed: false })
    expect(await binding.withRoot(root, () => binding.affairFiles.read(root, task.path))).toEqual(
      task,
    )
  }))
