import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexHostSessionChangedEvent } from '../../shared/codexhost-session'
import { computeSlotsContracts } from '../../shared/ipc/compute-slots-contract'
import { CodexHostConnectionStore } from './codexhost-connection-store'
import { CodexHostSessionService } from './codexhost-session-service'
import { CodexHostSessionStore } from './codexhost-session-store'
import { localPeer, networkKey } from './codexhost-route-lan'

vi.mock('./codexhost-route-lan', () => ({
  localPeer: vi.fn(),
  networkKey: vi.fn(),
  TrustRequired: class extends Error {},
}))
const relay = 'https://relay.example.com'
const spare = 'https://spare.example.com'
const lan = 'https://192.168.1.100'
const old = 'https://192.168.1.99'
const token = 'host-test-credential-example'
const allow = async () => true
const hello = (n: number) =>
  new TextEncoder().encode(
    JSON.stringify({ type: 'hello', cursor: { epoch: 'e', sequence: n } }) + '\n',
  )
describe('paired host routes', () => {
  let root: string,
    store: CodexHostConnectionStore,
    id: string,
    nodeId: string,
    service: CodexHostSessionService | undefined
  const reachable = new Set<string>()
  const requests: string[] = []
  const events: CodexHostSessionChangedEvent[] = []
  const manifest = vi.fn((origin: string): Response | Promise<Response> =>
    Response.json({ version: '0.55.0', hostname: origin, nodeId: 'paired' }),
  )
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>()
  let greeting: Uint8Array
  const add = (...addresses: string[]) =>
    store.routes.edit({ nodeId, action: 'add', addresses }, allow)
  const edit = () => store.routes.edit({ nodeId, action: 'check' }, allow)
  const wait = async () => {
    await vi.waitFor(() =>
      expect(store.addresses(id)?.some((a) => a.status === 'checking')).toBe(false),
    )
  }
  const watch = () => {
    const sessions = new CodexHostSessionStore(root)
    sessions.setChatEnabled(id, true)
    for (const name of ['A', 'B'])
      for (const key of ['1', '2'])
        sessions.upsert({
          id: name + key,
          machineId: id,
          workspacePath: '/' + name,
          title: 'work',
          harness: 'codex',
          createdAt: 1,
          updatedAt: 1,
        })
    service = new CodexHostSessionService({
      connections: store,
      routes: store.routes,
      store: sessions,
      emit: (e) => events.push(e),
    })
    service.watch([id, id])
    return sessions
  }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'studio-route-test-'))
    store = new CodexHostConnectionStore(root)
    id = store.add({ name: 'Desk', origin: relay, token, remoteNodeId: 'paired' }).id
    nodeId = 'codexhost:' + id
    reachable.clear()
    requests.length = 0
    events.length = 0
    streams.clear()
    greeting = hello(14)
    vi.mocked(networkKey).mockReturnValue('home')
    vi.mocked(localPeer).mockResolvedValue('en0/trusted')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, opts: RequestInit) => {
        const url = new URL(input)
        requests.push(input)
        if (!reachable.has(url.origin)) throw new Error('offline')
        if (url.pathname.endsWith('/manifest')) return manifest(url.origin)
        if (url.pathname.endsWith('/events'))
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streams.set(url.origin, controller)
                controller.enqueue(greeting)
              },
            }),
          )
        const method = JSON.parse(String(opts.body)).method
        if (method !== 'codexhost/harness/plugins/list') throw new Error('unexpected method')
        return Response.json({ result: { plugins: [] } })
      }),
    )
  })
  afterEach(() => {
    service?.dispose()
    service = undefined
    store.dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })

  it('saves batches offline, coalesces checks and loads the same card after restart', async () => {
    await add(spare, old)
    await wait()
    await add(lan)
    await wait()
    expect(store.get(id)?.routePending).toBe(true)
    expect(store.addresses(id)).toHaveLength(4)
    expect(statSync(join(root, 'codexhost', 'routes-' + id + '.json')).mode & 0o777).toBe(0o600)
    store.dispose()
    store = new CodexHostConnectionStore(root)
    requests.length = 0
    reachable.add(spare)
    reachable.add(lan)
    expect(store.list()).toHaveLength(1)
    expect(requests).toEqual([])
    await Promise.all([store.routes.ensure(id), store.routes.ensure(id)])
    expect(requests.map((r) => new URL(r).origin)).toEqual([old, lan, lan, lan])
    expect(store.get(id)).toMatchObject({ id, origin: lan, remoteNodeId: 'paired' })
    expect(JSON.stringify(store.addresses(id))).not.toContain(token)
    expect(store.primary(id)?.origin).toBe(relay)
    await expect(add(lan + '/')).rejects.toThrow('重复')
    expect(() => store.add({ origin: lan, name: 'Other', token })).toThrow('添加过')
  })

  it('hands off one live stream with the same cursor and retains two projects, four sessions and chat permissions', async () => {
    reachable.add(relay)
    const sessions = watch()
    const online = () => events.filter((e) => e.link === 'online' && e.sessionIds === 'all').length
    await vi.waitFor(() => expect(online()).toBe(1))
    const original = streams.get(relay)!
    reachable.add(lan)
    await add(spare, old, lan)
    await vi.waitFor(() => expect(online()).toBe(2))
    expect(original.desiredSize).toBe(0)
    expect(requests).toContain(lan + '/api/ch/v1/events?epoch=e&after=14')
    expect(events.some((e) => e.link === 'offline' || e.link === 'reconnecting')).toBe(false)
    expect(store.get(id)?.origin).toBe(lan)
    reachable.delete(lan)
    store.routes.networkChanged(id)
    await vi.waitFor(() => expect(online()).toBe(3))
    expect(store.get(id)?.origin).toBe(relay)
    reachable.add(lan)
    store.routes.networkChanged(id)
    await vi.waitFor(() => expect(online()).toBe(4))
    expect(store.get(id)?.origin).toBe(lan)
    expect(sessions.list(id, '/A').map((s) => s.id)).toEqual(['A1', 'A2'])
    expect(sessions.list(id, '/B').map((s) => s.id)).toEqual(['B1', 'B2'])
    expect(sessions.isChatEnabled(id)).toBe(true)
    expect(events.every((e) => e.machineId === id)).toBe(true)
    expect(requests.some((url) => url.includes('/chat'))).toBe(false)
  })

  it('wakes the original disconnected watch even when the old address rejects authentication', async () => {
    reachable.add(relay)
    manifest.mockImplementationOnce(() => new Response('', { status: 401 }))
    watch()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('auth-failed'))
    reachable.add(lan)
    await add(lan)
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    expect(store.get(id)?.origin).toBe(lan)
  })

  it('continues retrying when the old link stopped and the newly saved LAN is initially down', async () => {
    reachable.add(relay)
    manifest.mockImplementationOnce(() => new Response('', { status: 401 }))
    watch()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('auth-failed'))
    reachable.clear()
    await add(lan)
    await wait()
    expect(store.get(id)?.routePending).toBe(true)
    reachable.add(lan)
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'), { timeout: 2500 })
    expect(store.get(id)?.origin).toBe(lan)
    expect(requests.filter((url) => url.includes('/events'))).toHaveLength(1)
  })

  it('tries a healthy public route before reusing a LAN stream that just died', async () => {
    reachable.add(relay)
    reachable.add(lan)
    await add(lan)
    await wait()
    watch()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    streams.get(lan)!.close()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('reconnecting'))
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'), { timeout: 2500 })
    expect(store.get(id)?.origin).toBe(relay)
    store.routes.networkChanged(id)
    await vi.waitFor(() => expect(store.get(id)?.origin).toBe(lan))
  })

  it('does not replay overlapping changes or rewind the cursor during a live handover', async () => {
    reachable.add(relay)
    watch()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    const change = (origin: string, sequence: number) => {
      const frame = { type: 'changed', threadId: 'A1', cursor: { epoch: 'e', sequence } }
      streams.get(origin)!.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n'))
    }
    const count = () =>
      events.filter((e) => e.sessionIds !== 'all' && e.sessionIds.includes('A1')).length
    let finish!: (response: Response) => void
    reachable.add(lan)
    manifest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await add(lan)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    change(relay, 15)
    change(relay, 16)
    await vi.waitFor(() => expect(count()).toBe(2))
    finish(Response.json({ version: '0.55.0', hostname: lan, nodeId: 'paired' }))
    await wait()
    change(lan, 15)
    change(lan, 16)
    change(lan, 17)
    await vi.waitFor(() => expect(count()).toBeGreaterThan(2))
    expect(count()).toBe(3)
  })

  it('adopts a restarted Host at the same address and accepts its new low sequence', async () => {
    reachable.add(relay)
    watch()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    await add(lan)
    await wait()
    const original = streams.get(relay)!
    const online = () => events.filter((e) => e.link === 'online' && e.sessionIds === 'all')
    greeting = new TextEncoder().encode(
      '{"type":"hello","reset":true,"cursor":{"epoch":"new","sequence":1}}\n' +
        '{"type":"changed","threadId":"A1","cursor":{"epoch":"new","sequence":2}}\n',
    )
    store.routes.networkChanged(id)
    await vi.waitFor(() => expect(online()).toHaveLength(2))
    expect(online()[1].refreshFiles).toBe(true)
    expect(original.desiredSize).toBe(0)
    expect(events.at(-1)?.sessionIds).toEqual(['A1'])
    reachable.add(lan)
    store.routes.networkChanged(id)
    await vi.waitFor(() => expect(store.get(id)?.origin).toBe(lan))
    expect(requests).toContain(lan + '/api/ch/v1/events?epoch=new&after=2')
  })

  it('switches via the interface monitor, rediscovers LAN on the same network and stops when closed', async () => {
    vi.useFakeTimers()
    reachable.add(lan)
    reachable.add(relay)
    watch()
    await vi.advanceTimersByTimeAsync(1)
    await add(lan)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get(id)?.origin).toBe(lan)
    reachable.delete(lan)
    vi.mocked(networkKey).mockReturnValue('hotspot')
    await vi.advanceTimersByTimeAsync(3000)
    expect(store.get(id)?.origin).toBe(relay)
    vi.mocked(networkKey).mockReturnValue('home')
    await vi.advanceTimersByTimeAsync(3000)
    expect(store.get(id)?.origin).toBe(relay)
    reachable.add(lan)
    requests.length = 0
    await vi.advanceTimersByTimeAsync(34000)
    expect(store.get(id)?.origin).toBe(lan)
    expect(requests.map((url) => new URL(url).origin)).toEqual([lan, lan, lan])
    service!.watch([])
    requests.length = 0
    vi.mocked(networkKey).mockReturnValue('away')
    await vi.advanceTimersByTimeAsync(90000)
    expect(requests).toEqual([])
  })

  it('retains a healthy HTTP stream on recheck instead of refreshing every workspace again', async () => {
    const http = 'http://192.168.1.10:8000'
    reachable.add(http)
    watch()
    await add(http)
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    const first = streams.get(http)!
    await edit()
    await vi.waitFor(() => expect(streams.get(http)).not.toBe(first))
    expect(first.desiredSize).not.toBe(0)
    expect(streams.get(http)?.desiredSize).toBe(0)
    expect(events.filter((e) => e.link === 'online' && e.sessionIds === 'all')).toHaveLength(1)
  })

  it('keeps a rate limit that arrived while confirming the first extra address', async () => {
    reachable.add(relay)
    reachable.add(spare)
    let finish!: (response: Response) => void
    manifest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    watch()
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await store.routes.edit({ nodeId, action: 'add', addresses: [spare] }, async () => {
      finish(new Response('', { status: 429, headers: { 'retry-after': '120' } }))
      await vi.waitFor(() => expect(events.at(-1)?.rateLimited).toBe(true))
      return true
    })
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    expect(store.get(id)?.origin).toBe(spare)
    expect(requests.filter((url) => url.startsWith(relay))).toHaveLength(1)
    expect(store.addresses(id)?.find((a) => a.id === 'primary')?.status).toBe('limited')
  })

  it('quarantines a different computer, respects Retry-After and keeps fallback', async () => {
    reachable.add(lan)
    reachable.add(relay)
    reachable.add(spare)
    manifest
      .mockImplementationOnce(() =>
        Response.json({ version: '1', hostname: 'other', nodeId: 'other' }),
      )
      .mockImplementationOnce(
        () => new Response('', { status: 429, headers: { 'retry-after': '120' } }),
      )
    await add(spare, lan)
    await wait()
    expect(store.addresses(id)?.map((a) => a.status)).toEqual(['blocked', 'limited', 'selected'])
    expect(store.get(id)?.origin).toBe(spare)
    requests.length = 0
    await edit()
    await wait()
    expect(requests.every((url) => url.startsWith(spare))).toBe(true)
  })

  it('requires native approval and pins a trusted private peer before sending any bearer', async () => {
    const http = 'http://192.168.1.10:8000'
    reachable.add(http)
    await expect(
      store.routes.edit({ action: 'add', nodeId, addresses: [http] }, async () => false),
    ).rejects.toThrow('取消')
    expect(requests).toHaveLength(0)
    await add(http)
    await wait()
    expect(store.get(id)?.origin).toBe(http)
    requests.length = 0
    const route = store.get(id)!
    await route.checkPeer!(AbortSignal.timeout(2000))
    vi.mocked(localPeer).mockResolvedValue('en1/not-trusted')
    await expect(route.checkPeer!(AbortSignal.timeout(2000))).rejects.toThrow('设备发生变化')
    await edit()
    await wait()
    expect(store.addresses(id)?.[0].status).toBe('trust')
    expect(requests.some((url) => url.startsWith(http))).toBe(false)
    expect(store.get(id)?.routePending).toBe(true)
  })

  it('discards late probe results after removal and keeps the pairing with zero addresses', async () => {
    let finish!: (response: Response) => void
    reachable.add(lan)
    reachable.add(relay)
    manifest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await add(lan)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const addressId = store.addresses(id)![0].id
    await store.routes.edit({ nodeId, action: 'remove', addressId }, allow)
    await wait()
    finish(Response.json({ version: '1', hostname: 'stale', nodeId: 'paired' }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(store.get(id)?.origin).toBe(relay)
    await store.routes.edit({ nodeId, action: 'remove', addressId: 'primary' }, allow)
    expect(store.addresses(id)).toEqual([])
    expect(store.get(id)?.routePending).toBe(true)
    expect(store.list()[0].id).toBe(id)
    await add(lan)
    await wait()
    expect(store.get(id)?.origin).toBe(lan)
  })

  it('updates one address without replacing the original pairing and keeps secrets main-only', async () => {
    reachable.add(lan)
    await store.routes.edit({ nodeId, action: 'link', draftId: id }, allow, {
      kind: 'paste',
      text: lan + '/#token=' + token,
    })
    await wait()
    const next = 'updated-example-secret-12345'
    store.replaceConnection(id, { origin: lan, token: next, remoteNodeId: 'paired' })
    await vi.waitFor(() => expect(store.get(id)?.token).toEqual(next))
    expect(store.primary(id)?.origin).toEqual(relay)
    expect(store.addresses(id)).toHaveLength(2)
    expect(JSON.stringify(store.addresses(id))).not.toContain(next)
    store.remove(id)
    expect(store.list()).toEqual([])
    expect(() => statSync(join(root, 'codexhost', 'routes-' + id + '.json'))).toThrow()
  })

  it('keeps the public address live during LAN verification and drops a stale answer on network changes', async () => {
    reachable.add(relay)
    watch()
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    let finish!: (response: Response) => void
    reachable.add(lan)
    manifest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await add(lan)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(store.get(id)?.origin).toBe(relay)
    expect(streams.get(relay)?.desiredSize).not.toBe(0)
    reachable.delete(lan)
    store.routes.networkChanged(id)
    await wait()
    finish(Response.json({ version: '1', hostname: 'stale', nodeId: 'paired' }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(store.get(id)?.origin).toBe(relay)
    expect(events.filter((e) => e.link === 'online' && e.sessionIds === 'all')).toHaveLength(1)
  })

  it('requires an existing machine identifier before contacting an alternative', async () => {
    store.remove(id)
    id = store.add({ name: 'old pairing', origin: relay, token }).id
    nodeId = 'codexhost:' + id
    reachable.add(lan)
    await add(lan)
    await wait()
    expect(requests.every((url) => url.startsWith(relay))).toBe(true)
    expect(store.get(id)?.routePending).toBe(true)
    expect(store.addresses(id)?.[0].detail).toContain('原地址')
  })

  it('rejects unsafe origins and invalid IPC batches', async () => {
    await expect(add('http://public.example.com')).rejects.toThrow('https')
    await expect(add('http://127.0.0.1:2222')).rejects.toThrow('本机')
    await expect(add('https://public.example.com/#token=secret')).rejects.toThrow('令牌')
    expect(() =>
      computeSlotsContracts.editRoutes.parseArgs([{ nodeId, action: 'add', addresses: [] }]),
    ).toThrow()
    expect(requests).toHaveLength(0)
  })
})
