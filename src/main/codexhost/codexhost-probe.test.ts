import { describe, expect, it, vi } from 'vitest'
import { CodexHostClient, CodexHostError } from './codexhost-client'
import { normalizeAccount, normalizeCodexAccount, probeCodexHost } from './codexhost-probe'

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
    await expect(
      make(async () =>
        json(400, {
          error: {
            code: -32603,
            message: 'CH is disconnected; reconnect before submitting an operation',
          },
        }),
      ).startScopeThread('/w/proj'),
    ).rejects.toMatchObject({ code: 'not-ready' })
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
  it.each([200, 400])('请求最新额度，旧版只在明确拒绝参数时回退一次（HTTP %i）', async (status) => {
    const calls: Record<string, unknown>[] = []
    const client = new CodexHostClient({
      origin: 'http://127.0.0.1:4410',
      token: TOKEN,
      fetchImpl: async (_url, init) => {
        if (!init?.body) return json(200, { hostname: 'mac', version: '1' })
        const { method, params } = JSON.parse(String(init.body))
        if (method === 'codexhost/account/list')
          return json(200, { result: { phase: 'ready', currentAccountId: 'current' } })
        if (
          method === 'codexhost/harness/accounts/list' ||
          method === 'codexhost/account/usage/inspect'
        ) {
          calls.push(params)
          if (params.refresh)
            return json(status, { error: { code: -32602, message: 'invalid params' } })
          return json(200, { result: { accounts: [], accountCredits: { usedPercent: 47 } } })
        }
        return json(200, { result: { plugins: [], status: 'ready' } })
      },
    })
    const snapshot = await probeCodexHost(client)
    expect(snapshot.errors).toEqual([])
    expect(snapshot.accounts[0].windows[0].usedPercent).toBe(47)
    expect(calls.filter((call) => !call.accountId)).toEqual([{ refresh: true }, {}])
    expect(calls.filter((call) => call.accountId)).toEqual([
      { accountId: 'current', refresh: true },
      { accountId: 'current' },
    ])
  })

  it('鉴权失败不回退重试', async () => {
    const { client } = fakeHost({})
    const call = vi.spyOn(client, 'call').mockRejectedValue(new CodexHostError('auth', '失效'))
    await probeCodexHost(client)
    expect(
      call.mock.calls.filter(([method]) => method === 'codexhost/harness/accounts/list'),
    ).toHaveLength(1)
  })

  it('汇总机器、运行时状态和账号额度，跳过用量插件', async () => {
    const { client, calls } = fakeHost({
      'codexhost/harness/plugins/list': () => ({
        plugins: [
          { id: 'codex-usage', name: 'Codex', kind: 'usage' },
          { id: 'antigravity', name: 'Antigravity CLI' },
          { id: 'claude-code', name: 'Claude Code' },
        ],
      }),
      // CodexHost loads the Codex login lazily: list is unavailable until refreshed.
      'codexhost/account/list': () => ({
        version: 2,
        currentAccountId: null,
        phase: 'unavailable',
        revision: 0,
        accounts: [],
      }),
      'codexhost/account/refresh': () => ({
        version: 2,
        currentAccountId: 'current',
        phase: 'ready',
        revision: 1,
        accounts: [
          {
            accountId: 'current',
            label: 'zhangsan@gmail.com',
            email: 'zhangsan@gmail.com',
            planType: 'prolite',
          },
        ],
      }),
      'codexhost/account/usage/inspect': (params) => ({
        accountId: params['accountId'],
        usage: { planSevenDayUsedPercent: 59 },
        accountCredits: {
          usedPercent: 59,
          resetsAt: '2026-12-10T08:01:31.000Z',
          periodType: 'seven_day',
        },
        freshness: 'live',
        observedAt: '2026-12-05T11:06:00.974Z',
      }),
      'codexhost/harness/inspect': (params) =>
        params['harnessId'] === 'antigravity' || params['harnessId'] === 'codex'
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
      { harnessId: 'codex', name: 'Codex', status: 'ready' },
      { harnessId: 'antigravity', name: 'Antigravity CLI', status: 'ready' },
      {
        harnessId: 'claude-code',
        name: 'Claude Code',
        status: 'not-installed',
        detail: '远端 CodexHost 找不到 claude 命令，请检查被控端的 CLI 路径',
      },
    ])
    expect(snapshot.accounts[0]).toEqual({
      harnessId: 'codex',
      harnessName: 'Codex',
      email: 'zhangsan@gmail.com',
      label: 'zhangsan@gmail.com',
      plan: 'prolite',
      windows: [
        {
          label: '额度',
          periodType: 'seven_day',
          usedPercent: 59,
          resetsAt: '2026-12-10T08:01:31.000Z',
        },
      ],
    })
    expect(snapshot.accounts[1].windows).toEqual([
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
      calls
        .filter((call) => call.rpc)
        .every((call) => /^codexhost\/(harness|account)\//.test(call.rpc ?? '')),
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
    expect(snapshot.runtimes.map((runtime) => runtime.harnessId)).toEqual(['codex', 'pi'])
    expect(snapshot.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ step: 'accounts', code: 'incompatible' }),
        expect.objectContaining({ step: 'codex-account', code: 'incompatible' }),
      ]),
    )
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

describe('normalizeCodexAccount', () => {
  it('旧版 Host 没有 accountCredits 时，用 usage 里的 5 小时、7 天字段兜底', () => {
    expect(
      normalizeCodexAccount(
        { email: 'a@b.com', planType: 'plus' },
        { usage: { planFiveHourUsedPercent: 12, planFiveHourResetsAtUnix: 1796889691 } },
      ).windows,
    ).toEqual([
      {
        label: '5 小时',
        periodType: 'five_hour',
        usedPercent: 12,
        resetsAt: new Date(1796889691000).toISOString(),
      },
    ])
  })

  it('没有任何额度字段时窗口为空，不编造', () => {
    expect(normalizeCodexAccount({}, { usage: null }).windows).toEqual([])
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
