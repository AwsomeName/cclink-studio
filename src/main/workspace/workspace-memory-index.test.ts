import { scanWorkspaceFiles } from './scan-workspace-files'
import { monitorEventLoopDelay } from 'node:perf_hooks'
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
const watch = vi.hoisted(() => vi.fn())
vi.mock('fs', async (original) => ({ ...(await original<typeof import('fs')>()), watch }))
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

it('perf A reads exactly 5000 real directories and preserves every evidence row', async () => {
  const dirs = Array.from({ length: 4999 }, (_, i) => join(root, String(i).padStart(4, '0')))
  for (let i = 0; i < dirs.length; i += 64)
    await Promise.all(dirs.slice(i, i + 64).map((dir) => mkdir(dir)))
  const task = join(dirs.at(-1)!, 'last.work.md')
  await writeFile(task, 'last')
  sources.task = async (path) => ['工作', path.slice(root.length + 1)]
  const read = files.readDir.bind(files)
  let active = 0,
    peak = 0,
    count = 0
  vi.spyOn(files, 'readDir').mockImplementation(async (path) => {
    peak = Math.max(peak, ++active)
    count++
    try {
      return await read(path)
    } finally {
      active--
    }
  })
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  const start = performance.now()
  const before = process.threadCpuUsage()
  const { rows } = await collect().finally(() => delay.disable())
  const { user, system } = process.threadCpuUsage(before)
  const ms = performance.now() - start
  const hot = await collect()
  console.info(
    'perf A real',
    JSON.stringify({
      count,
      peak,
      ms,
      hot: hot.check.directories,
      cpu: (user + system) / 1000,
      lag: delay.max / 1e6,
    }),
  )
  expect(rows).toEqual([
    [
      '根目录',
      dirs
        .slice(0, 100)
        .map((dir) => dir.slice(root.length + 1) + '/')
        .join('\n'),
    ],
    ['工作', '4998/last.work.md'],
  ])
  expect(hot.rows).toEqual(rows)
  expect(count).toBe(5000)
  expect(peak).toBeLessThanOrEqual(4)
  expect(peak).toBeGreaterThan(1)
}, 60000)

it('cancels an outstanding scan and handles prefetched failures', async () => {
  const controller = new AbortController()
  const read = vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
    if (dir === root)
      return Array.from({ length: 10 }, (_, i) => ({
        type: 'directory' as const,
        name: String(i),
        path: join(dir, String(i)),
      }))
    await Promise.resolve()
    controller.abort()
    throw Error('read')
  })
  await expect(
    index.collect(files, sources, { directories: 0 } as MemoryCheck, controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(read.mock.calls.length).toBeLessThanOrEqual(5)
  expect(sources.affairs).not.toHaveBeenCalled()
})

it('keeps task evidence with a visible task cap and rejects unreadable directories', async () => {
  const task = join(root, '0000.work.md')
  await writeFile(task, 'x')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const read = vi.spyOn(files, 'readDir').mockResolvedValueOnce(
    Array.from({ length: 5001 }, (_, i) => {
      const name = String(i).padStart(4, '0') + '.work.md'
      return { type: 'file', name, path: join(root, name) }
    }),
  )
  try {
    expect((await collect()).rows).toContainEqual(['工作', task])
    expect(warn).toHaveBeenCalledOnce()
    read
      .mockResolvedValueOnce([{ type: 'directory', name: 'bad', path: join(root, 'bad') }])
      .mockRejectedValueOnce(Error('EACCES'))
    await expect(collect(true)).rejects.toThrow('读取不完整')
  } finally {
    warn.mockRestore()
  }
})

it('R1 priority keeps the last preferred task in a 5001-directory tree', async () => {
  const preferred = join(root, '任务')
  for (const name of ['a', 'b', 'c', '任务']) await mkdir(join(root, name))
  const paths = Array.from({ length: 4996 }, (_, i) => join(preferred, String(i).padStart(4, '0')))
  for (let i = 0; i < paths.length; i += 64)
    await Promise.all(paths.slice(i, i + 64).map((path) => mkdir(path)))
  const task = join(paths.at(-1)!, 'last.work.md')
  await writeFile(task, 'last')
  const read = vi.spyOn(files, 'readDir')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const auto = await collect()
    const autoReads = read.mock.calls.length
    read.mockClear()
    const manual = await collect(true)
    console.info(
      'R1 priority',
      autoReads,
      read.mock.calls.length,
      auto.rows.length,
      manual.rows.length,
    )
    expect(manual.rows).toContainEqual(['工作', task])
    expect(auto.rows).toEqual(manual.rows)
    expect(autoReads).toBeLessThanOrEqual(5003)
    expect(read).toHaveBeenCalledTimes(5000)
    expect(warn).toHaveBeenCalledTimes(2)
  } finally {
    warn.mockRestore()
  }
}, 60000)

it.each([137, 5000, 5001, 7341, 12000])(
  'R1 priority matches reference DFS on a seeded tree of %i directories',
  async (size) => {
    let seed = size
    const children = Array.from({ length: size }, () => [] as number[])
    // Place the preferred directory last in the root listing, including a very wide root.
    for (let i = 1; i < size - 1; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const parent = i < 5 || size === 12000 ? 0 : seed % i
      children[parent]!.push(i)
    }
    children[0]!.push(size - 1)
    const order: number[] = []
    function visit(id: number) {
      order.push(id)
      if (id === 0) visit(size - 1)
      for (const child of children[id]!) if (child !== size - 1) visit(child)
    }
    visit(0)
    const expected = order
      .slice(0, 5000)
      .map((id) => id + '/x.work.md')
      .sort()
    for (const prefetch of [false, true]) {
      let reads = 0
      vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
        reads++
        return [
          ...children[Number(dir)]!.map((id) => ({
            name: id === size - 1 ? '任务' : String(id),
            type: 'directory' as const,
            path: String(id),
          })),
          { name: 'x.work.md', type: 'file', path: dir + '/x.work.md' },
        ]
      })
      const options = { signal: abort.signal, prefetch }
      const found = await scanWorkspaceFiles(
        files,
        '0',
        (name) => name.endsWith('.work.md'),
        undefined,
        undefined,
        options,
      )
      expect(found).toEqual(expected)
      expect(reads).toBeGreaterThanOrEqual(expected.length)
      expect(reads).toBeLessThanOrEqual(expected.length + (prefetch ? 3 : 0))
    }
  },
  30000,
)

it('R1 subtrees refreshes a cached sibling even after the first rename consumes 5000 directories', async () => {
  const b = join(root, 'b')
  const a = join(root, '任务')
  const last = join(b, 'last.work.md')
  const first = join(a, 'first.work.md')
  await mkdir(b)
  await writeFile(last, 'last')
  expect((await collect()).rows).toContainEqual(['工作', last])
  await mkdir(a)
  await writeFile(first, 'first')
  const real = files.readDir.bind(files)
  const reads = vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
    if (dir === a)
      return [
        ...(await real(dir)),
        ...Array.from({ length: 4999 }, (_, i) => ({
          type: 'directory' as const,
          name: String(i),
          path: join(a, String(i)),
        })),
      ]
    return dir.startsWith(a + '/') ? [] : real(dir)
  })
  notify('add', a)
  notify('add', b)
  const changed = await collect()
  const hot = await collect()
  console.info(
    'R1 subtrees',
    reads.mock.calls.length,
    changed.rows.length,
    hot.rows.length,
    hot.check.directories,
  )
  expect(changed.rows).toContainEqual(['工作', last])
  expect(changed.rows).toContainEqual(['工作', first])
  expect(hot.rows).toEqual(changed.rows)
  expect(hot.check.directories).toBe(0)
  expect(reads).toHaveBeenCalledTimes(5001)
  expect(reads).toHaveBeenLastCalledWith(b)
})

it.each(['repeated rename', 'cross-batch change'])(
  'keeps explicit task evidence beyond the directory limit after %s',
  async (scenario) => {
    vi.mocked(files.watchDir).mockRestore()
    watch.mockReturnValue({ on: vi.fn(), close: vi.fn() })
    await collect()
    const emit = watch.mock.calls.at(-1)![2]
    const parent = join(root, 'a')
    const nested = join(parent, 'z')
    await mkdir(nested, { recursive: true })
    const task = join(nested, 'last.work.md')
    await writeFile(task, 'last')
    const real = files.readDir.bind(files)
    const reads = vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
      if (dir !== parent) return []
      // Advance through the old 105 ms trailing deadline after the dirty map swap.
      vi.advanceTimersByTime(100)
      return [
        ...Array.from({ length: 4999 }, (_, i) => ({
          type: 'directory' as const,
          name: String(i),
          path: join(parent, String(i)),
        })),
        ...(await real(dir)),
      ]
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      const crossBatch = scenario === 'cross-batch change'
      const file = 'a/z/last.work.md'
      emit('rename', 'a')
      vi.advanceTimersByTime(5)
      if (crossBatch) emit('change', file)
      else emit('rename', 'a')
      vi.advanceTimersByTime(5)
      emit('rename', file)
      if (crossBatch) {
        emit('change', file)
        emit('change', file)
      }
      const scans = [],
        hits = []
      for (let i = 0; i < 3; i++) {
        if (crossBatch && i === 1) {
          vi.advanceTimersByTime(101) // 211 ms
          emit('rename', 'a')
          vi.advanceTimersByTime(10)
          emit('rename', file)
        }
        const { rows } = await collect()
        scans.push(reads.mock.calls.length)
        reads.mockClear()
        hits.push(rows.filter(([label, path]) => label === '工作' && path === task).length)
      }
      console.info('task evidence', scenario, scans, hits)
      expect(hits).toEqual([1, 1, 1])
      expect(scans).toEqual([5000, crossBatch ? 5000 : 0, 0])
    } finally {
      index.stop()
      vi.useRealTimers()
    }
  },
)

it('R2 evidence matches base for four large independent directory events', async () => {
  await collect()
  const parents = ['a', 'b', 'c', 'd'].map((name) => join(root, name))
  const expected = []
  for (const parent of parents) {
    const last = join(parent, '4998')
    await mkdir(last, { recursive: true })
    const task = join(last, 'last.work.md')
    await writeFile(task, 'last')
    expected.push(['工作', task])
    notify('add', parent)
  }
  const real = files.readDir.bind(files)
  const reads = vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
    if (!parents.includes(dir)) return dir.endsWith('/4998') ? real(dir) : []
    return Array.from({ length: 4999 }, (_, i) => ({
      type: 'directory' as const,
      name: String(i),
      path: join(dir, String(i)),
    }))
  })
  const changed = await collect()
  const hot = await collect()
  const tasks = changed.rows.filter(([label]) => label === '工作')
  console.info('R2 independent', reads.mock.calls.length, tasks.length, hot.check.directories)
  expect(tasks).toEqual(expected)
  expect(hot.rows).toEqual(changed.rows)
  expect(hot.check.directories).toBe(0)
  expect(reads).toHaveBeenCalledTimes(20000)
})

it.each(['limit', 'abort'])(
  'R2 scan settles on %s before a late directory failure',
  async (mode) => {
    const controller = new AbortController()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const read = vi.spyOn(files, 'readDir').mockImplementation(async (dir) => {
      if (dir === root)
        return ['a', 'b'].map((name) => ({
          type: 'directory' as const,
          name,
          path: join(root, name),
        }))
      if (dir === join(root, 'b') || mode === 'abort') {
        await blocked
        throw Error('late read failure')
      }
      return Array.from({ length: 5000 }, (_, i) => ({
        type: 'file' as const,
        name: i + '.work.md',
        path: join(dir, i + '.work.md'),
      }))
    })
    let outcome: number | string = 'pending'
    const scan = scanWorkspaceFiles(files, root, () => true, undefined, undefined, {
      signal: controller.signal,
      prefetch: true,
    }).then(
      (rows) => {
        outcome = rows.length
      },
      (error: Error) => {
        outcome = error.name
      },
    )
    const turn = () => new Promise<void>((done) => setImmediate(done))
    await turn()
    if (mode === 'abort') controller.abort()
    // One yield for 5,000 entries, then drain microtasks before releasing either read.
    await turn()
    await turn()
    const early = outcome
    console.info('R2 scan', mode, read.mock.calls.length, early)
    release()
    await scan
    await turn()
    expect(early).toBe(mode === 'abort' ? 'AbortError' : 5000)
    expect(outcome).toBe(early)
    expect(read).toHaveBeenCalledTimes(3)
  },
)
