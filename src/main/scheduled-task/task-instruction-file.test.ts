import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { accessDiaryDocument } from '../workspace/personal-diary-files'
import { diaryScope } from '../git/sync-diary'
import { computeScheduledTaskExecutionDigest } from './scheduled-task-definition-digest'
import { parseSaveScheduledTaskInput } from '../../shared/scheduled-task/scheduled-task-schema'
import { ScheduledTaskService } from './scheduled-task-service'
import {
  parseTaskInstructionPointer,
  previousDailyDraftInstruction,
  splitDiaryInstruction,
  taskInstructionPath,
  taskInstructionPointer,
} from '../../shared/scheduled-task/task-instruction-file'

const ID = '11111111-1111-4111-8111-111111111111'
let root = ''
let workspace = ''
let dirty = false
const run = vi.fn()

const create = (): ScheduledTaskService =>
  new ScheduledTaskService(
    {
      resolveLocalWorkspace: async (path: string) => ({ valid: true, workspacePath: path }),
      getLocalProjectId: async () => 'project-1',
      listLocalWorkspaces: () => [{ workspacePath: workspace, projectId: 'project-1' }],
    } as unknown as WorkspaceStateService,
    {
      userDataPath: join(root, 'user-data'),
      homePath: root,
      runExecutor: { run, cancel: async () => {} },
      editorSessionState: async () => ({ open: dirty, dirty, conflict: false }),
    },
  )

const stored = (patch: Record<string, unknown> = {}) => ({
  schemaVersion: 2 as const,
  id: ID,
  revision: 3,
  title: '每周总结',
  instruction: '总结这一周。',
  schedule: { kind: 'daily' as const, time: '01:00', timezone: 'Asia/Shanghai' },
  resources: [{ kind: 'workspace' as const }],
  outputPolicy: {
    directory: '周报',
    fileNameTemplate: '{date}.md',
    mode: 'create-only' as const,
  },
  createdAt: 1,
  updatedAt: 2,
  ...patch,
})
const daily = (instruction = previousDailyDraftInstruction('个人计划')) =>
  stored({
    title: '每日起草',
    instruction,
    outputPolicy: {
      directory: '个人计划/{year}/{month}',
      fileNameTemplate: '{monthDay}_{weekday}.md',
      mode: 'create-only',
    },
  })

const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(workspace, path)), { recursive: true })
  await writeFile(join(workspace, path), text)
}
const read = (path: string): Promise<string> => readFile(join(workspace, path), 'utf8')
const jsonPath = (id = ID): string => `.cclink-studio/shared/scheduled-tasks/${id}.json`
const putTask = (value: ReturnType<typeof stored>): Promise<void> =>
  put(jsonPath(value.id), JSON.stringify(value))
/** This device had confirmed the task as it was stored before. */
const putConfirmation = async (value: ReturnType<typeof stored>): Promise<void> => {
  await mkdir(join(root, 'user-data/scheduled-tasks'), { recursive: true })
  await writeFile(
    join(root, 'user-data/scheduled-tasks/activations.json'),
    JSON.stringify({
      schemaVersion: 2,
      activations: {
        [`project-1:${value.id}`]: {
          taskId: value.id,
          workspaceId: 'project-1',
          workspaceRef: { kind: 'local', path: workspace },
          enabled: true,
          confirmedTaskRevision: value.revision,
          confirmedExecutionDigest: computeScheduledTaskExecutionDigest(value),
          suspensionReason: null,
          catchUpPolicy: { mode: 'latest-within-window', windowMinutes: 30 },
          lastEvaluatedAt: null,
          nextRunAt: Date.now() + 86_400_000,
        },
      },
    }),
  )
}
const input = (patch: Record<string, unknown> = {}) => {
  const { title, instruction, schedule, resources, outputPolicy } = stored()
  return {
    workspacePath: workspace,
    title,
    instruction,
    schedule,
    resources,
    outputPolicy,
    definitionSource: 'shared' as const,
    enable: true,
    ...patch,
  }
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'task-instruction-')))
  workspace = join(root, 'workspace')
  await mkdir(join(workspace, '.git/info'), { recursive: true })
  dirty = false
  run.mockReset()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('task instructions in Markdown files', () => {
  it('names files safely and accepts only its own folder in a pointer', () => {
    expect(taskInstructionPath('../a/b: c', 'shared')).toBe('定时任务/a b c.md')
    expect(taskInstructionPath('周报', 'local')).toBe('定时任务/本机/周报.md')
    expect(parseTaskInstructionPointer(taskInstructionPointer('定时任务/周报.md'))).toBe(
      '定时任务/周报.md',
    )
    for (const path of ['定时任务/../x.md', '/etc/x.md', '别处/x.md', '定时任务/a/b.md'])
      expect(parseTaskInstructionPointer(taskInstructionPointer(path))).toBeNull()
  })

  it.each([true, false])(
    'rejects a stale plain save after enabled changes from %s',
    async (enable) => {
      const service = create()
      await service.load()
      const { definition } = (await service.save(input({ enable }))).task!
      const taskId = definition.id
      const changed = await service.setEnabled({
        workspacePath: workspace,
        taskId,
        enabled: !enable,
      })
      expect(changed.task?.activation.enabled).toBe(!enable)
      const stale = input({
        taskId,
        enable,
        expectedEnabled: enable,
        expectedRevision: definition.revision,
        title: '过期改名',
      })
      expect(await service.save(parseSaveScheduledTaskInput(stale))).toMatchObject({
        success: false,
        error: { code: 'SCHEDULED_TASK_REVISION_CONFLICT' },
      })
      expect((await service.list(workspace)).tasks[0]).toMatchObject({
        definition: { title: definition.title },
        activation: { enabled: !enable },
      })
      const current = parseSaveScheduledTaskInput({
        ...stale,
        title: '改名',
        enable: !enable,
        expectedEnabled: !enable,
      })
      expect((await service.save(current)).task).toMatchObject({
        definition: { id: taskId, title: '改名', source: 'shared' },
        activation: { enabled: !enable },
      })
    },
  )
  it.each(['检查go.work', '检查reports.longterm'])(
    'stores %s in ordinary Markdown',
    async (title) => {
      const service = create()
      await service.load()
      const { definition } = (
        await service.save(input({ title, definitionSource: 'local', enable: false }))
      ).task!
      expect(definition.title).toBe(title)
      expect(definition.instructionFile).not.toMatch(/\.(work|longterm)\.md$/i)
      expect((await read(definition.instructionFile!)).trim()).toBe(definition.instruction)
    },
  )

  it('moves an existing task once, keeps it enabled and follows later edits to the file', async () => {
    await putTask(stored())
    await putConfirmation(stored())
    const service = create()
    await service.load()
    const first = (await service.list(workspace)).tasks[0]
    expect(first.definition).toMatchObject({
      instruction: '总结这一周。',
      instructionFile: '定时任务/每周总结.md',
      revision: 3,
    })
    expect(first.activation).toMatchObject({ enabled: true, suspensionReason: null })
    const json = await read(jsonPath())
    expect(JSON.parse(json).instruction).toBe(taskInstructionPointer('定时任务/每周总结.md'))

    await put('定时任务/每周总结.md', '总结这一周，别忘了运动。\n')
    const restarted = create()
    await restarted.load()
    const second = (await restarted.list(workspace)).tasks[0]
    expect(second.definition.instruction).toBe('总结这一周，别忘了运动。')
    expect(second.activation.enabled).toBe(true)
    expect(await read(jsonPath())).toBe(json)
  })

  it('keeps a device enabled when another computer already moved the text', async () => {
    for (const before of [stored(), daily()]) {
      await putConfirmation(before)
      const file = `定时任务/${before.title}.md`
      await putTask({ ...before, instruction: taskInstructionPointer(file) })
      await put(file, before.title === '每日起草' ? '新要求\n\n---\n\n# 模板' : before.instruction)
      const service = create()
      await service.load()
      expect((await service.list(workspace)).tasks[0].activation).toMatchObject({
        enabled: true,
        suspensionReason: null,
      })
      await put(file, '之后又改了')
      const restarted = create()
      await restarted.load()
      expect((await restarted.list(workspace)).tasks[0].activation.enabled).toBe(true)
    }
  })

  it('merges the old diary template, retires its file and uses it for a blank day', async () => {
    await putTask(daily())
    await put('个人计划/模板/日记模板.md', '# YYYY-MM-DD 周X\n\n17:00 之前不找单\n\n## 今日待做\n')
    const service = create()
    await service.load()
    const task = (await service.list(workspace)).tasks[0].definition
    expect(splitDiaryInstruction(task.instruction)).toMatchObject({
      request: expect.not.stringContaining('四个二级章节'),
      template: '# YYYY-MM-DD 周X\n\n17:00 之前不找单\n\n## 今日待做',
    })
    expect(await readdir(join(workspace, '个人计划/模板'))).toEqual([
      '旧日记模板（已并入 定时任务-每日起草）.md',
    ])
    const blank = await accessDiaryDocument(
      {
        version: 1,
        workspacePath: workspace,
        projectId: 'p',
        directory: '个人计划',
        timezone: 'Asia/Shanghai',
        taskIds: [],
      },
      { action: 'prepare' },
      new Date('2026-12-16T04:00:00Z'),
      () => service.readDiaryTemplate(workspace),
    )
    expect(blank.content).toBe('# 2026-12-16 周三\n\n17:00 之前不找单\n\n## 今日待做\n')
  })

  it('leaves a diary request the user wrote exactly as it was', async () => {
    await putTask(daily('只写三句话。'))
    const service = create()
    await service.load()
    expect((await service.list(workspace)).tasks[0].definition.instruction).toBe('只写三句话。')
  })

  it("never shares a file between two tasks and leaves a stranger's file alone", async () => {
    await put('定时任务/每周总结.md', '用户自己的笔记')
    const service = create()
    await service.load()
    const a = (await service.save(input())).task!.definition
    const b = (await service.save(input())).task!.definition
    expect(new Set([a.instructionFile, b.instructionFile, '定时任务/每周总结.md']).size).toBe(3)
    expect(await read('定时任务/每周总结.md')).toBe('用户自己的笔记')
  })

  it('keeps local tasks out of Git and moves the file with the sharing choice', async () => {
    const service = create()
    await service.load()
    const local = (await service.save(input({ definitionSource: 'local' }))).task!.definition
    expect(local.instructionFile).toBe('定时任务/本机/每周总结.md')
    expect(await read('.git/info/exclude')).toContain('/定时任务/本机/')
    const scope = diaryScope({ directory: '个人计划' })
    expect(scope.shareable(local.instructionFile!)).toBe(false)
    expect(scope.shareable('定时任务/每日起草.md')).toBe(true)
    const shared = (await service.save(input({ taskId: local.id }))).task!.definition
    expect(shared.instructionFile).toBe('定时任务/每周总结.md')
    await expect(access(join(workspace, local.instructionFile!))).rejects.toThrow()
  })

  it('does not overwrite text changed elsewhere or being edited', async () => {
    const service = create()
    await service.load()
    const task = (await service.save(input())).task!.definition
    const edit = { taskId: task.id, expectedInstruction: '总结这一周。' }
    await put(task.instructionFile!, 'Agent 改过的要求')
    expect((await service.save(input({ ...edit, instruction: '我的要求' }))).error?.code).toBe(
      'SCHEDULED_TASK_REVISION_CONFLICT',
    )
    // Only the time was changed in the form: the newer text stays.
    const timed = await service.save(
      input({ ...edit, schedule: { kind: 'daily', time: '02:00', timezone: 'Asia/Shanghai' } }),
    )
    expect(timed.task?.definition.instruction).toBe('Agent 改过的要求')
    dirty = true
    const blocked = await service.save(
      input({ taskId: task.id, expectedInstruction: 'Agent 改过的要求', instruction: '再改' }),
    )
    expect(blocked.success).toBe(false)
    expect(await read(task.instructionFile!)).toBe('Agent 改过的要求')
  })

  it('reports a missing file without pausing the task and recovers when it returns', async () => {
    const service = create()
    await service.load()
    const task = (await service.save(input())).task!.definition
    await service.startRuntime({} as never)
    await rm(join(workspace, task.instructionFile!))
    const broken = (await service.list(workspace)).tasks[0]
    expect(broken.definition.instructionProblem).toContain(task.instructionFile)
    expect(broken.activation.enabled).toBe(true)
    expect((await service.runNow({ workspacePath: workspace, taskId: task.id })).success).toBe(
      false,
    )
    expect(run).not.toHaveBeenCalled()
    await put(task.instructionFile!, '恢复了')
    expect((await service.list(workspace)).tasks[0].definition.instruction).toBe('恢复了')
    await service.stopRuntime()
  })

  it('removes the file with its task and keeps one private copy', async () => {
    const service = create()
    await service.load()
    const task = (await service.save(input())).task!.definition
    await service.delete({ workspacePath: workspace, taskId: task.id, expectedRevision: 1 })
    await expect(access(join(workspace, task.instructionFile!))).rejects.toThrow()
    expect(await read(`.cclink-studio/scheduled-tasks/${task.id}.md.bak`)).toBe('总结这一周。\n')
  })

  it('edits an enabled legacy registration without the archive or any change of identity', async () => {
    const instruction =
      '这是 CCLink Studio 周期值守「巡检」（任务文件 长期/巡检.longterm.md）。\n职责：检查'
    const service = create()
    await service.load()
    const original = (await service.save(input({ instruction }))).task!
    const snapshot = (await service.list(workspace)).tasks[0]
    expect(snapshot.activation.nextRunAt).toBe(original.activation.nextRunAt)
    const task = snapshot.definition
    expect(task.instruction).toBe(instruction)
    run.mockResolvedValue({ artifact: { relativePath: '周报/巡检.md', bytes: 12, sha256: 'abc' } })
    await service.startRuntime({} as never)
    try {
      const result = await service.runNow({ workspacePath: workspace, taskId: task.id })
      expect(result.success).toBe(true)
      await vi.waitFor(
        async () =>
          expect((await service.listRuns(workspace, task.id)).runs[0]).toMatchObject({
            status: 'completed',
            id: result.run!.id,
          }),
        { timeout: 30000 },
      )
    } finally {
      await service.stopRuntime()
    }
    const before = await service.listRuns(workspace, task.id)
    const edited = await service.save(
      input({
        instruction,
        taskId: task.id,
        title: '改名',
        expectedRevision: task.revision,
        enable: original.activation.enabled,
      }),
    )
    expect(edited.task).toMatchObject({
      definition: { id: task.id, title: '改名', source: 'shared', instruction },
      activation: { enabled: true },
    })
    expect(await service.listRuns(workspace, task.id)).toEqual(before)
    expect(task.instructionFile).toBeUndefined()
    for (const enabled of [false, true]) {
      const result = await service.setEnabled({
        workspacePath: workspace,
        taskId: task.id,
        enabled,
        expectedSource: task.source,
        expectedExecutionDigest: edited.task!.definition.executionDigest,
      })
      expect(result.task?.activation.enabled).toBe(enabled)
    }
    expect(
      (
        await service.delete({
          workspacePath: workspace,
          taskId: task.id,
          expectedRevision: edited.task!.definition.revision,
        })
      ).success,
    ).toBe(true)
    expect((await service.list(workspace)).tasks).toEqual([])
    expect(await service.listRuns(workspace, task.id)).toEqual(before)
    await expect(access(join(workspace, '定时任务'))).rejects.toThrow()
  })
})
