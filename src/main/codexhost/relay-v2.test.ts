import { afterEach, describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseCodexHostConnection } from './codexhost-connection-input'
import { CodexHostConnectionStore } from './codexhost-connection-store'
import { CodexHostSlotAdapter } from './codexhost-slot-adapter'
import { CodexHostClient } from './codexhost-client'
import { readRelayRoute } from './relay-v2-link'
import { RelayChannel, RelayHandshake } from './relay-v2-channel'
import { RelayV2Transport } from './relay-v2-transport'

const token = Buffer.alloc(32, 73).toString('base64url')
const id = 'a'.repeat(26)
const base = 'https://app.chost.dev/#'
const link = base + 'v=2&relay=https%3A%2F%2Fws.chost.dev&host=' + id + '&key=' + token
const compact =
  base + '2.' + Buffer.concat([Buffer.alloc(16), Buffer.alloc(32, 73)]).toString('base64url')
const input = (text: string) => ({ kind: 'paste' as const, text })
function parse(text: string) {
  const result = parseCodexHostConnection(input(text))
  if (!result.ok) throw new Error(result.message)
  return result
}
const origin = parse(link).origin
const legacy = {
  name: 'Old',
  origin: 'https://office.r.chost.dev',
  token: 'old'.repeat(12),
  remoteNodeId: 'old',
}
const roots: string[] = []
function temp() {
  const root = mkdtempSync(join(tmpdir(), 'studio-relay-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
describe('Relay v2 login links', () => {
  it('normalizes compact, long and pinned forms offline', () => {
    expect(parse(compact)).toEqual(parse(link))
    expect(parse(link.replace('https%3A%2F%2F', 'https://'))).toEqual(parse(link))
    expect(readRelayRoute(origin)).toEqual({ relay: 'https://ws.chost.dev', hostId: id, pin: null })
    expect(origin).not.toContain(token)
    const pinned = parse(compact + '&r=private.example:8443/ch&p=' + 'K'.repeat(43))
    expect(readRelayRoute(pinned.origin)).toEqual({
      relay: 'https://private.example:8443/ch',
      hostId: id,
      pin: 'K'.repeat(43),
    })
    expect(parse(compact.replace('app.chost.dev', 'private.example/ch')).origin).toBe(
      parse(compact + '&r=private.example/ch').origin,
    )
  })
  it('refuses ambiguous fields, invalid endpoints and truncated input without echoing secrets', () => {
    for (const text of [
      compact.slice(0, -1),
      link.replace('https%3A', 'http%3A'),
      link + '&key=other',
      link + '&token=other',
      link.replace(id, 'invalid'),
      link.replace('ws.chost.dev', '127.0.0.1'),
      compact + '&r=example.com&r=second',
      link + '&pin=bad',
      link.replace('https://app', 'http://app'),
      link + '\n' + compact,
    ]) {
      const result = parseCodexHostConnection(input(text))
      expect(result.ok).toBe(false)
      expect(JSON.stringify(result)).not.toContain(token)
    }
    expect(parseCodexHostConnection({ kind: 'manual', origin, token }).ok).toBe(false)
  })
})
describe('Relay v2 machine identity', () => {
  it('keeps v1 untouched, isolates hosts on the same relay and survives restart', async () => {
    const root = temp()
    const store = new CodexHostConnectionStore(root)
    const adapter = new CodexHostSlotAdapter(store)
    store.add(legacy)
    const file = join(root, 'codexhost', 'connections.json')
    const before = readFileSync(file)
    for (const i of [0, 1]) {
      const host = Buffer.alloc(16, i)
      const text = base + '2.' + Buffer.concat([host, Buffer.alloc(32, 73)]).toString('base64url')
      const manifest = { nodeId: 'node' + i, hostname: 'Mac', version: '0.53', platform: 'darwin' }
      expect(adapter.preview(input(text))).toMatchObject({
        ok: true,
        existing: null,
        originKind: 'relay-v2',
      })
      expect((await adapter.add({ connection: input(text) }, undefined, manifest)).status).toBe(
        'saved',
      )
      expect((await adapter.add({ connection: input(text) }, undefined, manifest)).status).toBe(
        'duplicate',
      )
    }
    expect(readFileSync(file)).toEqual(before)
    expect(statSync(join(root, 'codexhost', 'connections-relay-v2.json')).mode & 0o777).toBe(0o600)
    const restored = new CodexHostConnectionStore(root)
    expect(restored.list()).toHaveLength(3)
    expect(JSON.stringify(restored.list())).not.toContain(token)
    const first = restored.list()[1].id
    const transport = restored.get(first)!.relayTransport!
    expect(transport).toBe(restored.get(first)!.relayTransport)
    expect(transport).not.toBe(restored.get(restored.list()[2].id)!.relayTransport)
    restored.remove(first)
    await expect(transport.fetch(origin + '/api/ch/v1/events')).rejects.toMatchObject({
      reason: 'closed',
    })
    expect(readFileSync(file)).toEqual(before)
    restored.dispose()
    await adapter.dispose()
  })
  it('requires matching verified identity, refuses busy switches and preserves the same ID in either direction', () => {
    const busy = vi.fn(() => false)
    const store = new CodexHostConnectionStore(temp(), undefined, busy)
    const card = store.add(legacy)
    const next = { origin, token, remoteNodeId: 'old' }
    expect(() => store.replaceConnection(card.id, { ...next, remoteNodeId: 'other' })).toThrow(
      /身份/,
    )
    busy.mockReturnValueOnce(true)
    expect(() => store.replaceConnection(card.id, next)).toThrow(/审批/)
    expect(store.get(card.id)).toMatchObject(legacy)
    store.replaceConnection(card.id, next)
    expect(store.list()).toEqual([{ ...card, originKind: 'relay-v2', origin }])
    store.replaceConnection(card.id, legacy)
    expect(store.list()).toEqual([card])
  })
  it.each(['device', 'card', 'corrupt'])(
    'isolates only the affected records after downgrade (%s)',
    (scenario) => {
      const root = temp()
      const store = new CodexHostConnectionStore(root)
      const direct = store.add(legacy)
      const relay = store.add({ name: 'Relay', origin, token, remoteNodeId: 'second' })
      const other = store.add({
        name: 'Other',
        origin: parse(compact + '&r=custom.example').origin,
        token,
        remoteNodeId: 'third',
      })
      const dir = join(root, 'codexhost')
      const file = join(dir, 'connections.json')
      const v2 = join(dir, 'connections-relay-v2.json')
      const old = JSON.parse(readFileSync(file, 'utf8'))
      if (scenario === 'corrupt') {
        writeFileSync(v2, '{')
      } else {
        old.connections.push({
          ...old.connections[0],
          name: 'Downgrade',
          origin: 'https://other.r.chost.dev',
          id: scenario === 'card' ? relay.id : '82049b75-ace0-4b7e-bdaa-140fcb9c33b3',
          remoteNodeId: scenario === 'card' ? 'unrelated' : 'second',
        })
        writeFileSync(file, JSON.stringify(old))
      }
      const before = readFileSync(file)
      const restored = new CodexHostConnectionStore(root)
      expect(restored.get(relay.id)).toBeNull()
      expect(restored.get(direct.id)).toMatchObject(legacy)
      const backup = readdirSync(dir).find((name) =>
        name.startsWith('connections-relay-v2.json.invalid-'),
      )!
      expect(statSync(join(dir, backup)).mode & 0o777).toBe(0o600)
      if (scenario !== 'card') expect(readFileSync(file)).toEqual(before)
      if (scenario === 'device') {
        const added = old.connections[1]
        expect(restored.findByRemoteNodeId('second')?.id).toBe(added.id)
        expect(restored.remove(added.id)).toBe(true)
      }
      const expected = scenario === 'corrupt' ? [direct] : [direct, other]
      expect(new CodexHostConnectionStore(root).list()).toEqual(expected)
      expect(restored.rename(direct.id, 'New').name).toBe('New')
    },
  )

  it('restores the old connection if a switch was interrupted', () => {
    const root = temp()
    const store = new CodexHostConnectionStore(root)
    const card = store.add(legacy)
    const old = readFileSync(join(root, 'codexhost', 'connections.json'))
    store.replaceConnection(card.id, { origin, token, remoteNodeId: 'old' })
    writeFileSync(join(root, 'codexhost', 'connection-switch.json'), old, { mode: 0o600 })
    expect(new CodexHostConnectionStore(root).list()).toEqual([card])
  })
})
describe('Relay v2 authenticated channel', () => {
  it('checks server authentication, sequence and integrity', () => {
    const hs = new RelayHandshake(id, token)
    expect(hs.hello()).toHaveLength(114)
    expect(() => hs.accept(Buffer.alloc(132))).toThrow()
    const a = Buffer.alloc(32, 1),
      b = Buffer.alloc(32, 2)
    const sender = new RelayChannel(a, b, true),
      receiver = new RelayChannel(b, a, true)
    const data = sender.encode(20, 7, Buffer.from('chunk'))
    const altered = Buffer.from(data)
    altered[15] ^= 1
    expect(() => receiver.decode(altered)).toThrow()
    expect(receiver.decode(data)).toEqual({ kind: 20, id: 7, body: Buffer.from('chunk') })
    expect(() => receiver.decode(data)).toThrow()
  })
  it('does not send a bearer to an entry URL, even when the tunnel is missing', () => {
    expect(() => new CodexHostClient({ origin, token })).toThrow(/Relay v2/)
  })
  it('aborts the last pending handshake, and never replays a write', async () => {
    const mock = { terminate: vi.fn(), send: vi.fn(), onclose: (_event: { code: number }) => {} }
    const connect = vi.fn(() => mock as unknown as WebSocket & { terminate(): void })
    const relayTransport = new RelayV2Transport(origin, token, connect)
    const client = new CodexHostClient({ origin, token, relayTransport })
    const controller = new AbortController()
    const pending = client.manifest({ signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(mock.terminate).toHaveBeenCalledTimes(1)
    const call = client.call('thread/list')
    mock.onclose({ code: 4401 })
    await expect(call).rejects.toMatchObject({ code: 'auth' })
    expect(connect).toHaveBeenCalledTimes(2)
    expect(mock.send).not.toHaveBeenCalled()
    relayTransport.dispose()
  })
})

it('uses the official catalog only for an unpaired official connection, without disclosing credentials or replaying writes', async () => {
  const catalog = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      version: 1,
      nodes: [
        { url: 'https://ws.chost.dev', tier: 'official' },
        { url: 'https://external.example', tier: 'official' },
        { url: 'https://hk-1.n.chost.dev', tier: 'official', healthy: true },
      ],
    }),
  )
  try {
    for (const route of [
      parse(compact + '&p=' + 'p'.repeat(43)).origin,
      parse(compact + '&r=custom.example').origin,
      origin,
    ]) {
      const socket = {
        terminate: vi.fn(),
        send: vi.fn(),
        onclose: (_event: { code: number }) => {},
      }
      const connect = vi.fn(
        (_url: string) => socket as unknown as WebSocket & { terminate(): void },
      )
      const transport = new RelayV2Transport(route, token, connect)
      const pending = transport.fetch(route + '/api/ch/v1/rpc', { method: 'POST', body: '{}' })
      socket.onclose({ code: 4404 })
      if (route === origin) {
        await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2))
        expect(connect.mock.calls[1][0]).toBe('wss://hk-1.n.chost.dev/v2/connect/' + id)
        expect(catalog).toHaveBeenCalledTimes(1)
        expect(catalog.mock.calls[0][0]).toBe('https://app.chost.dev/v2/nodes.json')
        expect(JSON.stringify(catalog.mock.calls)).not.toContain(token)
        socket.onclose({ code: 4404 })
      } else expect(catalog).not.toHaveBeenCalled()
      await expect(pending).rejects.toMatchObject({ reason: 'offline' })
      expect(socket.send).not.toHaveBeenCalled()
      transport.dispose()
    }
  } finally {
    catalog.mockRestore()
  }
})

it('multiplexes a manifest, RPC and incremental NDJSON on one socket, and resets only the cancelled stream', async () => {
  const a = Buffer.alloc(32, 1),
    b = Buffer.alloc(32, 2)
  const accept = vi
    .spyOn(RelayHandshake.prototype, 'accept')
    .mockReturnValue(new RelayChannel(a, b, true))
  const peer = new RelayChannel(b, a, true)
  const sent: Buffer[] = []
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    terminate: vi.fn(),
    send: (p: Buffer) => sent.push(p),
    onmessage: (_event: { data: Buffer | string }) => {},
  }
  const connect = vi.fn(() => socket as unknown as WebSocket & { terminate(): void })
  const relayTransport = new RelayV2Transport(origin, token, connect)
  const client = new CodexHostClient({ origin, token, relayTransport })
  const push = (kind: number, stream: number, body = '') =>
    socket.onmessage({ data: peer.encode(kind, stream, Buffer.from(body)) })
  try {
    const ctrl = new AbortController()
    const events = client.openEvents({ epoch: 'abc', sequence: 3 }, ctrl.signal)
    const manifest = client.manifest()
    const rpc = client.call('thread/list')
    expect(connect).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(0)
    socket.onmessage({ data: '{"type":"paired"}' })
    expect(sent.shift()!.length).toBe(114)
    socket.onmessage({ data: Buffer.of(2) })
    const requests = sent.splice(0).map((packet) => peer.decode(packet))
    expect(requests.map((f) => f.kind)).toEqual([16, 16, 16, 17, 18])
    expect(requests.slice(0, 3).map((f) => JSON.parse(f.body.toString()).path)).toEqual([
      '/api/ch/v1/events?epoch=abc&after=3',
      '/api/peer/v1/manifest',
      '/api/ch/v1/rpc',
    ])
    expect(JSON.parse(requests[3].body.toString()).method).toBe('thread/list')
    const malformed = client.manifest()
    push(19, 4, JSON.stringify({ status: 200, headers: { 'bad header': 'invalid' } }))
    await expect(malformed).rejects.toMatchObject({ code: 'protocol' })
    const unavailable = client.manifest()
    push(19, 5, '{"status":503}')
    await expect(unavailable).rejects.toMatchObject({ code: 'not-ready' })
    expect(
      sent
        .splice(0)
        .map((p) => peer.decode(p))
        .filter((f) => f.kind === 22)
        .map((f) => f.id),
    ).toEqual([4, 5])
    for (const stream of [2, 1, 3]) push(19, stream, '{"status":200,"headers":{}}')
    push(20, 1, '{"sequence":4}\n')
    const reader = (await events).getReader()
    expect((await reader.read()).value?.toString()).toContain('sequence')
    ctrl.abort()
    await expect(reader.read()).rejects.toThrow()
    expect(
      sent
        .map((p) => peer.decode(p))
        .filter((f) => f.kind === 22)
        .map((f) => f.id),
    ).toEqual([1])
    push(20, 3, '{"result":{"data":[]}}')
    push(21, 3)
    push(20, 2, '{"hostname":"Mac","nodeId":"mac","version":"0.53.0"}')
    push(21, 2)
    expect(await rpc).toEqual({ data: [] })
    expect(await manifest).toMatchObject({ nodeId: 'mac' })
  } finally {
    relayTransport.dispose()
    accept.mockRestore()
  }
  expect(socket.terminate).toHaveBeenCalledOnce()
})

it('reports backpressure when a slow consumer fills the stream highWaterMark', async () => {
  const a = Buffer.alloc(32, 3),
    b = Buffer.alloc(32, 4)
  const accept = vi
    .spyOn(RelayHandshake.prototype, 'accept')
    .mockReturnValue(new RelayChannel(a, b, true))
  const peer = new RelayChannel(b, a, true)
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    terminate: vi.fn(),
    send: vi.fn(),
    onmessage: (_event: { data: Buffer | string }) => {},
  }
  const relayTransport = new RelayV2Transport(
    origin,
    token,
    () => socket as unknown as WebSocket & { terminate(): void },
  )
  const client = new CodexHostClient({ origin, token, relayTransport })
  try {
    const events = client.openEvents(undefined, new AbortController().signal)
    socket.onmessage({ data: '{"type":"paired"}' })
    socket.onmessage({ data: Buffer.of(2) })
    socket.onmessage({
      data: peer.encode(19, 1, Buffer.from('{"status":200,"headers":{}}')),
    })
    const stream = await events
    // Exceed the 4 MiB highWaterMark without reading from the stream.
    const chunk = Buffer.alloc(1024 * 1024, 97)
    for (let i = 0; i < 5; i++) socket.onmessage({ data: peer.encode(20, 1, chunk) })
    const reader = stream.getReader()
    let caught: unknown
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) break
      }
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ name: 'Error', reason: 'backpressure' })
  } finally {
    relayTransport.dispose()
    accept.mockRestore()
  }
})
