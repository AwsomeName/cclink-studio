import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import type { ScheduledTaskRun } from '../../shared/scheduled-task/scheduled-task-types'
import { LongtermTaskService } from './longterm-task-service'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

describe('LongtermTaskService', () => {
  let root: string
  let files: FileService
  const runs: ScheduledTaskRun[] = []
  const scheduled = {
    save: vi.fn(async (input: { enable: boolean }) => ({
      success: true,
      task: {
        definition: { id: '0b9c1f2e-4a5d-4e6f-8a7b-9c0d1e2f3a4b' },
        activation: { enabled: input.enable },
      },
    })),
    get: vi.fn(async () => ({
      success: true,
      task: {
        definition: {
          id: '0b9c1f2e-4a5d-4e6f-8a7b-9c0d1e2f3a4b',
          title: '周期值守 · 主板资料周检',
          source: 'shared',
          resources: [{ kind: 'workspace' }, { kind: 'directory', path: '主板' }],
          outputPolicy: {
            directory: '任务/长期任务/运行结果/主板资料周检',
            fileNameTemplate: '{date}-{time}.md',
            mode: 'create-only',
          },
        },
        activation: { enabled: true },
      },
    })),
    runNow: vi.fn(async () => ({ success: true })),
    listRuns: vi.fn(async () => ({ success: true, runs })),
    onChanged: vi.fn(() => () => undefined),
  }
  const service = () =>
    new LongtermTaskService(
      files,
      () => scheduled as never,
      () => new Date('2026-12-01T09:00:00'),
    )
  const access = <T>(operation: () => Promise<T>) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, operation)

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-longterm-'))
    profile.path = root
    files = new FileService({ getActiveWorkspace: () => root })
    await mkdir(join(root, '主板'))
    runs.length = 0
    vi.clearAllMocks()
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const create = (trialRun: boolean, folder?: string) =>
    access(() =>
      service().create({
        root,
        folder,
        title: '主板资料周检',
        duty: '确认主板 BOM 和坐标一致',
        resources: ['主板'],
        schedule: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' },
        rules: [],
        trialRun,
      }),
    )

  it('lists and reconciles a deep schedule after restart', async () => {
    const { snapshot } = await create(false, 'a/b/c/d/e/f/g/h/i')
    const next = service()
    expect((await access(() => next.list(root))).map((item) => item.path)).toEqual([snapshot.path])
    await next.reconcile(root)
    expect(scheduled.listRuns).toHaveBeenCalledWith(
      root,
      snapshot.document?.properties.scheduled_task,
    )
  })

  it('writes the file, registers a shared schedule, enables it here and runs once', async () => {
    const { snapshot, problem } = await create(true)
    expect(problem).toBeNull()
    expect(snapshot.relativePath).toBe('任务/长期任务/主板资料周检.longterm.md')
    expect(snapshot.document?.properties.scheduled_task).toBe(
      '0b9c1f2e-4a5d-4e6f-8a7b-9c0d1e2f3a4b',
    )
    expect(scheduled.save).toHaveBeenCalledWith(
      expect.objectContaining({
        definitionSource: 'shared',
        enable: true,
        resources: [{ kind: 'workspace' }, { kind: 'directory', path: '主板' }],
        outputPolicy: expect.objectContaining({ directory: '任务/长期任务/运行结果/主板资料周检' }),
      }),
    )
    expect(scheduled.runNow).toHaveBeenCalledWith({
      workspacePath: root,
      taskId: '0b9c1f2e-4a5d-4e6f-8a7b-9c0d1e2f3a4b',
    })
    expect(snapshot.document?.runs.at(-1)?.text).toContain('并在本机启用')
  })

  it('only creates without enabling, and refuses resources that do not exist', async () => {
    const { snapshot } = await create(false)
    expect(scheduled.runNow).not.toHaveBeenCalled()
    expect(snapshot.document?.runs.at(-1)?.text).toContain('本机未启用')
    await expect(
      access(() =>
        service().create({
          root,
          title: 'x',
          duty: 'y',
          resources: ['不存在'],
          schedule: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' },
          rules: [],
          trialRun: false,
        }),
      ),
    ).rejects.toThrow('不存在')
  })

  it('changes 职责 and 计划 in the file, then re-registers the same schedule keeping enablement', async () => {
    const { snapshot } = await create(false)
    scheduled.save.mockClear()
    const { snapshot: next, problem } = await access(() =>
      service().update({
        root,
        path: snapshot.path,
        duty: '确认 BOM、坐标和 Gerber 一致',
        schedule: { kind: 'weekly', time: '10:30', weekdays: [1, 4], timezone: 'Asia/Shanghai' },
        rules: ['只报告'],
      }),
    )
    expect(problem).toBeNull()
    expect(next.document?.properties).toMatchObject({
      duty: '确认 BOM、坐标和 Gerber 一致',
      schedule: { kind: 'weekly', time: '10:30', weekdays: [1, 4] },
      rules: ['只报告'],
      scheduled_task: '0b9c1f2e-4a5d-4e6f-8a7b-9c0d1e2f3a4b',
    })
    expect(next.document?.runs.at(-1)?.text).toContain('修改了职责、计划、规则')
    expect(scheduled.save).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: '0b9c1f2e-4a5d-4e6f-8a7b-9c0d1e2f3a4b',
        title: '周期值守 · 主板资料周检',
        enable: true,
        definitionSource: 'shared',
        schedule: expect.objectContaining({ kind: 'weekly', time: '10:30' }),
        instruction: expect.stringContaining('确认 BOM、坐标和 Gerber 一致'),
      }),
    )
    // Saving without a change writes nothing and does not touch the schedule.
    scheduled.save.mockClear()
    const same = await access(() =>
      service().update({
        root,
        path: snapshot.path,
        duty: '确认 BOM、坐标和 Gerber 一致',
        schedule: { kind: 'weekly', time: '10:30', weekdays: [1, 4], timezone: 'Asia/Shanghai' },
        rules: ['只报告'],
      }),
    )
    expect(same.snapshot.hash).toBe(next.hash)
    expect(scheduled.save).not.toHaveBeenCalled()
  })

  it('logs each finished run once, with its conclusion and a link to the result', async () => {
    const { snapshot } = await create(true)
    await mkdir(join(root, '任务/长期任务/运行结果/主板资料周检'), { recursive: true })
    await writeFile(
      join(root, '任务/长期任务/运行结果/主板资料周检/2026-12-01-0905.md'),
      '# 报告\n\n结论：发现问题\n- U5 缺坐标\n',
    )
    runs.push({
      id: '1234abcd-0000-0000-0000-000000000000',
      trigger: 'manual',
      status: 'completed',
      createdAt: 1,
      startedAt: 2,
      finishedAt: new Date('2026-12-01T09:05:00').getTime(),
      artifact: {
        relativePath: '任务/长期任务/运行结果/主板资料周检/2026-12-01-0905.md',
        bytes: 1,
        sha256: 'x',
      },
    } as ScheduledTaskRun)
    runs.push({
      id: 'ffff0000-0000',
      trigger: 'scheduled',
      status: 'running',
      createdAt: 3,
    } as ScheduledTaskRun)
    const longterm = service()
    await longterm.reconcile(root)
    await longterm.reconcile(root)
    const text = await readFile(snapshot.path, 'utf8')
    const lines = text.split('\n').filter((line) => line.includes('运行 1234abcd'))
    expect(lines).toEqual([
      '- 2026-12-01 09:05 手动运行 · 完成 · 结论：发现问题 → [结果](<运行结果/主板资料周检/2026-12-01-0905.md>)（运行 1234abcd）',
    ])
    expect(text).not.toContain('运行 ffff0000')
  })

  it('drains pending runs before restart and ignores late notifications from the old service', async () => {
    const { snapshot } = await create(false)
    const listeners = new Set<(path: string) => void>()
    const onChanged = (fn: (path: string) => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
    const scheduler = { ...scheduled, onChanged }
    const createService = () => new LongtermTaskService(files, () => scheduler as never)
    const notify = vi.fn()
    for (let i = 0; i < 2; i++) {
      const current = createService()
      current.onChanged(notify)
      current.start()
      current.start()
      expect(listeners.size).toBe(1)
      const [changed] = listeners
      runs.push({
        id: 'abc0000' + i,
        trigger: 'manual',
        status: 'completed',
        createdAt: i + 1,
      } as ScheduledTaskRun)
      let finish!: () => void
      const blocked = new Promise<void>((resolve) => {
        finish = resolve
      })
      scheduled.listRuns.mockImplementationOnce(async () => {
        await blocked
        return { success: true, runs }
      })
      changed(root)
      changed(root)
      await vi.waitFor(() => expect(scheduled.listRuns).toHaveBeenCalled())
      let stopped = false
      const stopping = Promise.resolve(current.stop()).then(() => {
        stopped = true
      })
      await Promise.resolve()
      expect(stopped).toBe(false)
      expect(listeners.size).toBe(0)
      finish()
      await stopping
      expect(current['reconciling'].size).toBe(0)
      expect(notify).toHaveBeenCalledTimes(i + 1)
      scheduled.listRuns.mockClear()
      changed(root)
      await current.stop()
      expect(scheduled.listRuns).not.toHaveBeenCalled()
    }
    const text = await readFile(snapshot.path, 'utf8')
    expect(text.match(/运行 abc0000[01]/g)).toEqual(['运行 abc00000', '运行 abc00001'])
  })

  it('does not overwrite a same-named file that appears while creating', async () => {
    const save = files.saveTextDocument.bind(files)
    let taken = ''
    vi.spyOn(files, 'saveTextDocument').mockImplementationOnce(async (input) => {
      taken = input.filePath
      await writeFile(taken, '别人的内容')
      return save(input)
    })
    await expect(create(false)).rejects.toThrow('同名任务文件')
    expect(await readFile(taken, 'utf8')).toBe('别人的内容')
  })
})
