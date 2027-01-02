import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, symlink, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import { frontendFile, frontendInput, type FrontendInput } from '../../shared/ipc/project-frontends'
import type { RemoteStatus } from '../../shared/remote-protocol'
import type { FileService } from '../fs/file-service'
import { ProjectFiles } from '../fs/project-files'
import { ProjectChangeSet } from '../fs/project-change-set'
import { projectChangeIpcContracts } from '../fs/project-change-ipc'
import { ProjectFrontendsService } from './project-frontends-service'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))

const page = { kind: 'html', path: 'a.html', id: randomUUID() }
const manifest = JSON.stringify({ version: 1, entries: [page] })
const list = { action: 'list' } as const
function setup(binary = false) {
  const ref = remoteWorkspaceRef(
    { endpointId: 'computer', workspaceId: 'project', path: '/remote' },
    binary ? 'codexhost' : 'cclink',
  )
  const state = {
    generation: 1,
    account: 'a',
    online: true,
    agent: true,
    truncated: false,
    complete: true,
    raw: manifest as string | undefined,
  }
  const read = vi.fn(async () => state.raw)
  const provider = {
    getStatus: async () =>
      ({
        ref,
        state: state.online ? 'online' : 'offline',
        capabilities: {
          file: { tree: true, read: true, write: false },
          agent: { session: state.agent, stream: true },
        },
      }) as RemoteStatus,
    listFileTree: async ({ path }: { path?: string }) => {
      const child = (name: string, type: 'file' | 'directory') => ({
        path: path + '/' + name,
        id: name,
        name,
        type,
        modifiedByAgent: false,
      })
      const children =
        path === ref.path
          ? [child('.cclink-studio', 'directory'), child('a.html', 'file')]
          : state.raw === undefined
            ? []
            : [child('frontends.json', 'file')]
      return {
        success: true,
        truncated: state.truncated,
        tree: {
          type: 'directory' as const,
          path: path!,
          name: 'dir',
          id: 'dir',
          modifiedByAgent: false,
          children,
        },
      }
    },
    readFile: async ({ path }: { path: string }) => ({
      success: true,
      file: { path, content: (await read()) ?? '', complete: state.complete, totalLines: 1 },
    }),
    ...(binary
      ? {
          readDocumentAsset: async () => Buffer.from((await read()) ?? ''),
          stat: async () => ({ size: Buffer.byteLength(state.raw ?? ''), version: '1' }),
        }
      : {}),
  }
  const sources = new ProjectFiles({} as FileService, {
    provider: () => provider,
    activation: () => ({ ref, generation: state.generation }),
    accountId: () => state.account,
  })
  const service = new ProjectFrontendsService(sources)
  const send = (input: FrontendInput) =>
    service.request(ref, frontendInput.parse(input), () => true)
  return { ref, send, state, read, sources }
}
it.each([false, true])(
  'reads a complete remote manifest, distinguishing absence and failures (binary %s)',
  async (binary) => {
    const { state, send, read } = setup(binary)
    expect(await send(list)).toMatchObject({ entries: [page] })
    expect(read).toHaveBeenCalledTimes(binary ? 1 : 2)
    state.raw = undefined
    expect(await send(list)).toEqual({ entries: [], missing: [], revision: null })
    state.truncated = true
    expect(await send(list)).toMatchObject({ error: expect.stringContaining('上限') })
    state.truncated = false
    for (state.raw of ['', '{}', '{"version":1,"entries":[{}]}', ' '.repeat(524289)])
      expect(await send(list)).toHaveProperty('error')
    state.raw = manifest
    read.mockRejectedValueOnce(Error('读取远程文件超时'))
    expect(await send(list)).toEqual({ error: '读取远程文件超时' })
    state.agent = false
    expect(await send(list)).toHaveProperty('writeReason')
    state.online = false
    expect(await send(list)).toMatchObject({ error: expect.stringContaining('离线') })
  },
)
it('rejects incomplete and unstable text and late results after disconnect, account or activation change', async () => {
  const { send, read, state, sources } = setup()
  state.complete = false
  expect(await send(list)).toHaveProperty('error')
  state.complete = true
  read.mockResolvedValueOnce(manifest + ' ')
  expect(await send(list)).toHaveProperty('error')
  for (const invalidate of [
    () => sources.notify(() => true, true),
    () => (state.account = 'b'),
    () => state.generation++,
  ]) {
    read.mockImplementationOnce(async () => {
      invalidate()
      return manifest
    })
    expect(await send(list)).toHaveProperty('error')
  }
})

it('updates the manifest even when an old lock directory remains', async () => {
  const { send } = setup()
  const dir = await mkdtemp(join(tmpdir(), 'studio-frontends-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, frontendFile)
  const lock = path + '.lock'
  await mkdir(lock, { recursive: true })
  await writeFile(join(lock, 'owner'), 'old')
  await writeFile(path, manifest)
  const before = await send(list)
  if (!('entries' in before)) throw Error()
  const change = await send({ action: 'remove', id: page.id, revision: before.revision })
  if (!('plan' in change)) throw Error()
  const result = spawnSync('/bin/sh', ['-c', change.text.split('\n\n')[1]], { cwd: dir })
  expect(result.status).toBe(0)
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, entries: [] })
  expect(await readFile(join(lock, 'owner'), 'utf8')).toBe('old')
})

it('executes only the prepared delta, compares exact bytes and preserves concurrent edits', async () => {
  const { state, ref, sources, send } = setup()
  const dir = await mkdtemp(join(tmpdir(), 'studio-frontends-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, frontendFile)
  const changes = new ProjectChangeSet(dir, sources, () => null)
  const apply = (request: unknown) =>
    changes.apply(...projectChangeIpcContracts.apply.parseArgs([{ workspaceRef: ref, request }]))
  state.raw = undefined
  const prepare = async (input: FrontendInput) => {
    const result = await send(input)
    if (!('plan' in result)) throw Error(JSON.stringify(result))
    const { plan, text } = result
    const { scope, marker } = plan
    const cmd = text.split('\n\n')[1]
    const run = () => spawnSync('/bin/sh', ['-c', cmd], { cwd: dir })
    await apply({ op: 'prepare', plan })
    await apply({ op: 'report', scope, marker, state: 'sent', session: 'test' })
    await apply({ op: 'report', scope, marker, state: 'completed' })
    const verify = async () => (await apply({ op: 'verify', marker, scope })).status
    expect((await verify())?.state).toBe('completed')
    return { run, verify, text }
  }
  const reload = async () => {
    state.raw = await readFile(path, 'utf8')
    const result = await send(list)
    if (!('entries' in result)) throw Error()
    return result
  }
  const pin = await prepare({ action: 'registerHtml', paths: ['a.html'], revision: null })
  expect(pin.run().status).toBe(0)
  expect(pin.run().status).not.toBe(0)
  const a = await reload()
  expect((await pin.verify())?.state).toBe('verified')
  const id = a.entries[0].id
  const name = "demo ' $(echo unsafe)!"
  const rename = await prepare({
    action: 'update',
    id,
    entry: { kind: 'html', path: 'a.html', name },
    revision: a.revision,
  })
  expect(rename.run().status).toBe(0)
  const b = await reload()
  expect(b.entries[0].name).toBe(name)
  expect((await rename.verify())?.state).toBe('verified')
  expect(await send({ action: 'remove', id, revision: a.revision })).toMatchObject({
    error: expect.stringContaining('刷新'),
  })
  const add = await prepare({
    action: 'register',
    entry: { kind: 'url', url: 'https://example.org', name: '网址' },
    revision: b.revision,
  })
  expect(add.text).not.toContain('unsafe')
  expect(add.run().status).toBe(0)
  const c = await reload()
  expect((await add.verify())?.state).toBe('verified')
  const remove = await prepare({ action: 'remove', id, revision: c.revision })
  expect(remove.run().status).toBe(0)
  const d = await reload()
  expect(d.entries).toMatchObject([{ url: 'https://example.org/' }])
  expect((await remove.verify())?.state).toBe('verified')
  const conflict = await prepare({ action: 'remove', id: d.entries[0].id, revision: d.revision })
  await writeFile(path, manifest)
  expect(conflict.run().status).not.toBe(0)
  expect((await reload()).entries).toEqual([page])
  expect((await conflict.verify())?.checks[0].result).toBe('mismatch')
  await rm(join(dir, '.cclink-studio'), { recursive: true })
  await mkdir(join(dir, 'other'))
  await symlink(join(dir, 'other'), join(dir, '.cclink-studio'))
  expect(pin.run().status).not.toBe(0)
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('restores an uncertain frontend change for verification only, even with an empty manifest', async () => {
  const { ref, sources, state, send } = setup()
  const dir = await mkdtemp(join(tmpdir(), 'studio-frontend-receipt-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const open = () => new ProjectChangeSet(dir, sources, () => null)
  let changes = open()
  const apply = (request: unknown) =>
    changes.apply(...projectChangeIpcContracts.apply.parseArgs([{ workspaceRef: ref, request }]))
  const current = await send(list)
  if (!('entries' in current)) throw Error()
  const change = await send({ action: 'remove', revision: current.revision, id: page.id })
  if (!('plan' in change)) throw Error()
  const { marker, scope } = change.plan
  const prepare = { op: 'prepare', plan: change.plan }
  await apply(prepare)
  await apply({ op: 'report', scope, marker, state: 'sent', session: 'remote' })
  changes = open()
  expect((await apply({ op: 'pending', scope })).status?.state).toBe('unknown')
  await expect(apply(prepare)).rejects.toThrow('未重发')
  const verify = { op: 'verify', scope, marker }
  state.raw = undefined
  expect((await apply(verify)).status?.state).toBe('unknown')
  state.raw = JSON.stringify({ version: 1, entries: [] }, null, 2) + '\n'
  state.truncated = true
  expect((await apply(verify)).status?.checks[0].result).toBe('unknown')
  state.truncated = false
  expect((await apply(verify)).status?.state).toBe('verified')
  expect(await apply({ op: 'pending', scope })).toEqual({})
})
