import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, mkdir, readFile, writeFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FileService } from '../fs/file-service'
import { workTaskModes } from '../../shared/work-task/work-task-file'
import { WorkTaskService } from './work-task-service'
import { scanTaskFiles } from './task-file-scan'
import { projectCatalog, listShortWork } from './project-catalog'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))
let root: string, files: FileService, service: WorkTaskService
const access = <T>(fn: () => Promise<T>) =>
  files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, fn)
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'affair-catalog-')))
  files = new FileService({ getActiveWorkspace: () => root })
  service = new WorkTaskService(files)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it.each(['.owner.json', '.owner.pending.json'])(
  'ignores %s without touching the old folder',
  async (marker) => {
    const dir = join(root, '交办', '历史调研')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, marker), '{interrupted')
    await writeFile(join(dir, '事务.md'), '原件')
    await writeFile(join(dir, '旧副本.work.md'), '历史材料')
    expect(
      await access(() => scanTaskFiles(files, root, (name) => name.endsWith('.work.md'))),
    ).toEqual([])
    const current = await access(() => service.affairs.list(root))
    expect(current).toEqual([])
    expect(await readFile(join(dir, marker), 'utf8')).toBe('{interrupted')
    expect(await readFile(join(dir, '事务.md'), 'utf8')).toBe('原件')
  },
)
it('projects six work documents and ignores historical Markdown', () =>
  access(async () => {
    const archive = join(root, '巡检.longterm.md')
    await writeFile(archive, '旧档')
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
      else if (mode === 'publishing') {
        // Old publishing files still belong in the catalog after creation is retired.
        const path = join(root, 'publishing.work.md')
        await writeFile(
          path,
          [
            '---',
            'cclink: work/1',
            'id: ' + randomUUID(),
            'title: publishing',
            'status: draft',
            'mode: publishing',
            'created: "2026-12-01"',
            '---',
            '目标',
          ].join('\n'),
        )
      } else await service.create({ root, mode, title: mode, resources: [], goal: '目标' })
    }
    const reconcile = vi.fn((path: string) => service.read(path, root))
    const list = () =>
      projectCatalog(
        files,
        root,
        [],
        (paths) => listShortWork(service, root, reconcile, vi.fn(), paths),
        vi.fn(),
      )
    const rows = await list()
    expect(rows).toHaveLength(6)
    const direct = await service.list(root)
    for (const task of direct)
      expect(rows).toContainEqual(
        expect.objectContaining({ id: task.id, path: task.path, mode: task.mode, kind: 'work' }),
      )
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(await readFile(archive, 'utf8')).toBe('旧档')
    const first = direct[0]
    await copyFile(first.path, join(root, '副本.work.md'))
    await writeFile(join(root, '损坏.work.md'), 'broken')
    const updated = await list()
    expect(updated.filter((row) => row.error)).toHaveLength(3)
    expect(
      updated.filter((row) => row.id === first.id).every((row) => row.error?.includes('重复')),
    ).toBe(true)
  }))
