import { readFile, realpath, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { WorkTaskService } from './work-task-service'
import { WorkTaskAgentBinding } from './work-task-agent-binding'
import { PublishingTaskFollower, publishingOutcome } from './publishing-task-follower'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

const AFFAIR = '8b30a1e2-1f6b-4c1a-9a51-6f3f2a0c9d11'

function affair(execution: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id: AFFAIR,
    workspaceRef: { kind: 'local', path: profile.path },
    attempts: [],
    articlePublishing: {
      checkpoints: [
        { stepId: 'save-draft', label: '保存并复核草稿', status: 'completed', evidence: [] },
        {
          stepId: 'publish',
          label: '执行常规单篇发布',
          status: 'waiting-human',
          evidence: [],
          error: { code: 'publish_not_authorized', message: '等待用户授权公开发布' },
        },
      ],
      executionProtocol: { version: 1, recentTransitions: [] },
      publication: { status: 'not-started' },
      draft: { platformDraftId: '164148817' },
      publishHold: { heldAt: '2026-12-01T00:00:00Z' },
      execution: { currentGeneration: 1, ...execution },
      ...extra,
    },
  } as never
}

describe('publishing outcome', () => {
  it('maps real execution facts to the short-work status', () => {
    expect(publishingOutcome(affair({ status: 'running', currentStepId: 'save-draft' }))).toEqual({
      status: 'running',
      reason: '发布执行中：保存并复核草稿',
    })
    expect(
      publishingOutcome(affair({ status: 'waiting-human', currentStepId: 'publish' })),
    ).toEqual({
      status: 'waiting',
      reason: '草稿已保存并核验（草稿 164148817），等你决定：只保存草稿，或授权公开发布',
    })
    expect(
      publishingOutcome(affair({ status: 'waiting-human', currentStepId: 'save-draft' })),
    ).toMatchObject({ status: 'waiting', reason: expect.stringContaining('需要你处理') })
    expect(publishingOutcome(affair({ status: 'draft' }))).toBeNull()
    expect(publishingOutcome(affair({ status: 'result-unknown' }))).toMatchObject({
      status: 'waiting',
      reason: expect.stringContaining('只允许核验'),
    })
  })
})

describe('PublishingTaskFollower', () => {
  let root: string
  let files: FileService
  let tasks: WorkTaskService
  let binding: WorkTaskAgentBinding
  const access = <T>(operation: () => Promise<T>) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, operation)

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'studio-publishing-follow-')))
    profile.path = root
    files = new FileService({ getActiveWorkspace: () => root })
    tasks = new WorkTaskService(files)
    binding = new WorkTaskAgentBinding({
      storePath: join(root, 'userData', 'sessions.json'),
      service: tasks,
      files,
    })
    await writeFile(join(root, '文章.md'), '# 文章\n')
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('drains accepted updates before stopping and ignores events after shutdown', async () => {
    const getAffair = vi.fn(() => affair({ status: 'running', currentStepId: 'save-draft' }))
    const follower = new PublishingTaskFollower({ service: tasks, binding, getAffair })
    let unblock!: () => void
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve
    })
    vi.spyOn(binding, 'tasksForAffair').mockImplementationOnce(async () => {
      await blocked
      return []
    })
    const pending = follower.affairChanged(AFFAIR)
    let stopped = false
    const stopping = follower.stop().then(() => {
      stopped = true
    })
    await vi.waitFor(() => expect(getAffair).toHaveBeenCalledTimes(1))
    expect(stopped).toBe(false)
    unblock()
    await Promise.all([pending, stopping])
    await follower.affairChanged(AFFAIR)
    expect(getAffair).toHaveBeenCalledTimes(1)
  })

  it('moves the linked task from draft to waiting once the draft is held, logging once', async () => {
    const input = {
      root,
      title: '发布文章',
      goal: '保存草稿',
      resources: [{ path: '文章.md', access: 'read' as const }],
    }
    await expect(access(() => tasks.create({ ...input, mode: 'publishing' }))).rejects.toThrow(
      '已停止新建',
    )
    const created = await access(() => tasks.create({ ...input, mode: 'board-check' }))
    await expect(
      access(() =>
        tasks.updateProperties(created.path, root, created.hash, { mode: 'publishing' }),
      ),
    ).rejects.toThrow('已停止新建')
    const original = await readFile(created.path, 'utf8')
    await writeFile(created.path, original.replace('mode: board-check', 'mode: publishing'))
    const task = await access(() => tasks.read(created.path, root))
    expect(task.document?.properties.mode).toBe('publishing')
    let current = affair({ status: 'running', currentStepId: 'save-draft' })
    const follower = new PublishingTaskFollower({
      service: tasks,
      binding,
      getAffair: () => current,
    })
    await expect(follower.bindAffair(task, root + '/other', AFFAIR)).rejects.toThrow('不属于')
    await follower.bindAffair(task, root, AFFAIR)
    await expect(follower.getAffair(task, root + '/other')).rejects.toThrow('来源')
    expect(await follower.getAffair(task, root)).toBe(AFFAIR)
    await follower.affairChanged(AFFAIR)
    let read = await access(() => tasks.read(task.path, root))
    expect(read.document?.properties.status).toBe('running')

    // The list and detail endpoints both reconcile a snapshot on read.
    read = await access(() => binding.reconcile(read, root))
    expect(read.document?.properties.status).toBe('running')
    expect(read.document?.records.at(-1)?.text).not.toContain('中断')
    // A file written by an older Studio may have drifted since the last event.
    await access(() => tasks.transition(task.path, root, 'waiting', '旧版误报中断'))
    await follower.affairChanged(AFFAIR)
    const recovered = await access(() => tasks.read(task.path, root))
    expect(recovered.document?.properties.status).toBe('running')
    await follower.affairChanged(AFFAIR)
    expect((await access(() => tasks.read(task.path, root))).hash).toBe(recovered.hash)

    current = affair({ status: 'interrupted', currentStepId: 'save-draft' })
    const restarted = new PublishingTaskFollower({
      service: tasks,
      binding: new WorkTaskAgentBinding({
        storePath: join(root, 'userData', 'sessions.json'),
        service: tasks,
        files,
      }),
      getAffair: () => current,
    })
    const interrupted = await access(() => restarted.reconcile(recovered, root))
    expect(interrupted.document?.properties.status).toBe('waiting')
    expect(interrupted.document?.records.at(-1)?.text).toContain('发布执行中断')
    current = affair({ status: 'checking-runtime', currentStepId: 'save-draft' })
    expect(
      (await access(() => restarted.reconcile(interrupted, root))).document?.properties.status,
    ).toBe('running')
    current = affair({ status: 'waiting-human', currentStepId: 'publish' })
    await follower.affairChanged(AFFAIR)
    await follower.affairChanged(AFFAIR)
    read = await access(() => tasks.read(task.path, root))
    expect(read.document?.properties.status).toBe('waiting')
    expect(read.document?.records.filter((r) => r.text.includes('等你决定'))).toHaveLength(1)
  })
})
