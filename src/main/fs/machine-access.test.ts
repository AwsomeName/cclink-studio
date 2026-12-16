import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileService } from './file-service'

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }))

let dir: string, space: string, elsewhere: string, data: string, service: FileService
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-machine-files-')))
  space = join(dir, 'space')
  elsewhere = join(dir, 'Downloads')
  data = join(dir, 'Library', 'userData')
  await Promise.all([space, elsewhere, data].map((path) => mkdir(path, { recursive: true })))
  await writeFile(join(elsewhere, 'invoice.txt'), 'invoice')
  await writeFile(join(data, 'settings.json'), '{}')
  service = new FileService({
    getActiveWorkspace: () => space,
    relocationJournalPath: join(dir, 'journal.json'),
  })
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const as = <T>(granted: boolean, operation: () => T) =>
  service.withAccess(
    {
      trustedWorkspace: {
        kind: 'local',
        rootPath: space,
        ...(granted ? { machineAccess: { protectedRoots: [data] } } : {}),
      },
    },
    operation,
  )
const save = (filePath: string, content = 'changed') =>
  service.saveTextDocument({ filePath, content, force: true })
const move = (sourcePath: string, targetPath: string) =>
  service.relocateEntries(
    { moves: [{ sourcePath, targetPath }], createParents: true },
    { prepare: async () => {} },
  )

it('reads, lists, writes and creates folders outside My Space only with a grant', async () => {
  const file = join(elsewhere, 'invoice.txt')
  const operations: Array<() => Promise<unknown>> = [
    () => service.readFile(file),
    () => service.readDir(elsewhere),
    () => save(file),
    () => service.mkdirEntries({ paths: [join(elsewhere, '2026', '11')] }),
  ]
  for (const operation of operations)
    await expect(as(false, operation)).rejects.toThrow('OUTSIDE_WORKSPACE')
  expect(await readFile(file, 'utf8')).toBe('invoice')
  for (const operation of operations) await as(true, operation)
  expect(await readFile(file, 'utf8')).toBe('changed')
  expect(await readdir(join(elsewhere, '2026'))).toEqual(['11'])
})

it('moves a file into My Space and keeps the journal usable for later ordinary moves', async () => {
  const source = join(elsewhere, 'invoice.txt')
  await expect(as(false, () => move(source, 'invoice.txt'))).rejects.toThrow('OUTSIDE_WORKSPACE')
  await as(true, () => move(source, '发票/invoice.txt'))
  expect(await readFile(join(space, '发票', 'invoice.txt'), 'utf8')).toBe('invoice')
  expect(await readdir(elsewhere)).toEqual([])
  // A fresh process must still accept the journal that names a path outside the workspace.
  service = new FileService({
    getActiveWorkspace: () => space,
    relocationJournalPath: join(dir, 'journal.json'),
  })
  await writeFile(join(space, 'a.txt'), 'a')
  await as(false, () => move('a.txt', 'b.txt'))
  expect(await readFile(join(space, 'b.txt'), 'utf8')).toBe('a')
})

it('never lets a granted run change or carry away Studio data, also through links or case', async () => {
  const settings = join(data, 'settings.json')
  await symlink(data, join(space, 'link'))
  await as(true, () => service.readFile(settings))
  for (const path of [settings, join(space, 'link', 'settings.json'), join(data, 'new.json')])
    await expect(as(true, () => save(path))).rejects.toThrow('PROTECTED_PATH')
  await expect(as(true, () => move(settings, 'settings.json'))).rejects.toThrow('PROTECTED_PATH')
  await expect(as(true, () => move(join(dir, 'Library'), 'Library'))).rejects.toThrow(
    'PROTECTED_PATH',
  )
  expect(await readFile(settings, 'utf8')).toBe('{}')
})

it('does not move, rename or trash My Space, Studio data or a folder that contains them', async () => {
  for (const path of [space, data, join(dir, 'Library'), dir]) {
    await expect(as(true, () => move(path, join(elsewhere, 'moved')))).rejects.toThrow()
    await expect(as(true, () => service.rename(path, path + '-2'))).rejects.toThrow()
    await expect(as(true, () => service.delete(path))).rejects.toThrow()
  }
  expect((await lstat(data)).isDirectory()).toBe(true)
  expect((await lstat(space)).isDirectory()).toBe(true)
})

it('keeps a Bot boundary even if a grant is present', async () => {
  await expect(
    service.withAccess(
      {
        trustedWorkspace: {
          kind: 'local',
          rootPath: space,
          writeBoundary: { root: space, protectedPaths: [] },
          machineAccess: { protectedRoots: [data] },
        },
      },
      () => save(join(elsewhere, 'invoice.txt')),
    ),
  ).rejects.toThrow('OUTSIDE_WORKSPACE')
})
