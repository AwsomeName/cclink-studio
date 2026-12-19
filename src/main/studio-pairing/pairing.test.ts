import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, symlink, rm, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StudioPairing } from './pairing'
import { withStudioDevices } from './client'
import { CodexHostRemoteProvider } from '../codexhost/codexhost-remote-provider'

// Both peers run here. Exercise real multicast and TLS without relying on the
// runner's default route or sending test discovery probes onto the physical LAN.
vi.mock('node:dgram', async (importOriginal) => {
  const dgram = await importOriginal<typeof import('node:dgram')>()
  return {
    ...dgram,
    createSocket(...args: Parameters<typeof dgram.createSocket>) {
      const socket = dgram.createSocket(...args)
      const joinGroup = socket.addMembership.bind(socket)
      socket.addMembership = (group, iface) => joinGroup(group, iface ?? '127.0.0.1')
      socket.once('listening', () => socket.setMulticastInterface('127.0.0.1'))
      return socket
    },
  }
})

vi.mock('../codexhost/codexhost-local-discovery', () => ({
  discoverLocalCodexHost: async () => ({ origin: 'http://127.0.0.1:9999' }),
  readLocalCodexHostToken: async () => ({
    origin: 'http://127.0.0.1:9999',
    token: 'isolated-test-credential',
  }),
}))

const instances: StudioPairing[] = []
let dir: string
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const service of instances.splice(0)) service.dispose()
  if (dir) await rm(dir, { force: true, recursive: true })
})
const run = (s: StudioPairing, input: Parameters<StudioPairing['run']>[0]) =>
  s.run(
    input,
    async () => join(dir, 'Desktop'),
    () => {},
  )
function service(name: string) {
  const s = new StudioPairing(join(dir, name), () => {})
  instances.push(s)
  return s
}
it('pairs over LAN, fences reads, reconnects using saved identities, and revokes', async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-pair-'))
  const folder = join(dir, 'Desktop')
  await mkdir(join(folder, 'demo'), { recursive: true })
  await mkdir(join(folder, 'empty'))
  await writeFile(join(folder, 'demo', 'README.md'), 'hello studio')
  await writeFile(join(dir, 'private.txt'), 'private')
  await symlink(join(dir, 'private.txt'), join(folder, 'leak'))
  await symlink(dir, join(folder, 'alias'))
  let air = service('host'),
    pro = service('client')
  await run(air, { action: 'invite' })
  const code = air.state().invite?.code
  expect(!!code).toBe(true)
  await run(pro, { action: 'connect', code: code! })
  expect(!!pro.state().pending, pro.state().message).toBe(true)
  expect(air.state().pending?.match === pro.state().pending?.match).toBe(true)
  const id = air.state().pending!.id
  await expect(run(air, { action: 'approve', id, remember: true })).rejects.toThrow()
  await run(air, { action: 'choose' })
  await run(air, { action: 'approve', id, remember: true })
  expect(pro.state().devices[0]?.online).toBe(true)
  expect(air.state().invite).toBeUndefined()
  const root = pro.state().devices[0]!.root
  const provider = new CodexHostRemoteProvider(
    withStudioDevices({ get: () => null, list: () => [] }, pro),
  )
  expect((await provider.directories(id, root, 1)).children).toEqual(['demo', 'empty'])
  expect((await provider.prepareOpen(id, root + '/empty', 1)).ok).toBe(true)
  expect((await provider.prepareOpen(id, root + '/demo', 1)).ok).toBe(true)
  const read = (path: string) =>
    pro.rpc(id, 'file', { scope: root, path, method: 'workspaceFiles/read' })
  for (const path of ['leak', 'alias/private.txt', '../private.txt', '/etc/passwd'])
    await expect(read(path)).rejects.toThrow()
  expect(await read('demo/README.md')).toMatchObject({ text: 'hello studio' })
  await expect(pro.rpc(id, 'ai', { method: 'thread/start' })).rejects.toThrow()
  await run(pro, { action: 'askAI', id })
  expect(air.state().devices[0]?.ai).toBe('requested')
  await run(air, { action: 'denyAI', id })
  expect(pro.state().devices[0]?.ai).toBe('off')
  const local = vi.fn(async (url: string, options: RequestInit) => {
    if (url.endsWith('/manifest')) return Response.json({ version: '1', hostname: 'Test' })
    const { method, params } = JSON.parse(String(options.body))
    if (method === 'thread/start')
      return Response.json({ result: { thread: { id: 'granted', cwd: params.cwd } } })
    if (method === 'turn/start') return Response.json({ result: { turn: { id: 'turn' } } })
    throw new Error('Unexpected method')
  })
  vi.stubGlobal('fetch', local)
  await run(pro, { action: 'askAI', id })
  await run(air, { action: 'allowAI', id })
  expect(pro.state().devices[0]?.ai).toBe('enabled')
  const ai = (method: string, params: unknown) => pro.rpc(id, 'ai', { method, params })
  await expect(ai('thread/start', { cwd: dir })).rejects.toThrow()
  await expect(ai('snapshot', { threadId: 'foreign' })).rejects.toThrow()
  await expect(ai('thread/start', { cwd: root + '/demo' })).resolves.toMatchObject({
    thread: { id: 'granted' },
  })
  const turn = {
    threadId: 'granted',
    clientUserMessageId: 'test-message',
    input: [{ type: 'text', text: 'test' }],
  }
  await expect(ai('turn/start', turn)).resolves.toMatchObject({ turn: { id: 'turn' } })
  await run(air, { action: 'denyAI', id })
  await expect(ai('turn/start', turn)).rejects.toThrow()
  expect(local).toHaveBeenCalledTimes(3)
  expect(await read('demo/README.md')).toMatchObject({ text: 'hello studio' })
  for (const file of ['devices', 'identity']) {
    const path = join(dir, 'host', 'studio-pairing', file + '.json')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('code')
  }
  air.dispose()
  pro.dispose()
  await new Promise((resolve) => setTimeout(resolve, 100))
  air = service('host')
  pro = service('client')
  await run(pro, { action: 'reconnect', id })
  expect(await read('demo/README.md')).toMatchObject({ text: 'hello studio' })
  await run(air, { action: 'remove', id })
  await expect.poll(() => pro.state().devices.length).toBe(0)
  await expect(read('demo/README.md')).rejects.toThrow()
}, 30000)

it('invalidates rejected and expired codes and drops one-time grants on disconnect', async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-pair-once-'))
  await mkdir(join(dir, 'Desktop'))
  const air = service('air'),
    pro = service('pro')
  await run(air, { action: 'invite' })
  const initial = air.state().invite!
  const wrong = String((Number(initial.code) + 1) % 1000000).padStart(6, '0')
  await run(pro, { action: 'connect', code: wrong })
  expect(air.state().pending).toBeUndefined()
  expect(pro.state().devices).toHaveLength(0)
  await run(pro, { action: 'connect', code: initial.code })
  expect(air.state().pending, pro.state().message).toBeDefined()
  const stale = air.state().pending!.id
  await run(air, { action: 'cancel' })
  await expect.poll(() => Boolean(pro.state().pending)).toBe(false)
  await run(air, { action: 'invite' })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000)
  try {
    expect(air.state().invite).toBeUndefined()
  } finally {
    clock.mockRestore()
  }
  await run(air, { action: 'invite' })
  const code = air.state().invite!.code
  await run(pro, { action: 'connect', code })
  const id = air.state().pending!.id
  await run(air, { action: 'choose' })
  await expect(run(air, { action: 'approve', id: stale, remember: true })).rejects.toThrow()
  await run(air, { action: 'approve', id, remember: false })
  await expect(run(air, { action: 'approve', id, remember: true })).rejects.toThrow()
  expect(pro.state().devices[0]?.remember).toBe(false)
  await run(pro, { action: 'remove', id })
  await expect.poll(() => air.state().devices.length).toBe(0)
  await expect(stat(join(dir, 'air', 'studio-pairing', 'devices.json'))).rejects.toThrow()
}, 30000)
