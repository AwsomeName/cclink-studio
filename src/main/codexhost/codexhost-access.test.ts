import jsQR from 'jsqr'
import * as encoder from './codexhost-access-qr'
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

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  networkInterfaces: () => ({ en0: [{ address: '192.168.1.22', internal: false }] }),
}))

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
const qr = { ...copy, action: 'qr' } as const
const lanQr = { action: 'qr', route: 'lan', origin: 'http://192.168.1.22:4400' } as const
const lanOnly = { secret, networkUrls: [{ kind: 'lan', url: lanQr.origin }] }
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
      qr,
      enable,
      { action: 'enable', route: 'lan', restartConfirmed: true } as const,
    ]) {
      const status = await run(action)
      expect(status.qr).toBeUndefined()
      expect(status.routes?.relay).toBe('v2')
      expect(status.endpoints).toEqual([])
      expect(status.message).toContain('CodexHost')
    }
    expect(write).not.toHaveBeenCalled()
    expect(pair).not.toHaveBeenCalled()
  }
})

it('accepts only a route and bounded origin for qr', () => {
  const contract = computeSlotsContracts.localAccess
  expect(contract.parseArgs([qr])).toEqual([qr])
  expect(contract.parseArgs([lanQr])).toEqual([lanQr])
  for (const extra of [
    { token: secret },
    { text: origin },
    { size: 21 },
    { ecc: 'L' },
    { route: 'custom' },
    { origin: 'a'.repeat(257) },
  ])
    expect(() => contract.parseArgs([{ ...qr, ...extra }])).toThrow()
})

it('encodes the fresh secret on every click without copying, pairing or returning link text', async () => {
  const { run, read, write, pair } = mock()
  for (const token of [secret, secret + '._~-2']) {
    read.mockResolvedValueOnce({ ...active, secret: token })
    const result = await run(qr)
    expect(result.copied).toBeUndefined()
    expect(JSON.stringify(result)).not.toMatch(/fixture-remote-secret|#token=/)
    const { size, modules } = result.qr!
    const width = (size + 8) * 4
    const pixels = new Uint8ClampedArray(width * width * 4).fill(255)
    for (let y = 0; y < size * 4; y++) {
      for (let x = 0; x < size * 4; x++) {
        if (modules[Math.floor(y / 4) * size + Math.floor(x / 4)] !== '1') continue
        const pos = ((y + 16) * width + x + 16) * 4
        pixels.fill(0, pos, pos + 3)
      }
    }
    expect(jsQR(pixels, width, width)?.data).toBe(origin + '/#token=' + token)
  }
  expect(read).toHaveBeenCalledTimes(2)
  expect(write).not.toHaveBeenCalled()
  expect(pair).not.toHaveBeenCalled()
})

it('refuses forged, mismatched, stopped and disconnected qr targets', async () => {
  const { run, inspect, read } = mock()
  const forged = await run({ ...qr, origin: 'https://different.r.chost.dev' })
  const mismatched = await run({ ...qr, route: 'lan' })
  inspect.mockResolvedValueOnce({ launcher, web: undefined, conflict: false })
  const stopped = await run(qr)
  read.mockResolvedValueOnce({ ...active, relay: { ...relay, state: { status: 'offline' } } })
  const offline = await run(qr)
  for (const result of [forged, mismatched, stopped, offline]) {
    expect(result.qr).toBeUndefined()
    expect(result.message).toContain('入口已变化，未能生成二维码')
  }
  expect(stopped.state).toBe('idle')
  expect(offline.routes?.relay).toBe('offline')
})

it('allows only one LAN link read during relay setup and releases both locks', async () => {
  const { run, read, pair } = mock()
  read.mockResolvedValue(lanOnly)
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const original = pair.getMockImplementation()!
  pair.mockImplementationOnce(async () => {
    await pending
    return original()
  })
  const setup = run(enable)
  await vi.waitFor(() => expect(pair).toHaveBeenCalledOnce())
  expect(await run(qr)).toEqual({ state: 'busy' })
  const viewing = run(lanQr)
  expect(await run(lanQr)).toEqual({ state: 'busy' })
  expect(await run({ ...lanQr, action: 'copy' })).toEqual({ state: 'busy' })
  expect((await viewing).qr).toBeDefined()
  expect((await run({ ...lanQr, action: 'copy' })).copied).toBe(true)
  expect(await run(qr)).toEqual({ state: 'busy' })
  read.mockResolvedValue(active)
  finish()
  expect((await setup).routes?.relay).toBe('ready')
  expect((await run(qr)).qr).toBeDefined()
})

it('serializes qr with LAN setup, refresh and other link reads', async () => {
  for (const action of [
    qr,
    copy,
    { action: 'refresh' } as const,
    { action: 'enable', route: 'lan', restartConfirmed: true } as const,
  ]) {
    const { run } = mock()
    const pending = run(action)
    expect(await run(qr)).toEqual({ state: 'busy' })
    expect(await run(lanQr)).toEqual({ state: 'busy' })
    await pending
    expect((await run(qr)).qr).toBeDefined()
  }
})

it.each([true, false])('keeps LAN qr available with Relay v2 (live %s)', async (live) => {
  const { run, read, saved } = mock()
  read.mockResolvedValue({
    ...active,
    networkUrls: [...lanOnly.networkUrls, ...active.networkUrls],
    relay: live ? { ...relay, protocol: 'v2' } : relay,
  })
  if (!live) saved.mockResolvedValue({ relay: 'v2', lan: 'blocked' })
  expect((await run(qr)).qr).toBeUndefined()
  expect((await run(lanQr)).qr).toBeDefined()
})

it.each(['read', 'invalid token', 'dispose', 'untrusted', 'encode'])(
  'fails closed on %s without disclosing credentials',
  async (failure) => {
    const { run, read, trusted, store, write } = mock()
    const error = new Error(origin + '/#token=' + secret)
    read.mockImplementationOnce(async () => {
      if (failure === 'read') throw error
      if (failure === 'dispose') store.dispose()
      if (failure === 'untrusted') trusted.mockReturnValue(false)
      if (failure === 'invalid token') return { ...active, secret: 'chc_' + secret }
      return active
    })
    const encode = vi.spyOn(encoder, 'encodeAccessQr')
    try {
      if (failure === 'encode')
        encode.mockImplementationOnce(() => {
          throw error
        })
      const result = await run(qr)
      expect(result.state).toBe('unknown')
      expect(result.qr).toBeUndefined()
      expect(JSON.stringify(result)).not.toMatch(/fixture-remote-secret|#token=/)
      expect(write).not.toHaveBeenCalled()
      if (failure !== 'encode') expect(encode).not.toHaveBeenCalled()
    } finally {
      encode.mockRestore()
    }
  },
)
