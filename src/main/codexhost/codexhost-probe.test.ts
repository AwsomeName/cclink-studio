import { describe, expect, it, vi } from 'vitest'
import { CodexHostClient, CodexHostError } from './codexhost-client'
import { normalizeAccount, probeCodexHost } from './codexhost-probe'

const TOKEN = 't'.repeat(32)

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function fakeHost(handlers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const calls: Array<{ url: string; method?: string; auth?: string; rpc?: string }> = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    const body = init?.body
      ? (JSON.parse(String(init.body)) as { method: string; params: Record<string, unknown> })
      : undefined
    calls.push({
      url,
      method: init?.method,
      auth: headers.get('Authorization') ?? undefined,
      rpc: body?.method,
    })
    if (url.endsWith('/api/peer/v1/manifest')) {
      return json(200, {
        version: '0.34.0',
        hostname: 'study-mac',
        platform: 'darwin',
        nodeId: 'node-1',
        epoch: 'e',
      })
    }
    const handler = body ? handlers[body.method] : undefined
    if (!handler) return json(200, { error: { code: -32601, message: 'Method not found' } })
    return json(200, { result: handler(body!.params) })
  })
  return {
    client: new CodexHostClient({ origin: 'http://127.0.0.1:4310', token: TOKEN, fetchImpl }),
    calls,
  }
}

describe('CodexHostClient', () => {
  it('拒绝白名单以外的方法，不发出请求', async () => {
    const { client, calls } = fakeHost({})
    await expect(client.call('thread/start' as never)).rejects.toMatchObject({ code: 'protocol' })
    expect(calls).toHaveLength(0)
  })

  it('把 401、404、503 和网络错误映射为明确错误码', async () => {
    const make = (response: () => Promise<Response>) =>
      new CodexHostClient({
        origin: 'http://127.0.0.1:1',
        token: TOKEN,
        fetchImpl: vi.fn(response),
      })
    await expect(make(async () => json(401, {})).manifest()).rejects.toMatchObject({ code: 'auth' })
    await expect(make(async () => json(404, {})).manifest()).rejects.toMatchObject({
      code: 'incompatible',
    })
    await expect(make(async () => json(503, {})).manifest()).rejects.toMatchObject({
      code: 'not-ready',
    })
    await expect(
      make(async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
      }).manifest(),
    ).rejects.toMatchObject({
      code: 'unreachable',
      message: expect.stringContaining('ECONNREFUSED'),
    })
  })

  it('-32601 视为版本不兼容', async () => {
    const { client } = fakeHost({})
    await expect(client.call('codexhost/harness/accounts/list')).rejects.toBeInstanceOf(
      CodexHostError,
    )
    await expect(client.call('codexhost/harness/accounts/list')).rejects.toMatchObject({
      code: 'incompatible',
    })
  })
})

describe('probeCodexHost', () => {
  it('汇总机器、运行时状态和账号额度，跳过用量插件', async () => {
    const { client, calls } = fakeHost({
      'codexhost/harness/plugins/list': () => ({
        plugins: [
          { id: 'codex-usage', name: 'Codex', kind: 'usage' },
          { id: 'antigravity', name: 'Antigravity CLI' },
          { id: 'claude-code', name: 'Claude Code' },
        ],
      }),
      'codexhost/harness/inspect': (params) =>
        params['harnessId'] === 'antigravity'
          ? { status: 'ready', catalog: {}, capabilities: {} }
          : {
              status: 'notInstalled',
              error: { code: 'x', message: 'claude not found', retryable: false },
            },
      'codexhost/harness/accounts/list': () => ({
        accounts: [
          {
            harnessId: 'antigravity',
            harnessName: 'Antigravity CLI',
            credits: {
              label: 'Gemini Models · 5-hour window',
              scope: { id: 'g', label: 'Gemini Models' },
              usedPercent: 8,
              resetsAt: '2026-12-04T16:39:19Z',
              periodType: 'five_hour',
              productUsage: [
                {
                  product: 'Gemini Models · Weekly window',
                  periodType: 'weekly',
                  usagePercent: 9,
                  resetsAt: '2026-12-10T07:24:44Z',
                },
                {
                  product: 'Claude and GPT models · 5-hour window',
                  periodType: 'five_hour',
                  usagePercent: 0,
                  resetsAt: '1970-01-01T00:00:00Z',
                },
              ],
            },
          },
        ],
      }),
    })

    const snapshot = await probeCodexHost(client, { now: () => 1000 })

    expect(snapshot.errors).toEqual([])
    expect(snapshot.observedAt).toBe(1000)
    expect(snapshot.machine).toEqual({
      version: '0.34.0',
      hostname: 'study-mac',
      platform: 'darwin',
      nodeId: 'node-1',
    })
    expect(snapshot.runtimes).toEqual([
      { harnessId: 'antigravity', name: 'Antigravity CLI', status: 'ready' },
      { harnessId: 'claude-code', name: 'Claude Code', status: 'not-installed' },
    ])
    expect(snapshot.accounts[0].windows).toEqual([
      {
        label: 'Gemini Models · 5-hour window',
        scope: 'Gemini Models',
        periodType: 'five_hour',
        usedPercent: 8,
        resetsAt: '2026-12-04T16:39:19.000Z',
      },
      {
        label: 'Gemini Models · Weekly window',
        periodType: 'weekly',
        usedPercent: 9,
        resetsAt: '2026-12-10T07:24:44.000Z',
      },
      {
        label: 'Claude and GPT models · 5-hour window',
        periodType: 'five_hour',
        usedPercent: 0,
        resetsAt: null,
      },
    ])
    expect(calls.every((call) => call.auth === `Bearer ${TOKEN}`)).toBe(true)
    expect(
      calls.filter((call) => call.rpc).every((call) => call.rpc?.startsWith('codexhost/harness/')),
    ).toBe(true)
  })

  it('令牌失效时只报一次错误，不继续调用', async () => {
    const fetchImpl = vi.fn(async () => json(401, {}))
    const client = new CodexHostClient({ origin: 'http://127.0.0.1:4310', token: TOKEN, fetchImpl })
    const snapshot = await probeCodexHost(client)
    expect(snapshot.errors).toEqual([
      { step: 'manifest', code: 'auth', message: '访问令牌无效或已被重新生成' },
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('账号接口失败时保留已拿到的运行时', async () => {
    const { client } = fakeHost({
      'codexhost/harness/plugins/list': () => ({ plugins: [{ id: 'pi', name: 'Pi' }] }),
      'codexhost/harness/inspect': () => ({ status: 'ready' }),
    })
    const snapshot = await probeCodexHost(client)
    expect(snapshot.runtimes).toHaveLength(1)
    expect(snapshot.errors).toEqual([
      expect.objectContaining({ step: 'accounts', code: 'incompatible' }),
    ])
  })
})

describe('取消', () => {
  it('外部取消报 cancelled，不当作超时，也不继续调用', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    )
    const client = new CodexHostClient({ origin: 'http://127.0.0.1:4310', token: TOKEN, fetchImpl })
    const pending = probeCodexHost(client, { signal: controller.signal })
    controller.abort()
    const snapshot = await pending
    expect(snapshot.errors).toEqual([{ step: 'manifest', code: 'cancelled', message: '已取消' }])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

describe('normalizeAccount', () => {
  it('缺失或越界的百分比记为未知，不补 0；保留余额', () => {
    expect(
      normalizeAccount({
        harnessId: 'deepseek-harness',
        email: 'me@example.com',
        plan: 'Pro',
        credits: { usedPercent: 140, periodType: 'mystery' },
        balance: { amount: 12.5, currency: 'CNY' },
      }),
    ).toEqual({
      harnessId: 'deepseek-harness',
      harnessName: 'deepseek-harness',
      email: 'me@example.com',
      plan: 'Pro',
      windows: [{ label: '额度', periodType: 'unknown', usedPercent: null, resetsAt: null }],
      balance: { amount: 12.5, currency: 'CNY' },
    })
    expect(normalizeAccount({})).toBeNull()
  })
})
