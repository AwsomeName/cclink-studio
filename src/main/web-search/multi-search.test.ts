import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSearchService, DEFAULT_WEB_SEARCH_SETTINGS } from './web-search-service'
import { WebSearchToolModule } from '../mcp/modules/web-search'
import {
  DEFAULT_POLICY,
  SEARCH_IDS,
  type SearchProviderId,
  type SearchPolicy,
} from '../../shared/web-search/web-search-types'
import {
  providerActionSchema,
  webSearchSettingsInputSchema,
} from '../../shared/ipc/web-search-contract'

import { queryGlobalSource } from './query-global-source'

const url = 'https://example.org/article'
const row = { title: 'Article', url }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const mock = vi.fn(async (endpoint: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body))
  if (endpoint.includes('api.you.com')) {
    const search = body.params.name === 'you-search'
    const result = search
      ? { results: { web: [{ ...row, snippets: ['a'] }] } }
      : { output: { contents: { full_page: { markdown: 'example' } } } }
    return json({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
    })
  }
  if (endpoint.includes('feedcoopapi'))
    return json({
      Result: body.Url
        ? { Data: { StatusCode: 200, ContentText: 'ok' } }
        : { WebResults: [{ Title: '1', Url: url, Summary: 'summary' }] },
    })
  if (endpoint.includes('deepseek')) return json(body.url ? { content: 'abc' } : { results: [row] })
  if (endpoint.includes('exa.ai')) return json({ results: [{ ...row, text: 'ok' }] })
  return json({
    results: [{ ...row, raw_content: 'abc', content: 'excerpt' }],
    usage: { credits: 1 },
  })
})
const ctx = { agentBackend: 'codex' as const }
let dir: string, service: WebSearchService, tools: WebSearchToolModule
const keys = new Map<string, Record<string, string>>()
async function restart(live = false) {
  service = new WebSearchService({
    statePath: join(dir, 'state.json'),
    resolveAgentKey: () => null,
    resolveOwnKey: () => null,
    credentials: {
      resolveCredential: (id) => keys.get(id) ?? null,
      setCredential: async (v) => keys.set(v.id, v.fields),
      removeCredential: async (id) => keys.delete(id),
    },
    fetch: live ? fetch : (mock as unknown as typeof fetch),
  })
  service.useConnection(() => 'fixture-deepseek')
  await service.load()
  tools = new WebSearchToolModule(service)
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'multi-search-'))
  keys.clear()
  mock.mockClear()
  await restart()
})
afterEach(async () => {
  await service.flush()
  await rm(dir, { recursive: true, force: true })
})
const enable = async (id: SearchProviderId) => {
  if (id === 'deepseek')
    expect((await service.verify(DEFAULT_WEB_SEARCH_SETTINGS)).success).toBe(true)
  else await service.provider({ id, action: 'verify', key: 'fixture-' + id })
}
const save = (patch: Partial<SearchPolicy>, monthlyLimit = 2000) =>
  service.saveSettings({
    ...DEFAULT_WEB_SEARCH_SETTINGS,
    enabled: true,
    monthlyLimit,
    policy: { ...DEFAULT_POLICY, ...patch },
  })
const search = (choice = {}) => tools.execute('web_search', { query: 'MDN', ...choice }, ctx)

it('reports real attempts for a scheduled run including fallback and fetch, without query text', async () => {
  await enable('you')
  await enable('deepseek')
  await save({ strategy: 'priority', order: ['you', 'deepseek', 'tavily', 'exa', 'doubao'] })
  const observe = vi.fn()
  const policy = {
    origin: 'scheduled-task' as const,
    runId: 'run',
    taskId: 'task',
    taskRevision: 1,
    workspaceRoot: '/project',
    readRoots: [],
    allowedTools: ['web_search', 'web_fetch'],
  }
  expect(tools.isVisible({ ...ctx, scheduledTaskPolicy: policy })).toBe(false)
  let granted = true
  const context = {
    ...ctx,
    scheduledTaskPolicy: {
      ...policy,
      webSearch: { observe, isGranted: () => granted, blocked: vi.fn() },
    },
  }
  expect(tools.isVisible(context)).toBe(true)
  expect(tools.tools[0].description).toContain('you, deepseek')
  mock.mockClear()
  mock.mockResolvedValueOnce(json({}, 500))
  const result = await tools.execute('web_search', { query: 'MDN' }, context)
  expect(result).toMatchObject({ success: true })
  expect(observe.mock.calls).toEqual([
    ['you', 'used'],
    ['you', 'failed'],
    ['deepseek', 'used'],
    ['deepseek', 'succeeded'],
  ])
  expect(await tools.execute('web_fetch', { url, provider: 'deepseek' }, context)).toMatchObject({
    success: true,
  })
  expect(observe).toHaveBeenCalledTimes(6)
  granted = false
  expect(await tools.execute('web_search', { query: 'MDN' }, context)).toMatchObject({
    success: false,
  })
  expect(mock).toHaveBeenCalledTimes(3)
})

it('migrates existing DeepSeek use without enabling another connection or changing the cap', async () => {
  const month = service.getStatus().usage.month
  await writeFile(
    join(dir, 'state.json'),
    JSON.stringify({
      version: 1,
      settings: { ...DEFAULT_WEB_SEARCH_SETTINGS, enabled: true, monthlyLimit: 15 },
      usage: [{ month, search: 3, fetch: 2, failed: 1, bySource: {} }],
    }),
  )
  await restart()
  expect(
    service
      .getStatus()
      .providers.filter((r) => r.enabled)
      .map((r) => r.id),
  ).toEqual(['deepseek'])
  expect(await search()).toMatchObject({ provider: 'DeepSeek' })
  await enable('exa')
  await service.disableConnection()
  await restart()
  expect(await search()).toMatchObject({ provider: 'Exa' })
  expect(service.getStatus()).toMatchObject({
    monthlyLimit: 15,
    usage: {
      byProvider: { deepseek: { search: 4, fetch: 2, failed: 1 }, exa: { search: 2, fetch: 1 } },
    },
  })
})
it('verifies and persists each provider independently and keeps keys out of settings and tool output', async () => {
  for (const id of SEARCH_IDS) await enable(id)
  expect(mock).toHaveBeenCalledTimes(10)
  for (const [index, [endpoint, init]] of mock.mock.calls.entries()) {
    const id = SEARCH_IDS[Math.floor(index / 2)]
    expect(init.redirect).toBe('error')
    expect(JSON.stringify(init.headers)).toContain('fixture-' + id)
    expect(init.body).not.toContain('fixture-')
    if (endpoint.endsWith('exa.ai/contents'))
      expect(JSON.parse(String(init.body))).toMatchObject({
        urls: [expect.stringContaining('https://')],
        text: true,
      })
    if (id === 'you') expect(endpoint).toBe('https://api.you.com/mcp')
    if (id === 'tavily') expect(init.body).toContain('basic')
  }
  await save({ strategy: 'parallel' })
  await restart()
  expect(service.getStatus().providers.every((r) => r.enabled && r.verifiedAt)).toBe(true)
  expect(service.getStatus().usage.byProvider?.tavily?.credits).toBe(2)
  expect(await readFile(join(dir, 'state.json'), 'utf8')).not.toContain('fixture-')
  expect(JSON.stringify(service.getStatus())).not.toContain('fixture-')
  const out = await search({ count: 20 })
  expect(out).toMatchObject({
    strategy: 'parallel',
    resultCount: 1,
    results: [{ url, providers: [...SEARCH_IDS] }],
  })
  expect(JSON.stringify(out)).not.toContain('fixture-')
  expect(
    JSON.parse(
      String(
        mock.mock.calls
          .slice()
          .reverse()
          .find(([e]) => e.endsWith('exa.ai/search'))![1].body,
      ),
    ),
  ).toMatchObject({ type: 'lite', numResults: 10 })
})

it('pins keyless You to its endpoint, never silently replaces a failed key or an unavailable explicit choice', async () => {
  await service.provider({ id: 'you', action: 'verify', keyless: true })
  expect(mock.mock.calls[0][0]).toBe('https://api.you.com/mcp/free')
  expect(mock.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
  expect(Object.keys(JSON.parse(String(mock.mock.calls[1][1].body)).params.arguments)).toEqual([
    'url',
  ])
  await enable('exa')
  mock.mockResolvedValueOnce(json({ error: 'fixture-bad' }, 401))
  await expect(
    service.provider({ id: 'exa', action: 'verify', key: 'fixture-bad' }),
  ).rejects.toThrow('401')
  expect([...keys.values()][0].apiKey).toBe('fixture-exa')
  await service.provider({ id: 'exa', action: 'toggle', enabled: false })
  mock.mockClear()
  expect(await search({ strategy: 'single', providers: ['exa'] })).toMatchObject({
    success: false,
    code: 'MISSING_KEY',
  })
  expect(await search({ strategy: 'single', providers: ['bad'] })).toMatchObject({
    success: false,
    code: 'INVALID_INPUT',
  })
  expect(mock).not.toHaveBeenCalled()
  await service.provider({ id: 'exa', action: 'clear' })
  expect(keys.size).toBe(0)
  expect(service.getStatus().state).toBe('ready')
})

it('honors task selections without changing the default, rejects unauthorized caller and keeps the daily provider', async () => {
  for (const id of ['tavily', 'exa', 'deepseek'] as const) await enable(id)
  await save({ strategy: 'single', single: 'exa' })
  mock.mockClear()
  expect(await search({ strategy: 'priority', providers: ['tavily'] })).toMatchObject({
    provider: 'Tavily',
  })
  expect(await search()).toMatchObject({ provider: 'Exa' })
  await service.search({ query: 'daily' }, { source: 'techdaily' })
  expect(mock.mock.calls[2][0]).toContain('deepseek')
  const page = await tools.execute('web_fetch', { url, provider: 'tavily' }, ctx)
  expect(page).toMatchObject({ provider: 'Tavily', content: 'abc' })
  expect(mock).toHaveBeenCalledTimes(4)
  expect(await search({ suggestDefault: 'parallel' })).toMatchObject({
    kind: 'search_proposal',
    next: { strategy: 'parallel' },
  })
  expect(service.getStatus().policy.strategy).toBe('single')
  expect(
    await tools.execute(
      'web_search',
      { query: 'x', strategy: 'parallel' },
      { ...ctx, forceVisibleBrowser: true },
    ),
  ).toMatchObject({ success: false })
  expect(mock).toHaveBeenCalledTimes(4)
  await save({ strategy: 'agent' })
  expect(await search()).toMatchObject({ success: false, code: 'INVALID_INPUT' })
  expect(await search({ providers: ['exa', 'tavily'] })).toMatchObject({
    strategy: 'parallel',
    provider: 'Exa、Tavily',
  })
})

it('falls through failures in configured order, returns partial results, and reserves the last monthly call', async () => {
  await enable('exa')
  await enable('tavily')
  await save({ order: ['exa', 'tavily', 'deepseek', 'doubao', 'you'] })
  mock.mockClear()
  mock.mockResolvedValueOnce(json({}, 429))
  expect(await search()).toMatchObject({ provider: 'Exa、Tavily', resultCount: 1 })
  await save({ strategy: 'parallel' }, 7)
  expect(await search()).toMatchObject({
    resultCount: 1,
    attempts: [
      { provider: 'tavily', count: 1 },
      { provider: 'exa', error: expect.stringContaining('上限') },
    ],
  })
  expect(mock).toHaveBeenCalledTimes(3)
  expect(service.getStatus().state).toBe('limit-reached')
})

it.each(['priority', 'parallel'])(
  'reports incomplete %s searches when no service found results',
  async (strategy) => {
    await enable('tavily')
    await enable('exa')
    mock.mockResolvedValueOnce(json({ results: [] })).mockResolvedValueOnce(json({}, 429))
    expect(await search({ strategy })).toMatchObject({
      success: false,
      code: 'UPSTREAM',
      error: expect.stringContaining('429'),
    })
    mock.mockResolvedValueOnce(json({ results: [] })).mockResolvedValueOnce(json({ results: [] }))
    expect(await search({ strategy })).toMatchObject({ success: true, resultCount: 0 })
  },
)

it('keeps earlier page origins for repeated choices but drops them when the task changes providers', async () => {
  await enable('tavily')
  await enable('exa')
  const turn = { ...ctx, sessionEndSignal: new AbortController().signal }
  const ask = (query: string) =>
    tools.execute('web_search', { query, strategy: 'priority', providers: ['tavily', 'exa'] }, turn)
  mock
    .mockResolvedValueOnce(json({}, 429))
    .mockResolvedValueOnce(json({ results: [{ url: 'https://example.org/' }] }))
  expect(await ask('first')).toMatchObject({ results: [{ providers: ['exa'] }] })
  expect(await ask('second')).toMatchObject({ provider: 'Tavily' })
  const read = () => tools.execute('web_fetch', { url: 'https://example.org' }, turn)
  expect(await read()).toMatchObject({ provider: 'Exa' })
  await tools.execute(
    'web_search',
    { query: 'new', strategy: 'single', providers: ['tavily'] },
    turn,
  )
  expect(await read()).toMatchObject({ provider: 'Tavily' })
})

it('preserves the connection after credential removal fails, including after a restart', async () => {
  await enable('exa')
  const remove = vi.spyOn(keys, 'delete').mockImplementationOnce(() => {
    throw Error('read only')
  })
  try {
    await expect(service.provider({ action: 'clear', id: 'exa' })).rejects.toThrow('read only')
  } finally {
    remove.mockRestore()
  }
  expect(await search()).toMatchObject({ provider: 'Exa' })
  await restart()
  expect(await search()).toMatchObject({ provider: 'Exa' })
})

it('bounds simultaneous tasks and cancels pending providers', async () => {
  for (const id of SEARCH_IDS) await enable(id)
  await save({ strategy: 'parallel', concurrency: 2 })
  let active = 0,
    peak = 0
  const impl = mock.getMockImplementation()!
  mock.mockImplementation(async (endpoint, init) => {
    peak = Math.max(++active, peak)
    await new Promise((r) => setTimeout(r, 6))
    active--
    return impl(endpoint, init)
  })
  try {
    await Promise.all([search(), search()])
    expect(peak).toBe(2)
    mock.mockClear()
    const ac = new AbortController()
    const call = service.search({ query: 'q' }, { source: 'codex', signal: ac.signal })
    ac.abort()
    await expect(call).rejects.toMatchObject({ code: 'CANCELLED' })
    await new Promise((r) => setTimeout(r, 25))
    expect(mock).toHaveBeenCalledTimes(2)
    expect(service.activeRequests).toBe(0)
  } finally {
    mock.mockImplementation(impl)
  }
})

it('keeps overrides and hit origins in a single host turn and stops on revocation', async () => {
  await enable('tavily')
  await enable('exa')
  await save({ strategy: 'single', single: 'exa' })
  const ac = new AbortController()
  const turn = { ...ctx, sessionEndSignal: ac.signal }
  mock.mockClear()
  const ask = (params = {}) => tools.execute('web_search', { query: 'x', ...params }, turn)
  expect(await ask({ strategy: 'single', providers: ['tavily'] })).toMatchObject({
    provider: 'Tavily',
  })
  expect(await ask()).toMatchObject({ provider: 'Tavily' })
  expect(await tools.execute('web_fetch', { url }, turn)).toMatchObject({ provider: 'Tavily' })
  await service.provider({ action: 'toggle', id: 'tavily', enabled: false })
  expect(await ask()).toMatchObject({ success: false, code: 'MISSING_KEY' })
  expect(await tools.execute('web_fetch', { url }, turn)).toMatchObject({
    success: false,
    code: 'MISSING_KEY',
  })
  ac.abort()
  expect(await ask()).toMatchObject({ code: 'CANCELLED' })
  expect(mock).toHaveBeenCalledTimes(3)
  expect(
    await tools.execute(
      'web_search',
      { query: 'x' },
      { ...ctx, sessionEndSignal: new AbortController().signal },
    ),
  ).toMatchObject({ provider: 'Exa' })
})

it('rejects invalid policy, keys in ordinary settings, and non-You keyless use', () => {
  expect(
    providerActionSchema.safeParse({ id: 'exa', action: 'verify', keyless: true }).success,
  ).toBe(false)
  for (const patch of [{ order: Array(5).fill('exa') }, { concurrency: 7 }, { key: 'no' }])
    expect(
      webSearchSettingsInputSchema.safeParse({
        ...DEFAULT_WEB_SEARCH_SETTINGS,
        policy: { ...DEFAULT_POLICY, ...patch },
      }).success,
    ).toBe(false)
})
it.runIf(process.env.CCLINK_TEST_YOU_FREE === '1')(
  'searches and extracts a public page via the live keyless You.com MCP endpoint',
  async () => {
    await restart(true)
    await service.provider({ action: 'verify', id: 'you', keyless: true })
    await restart(true)
    expect(await search({ providers: ['you'] })).toMatchObject({
      success: true,
      provider: 'You.com',
      resultCount: expect.any(Number),
    })
    expect(
      await tools.execute('web_fetch', { url: 'https://example.com/', provider: 'you' }, ctx),
    ).toMatchObject({ success: true, title: 'Example Domain' })
  },
  125000,
)

it('counts global searches independently, selects just one service and enforces enabled state and quota', async () => {
  const query = (provider?: SearchProviderId) =>
    queryGlobalSource({ source: 'web', query: 'ESP32', provider }, () => service)
  await expect(query()).rejects.toThrow()
  await enable('exa')
  await enable('tavily')
  await save({ strategy: 'parallel' })
  mock.mockClear()
  expect(await query('exa')).toMatchObject([row])
  expect(mock).toHaveBeenCalledTimes(1)
  expect(mock.mock.calls[0][0]).toContain('exa.ai')
  expect(await query()).toMatchObject([row])
  expect(mock).toHaveBeenCalledTimes(2)
  expect(service.getStatus().usage.bySource['global-search']?.search).toBe(2)
  await expect(query('you')).rejects.toThrow()
  await save({ strategy: 'parallel' }, 1)
  await expect(query()).rejects.toThrow()
  expect(mock).toHaveBeenCalledTimes(2)
})
