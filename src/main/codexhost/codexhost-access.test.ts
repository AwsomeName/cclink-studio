import { expect, it, vi } from 'vitest'
import {
  CodexHostAccess,
  accessEndpoints,
  pairArguments,
  type readWebAccess,
} from './codexhost-access'
import { computeSlotsContracts } from '../../shared/ipc/compute-slots-contract'
import { parseCodexHostConnection } from './codexhost-connection-input'
import type { AccessAction, RouteStates } from '../../shared/codexhost-access'

const launcher = {
  node: '/node',
  binary: '/bin/codexhost',
  cli: '/cli',
  runtime: '/host-runtime.mjs',
  version: '0.35.1',
}
const web = { pid: 41, runtime: '/web-server.mjs', version: launcher.version }
const origin = 'https://office.r.chost.dev'
const secret = 'fixture-remote-secret-123456'
const relay = {
  kind: 'official',
  enabled: true,
  officialHost: 'relay.chost.dev',
  state: { status: 'connected', url: origin + '/' },
}
const active = { secret, networkUrls: [{ kind: 'relay', url: origin + '/' }], relay }
const enable = { action: 'enable', route: 'relay' } as const
const copy = { action: 'copy', route: 'relay', origin } as const
function mock() {
  const inspect = vi.fn(async () => ({
    launcher,
    web: web as typeof web | undefined,
    conflict: false,
  }))
  const read = vi.fn(async (): ReturnType<typeof readWebAccess> => active)
  const pair = vi.fn(async () => ({
    ok: true as const,
    origin,
    originKind: 'https' as const,
    token: secret,
    fromPairJson: true,
    sourceFormat: 'pair-json' as const,
  }))
  const saved = vi.fn(async (): Promise<RouteStates> => ({ lan: 'off', relay: 'off' }))
  const store = new CodexHostAccess({ inspect, read, pair, saved }, 'darwin')
  const trusted = vi.fn(() => true)
  const write = vi.fn((_link: string) => true)
  const run = (input: AccessAction) => store.run(input, trusted, write)
  return { inspect, read, pair, saved, store, trusted, write, run }
}
it('does not accept arbitrary commands, routes, extra fields or unconfirmed LAN restart', () => {
  for (const input of [
    { ...enable, path: '/tmp/code' },
    { ...enable, restore: 'relay' },
    { action: 'enable', route: 'lan', restore: 'lan', restartConfirmed: true },
    { action: 'enable', route: 'lan' },
    { action: 'enable', route: 'custom' },
    { ...copy, token: secret },
    { action: 'reset' },
  ]) {
    expect(() => computeSlotsContracts.localAccess.parseArgs([input])).toThrow()
  }
  expect(
    computeSlotsContracts.localAccess.parseArgs([
      { action: 'enable', route: 'lan', restartConfirmed: true },
    ]),
  ).toHaveLength(1)
})
it('passive inspection never fetches a credential, starts the host or writes a link', async () => {
  const { run, read, write, pair } = mock()
  expect(await run({ action: 'inspect' })).toEqual({ state: 'unchecked' })
  expect(read).not.toHaveBeenCalled()
  expect(pair).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})
it('requires a live matching readback, then copies the current secret in the format accepted by Add Host', async () => {
  const { run, inspect, read, write, pair } = mock()
  inspect.mockResolvedValueOnce({ launcher, web: undefined, conflict: false })
  const result = await run(enable)
  expect(pair).toHaveBeenCalledOnce()
  expect(result).toEqual({
    state: 'ready',
    routes: { lan: 'off', relay: 'ready' },
    endpoints: [{ route: 'relay', origin }],
  })
  expect(write).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({ ...active, secret: secret + '2' })
  const copied = await run(copy)
  expect(copied.copied).toBe(true)
  expect(JSON.stringify(copied)).not.toContain(secret)
  expect(parseCodexHostConnection({ kind: 'paste', text: write.mock.calls[0]![0] })).toMatchObject({
    ok: true,
    origin,
    token: secret + '2',
  })
  expect(pair).toHaveBeenCalledOnce()
})
it('does not re-enable the same route or copy to an address provided by the renderer', async () => {
  const { run, write, pair } = mock()
  await run(enable)
  await run({ ...copy, origin: 'https://different.r.chost.dev' })
  expect(write).not.toHaveBeenCalled()
  expect(pair).not.toHaveBeenCalled()
})
it('cannot treat a custom, disconnected, public HTTP or loopback route as official or LAN', () => {
  for (const invalid of [
    { ...relay, kind: 'self-hosted' },
    { ...relay, enabled: false },
    { ...relay, state: { status: 'stopped' } },
    { ...relay, officialHost: 'bad.example' },
  ])
    expect(accessEndpoints({ ...active, relay: invalid })).toEqual([])
  for (const url of ['http://127.0.0.1:4400', 'https://bad.example', 'http://100.65.0.1:4400'])
    expect(accessEndpoints({ ...active, networkUrls: [{ kind: 'lan', url }] })).toEqual([])
})
it('rechecks a failed command once without rerunning it or leaking its output', async () => {
  const { run, inspect, pair, read } = mock()
  inspect.mockResolvedValueOnce({ launcher, web: undefined, conflict: false })
  pair.mockRejectedValueOnce(new Error(secret))
  read.mockRejectedValueOnce(new Error(secret))
  const value = await run(enable)
  expect(value.state).toBe('unknown')
  expect(JSON.stringify(value)).not.toContain(secret)
  expect(pair).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
})
it('calls the native launcher with `web pair` before the runtime paths', () => {
  const real = {
    ...launcher,
    runtime: '/pkg/app/host-runtime.mjs',
  }
  expect(pairArguments(real, 'relay')).toEqual([
    'web',
    'pair',
    '--node',
    '/node',
    '--host-runtime',
    '/pkg/app/host-runtime.mjs',
    '--web-runtime',
    '/pkg/app/web-server.mjs',
    '--relay',
    'relay.chost.dev',
    '--non-interactive',
    '--json',
  ])
  expect(pairArguments(real, 'lan')).toContain('--lan')
  expect(pairArguments(real, 'lan')).not.toContain('--relay')
})
it('keeps routes and the retry button when pairing started nothing', async () => {
  const { run, inspect, pair, read } = mock()
  inspect.mockResolvedValue({ launcher, web: undefined, conflict: false })
  pair.mockRejectedValueOnce(new Error(secret))
  const value = await run(enable)
  expect(value.state).toBe('idle')
  expect(value.routes).toEqual({ lan: 'off', relay: 'off' })
  expect(value.message).toContain('官方加密中转未能开启')
  expect(JSON.stringify(value)).not.toContain(secret)
  expect(read).not.toHaveBeenCalled()
})
it('blocks another operation, and a late reply cannot write after disposal', async () => {
  const { run, store, write, read } = mock()
  let resolve!: (value: typeof active) => void
  const pending = new Promise<typeof active>((accept) => {
    resolve = accept
  })
  read.mockReturnValueOnce(pending)
  const waiting = run(copy)
  expect(await run(enable)).toEqual({ state: 'busy' })
  store.dispose()
  resolve(active)
  expect((await waiting).state).toBe('unknown')
  expect(write).not.toHaveBeenCalled()
})
it('blocks restoring a conflicting network configuration', async () => {
  const { inspect, saved, pair, run } = mock()
  inspect.mockResolvedValueOnce({ launcher, web: undefined, conflict: false })
  saved.mockResolvedValueOnce({ relay: 'blocked', lan: 'off' })
  expect((await run(enable)).routes?.relay).toBe('blocked')
  expect(pair).not.toHaveBeenCalled()
})
it('rejects a changed token between pairing and readback, and never claims a failed clipboard write', async () => {
  const { inspect, run, write, read } = mock()
  inspect.mockResolvedValueOnce({ launcher, web: undefined, conflict: false })
  read.mockResolvedValueOnce({ ...active, secret: secret + '2' })
  expect((await run(enable)).state).toBe('unknown')
  write.mockReturnValueOnce(false)
  expect((await run(copy)).copied).toBeUndefined()
})

it('shows saved routes without starting a dormant service and refuses a later configuration change', async () => {
  const { inspect, run, pair, read, saved } = mock()
  inspect.mockResolvedValue({ launcher, web: undefined, conflict: false })
  saved
    .mockResolvedValueOnce({ lan: 'saved', relay: 'off' })
    .mockResolvedValueOnce({ lan: 'saved', relay: 'saved' })
  expect(await run({ action: 'inspect' })).toEqual({
    state: 'idle',
    routes: { lan: 'saved', relay: 'off' },
  })
  expect((await run({ action: 'enable', route: 'lan', restartConfirmed: true })).message).toContain(
    '恢复另一个入口',
  )
  expect(read).not.toHaveBeenCalled()
  expect(pair).not.toHaveBeenCalled()
})
it('keeps verified endpoints when another network interface is unsupported', () => {
  expect(
    accessEndpoints({
      ...active,
      networkUrls: [
        { kind: 'lan', url: 'http://203.0.113.7/' },
        ...active.networkUrls,
        ...active.networkUrls,
      ],
    }),
  ).toEqual([{ route: 'relay', origin }])
})
it('can enable the second route after explicit cold-start consent', async () => {
  const { run, inspect, pair, saved } = mock()
  inspect.mockResolvedValueOnce({ launcher, web: undefined, conflict: false })
  saved.mockResolvedValue({ lan: 'saved', relay: 'saved' })
  await run({ ...enable, restore: 'lan' })
  expect(pair).toHaveBeenCalledWith(launcher, 'relay', expect.any(AbortSignal))
})
it('keeps the working relay and its link after a failed LAN change', async () => {
  const { run, pair, write, saved } = mock()
  saved.mockResolvedValue({ relay: 'saved', lan: 'off' })
  pair.mockRejectedValueOnce(new Error(secret))
  const status = await run({ action: 'enable', route: 'lan', restartConfirmed: true })
  expect(pair).toHaveBeenCalledWith(launcher, 'lan', expect.any(AbortSignal))
  expect(status.routes).toEqual({ lan: 'off', relay: 'ready' })
  expect(status.message).toContain('局域网')
  expect(JSON.stringify(status)).not.toContain(secret)
  await run({ ...copy, route: 'lan' })
  expect(write).not.toHaveBeenCalled()
  expect((await run(copy)).copied).toBe(true)
})
it('distinguishes a disconnected relay and a LAN with no verified address', async () => {
  const { run, read, write } = mock()
  read.mockResolvedValue({
    secret,
    networkUrls: [],
    background: { lan: true },
    relay: { ...relay, state: { status: 'connecting' } },
  })
  expect((await run(copy)).routes).toEqual({ lan: 'offline', relay: 'connecting' })
  expect(write).not.toHaveBeenCalled()
})

it('requires confirmation before a LAN restart can restore a dormant relay on running Web', async () => {
  const { saved, read, pair, run } = mock()
  saved.mockResolvedValue({ lan: 'off', relay: 'saved' })
  read.mockResolvedValue({
    secret,
    networkUrls: [],
    background: { lan: false },
    relay: { ...relay, enabled: false, state: { status: 'off' } },
  })
  const start = { action: 'enable', route: 'lan', restartConfirmed: true } as const
  const status = await run(start)
  expect(status.routes).toEqual({ lan: 'off', relay: 'saved' })
  expect(status.message).toContain('恢复另一个入口')
  expect(pair).not.toHaveBeenCalled()
  await run({ ...start, restore: 'relay' })
  expect(pair).toHaveBeenCalledOnce()
})

it('leaves saved or running Relay v2 under CodexHost control, including a LAN restart', async () => {
  for (const live of [true, false]) {
    const { run, read, pair, saved, write } = mock()
    if (live) read.mockResolvedValue({ ...active, relay: { ...relay, protocol: 'v2' } })
    else saved.mockResolvedValue({ relay: 'v2', lan: 'blocked' })
    for (const action of [
      copy,
      enable,
      { action: 'enable', route: 'lan', restartConfirmed: true } as const,
    ]) {
      const status = await run(action)
      expect(status.routes?.relay).toBe('v2')
      expect(status.endpoints).toEqual([])
      expect(status.message).toContain('CodexHost')
    }
    expect(write).not.toHaveBeenCalled()
    expect(pair).not.toHaveBeenCalled()
  }
})
