import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { FileService } from '../fs/file-service'
import { AffairDirectoryService } from '../owner/affair-directory'
import type { AffairRecord } from '../../shared/owner/affair'
import { workTaskModes } from '../../shared/work-task/work-task-file'
import { WorkTaskService } from './work-task-service'
import { LongtermTaskService } from './longterm-task-service'
import { projectCatalog, listShortWork } from './project-catalog'
import { migrateLegacyAffair } from './legacy-affair'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))
let root: string,
  files: FileService,
  service: WorkTaskService,
  old: AffairDirectoryService,
  record: AffairRecord,
  folder: string
const reopen = () => new AffairDirectoryService(join(root, '.index'), async () => root)
const access = <T>(fn: () => Promise<T>) =>
  files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, fn)
const convert = (revision = 1) =>
  access(() => old.migrateProject(root, record.id, revision, (s) => migrateLegacyAffair(files, s)))
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'affair-catalog-')))
  files = new FileService({ getActiveWorkspace: () => root })
  service = new WorkTaskService(files)
  old = reopen()
  record = {
    id: randomUUID(),
    title: '旧调研',
    goal: '核对电路',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  folder = (await old.save(record, 0)).directory!.path
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('transfers the same identity once with a verified backup, original sources, delivery and history', async () => {
  const repo = 'a/b',
    url = 'https://github.com/a/b/blob/' + 'a'.repeat(40) + '/rtl.sv'
  const r = record.research!
  r.plan = { scope: 'RTL', output: '入门卡', repos: [repo] }
  r.phase = 'ready'
  await old.save(record, 1)
  Object.assign(record, await old.confirm(record.id, 2))
  const research = record.research!
  research.docs = [
    { repo, path: 'rtl.sv', sha: 'a'.repeat(40), url, at: 1, text: 'q <= d;', startLine: 80 },
  ]
  research.phase = 'done'
  research.report = {
    conclusion: '# 入门卡',
    items: [{ repo, url, finding: '采样', quote: 'q <= d;' }],
  }
  const saved = await old.save(record, 3)
  expect(saved.directory?.error).toBeUndefined()
  const backup = join(dirname(folder), '.原交办-' + record.id + '-r4')
  const previous = await readFile(join(folder, '事务.md'))
  const path = await convert(4)
  expect(await readFile(join(backup, '事务.md'))).toEqual(previous)
  for (const name of ['资料/01-rtl.sv.md', '交付物/入门卡.md', '工作记录.md'])
    expect(await readFile(join(folder, name))).toEqual(await readFile(join(backup, name)))
  const task = await access(() => service.affairs.read(root, path))
  expect(task).toMatchObject({ id: record.id, title: record.title, goal: record.goal })
  expect(task.legacyFiles?.map((f) => f.label)).toEqual(['资料/01-rtl.sv.md', '交付物/入门卡.md'])
  expect(task.plan).toContain('入门卡')
  expect(task.history).toContain('修订 4')
  expect((await reopen().list()).items).toHaveLength(0)
  await expect(old.save(record, 4)).rejects.toThrow()
  await expect(
    reopen().save(
      { ...record, confirmed: false, research: { ...r, plan: null, phase: 'draft' } },
      0,
    ),
  ).rejects.toThrow()
  expect(await access(() => service.affairs.list(root))).toHaveLength(1)
  await expect(readFile(join(folder, '.owner.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('resumes after a crash before switching writers and does not allow an old writer during recovery', async () => {
  const rename = files.rename.bind(files)
  const spy = vi.spyOn(files, 'rename').mockImplementation(async (from, to) => {
    if (from.endsWith('.owner.json')) throw Error('interrupted')
    return rename(from, to)
  })
  await expect(convert()).rejects.toThrow('interrupted')
  spy.mockRestore()
  old = reopen()
  await expect(old.save(record, 1)).rejects.toThrow(/迁移/)
  expect(await access(() => service.affairs.list(root))).toEqual([])
  const path = await convert()
  expect((await access(() => service.affairs.read(root, path))).id).toBe(record.id)
})
it('rejects a request from another project before creating any migration files', async () => {
  const other = join(root, '其他项目')
  await mkdir(other)
  const apply = vi.fn()
  await expect(old.migrateProject(other, record.id, 1, apply)).rejects.toThrow(/本项目/)
  expect(apply).not.toHaveBeenCalled()
  expect((await old.list()).items[0].id).toBe(record.id)
})
it('refuses stale, pending, conflicting and linked inputs without replacing user changes', async () => {
  await expect(convert(2)).rejects.toThrow(/版本/)
  const marker = join(folder, '.owner.pending.json')
  await writeFile(marker, JSON.stringify({ record, revision: 1 }))
  await expect(convert()).rejects.toThrow(/待保存/)
  await rm(marker)
  const collision = join(folder, '方案.md')
  await writeFile(collision, '用户修改')
  await expect(convert()).rejects.toThrow(/同名/)
  expect(await readFile(collision, 'utf8')).toBe('用户修改')
  await rm(collision)
  await symlink(root, join(folder, '链接'))
  await expect(convert()).rejects.toThrow(/链接/)
  expect((await old.list()).items).toHaveLength(1)
})
it('projects the original six work documents and linked longterm file with no registration or duplicate copies', () =>
  access(async () => {
    const schedule = { kind: 'daily' as const, time: '09:00', timezone: 'UTC' }
    const save = vi.fn(async () => ({
      success: true,
      task: { definition: { id: randomUUID() }, activation: { enabled: false } },
    }))
    const listRuns = vi.fn()
    const duties = new LongtermTaskService(files, () => ({ save, listRuns }) as never)
    await mkdir(join(root, '样本'))
    const duty = await duties.create({
      root,
      title: '巡检',
      duty: '核对样本',
      resources: ['样本'],
      schedule,
      rules: [],
      trialRun: false,
    })
    const input = {
      source: '粘贴',
      request: '',
      rows: [{ name: '样机', category: '问题', price: 1, days: 1 }],
      mode: {
        id: randomUUID(),
        version: 1,
        rules: {
          name: '复盘',
          kind: 'review' as const,
          priority: 'price' as const,
          price: 100,
          days: 12,
          group: true,
          instructions: '',
          output: '结论',
          fields: [{ name: '建议', required: true }],
        },
      },
    }
    for (const mode of workTaskModes) {
      if (mode === 'custom')
        await service.review(root, { kind: 'create', root, title: mode, input })
      else await service.create({ root, mode, title: mode, resources: [], goal: '目标' })
    }
    const reconcile = vi.fn((path: string) => service.read(path, root))
    const list = () =>
      projectCatalog(
        files,
        root,
        [],
        (paths) => listShortWork(service, root, reconcile, vi.fn(), paths),
        duties,
        vi.fn(),
      )
    const rows = await list()
    expect(rows).toHaveLength(7)
    const direct = await service.list(root)
    for (const task of direct)
      expect(rows).toContainEqual(
        expect.objectContaining({ id: task.id, path: task.path, mode: task.mode, kind: 'work' }),
      )
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(rows.find((row) => row.kind === 'longterm')?.path).toBe(duty.snapshot.path)
    expect(save).toHaveBeenCalledTimes(1)
    const copy = join(root, '另一个巡检.longterm.md')
    await writeFile(
      copy,
      (await readFile(duty.snapshot.path, 'utf8')).replace(
        duty.snapshot.document!.properties.id,
        randomUUID(),
      ),
    )
    expect((await duties.list(root)).every((row) => row.error?.includes('同一登记'))).toBe(true)
    await duties.reconcile(root)
    expect(listRuns).not.toHaveBeenCalled()
    await expect(
      duties.update({
        root,
        path: duty.snapshot.path,
        expectedHash: duty.snapshot.hash,
        duty: '不能改动共用登记',
        schedule,
        rules: [],
      }),
    ).rejects.toThrow(/同一登记/)
    await rm(copy)
    const first = direct[0]
    await copyFile(first.path, join(root, '副本.work.md'))
    await writeFile(join(root, '损坏.work.md'), 'broken')
    const updated = await list()
    expect(updated.filter((row) => row.error)).toHaveLength(3)
    expect(
      updated.filter((row) => row.id === first.id).every((row) => row.error?.includes('重复')),
    ).toBe(true)
    await writeFile(duty.snapshot.path, (await readFile(duty.snapshot.path, 'utf8')) + '\n补充\n')
    await expect(
      duties.update({
        root,
        path: duty.snapshot.path,
        expectedHash: duty.snapshot.hash,
        duty: '覆盖',
        schedule,
        rules: [],
      }),
    ).rejects.toThrow(/变化/)
    expect(save).toHaveBeenCalledTimes(1)
  }))
