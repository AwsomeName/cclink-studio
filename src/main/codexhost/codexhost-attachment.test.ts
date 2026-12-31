import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { isCodexHostAttachmentPath } from '../../shared/codexhost-workspace'
import { CodexHostClient } from './codexhost-client'
import { CodexHostRemoteProvider } from './codexhost-remote-provider'
import { RelayChannel, RelayHandshake } from './relay-v2-channel'
import { RelayV2Transport } from './relay-v2-transport'

vi.mock('electron', () => ({ shell: {} }))

const token = 'secret-token-never-returned-0000'
const connection = { id: 'mac', name: 'Mac', origin: 'http://127.0.0.1:4410', token, addedAt: 1 }
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'mac',
  workspaceId: '/w',
  path: '/w',
  label: 'w',
}
const bytes = Buffer.from([0, 255, 1, 2, 3])
const sha = createHash('sha256').update(bytes).digest('hex')
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const stored = (name: string, extra: object = {}) => ({
  ok: true,
  value: {
    receiptId: 'r',
    file: {
      attachmentId: 'web-file:' + sha + '/' + encodeURIComponent(name),
      name,
      bytes: bytes.length,
      ...extra,
    },
  },
})

function host(
  options: { upload?: () => Response; attachments?: number; folder?: boolean | string } = {},
) {
  const requests: { url: URL; init: RequestInit }[] = []
  const fetchImpl = vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input))
    requests.push({ url, init })
    if (url.pathname.endsWith('/manifest'))
      return reply({
        version: '0.55.0',
        hostname: 'mac',
        platform: 'darwin',
        homeDir: '/Users/me',
        capabilities: { attachments: options.attachments ?? 1, workspaceFiles: 1 },
        projects: [],
      })
    if (url.pathname.endsWith('/uploads')) return options.upload?.() ?? reply(stored('报告 1.pdf'))
    return options.folder === false
      ? reply({}, 400)
      : reply({
          path: typeof options.folder === 'string' ? options.folder : url.searchParams.get('path'),
          entries: [],
        })
  })
  const provider = new CodexHostRemoteProvider({
    connections: { list: () => [], get: () => connection },
    createClient: () =>
      new CodexHostClient({ ...connection, fetchImpl: fetchImpl as unknown as typeof fetch }),
  })
  return { provider, requests }
}

describe('files attached to a remote conversation', () => {
  it('uploads the exact bytes and returns the verified path on that computer', async () => {
    const { provider, requests } = host()
    const file = await provider.attachFile(ref, '报告 1.pdf', bytes)
    expect(file).toEqual({
      path: '/Users/me/.codexhost/web/attachments/files/' + sha + '/报告 1.pdf',
      name: '报告 1.pdf',
      bytes: 5,
    })
    expect(isCodexHostAttachmentPath(file.path)).toBe(true)
    const upload = requests.find((r) => r.url.pathname.endsWith('/uploads'))!
    expect(upload.url.searchParams.get('name')).toBe('报告 1.pdf')
    expect(upload.url.searchParams.get('scope')).toMatch(/^[0-9a-f-]{36}$/)
    expect(upload.url.href).not.toContain(token)
    expect(Buffer.from(upload.init.body as Uint8Array)).toEqual(bytes)
  })

  it.each([
    ['another file', stored('a', { attachmentId: 'web-file:' + 'b'.repeat(64) + '/a' })],
    ['a truncated file', stored('a', { bytes: 4 })],
    ['a path in the name', stored('../a')],
    ['no name', stored('')],
    ['a refusal', { ok: false, error: { code: 'x', message: 'no' } }],
  ])('refuses %s', async (_label, value) => {
    const { provider } = host({ upload: () => reply(value) })
    await expect(provider.attachFile(ref, 'a', bytes)).rejects.toThrow()
  })

  it('rejects a listing for another directory even when the upload receipt was valid', async () => {
    const { provider } = host({ folder: '/Users/me' })
    await expect(provider.attachFile(ref, '报告 1.pdf', bytes)).rejects.toThrow('无法确认')
  })

  it('explains an old Host and never returns an unverified location', async () => {
    const old = host({ attachments: 0 })
    await expect(old.provider.attachFile(ref, 'a', bytes)).rejects.toThrow('不支持接收文件')
    expect(old.requests.some((r) => r.url.pathname.endsWith('/uploads'))).toBe(false)
    await expect(
      host({ upload: () => reply({}, 404) }).provider.attachFile(ref, 'a', bytes),
    ).rejects.toThrow('不支持接收文件')
    await expect(host({ folder: false }).provider.attachFile(ref, 'a', bytes)).rejects.toThrow(
      '无法确认',
    )
  })
})

it('paces a file inside the relay channel and stops once it is cancelled', async () => {
  const a = Buffer.alloc(32, 3)
  const b = Buffer.alloc(32, 4)
  const accept = vi
    .spyOn(RelayHandshake.prototype, 'accept')
    .mockReturnValue(new RelayChannel(a, b, true))
  const peer = new RelayChannel(b, a, true)
  const frames: { kind: number; id: number; body: Buffer }[] = []
  let paired = false
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    terminate: vi.fn(),
    send: (packet: Buffer) => {
      if (!paired) return
      frames.push(peer.decode(packet))
      socket.bufferedAmount += packet.length
    },
    onmessage: (_event: { data: Buffer | string }) => {},
  }
  const { parseCodexHostConnection } = await import('./codexhost-connection-input')
  const parsed = parseCodexHostConnection({
    kind: 'paste',
    text:
      'https://app.chost.dev/#v=2&relay=https%3A%2F%2Fws.chost.dev&host=' +
      'a'.repeat(26) +
      '&key=' +
      Buffer.alloc(32, 73).toString('base64url'),
  })
  if (!parsed.ok) throw Error(parsed.message)
  const relay = new RelayV2Transport(
    parsed.origin,
    parsed.token,
    () => socket as unknown as WebSocket & { terminate(): void },
  )
  try {
    const data = Buffer.alloc(1024 * 1024 + 9, 7)
    const send = (signal?: AbortSignal) =>
      relay.fetch(parsed.origin + '/api/peer/v1/uploads', {
        method: 'POST',
        body: data as Uint8Array<ArrayBuffer>,
        signal,
      })
    const first = send()
    socket.onmessage({ data: '{"type":"paired"}' })
    paired = true
    socket.onmessage({ data: Buffer.of(2) })
    await vi.waitFor(() => expect(frames.length).toBeGreaterThan(5))
    expect(socket.bufferedAmount).toBeLessThan(700 * 1024)
    while (!frames.some((f) => f.kind === 18)) {
      socket.bufferedAmount = 0
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const sent = Buffer.concat(frames.filter((f) => f.kind === 17).map((f) => f.body))
    expect(sent.equals(data)).toBe(true)
    socket.onmessage({ data: peer.encode(19, 1, Buffer.from('{"status":200,"headers":{}}')) })
    expect((await first).status).toBe(200)

    frames.length = 0
    socket.bufferedAmount = 0
    const abort = new AbortController()
    const second = send(abort.signal)
    await vi.waitFor(() => expect(frames.length).toBeGreaterThan(5))
    abort.abort()
    await expect(second).rejects.toThrow()
    socket.bufferedAmount = 0
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(frames.at(-1)!.kind).toBe(22)
  } finally {
    relay.dispose()
    accept.mockRestore()
  }
})
