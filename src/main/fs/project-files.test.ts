import { expect, it, vi } from 'vitest'
import {
  link,
  mkdir,
  readFile,
  realpath,
  stat,
  symlink,
  writeFile,
  mkdtemp,
  rm,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { localWorkspaceRef, remoteWorkspaceRef } from '../../shared/workspace-ref'
import type { RemoteStatus } from '../../shared/remote-protocol'
import { FileService } from './file-service'
import { ProjectDisconnectedError, ProjectFiles } from './project-files'
import { cleanProjectSnapshots, fileHash } from './project-file-source'
import type { ProjectProvider } from './remote-project-files'

vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))
const ref = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'opaque', path: '/project' })
const signal = new AbortController().signal
const group = ['a', 'b'].map((path) => ({ path, maxBytes: 10 }))
function setup(overrides: Partial<ProjectProvider> = {}) {
  const state = { generation: 1, account: 'one' }
  const provider: ProjectProvider = {
    getStatus: async () =>
      ({
        ref,
        state: 'online',
        capabilities: {
          file: { read: true, tree: true, write: true },
          agent: { session: false, stream: false },
        },
      }) as RemoteStatus,
    listFileTree: async () => ({ success: false }),
    readFile: async ({ path }) => ({
      success: true,
      file: { path, content: 'x', totalLines: 1, complete: true },
    }),
    ...overrides,
  }
  const sources = new ProjectFiles(new FileService({ getActiveWorkspace: () => null }), {
    activation: () => ({ ref, generation: state.generation }),
    provider: () => provider,
    accountId: () => state.account,
  })
  return { state, provider, sources, files: sources.open(ref) }
}
it('reports available operations independently, including text-only writable devices', async () => {
  const { files, provider } = setup()
  expect(await files.access(signal)).toMatchObject({
    online: true,
    canList: true,
    canReadText: true,
    canReadBinary: false,
    canWrite: true,
    reason: expect.stringContaining('文本'),
  })
  const status = await provider.getStatus(ref)
  provider.getStatus = async () => ({ ...status, state: 'offline' })
  expect(await files.access(signal)).toMatchObject({
    online: false,
    canList: false,
    canReadText: false,
    canWrite: false,
    reason: expect.stringContaining('离线'),
  })
})
it.each(['version', 'length', 'missing', 'network'])(
  'rejects the whole versioned set on %s failure',
  async (failure) => {
    let read = false
    const { files } = setup({
      stat: async (_ref, path) => ({
        size: 1,
        version: read && failure === 'version' && path.endsWith('a') ? 'v2' : 'v1',
      }),
      readDocumentAsset: async (_ref, path) => {
        read = true
        if (path.endsWith('b')) {
          if (failure === 'missing') return null
          if (failure === 'network') throw Error('network')
          if (failure === 'length') return Buffer.alloc(0)
        }
        return Buffer.from('x')
      },
    })
    await expect(files.readGroup(group, 20, signal)).rejects.toThrow()
  },
)
it('rejects same-size drift without stat, incomplete responses and bad hashes', async () => {
  const { files, provider } = setup()
  let n = 0
  provider.readFile = async ({ path }) => ({
    success: true,
    file: { path, complete: true, totalLines: 1, content: ++n > 2 ? 'y' : 'x' },
  })
  await expect(files.readGroup(group, 20, signal)).rejects.toMatchObject({ code: 'conflict' })
  provider.readFile = async ({ path }) => ({
    success: true,
    file: { path, complete: false, totalLines: 1, content: 'a' },
  })
  await expect(files.readBytes('a', 2, signal)).rejects.toMatchObject({ code: 'unavailable' })
  provider.readFile = async ({ path }) => ({
    success: true,
    file: { path, complete: true, totalLines: 1, content: 'x', sha256: fileHash('y') },
  })
  await expect(files.readBytes('a', 2, signal)).rejects.toMatchObject({ code: 'conflict' })
})
it('only returns null for confirmed absence, never for a failed, truncated or mismatched listing', async () => {
  const { files, provider } = setup()
  await expect(files.stat('a', signal)).rejects.toMatchObject({ code: 'unavailable' })
  const tree = {
    id: '1',
    type: 'directory' as const,
    name: 'project',
    path: ref.path,
    modifiedByAgent: false,
    children: [],
  }
  provider.listFileTree = async () => ({ success: true, tree, truncated: true })
  await expect(files.stat('a', signal)).rejects.toMatchObject({ code: 'too-large' })
  provider.listFileTree = async () => ({ success: true, tree, workspaceId: 'elsewhere' })
  await expect(files.stat('a', signal)).rejects.toMatchObject({ code: 'stale' })
  provider.listFileTree = async () => ({ success: true, tree })
  expect(await files.stat('a', signal)).toBeNull()
})
it.each(['generation', 'account', 'disconnect', 'switch'])(
  'discards replies across %s changes',
  async (reason) => {
    let finish!: () => void
    const { files, sources, state } = setup({
      readFile: ({ path }) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ success: true, file: { path, content: 'x', totalLines: 1, complete: true } })
        }),
    })
    const pending = files.readBytes('a', 2, signal)
    await vi.waitFor(() => expect(finish).toBeDefined())
    if (reason === 'account') state.account = 'two'
    if (reason === 'generation') state.generation++
    if (reason === 'disconnect') sources.notify(() => true, true)
    if (reason === 'switch') sources.reset()
    if (reason === 'account' || reason === 'generation') finish()
    await expect(pending).rejects.toMatchObject({ code: 'stale' })
    finish()
  },
)
it('cancels background reads only for the disconnected project and preserves foreground subscriptions', async () => {
  const other = { ...ref, endpointId: 'other' }
  const { sources, files, provider } = setup()
  const listener = vi.fn()
  const off = files.subscribe('', listener)
  const read = provider.readFile
  let started = false
  provider.readFile = async (request) => {
    if (request.ref.endpointId === 'other') {
      started = true
      return new Promise(() => {})
    }
    return read(request)
  }
  const pending = sources.background(other, signal, (reader) => reader.readText('config'))
  await vi.waitFor(() => expect(started).toBe(true))
  sources.notify((r) => r.endpointId === 'other', true)
  await expect(pending).rejects.toBeInstanceOf(ProjectDisconnectedError)
  expect(listener).not.toHaveBeenCalled()
  expect(sources.open(ref)).toBe(files)
  expect(await files.readText('config', signal)).toBe('x')
  sources.notify(() => true)
  off()
  sources.notify(() => true)
  expect(listener).toHaveBeenCalledOnce()
  expect(listener).toHaveBeenCalledWith(false)
})
it('rechecks the remote original and removes private snapshots on disconnect', async () => {
  const { files, sources, provider } = setup()
  const snapshot = await files.snapshot('a.step', 10, signal)
  try {
    expect(snapshot.hash).toBe(fileHash('x'))
    expect(await readFile(snapshot.snapshotPath, 'utf8')).toBe('x')
    await snapshot.verifyUnchanged()
    provider.readFile = async ({ path }) => ({
      success: true,
      file: { path, complete: true, totalLines: 1, content: 'z' },
    })
    await expect(snapshot.verifyUnchanged()).rejects.toMatchObject({ code: 'conflict' })
    sources.notify(() => true, true)
    await vi.waitFor(async () =>
      expect(stat(snapshot.snapshotPath)).rejects.toMatchObject({ code: 'ENOENT' }),
    )
    await snapshot.cleanup()
  } finally {
    await snapshot.cleanup()
  }
})
it('uses the physical local fence and reclaims only orphaned snapshots', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'project-files-')))
  const sources = new ProjectFiles(new FileService({ getActiveWorkspace: () => root }))
  try {
    const files = sources.open(localWorkspaceRef(root))
    await writeFile(join(root, 'a'), 'first')
    await writeFile(join(root, 'b'), 'next')
    expect((await files.readGroup(group, 10, signal)).get('b')?.toString()).toBe('next')
    await symlink('a', join(root, 'alias'))
    await link(join(root, 'b'), join(root, 'hard'))
    for (const path of ['../a', '/a', 'alias', 'hard'])
      await expect(files.readBytes(path, 20, signal)).rejects.toThrow()
    const dir = (pid: number) =>
      join(root, 'cclink-project-file-' + pid + '-' + fileHash('x') + '-abc123')
    await mkdir(dir(2147483647))
    await mkdir(dir(process.pid))
    await cleanProjectSnapshots(root)
    await expect(stat(dir(2147483647))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await stat(dir(process.pid))).isDirectory()).toBe(true)
    expect(await readFile(join(root, 'a'), 'utf8')).toBe('first')
  } finally {
    sources.reset()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['provider', 'project', 'cancel'])(
  'rejects a late background reply after %s changes',
  async (reason) => {
    const { sources, provider } = setup()
    const target = { ...ref }
    const controller = new AbortController()
    const read = provider.readFile
    provider.readFile = async (request) => {
      if (reason === 'provider') sources.options!.provider = () => null
      if (reason === 'project') target.workspaceId = 'different'
      if (reason === 'cancel') controller.abort()
      return read(request)
    }
    const result = sources.background(target, controller.signal, (reader) =>
      reader.readText('config'),
    )
    await expect(result).rejects.toMatchObject(
      reason === 'cancel' ? { name: 'AbortError' } : { code: 'stale' },
    )
  },
)

it('rejects a disconnect after the read but before delivery, even across immediate reconnect', async () => {
  const { sources } = setup()
  const target = { ...ref, endpointId: 'other' }
  const matches = vi.fn((candidate: typeof ref) => candidate.endpointId === 'other')
  const result = sources.background(target, signal, async ({ readText }) => {
    const text = await readText('config')
    sources.notify(matches, true)
    sources.notify(matches)
    return text
  })
  await expect(result).rejects.toBeInstanceOf(ProjectDisconnectedError)
  matches.mockClear()
  sources.notify(matches, true)
  expect(matches.mock.calls.map(([candidate]) => candidate)).toEqual([ref])
  await expect(sources.background(target, signal, (read) => read.readText('config'))).resolves.toBe(
    'x',
  )
})
