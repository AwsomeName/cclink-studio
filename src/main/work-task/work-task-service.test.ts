import { workTaskIpcContracts } from '../../shared/ipc/work-task-contract'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { WorkTaskConflictError, WorkTaskService } from './work-task-service'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

describe('WorkTaskService', () => {
  let root: string
  let files: FileService
  let tasks: WorkTaskService
  let clock = new Date('2026-11-30T16:20:00')
  const access = <T>(operation: () => Promise<T>) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, operation)
  const create = (title = '整理需求说明', folder?: string) =>
    access(() =>
      tasks.create({
        root,
        folder,
        title,
        goal: '把需求说明整理成三段。',
        mode: 'board-check',
        resources: [{ path: '需求说明.md', access: 'write' }],
      }),
    )

  it.each(['writing', 'ai-video'] as const)(
    'keeps %s read-only even for stale mutation requests',
    async (mode) => {
      await access(async () => {
        const original = await tasks.create({
          root,
          mode: 'board-check',
          title: '旧稿',
          goal: '旧稿',
          resources: [],
        })
        const bytes = (await readFile(original.path, 'utf8')).replace(
          'mode: board-check',
          'mode: ' + mode,
        )
        await writeFile(original.path, bytes)
        const old = await tasks.read(original.path, root)
        expect(old.document?.properties.mode).toBe(mode)
        await expect(tasks.transition(old.path, root, 'running', '重试')).rejects.toThrow(
          '仅供查看',
        )
        await expect(tasks.updateGoal(old.path, root, old.hash, '新')).rejects.toThrow('仅供查看')
        await expect(
          tasks.create({ root, mode, title: '新', goal: '新', resources: [] }),
        ).rejects.toThrow('停止新建')
        expect(await readFile(old.path, 'utf8')).toBe(bytes)
      })
    },
  )
  it('lists historical custom work but blocks creation and mutation', async () => {
    expect(() =>
      workTaskIpcContracts.create.parseArgs([
        { title: '旧任务', goal: '旧任务', mode: 'custom', resources: [] },
      ]),
    ).toThrow()
    const path = join(root, 'history.work.md')
    const data = await readFile('src/shared/work-task/fixtures/review-draft.work.md')
    await writeFile(path, data)
    await access(async () => {
      expect((await tasks.list(root))[0].customMode).toMatchObject({ version: 1 })
      await expect(tasks.transition(path, root, 'dropped', '取消')).rejects.toThrow('仅供查看')
      await expect(
        tasks.create({ root, title: '旧任务', goal: '旧任务', mode: 'custom', resources: [] }),
      ).rejects.toThrow('停止新建')
      expect(await readFile(path)).toEqual(data)
    })
  })
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-work-task-'))
    profile.path = root
    files = new FileService({ getActiveWorkspace: () => root })
    clock = new Date('2026-11-30T16:20:00')
    tasks = new WorkTaskService(files, () => clock)
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('creates a draft task file in the default folder with a 新建 record', async () => {
    const task = await create()
    expect(task.relativePath).toBe('任务/短工作/整理需求说明.work.md')
    expect(task.error).toBeNull()
    expect(task.document?.properties).toMatchObject({
      cclink: 'work/1',
      title: '整理需求说明',
      status: 'draft',
      mode: 'board-check',
      resources: [{ path: '需求说明.md', access: 'write' }],
    })
    expect(task.document?.records).toEqual([{ text: '2026-11-30 16:20 新建' }])
    const text = await readFile(task.path, 'utf8')
    expect(text.startsWith('---\ncclink: work/1\n')).toBe(true)
    // No Markdown asset manifest is created beside a task file.
    expect(await readdir(join(root, '任务', '短工作'))).toEqual(['整理需求说明.work.md'])
  })

  it('finds deep and default work after an earlier directory with 5000 ordinary files', async () => {
    const normal = await create()
    const deep = await create('九层', '1/2/3/4/5/6/7/8/9')
    const bulk = join(root, '000-bulk')
    await mkdir(bulk)
    const original = files.readDir.bind(files)
    vi.spyOn(files, 'readDir').mockImplementation(async (dir) =>
      dir === bulk
        ? Array.from({ length: 5000 }, (_, i) => ({
            name: String(i),
            path: join(dir, String(i)),
            type: 'file' as const,
          }))
        : original(dir),
    )
    const listed = await access(() => new WorkTaskService(files).list(root))
    expect(listed.map((item) => item.path).sort()).toEqual([normal.path, deep.path].sort())
  })

  it('prioritizes default work and reports truncation when directory budget runs out', async () => {
    const task = await create()
    const original = files.readDir.bind(files)
    const readDir = vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
      if (dir === root)
        return [
          ...Array.from({ length: 5001 }, (_, i) => ({
            name: String(i),
            path: join(dir, String(i)),
            type: 'directory' as const,
          })),
          ...(await original(dir)),
        ]
      return dir.startsWith(join(root, '任务')) ? original(dir) : []
    })
    const warn = vi.fn()
    expect(await access(() => tasks.list(root, warn))).toMatchObject([{ path: task.path }])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('已达到扫描上限'))
    expect(readDir.mock.calls.length).toBeLessThanOrEqual(5000)
  })

  it('reports unreadable subtrees and keeps accessible work', async () => {
    const task = await create()
    const bad = join(root, 'denied')
    await mkdir(bad)
    const original = files.readDir.bind(files)
    vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
      if (dir === bad) throw Error('EACCES')
      return original(dir)
    })
    const warn = vi.fn()
    expect(await access(() => tasks.list(root, warn))).toMatchObject([{ path: task.path }])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 个目录读取失败'))
  })

  it('numbers same-titled tasks and lists them across folders, skipping build folders', async () => {
    await create()
    const second = await create()
    expect(second.relativePath).toBe('任务/短工作/整理需求说明 2.work.md')
    await create('检查主板', '电路')
    await mkdir(join(root, 'node_modules', 'x'), { recursive: true })
    await writeFile(join(root, 'node_modules', 'x', 'ignored.work.md'), 'x')
    await writeFile(join(root, '坏掉的.work.md'), '# 没有属性区\n')

    const list = await access(() => tasks.list(root))
    expect(list.map((item) => [item.relativePath, item.status, item.error === null])).toEqual([
      ['任务/短工作/整理需求说明 2.work.md', 'draft', true],
      ['任务/短工作/整理需求说明.work.md', 'draft', true],
      ['坏掉的.work.md', null, false],
      ['电路/检查主板.work.md', 'draft', true],
    ])
  })

  it('moves status only along allowed transitions and records each step', async () => {
    const task = await create()
    clock = new Date('2026-11-30T16:21:00')
    await access(() => tasks.transition(task.path, root, 'running', 'Agent 开始'))
    clock = new Date('2026-11-30T16:24:00')
    await access(() => tasks.transition(task.path, root, 'waiting', '需求说明.md 已修改'))
    await expect(access(() => tasks.transition(task.path, root, 'draft', ''))).rejects.toThrow(
      '不能从「等你确认」变成「草稿」',
    )
    clock = new Date('2026-11-30T16:30:00')
    const done = await access(() => tasks.transition(task.path, root, 'done', '你确认'))
    expect(done.document?.properties.status).toBe('done')
    expect(done.document?.properties.finished).toMatch(/^2026-11-30T16:30:00/)
    expect(done.document?.records.map((r) => r.text)).toEqual([
      '2026-11-30 16:20 新建',
      '2026-11-30 16:21 进行中 · Agent 开始',
      '2026-11-30 16:24 等你确认 · 需求说明.md 已修改',
      '2026-11-30 16:30 已完成 · 你确认',
    ])
    await expect(access(() => tasks.transition(task.path, root, 'running', ''))).rejects.toThrow(
      '不能从「已完成」',
    )
  })

  it('refuses edits when the file changed outside or is invalid, without overwriting it', async () => {
    const task = await create()
    const edited = (await readFile(task.path, 'utf8')).replace('把需求说明整理成三段。', '用户手改')
    await writeFile(task.path, edited)
    await expect(
      access(() => tasks.updateGoal(task.path, root, task.hash, '新目标')),
    ).rejects.toBeInstanceOf(WorkTaskConflictError)

    const broken = edited.replace('status: draft', 'status: finished')
    await writeFile(task.path, broken)
    const read = await access(() => tasks.read(task.path, root))
    expect(read.document).toBeNull()
    expect(read.error).toMatchObject({ line: 5 })
    await expect(access(() => tasks.transition(task.path, root, 'running', ''))).rejects.toThrow(
      '第 5 行',
    )
    expect(await readFile(task.path, 'utf8')).toBe(broken)
  })

  it('updates goal and properties but never status through updateProperties', async () => {
    const task = await create()
    const withGoal = await access(() => tasks.updateGoal(task.path, root, task.hash, '改成两段'))
    expect(withGoal.document?.goal).toBe('改成两段')
    const updated = await access(() =>
      tasks.updateProperties(task.path, root, withGoal.hash, {
        resources: [
          { path: '需求说明.md', access: 'write' },
          { path: '参考/尺寸图.pdf', access: 'read' },
        ],
      }),
    )
    expect(updated.document?.properties.resources).toHaveLength(2)
    expect(updated.document?.properties.status).toBe('draft')
    expect(tasks.writablePaths(updated, root)).toEqual([updated.path, join(root, '需求说明.md')])
  })

  it('does not overwrite a same-named file that appears while creating', async () => {
    const save = files.saveTextDocument.bind(files)
    let taken = ''
    vi.spyOn(files, 'saveTextDocument').mockImplementationOnce(async (input) => {
      taken = input.filePath
      await writeFile(taken, '别人的内容')
      return save(input)
    })
    await expect(create()).rejects.toThrow('同名任务文件')
    expect(await readFile(taken, 'utf8')).toBe('别人的内容')
  })
})
