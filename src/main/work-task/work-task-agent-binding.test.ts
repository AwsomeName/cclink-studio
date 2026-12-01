import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { WorkTaskService } from './work-task-service'
import { WorkTaskAgentBinding } from './work-task-agent-binding'
import { workTaskDenialFor } from '../agent-core/tools/work-task-write-policy'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

describe('WorkTaskAgentBinding', () => {
  let root: string
  let files: FileService
  let tasks: WorkTaskService
  let binding: WorkTaskAgentBinding
  const access = <T>(operation: () => Promise<T>) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, operation)

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-work-binding-'))
    profile.path = root
    files = new FileService({ getActiveWorkspace: () => root })
    tasks = new WorkTaskService(files, () => new Date('2026-11-30T16:20:00'))
    binding = new WorkTaskAgentBinding({
      storePath: join(root, 'userData', 'work-task-sessions.json'),
      service: tasks,
      files,
    })
    await writeFile(join(root, '需求说明.md'), '原文\n')
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const createTask = () =>
    access(() =>
      tasks.create({
        root,
        title: '整理需求说明',
        goal: '整理成三段',
        mode: 'writing',
        resources: [
          { path: '需求说明.md', access: 'write' },
          { path: '参考.md', access: 'read' },
        ],
      }),
    )

  it('ignores conversations that are not bound to a task', async () => {
    expect(
      await binding.prepareRun({ conversationId: 'c', runId: 'r', workspacePath: root }),
    ).toBeNull()
  })

  it('binds a session, starts the task and waits for you once the resource changed', async () => {
    const task = await createTask()
    await binding.bindSession(task, root, 'conv-1')
    expect(await binding.getSession(task)).toBe('conv-1')
    const store = JSON.parse(
      await readFile(join(root, 'userData', 'work-task-sessions.json'), 'utf8'),
    )
    expect(Object.values(store.tasks)).toMatchObject([{ current: 'conv-1' }])

    const prepared = await binding.prepareRun({
      conversationId: 'conv-1',
      runId: 'run-1',
      workspacePath: root,
    })
    expect(prepared?.policy.writableLabels).toEqual(['需求说明.md'])
    expect(prepared?.policy.writablePaths).toContain(join(root, '需求说明.md'))
    expect(prepared?.policy.writablePaths).not.toContain(task.path)
    expect(prepared?.contextText).toContain('可写资源：需求说明.md')
    expect(prepared?.contextText).toContain('只读资源：参考.md')
    expect(prepared?.contextText).toContain('要做什么：整理成三段')
    let current = await access(() => tasks.read(task.path, root))
    expect(current.document?.properties.status).toBe('running')

    await writeFile(join(root, '需求说明.md'), '第一段\n\n第二段\n\n第三段\n')
    await binding.finishRun({ runId: 'run-1', failed: false })
    current = await access(() => tasks.read(task.path, root))
    expect(current.document?.properties.status).toBe('waiting')
    expect(current.document?.records.at(-1)?.text).toContain('Agent 改了 需求说明.md')
  })

  it('hands a run without changes back to you with a record', async () => {
    const task = await createTask()
    await binding.bindSession(task, root, 'conv-1')
    await binding.prepareRun({ conversationId: 'conv-1', runId: 'run-1', workspacePath: root })
    await binding.finishRun({ runId: 'run-1', failed: true, message: '网络断开' })
    const current = await access(() => tasks.read(task.path, root))
    expect(current.document?.properties.status).toBe('waiting')
    expect(current.document?.records.at(-1)?.text).toContain('Agent 本轮失败：网络断开')
  })

  it('refuses runs for finished tasks, other projects, and sessions owned by another task', async () => {
    const task = await createTask()
    await binding.bindSession(task, root, 'conv-1')
    await expect(
      binding.prepareRun({ conversationId: 'conv-1', runId: 'r', workspacePath: '/elsewhere' }),
    ).rejects.toThrow('另一个项目')
    await access(() => tasks.transition(task.path, root, 'dropped', ''))
    await expect(
      binding.prepareRun({ conversationId: 'conv-1', runId: 'r', workspacePath: root }),
    ).rejects.toThrow('已经结束')
    const other = await access(() =>
      tasks.create({ root, title: '另一件', goal: 'x', mode: 'writing', resources: [] }),
    )
    await expect(binding.bindSession(other, root, 'conv-1')).rejects.toThrow('另一件短工作')
  })

  it('turns a task left running without a live run into waiting, but not a live one', async () => {
    const task = await createTask()
    await binding.bindSession(task, root, 'conv-1')
    await binding.prepareRun({ conversationId: 'conv-1', runId: 'run-1', workspacePath: root })
    let current = await access(() => tasks.read(task.path, root))
    current = await access(() => binding.reconcile(current, root))
    expect(current.document?.properties.status).toBe('running')

    // A fresh Studio (after quitting mid-run) has no live run for the task.
    const restarted = new WorkTaskAgentBinding({
      storePath: join(root, 'userData', 'work-task-sessions.json'),
      service: tasks,
      files,
    })
    current = await access(() => restarted.reconcile(current, root))
    expect(current.document?.properties.status).toBe('waiting')
    expect(current.document?.records.at(-1)?.text).toContain('上一轮运行已中断')
  })

  it('closes writes and stops running turns when you drop the task', async () => {
    const task = await createTask()
    const cancel = vi.fn(async () => null)
    binding.setRunCanceller(cancel)
    await binding.bindSession(task, root, 'conv-1')
    const prepared = await binding.prepareRun({
      conversationId: 'conv-1',
      runId: 'run-1',
      workspacePath: root,
    })
    const context = { workTaskPolicy: prepared!.policy }
    const target = { file_path: join(root, '需求说明.md') }
    expect(workTaskDenialFor(context, 'Write', target)).toBeNull()

    binding.stopTask(task.document!.properties.id)
    expect(cancel).toHaveBeenCalledWith('conv-1', 'run-1')
    expect(workTaskDenialFor(context, 'Write', target)).toContain('已放弃')
    expect(workTaskDenialFor(context, 'Read', target)).toBeNull()
  })

  it('keeps the 改前 part once and sees changes inside a part directory', async () => {
    const part = join(root, '结构设计', '底座')
    await mkdir(part, { recursive: true })
    await writeFile(join(part, 'model.step'), 'ISO-10303-21; old')
    await writeFile(join(part, 'model.stl'), Buffer.from([1, 2, 3]))
    const task = await access(() =>
      tasks.create({
        root,
        title: '底座右边加宽 5 mm',
        goal: '右边加宽 5 mm',
        mode: 'part-edit',
        resources: [{ path: '结构设计/底座', access: 'write' }],
      }),
    )
    expect(await binding.readBaseline(task)).toBeNull()
    await binding.bindSession(task, root, 'conv-p')
    const prepared = await binding.prepareRun({
      conversationId: 'conv-p',
      runId: 'run-p1',
      workspacePath: root,
    })
    expect(prepared?.contextText).toContain('partDir')
    await writeFile(join(part, 'model.stl'), Buffer.from([9, 9]))
    await binding.finishRun({ runId: 'run-p1', failed: false })
    const current = await access(() => tasks.read(task.path, root))
    expect(current.document?.records.at(-1)?.text).toContain('Agent 改了 结构设计/底座')

    // A second round keeps comparing against the shape from before the first run.
    await binding.prepareRun({ conversationId: 'conv-p', runId: 'run-p2', workspacePath: root })
    const baseline = await binding.readBaseline(current)
    expect(baseline?.partPath).toBe('结构设计/底座')
    expect(Buffer.from(baseline!.stlBase64!, 'base64')).toEqual(Buffer.from([1, 2, 3]))
    expect(baseline?.revisionJson).toBeNull()
  })
})
