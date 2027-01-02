import { ProjectChangeSet } from '../fs/project-change-set'
import { ProjectFiles } from '../fs/project-files'
import type { CapabilityAction } from '../../shared/ipc/custom-capability-contract'
import { expect, it, vi } from 'vitest'
import { mkdir, writeFile, readFile, readdir, stat, rename, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { localWorkspaceRef, remoteWorkspaceRef } from '../../shared/workspace-ref'
import { FileService } from '../fs/file-service'
import { fixture } from './test-fixture'
import { projectRef } from './capability-local-store'
import { LocalCapabilitySource } from './capability-local-source'
import { RemoteProjectFiles, remoteProjectKey } from '../fs/remote-project-files'
import { RemoteCapabilitySource } from './capability-remote-source'
import { fingerprint, sha256 } from './capability-definition'
import { capabilitySkeleton } from '../../shared/custom-capability/capability-skeleton'
import type { RemoteStatus } from '../../shared/remote-protocol'
import { CustomCapabilityService } from './custom-capability-service'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))

async function setup() {
  const { root, user } = await fixture()
  const ref = remoteWorkspaceRef(
    { endpointId: 'machine', workspaceId: 'opaque:1', path: root },
    'codexhost',
  )
  const dir = join(root, '.cclink-studio/capabilities/demo')
  await mkdir(dir, { recursive: true })
  const files = new Map(
    Object.entries(capabilitySkeleton('demo', 'Demo')).map(([name, text]) => [
      name,
      Buffer.from(text),
    ]),
  )
  for (const [name, bytes] of files) await writeFile(join(dir, name), bytes)
  await writeFile(join(root, 'a.txt'), 'hello')
  const provider = {
    treeLimit: 2000,
    getStatus: vi.fn(
      async () =>
        ({
          ref,
          state: 'online',
          capabilities: { file: { tree: true, read: true }, agent: { session: false } },
        }) as RemoteStatus,
    ),
    listFileTree: vi.fn(async ({ path = root }) => {
      const children = await Promise.all(
        (await readdir(path, { withFileTypes: true })).map(async (e) => {
          const full = join(path, e.name)
          return {
            id: full,
            path: full,
            name: e.name,
            type: e.isFile() ? ('file' as const) : ('directory' as const),
            modifiedByAgent: false,
            size: (await stat(full)).size,
          }
        }),
      )
      return {
        success: true,
        tree: {
          id: path,
          path,
          name: 'dir',
          type: 'directory' as const,
          modifiedByAgent: false,
          children,
        },
      }
    }),
    readDocumentAsset: vi.fn(async (_ref: typeof ref, path: string) => readFile(path)),
    readFile: vi.fn(async ({ path }: { path: string }) => ({
      success: true,
      file: { path, content: await readFile(path, 'utf8'), complete: true, totalLines: 1 },
    })),
  }
  const fs = new FileService({ getActiveWorkspace: () => root })
  const local = new LocalCapabilitySource(projectRef(root), fs, join(user, 'journal'))
  const remote = new RemoteCapabilitySource(
    new RemoteProjectFiles(
      ref,
      provider,
      () => undefined,
      () => {},
    ),
  )
  return { root, user, ref, fs, files, dir, local, remote, provider }
}
it.each(['local', 'remote'] as const)(
  '%s shares definition bytes, limits and declared data rules',
  async (kind) => {
    const env = await setup()
    const source = env[kind]
    const signal = new AbortController().signal
    expect(await source.listIds(signal)).toEqual(['demo'])
    expect((await source.readDefinition('demo', signal)).hash).toBe(fingerprint(env.files).hash)
    const data = source.data([{ path: 'a.txt', access: 'readwrite', list: true }], () => {}, signal)
    expect((await data.list()).files.map((f) => f.path)).toEqual(['a.txt'])
    expect((await data.read('a.txt')).content).toBe('hello')
    await expect(data.read('other.txt')).rejects.toMatchObject({ code: 'denied' })
    await writeFile(join(env.dir, 'main.html'), Buffer.alloc(2 * 1024 * 1024 + 1))
    await expect(source.readDefinition('demo', signal)).rejects.toMatchObject({ code: 'too-large' })
  },
)

const signal = new AbortController().signal
it('uses a byte-for-byte untouched v1 local registry and keeps old sessions', async () => {
  const { root, user, fs, files } = await setup()
  const key = sha256(workspaceDirectoryIdentity(root, { allowAlias: true })!)
  const raw = JSON.stringify(
    {
      version: 1,
      entries: { [key + ':demo']: { trust: fingerprint(files), sessions: { work: 'original' } } },
    },
    null,
    2,
  )
  const dir = join(user, 'custom-capabilities')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'registry.json'), raw)
  const service = new CustomCapabilityService(user, fs)
  expect((await service.open({ kind: 'local', path: root }, 'demo')).status).toBe('ready')
  expect((await service.loadView(localWorkspaceRef(root), 'demo')).project.key).toBe(key)
  expect(await service.session(projectRef(root), 'demo', 'work')).toBe('original')
  expect(await readFile(join(dir, 'registry.json'), 'utf8')).toBe(raw)
})
it('partitions remote trust by transport, endpoint, opaque workspace id, path and current account', async () => {
  const { ref, provider, fs, user } = await setup()
  const key = remoteProjectKey(ref)
  expect(key).toBe(
    sha256(
      JSON.stringify(['remote-v1', ref.transport, ref.endpointId, ref.workspaceId, ref.path, '']),
    ),
  )
  expect(remoteProjectKey({ ...ref, path: ref.path + '/' })).toBe(key)
  for (const patch of [
    { endpointId: 'other' },
    { workspaceId: 'opaque/1' },
    { path: '/different' },
    { transport: 'cclink' as const },
  ])
    expect(remoteProjectKey({ ...ref, ...patch })).not.toBe(key)
  let account: string | undefined
  const service = new CustomCapabilityService(user, fs, undefined, {
    provider: () => provider,
    accountId: () => account,
  })
  const cc = { ...ref, transport: 'cclink' as const }
  await expect(service.open(cc, 'demo')).rejects.toMatchObject({ code: 'denied' })
  provider.getStatus.mockImplementation(
    async () =>
      ({
        ref: cc,
        state: 'online',
        capabilities: { file: { tree: true, read: true }, agent: { session: true } },
      }) as RemoteStatus,
  )
  account = 'first'
  const hash = (await service.open(cc, 'demo')).hash
  await service.trust(cc, 'demo', { expectedHash: hash })
  expect(await service.home(cc, { id: 'demo', expectedHash: hash })).toBe('demo')
  expect(await service.snapshots(cc, 'demo')).toMatchObject([{ reason: 'trust', hash }])
  const previous = await service.loadView(cc, 'demo')
  account = 'second'
  expect(await service.home(cc)).toBeNull()
  expect(() => previous.project.assertCurrent()).toThrow()
  await expect(service.loadView(cc, 'demo')).rejects.toMatchObject({ code: 'denied' })
  account = 'first'
  await service.dispose()
  provider.getStatus.mockResolvedValue({
    state: 'offline',
    ref: cc,
    capabilities: { file: {}, agent: {} },
  } as RemoteStatus)
  const restarted = new CustomCapabilityService(user, fs, undefined, {
    provider: () => provider,
    accountId: () => account,
  })
  expect(await restarted.home(cc)).toBe('demo')
  await expect(restarted.loadView(cc, 'demo')).rejects.toMatchObject({ code: 'unavailable' })
})
it.each([500, 2000])('refuses directory at %i items even with no next page', async (limit) => {
  const { provider, remote } = await setup()
  provider.treeLimit = limit
  const tree = await provider.listFileTree({})
  tree.tree.children = Array(limit).fill(tree.tree.children[0])
  provider.listFileTree.mockResolvedValue(tree)
  await expect(remote.listIds(signal)).rejects.toMatchObject({ code: 'too-large' })
})
it.each([false, true])(
  'checks twice and retries exactly once on directory drift (persistent %s)',
  async (persistent) => {
    const { provider, remote } = await setup()
    const list = provider.listFileTree.getMockImplementation()!
    let count = 0
    provider.listFileTree.mockImplementation(async (input) => {
      const result = await list(input)
      Object.assign(result.tree.children[0], {
        lastModified: persistent ? ++count : Math.min(++count, 2),
      })
      return result
    })
    const read = remote.readDefinition('demo', signal)
    if (persistent) await expect(read).rejects.toMatchObject({ code: 'conflict' })
    else expect((await read).files.size).toBe(3)
    expect(count).toBe(4)
  },
)
it('lists manifests only, rejects incomplete text, and names unsupported resources without decoding them', async () => {
  const { provider, remote, dir, ref, user, fs } = await setup()
  const service = new CustomCapabilityService(user, fs, undefined, {
    provider: () => provider,
    accountId: () => undefined,
  })
  expect((await service.list(ref)).items[0].name).toBe('Demo')
  expect(provider.readDocumentAsset).toHaveBeenCalledTimes(1)
  await writeFile(join(dir, 'asset.png'), Buffer.from([0, 255, 1]))
  expect((await remote.readDefinition('demo', signal)).files.get('asset.png')).toEqual(
    Buffer.from([0, 255, 1]),
  )
  const textOnly = new RemoteCapabilitySource(
    new RemoteProjectFiles(
      ref,
      { ...provider, readDocumentAsset: undefined },
      () => undefined,
      () => {},
    ),
  )
  await expect(textOnly.readDefinition('demo', signal)).rejects.toThrow('asset.png')
  expect(provider.readFile).not.toHaveBeenCalled()
  provider.readFile.mockResolvedValue({
    success: true,
    file: { path: join(dir, 'capability.json'), content: '', totalLines: 2, complete: false },
  })
  await expect(textOnly.readManifest('demo', signal)).rejects.toMatchObject({ code: 'unavailable' })
})
it('limits concurrent reads, rejects cancelled, interrupted and timed out reads', async () => {
  const { remote, provider, dir } = await setup()
  for (let i = 0; i < 10; i++) await writeFile(join(dir, i + '.js'), 'a')
  let peak = 0,
    active = 0
  provider.readDocumentAsset.mockImplementation(async (_ref, path) => {
    peak = Math.max(peak, ++active)
    try {
      return await readFile(path)
    } finally {
      active--
    }
  })
  await remote.readDefinition('demo', signal)
  expect(peak).toBe(4)
  provider.readDocumentAsset.mockRejectedValueOnce(new Error('interrupted'))
  await expect(remote.readDefinition('demo', signal)).rejects.toThrow('interrupted')
  provider.readDocumentAsset.mockImplementation(() => new Promise(() => {}))
  const controller = new AbortController()
  const read = remote.readManifest('demo', controller.signal)
  controller.abort()
  await expect(read).rejects.toMatchObject({ code: 'stale' })
  const timeout = new AbortController()
  const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
  try {
    const late = remote.readDefinition('demo', signal)
    expect(spy).toHaveBeenCalledWith(30000)
    timeout.abort(new DOMException('expired', 'TimeoutError'))
    await expect(late).rejects.toMatchObject({ code: 'unavailable' })
  } finally {
    spy.mockRestore()
  }
})
it.each(['switch', 'close', 'disconnect'])(
  'drops late bytes on %s before recording trust',
  async (action) => {
    const { ref, provider, user, fs } = await setup()
    const service = new CustomCapabilityService(user, fs, undefined, {
      provider: () => provider,
      accountId: () => undefined,
    })
    const { hash } = await service.open(ref, 'demo')
    let release!: (value: Buffer<ArrayBuffer>) => void
    provider.readDocumentAsset.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const late = service.trust(ref, 'demo', { expectedHash: hash })
    await vi.waitFor(() => expect(release).toBeDefined())
    if (action === 'switch') service.reset()
    else if (action === 'close') service.cancel('demo')
    else service.remoteChanged(() => true, true)
    await expect(late).rejects.toThrow()
    release(Buffer.from('late'))
    expect((await service.open(ref, 'demo')).status).toBe('untrusted')
    expect(await service.snapshots(ref, 'demo')).toEqual([])
  },
)

it('runs text-only definitions with declared read-only data even on a write-capable peer', async () => {
  const { ref, provider, user, fs, dir } = await setup()
  const cc = { ...ref, transport: 'cclink' as const }
  const text = {
    ...provider,
    treeLimit: 500,
    readDocumentAsset: undefined,
    getStatus: async () =>
      ({
        ref: cc,
        state: 'online',
        capabilities: { file: { tree: true, read: true, write: true }, agent: { session: true } },
      }) as RemoteStatus,
  }
  const service = new CustomCapabilityService(user, fs, undefined, {
    provider: () => text,
    accountId: () => 'account',
  })
  const { hash } = await service.open(cc, 'demo')
  await service.trust(cc, 'demo', { expectedHash: hash })
  const def = await service.loadView(cc, 'demo')
  const data = service.data(def, def.project.assertCurrent)
  const folder = join(ref.path, 'data/demo')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'one.json'), '{}')
  expect(await data.read('data/demo/one.json')).toMatchObject({ content: '{}' })
  await expect(data.write('data/demo/one.json', 'oops', null)).rejects.toMatchObject({
    code: 'read-only',
  })
  await expect(service.remove(cc, 'demo', { expectedHash: hash })).rejects.toMatchObject({
    code: 'read-only',
  })
  await writeFile(join(dir, 'main.html'), 'updated')
  expect((await service.open(cc, 'demo')).status).toBe('changed')
  await expect(service.loadView(cc, 'demo')).rejects.toMatchObject({ code: 'denied' })
  expect(def.files.get('main.html')?.toString()).not.toBe('updated')
  await service.dispose()
})

it('cancels a pending status probe without poisoning a second tab', async () => {
  const { provider, remote } = await setup()
  const first = new AbortController()
  provider.getStatus.mockImplementationOnce(() => new Promise(() => {}))
  const pending = remote.access(first.signal)
  await vi.waitFor(() => expect(provider.getStatus).toHaveBeenCalledOnce())
  const independent = remote.access(signal)
  first.abort()
  await expect(pending).rejects.toMatchObject({ code: 'stale' })
  expect((await independent).online).toBe(true)
})

it.each(['codexhost', 'cclink'] as const)(
  'checks real bytes for every %s command, separates modes and invalidates late bindings',
  async (transport) => {
    const { ref: base, fs, user, provider, root } = await setup()
    const ref = { ...base, transport }
    provider.getStatus.mockResolvedValue({
      ref,
      state: 'online',
      capabilities: { file: { tree: true, read: true }, agent: { session: true, stream: true } },
    } as RemoteStatus)
    const sources = new ProjectFiles(fs, { provider: () => provider, accountId: () => 'one' })
    const changes = new ProjectChangeSet(user, sources, () => null)
    const service = new CustomCapabilityService(user, fs, undefined, sources, changes)
    await mkdir(user, { recursive: true })
    await service.list(ref)
    const prepare = async (action: CapabilityAction) => {
      const { status, command } = await changes.apply(
        { workspaceRef: ref, request: { op: 'prepare', plan: { scope: 'capability', action } } },
        service,
      )
      return { ...command!, marker: status!.marker }
    }
    const verify = async (marker: string) => {
      const { status, detail } = await changes.apply(
        { workspaceRef: ref, request: { op: 'verify', scope: 'capability', marker } },
        service,
      )
      if (status?.state !== 'verified') throw Error('未核对成功')
      return detail
    }
    const plan = await prepare({ type: 'create', name: 'Test' })
    const binding = await service.captureBinding(ref, { capabilityId: plan.id, mode: 'design' })
    const wire = await service.remotePrompt(ref, 'new', plan.text, binding.binding)
    expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(8192)
    await expect(verify(plan.marker)).rejects.toThrow('未核对成功')
    await binding.commit('new')
    await binding.commit('new')
    const apply = async (text: string) => {
      const request = JSON.parse(text.split('\n').at(-1)!)
      const folder = join(root, request.directory)
      await mkdir(folder, { recursive: true })
      for (const file of request.changes) await writeFile(join(folder, file.path), file.content)
    }
    await apply(plan.text)
    const created = (await verify(plan.marker))!
    expect(created.status).toBe('ready')
    const id = plan.id
    const snapshot = (await service.snapshots(ref, id))[0]
    await expect(service.preview(ref, id, snapshot.snapshotId)).rejects.toThrow('健康')
    await service.health(await service.loadTrusted(ref, id), 'ready')
    const work = await service.captureBinding(ref, { capabilityId: id, mode: 'work' })
    await work.commit('worker')
    expect(await service.remotePrompt(ref, 'worker', 'hello')).toContain('工作模式')
    expect(await service.remotePrompt(ref, 'new', 'hello')).toContain('定制模式')
    expect(await service.remotePrompt(ref, 'other', 'hello')).toBe('hello')
    const rename = await prepare({
      type: 'rename',
      id,
      name: 'New',
      expectedHash: created.hash,
    })
    await expect(verify(rename.marker)).rejects.toThrow('未核对成功')
    await apply(rename.text)
    let detail = (await verify(rename.marker))!
    expect(detail.name).toBe('New')
    const sidebar = await prepare({
      type: 'sidebar',
      id,
      enabled: true,
      expectedHash: detail.hash,
    })
    await apply(sidebar.text)
    detail = (await verify(sidebar.marker))!
    expect((await service.preview(ref, id, snapshot.snapshotId)).hash).toBe(created.hash)
    const restore = await prepare({
      type: 'restore',
      id,
      snapshotId: snapshot.snapshotId,
      expectedHash: detail.hash,
    })
    await apply(restore.text)
    expect((await verify(restore.marker))?.hash).toBe(created.hash)
    await service.home(ref, { id, expectedHash: created.hash })
    const remove = await prepare({ type: 'remove', id, expectedHash: created.hash })
    await expect(verify(remove.marker)).rejects.toThrow('未核对成功')
    await (
      await import('node:fs/promises')
    ).rename(join(root, created.definitionPath), join(root, 'removed'))
    expect(await service.home(ref)).toBe(id)
    expect(await verify(remove.marker)).toBeNull()
    expect(await service.home(ref)).toBeNull()
    expect(await service.remoteSession(ref, id, 'work')).toBeUndefined()
    service.reset()
    await expect(work.commit('late')).rejects.toThrow()
    expect(await service.conversationOwner('late')).toBeNull()
    await service.dispose()
  },
)
it('lists binary and oversized restore files without sending their contents', async () => {
  const { command } = await import('./capability-remote-command')
  const { files } = await setup()
  const before = { files, ...fingerprint(files) }
  expect(() =>
    command(
      'demo',
      'Demo',
      before,
      new Map([...files, ['logo.png', Buffer.from([0, 1])]]),
      8192,
      true,
    ),
  ).toThrow('logo.png')
  expect(() =>
    command(
      'demo',
      'Demo',
      before,
      new Map([...files, ['main.html', Buffer.from('中'.repeat(3000))]]),
      8192,
      true,
    ),
  ).toThrow('main.html')
})

async function recoverySetup() {
  const { ref, fs, user, provider, root, dir } = await setup()
  await mkdir(user, { recursive: true })
  provider.getStatus.mockResolvedValue({
    ref,
    state: 'online',
    capabilities: { file: { tree: true, read: true }, agent: { session: true, stream: true } },
  } as RemoteStatus)
  const sources = new ProjectFiles(fs, { provider: () => provider, accountId: () => undefined })
  const start = async () => {
    const changes = new ProjectChangeSet(user, sources, () => null)
    const service = new CustomCapabilityService(user, fs, undefined, sources, changes)
    await service.list(ref)
    return { changes, service }
  }
  return { start, sources, ref, root, dir, user }
}

it('reconciles a recovered HTML creation without granting trust or restoring a sendable prompt', async () => {
  const { start, sources, ref, root } = await recoverySetup()
  const first = await start()
  const { status, command } = await first.changes.apply(
    {
      workspaceRef: ref,
      request: {
        op: 'prepare',
        plan: { scope: 'capability', action: { type: 'create', name: 'Fresh' } },
      },
    },
    first.service,
  )
  const request = JSON.parse(command!.text.split('\n').at(-1)!)
  await mkdir(join(root, request.directory))
  for (const file of request.changes)
    await writeFile(join(root, request.directory, file.path), file.content)
  await first.service.dispose()
  sources.reset()
  const { changes, service } = await start()
  const result = await changes.apply(
    { workspaceRef: ref, request: { op: 'verify', marker: status!.marker, scope: 'capability' } },
    service,
  )
  expect(result.status?.state).toBe('verified')
  expect(result.detail).toBeUndefined()
  expect(changes.commandFor(sources.open(ref).project)).toBeUndefined()
  expect((await service.open(ref, command!.id)).status).toBe('untrusted')
  await service.dispose()
})

it.each(['restart', 'reactivation'] as const)(
  'revokes trust and both bindings on recovered HTML removal after %s',
  async (mode) => {
    const { start, sources, ref, root, dir, user } = await recoverySetup()
    const first = await start()
    const id = 'demo'
    const expectedHash = (await first.service.open(ref, id)).hash
    await first.service.trust(ref, id, { expectedHash })
    for (const mode of ['design', 'work'] as const) {
      const binding = await first.service.captureBinding(ref, { capabilityId: id, mode })
      await binding.commit('old-' + mode)
    }
    const scope = 'capability' as const
    const { status } = await first.changes.apply(
      {
        workspaceRef: ref,
        request: { op: 'prepare', plan: { scope, action: { type: 'remove', id, expectedHash } } },
      },
      first.service,
    )
    const removed = join(root, 'removed')
    await rename(dir, removed)
    if (mode === 'restart') await first.service.dispose()
    else first.service.reset()
    sources.reset()
    const { changes, service } = mode === 'restart' ? await start() : first
    if (mode === 'reactivation') await service.list(ref)
    const verify = () =>
      changes.apply(
        { workspaceRef: ref, request: { op: 'verify', scope, marker: status!.marker } },
        service,
      )
    const pending = () => changes.apply({ workspaceRef: ref, request: { op: 'pending', scope } })
    if (mode === 'reactivation') {
      // A real registry I/O failure must leave the receipt available for a retry.
      const registry = join(user, 'custom-capabilities', 'registry.json')
      await rename(registry, registry + '.saved')
      await mkdir(registry)
      try {
        expect((await verify()).status?.state).not.toBe('verified')
        expect((await pending()).status?.marker).toBe(status!.marker)
      } finally {
        await rmdir(registry)
        await rename(registry + '.saved', registry)
      }
    }
    expect((await verify()).status?.state).toBe('verified')
    expect(await pending()).toEqual({})
    await rename(removed, dir)
    expect.soft((await service.open(ref, id)).status).toBe('untrusted')
    for (const mode of ['design', 'work'] as const) {
      expect.soft(await service.remoteSession(ref, id, mode)).toBeUndefined()
      expect.soft(await service.conversationOwner('old-' + mode)).toBeNull()
    }
    await service.dispose()
  },
)

it('cancels a remote home change on disconnect and checks fresh bytes again after reconnect', async () => {
  const { ref, provider, user, fs } = await setup()
  const service = new CustomCapabilityService(user, fs, undefined, {
    provider: () => provider,
    accountId: () => undefined,
  })
  const { hash } = await service.open(ref, 'demo')
  await service.trust(ref, 'demo', { expectedHash: hash })
  let release!: () => void
  provider.readDocumentAsset.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(Buffer.from('late'))
      }),
  )
  const selection = { id: 'demo', expectedHash: hash }
  const pending = service.home(ref, selection)
  await vi.waitFor(() => expect(release).toBeDefined())
  service.remoteChanged(() => true, true)
  await expect(pending).rejects.toThrow()
  release()
  expect(await service.home(ref)).toBeNull()
  service.remoteChanged(() => true)
  expect(await service.home(ref, selection)).toBe('demo')
  expect(await service.home({ ...ref, endpointId: 'another' })).toBeNull()
  await service.dispose()
})
