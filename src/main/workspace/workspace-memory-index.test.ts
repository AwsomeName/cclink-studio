import { mkdir, mkdtemp, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MemoryCheck } from '../../shared/workspace-memory'
import { FileService } from '../fs/file-service'
import { writeConversationBody } from './conversation-body-store'
import { gather } from './workspace-memory-evidence'
import { WorkspaceMemoryIndex, type MemorySources } from './workspace-memory-index'

vi.mock('electron', () => ({ app: { getPath: () => root } }))
let root: string, index: WorkspaceMemoryIndex, files: FileService, sources: MemorySources
let notify: Parameters<FileService['watchDir']>[1], lost: () => void
const stop = vi.fn()
const revision = { value: 0 }
const abort = new AbortController()
const collect = async (manual = false) => {
  const check: MemoryCheck = {
    at: Date.now(),
    manual,
    directories: 0,
    files: 0,
    conversations: 0,
    generations: 0,
    totalMs: 0,
    readMs: 0,
    outcome: 'unchanged',
  }
  const business = await index.collect(files, sources, check, abort.signal)
  return { rows: await gather(root, business, index.documents, check), check }
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'memory-index-')))
  files = new FileService({ getActiveWorkspace: () => root })
  index = new WorkspaceMemoryIndex(root)
  stop.mockClear()
  vi.spyOn(files, 'watchDir').mockImplementation(async (_, listener, invalid) => {
    notify = listener
    lost = invalid!
    return { stop }
  })
  sources = {
    ownerKey: 'local:one',
    task: vi.fn(async (path: string): Promise<[string, string]> => ['工作', path]),
    affairs: vi.fn(async () => []),
    busy: () => false,
    workspace: {
      getConversationRevision: () => revision.value,
      memoryConversationIndex: vi.fn(async () => ({
        dir: root,
        ids: [] as string[],
        projectId: null,
        allowNullProjectId: false,
      })),
    },
  }
})
afterEach(async () => {
  index.stop()
  await rm(root, { recursive: true, force: true })
})
it('allows a manual refresh without a watcher and rebuilds after the unwatched gap', async () => {
  const path = join(root, 'README.md')
  await writeFile(path, 'first')
  vi.mocked(files.watchDir)
    .mockRejectedValueOnce(Error('watching unavailable'))
    .mockRejectedValueOnce(Error('watching unavailable'))
  await expect(collect()).rejects.toThrow('watching unavailable')
  expect((await collect(true)).rows).toContainEqual(['README.md', 'first'])
  expect(files.watchDir).toHaveBeenCalledTimes(2)
  await writeFile(path, 'second')
  expect((await collect()).rows).toContainEqual(['README.md', 'second'])
  expect((await collect()).check.directories).toBe(0)
})

it('combines the initial traversal and consumes only dirty entries including changes arriving during reads', async () => {
  const a = join(root, 'one.work.md'),
    b = join(root, 'two.work.md')
  await writeFile(join(root, 'archive.longterm.md'), '旧档')
  await Promise.all([a, b, join(root, 'README.md')].map((p) => writeFile(p, '资料')))
  const initial = await collect()
  expect(initial.check).toMatchObject({ files: 3, directories: 2 })
  expect((await collect()).check).toMatchObject({ files: 0, directories: 0, conversations: 0 })
  expect(sources.workspace.memoryConversationIndex).toHaveBeenCalledTimes(1)
  expect(sources.affairs).toHaveBeenCalledTimes(1)
  for (let n = 0; n < 3; n++) notify('change', a)
  vi.mocked(sources.task).mockImplementationOnce(async (path) => {
    notify('change', b)
    return ['工作', path]
  })
  expect((await collect()).check).toMatchObject({ files: 1, directories: 0 })
  expect(sources.task).toHaveBeenLastCalledWith(a)
  expect((await collect()).check.files).toBe(1)
  expect(sources.task).toHaveBeenLastCalledWith(b)
  notify('add', a) // atomic replacement of an existing root file
  expect((await collect()).check).toMatchObject({ files: 1, directories: 0 })
  await rm(a)
  notify('add', a)
  expect(JSON.stringify((await collect()).rows)).not.toContain('one.work.md')
  await symlink(b, a)
  notify('add', a)
  expect((await collect()).check.files).toBe(0)
  await writeFile(join(root, 'README.md'), '更新')
  notify('change', join(root, 'README.md'))
  expect((await collect()).rows).toContainEqual(['README.md', '更新'])
  lost()
  expect(stop).toHaveBeenCalledOnce()
  expect((await collect()).check.directories).toBeGreaterThan(0)
  expect(files.watchDir).toHaveBeenCalledTimes(2)
  index.stop()
  expect(stop).toHaveBeenCalledTimes(2)
})
it('reuses finished evidence across streams and reads only the changed final reply after completion', async () => {
  const dir = join(root, '.conversations')
  await mkdir(dir)
  const save = (id: string, version: number) =>
    writeConversationBody(dir, id, null, {
      messages: [
        {
          role: 'assistant',
          timestamp: 100 + version,
          content: [
            { type: 'thinking', text: 'hidden' },
            { type: 'text', text: 'This is the final visible reply for ' + id + ' ' + version },
          ],
        },
      ],
    })
  await save('a', 1)
  await save('b', 1)
  sources.workspace.memoryConversationIndex = async () => ({
    dir,
    projectId: null,
    allowNullProjectId: false,
    ids: ['a', 'b', 'internal-hidden'],
  })
  const start = await collect()
  expect(start.check.conversations).toBe(2)
  expect(JSON.stringify(start.rows)).not.toContain('hidden')
  let active = true
  sources.busy = (id) => id === 'a' && active
  await save('a', 2)
  revision.value++
  const busy = await collect()
  expect(busy.check.conversations).toBe(0)
  expect(busy.rows).toEqual(start.rows)
  active = false
  const done = await collect()
  expect(done.check.conversations).toBe(1)
  expect(JSON.stringify(done.rows)).toContain('reply for a 2')
  expect((await collect()).check.conversations).toBe(0)
})
it('retries after failure and drops removed folders with their descendants', async () => {
  await collect()
  const dir = join(root, 'new')
  await mkdir(dir)
  await writeFile(join(dir, 'a.work.md'), 'a')
  notify('add', dir)
  vi.mocked(sources.task).mockRejectedValueOnce(Error('read'))
  await expect(collect()).rejects.toThrow('read')
  expect((await collect()).check.files).toBe(1)
  await rm(dir, { recursive: true })
  notify('add', dir)
  expect(JSON.stringify((await collect()).rows)).not.toContain('a.work.md')
})
