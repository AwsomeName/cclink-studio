import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSearchError } from '../web-search/providers'
import { TechDailyStore } from './techdaily-store'
import { TechDailyService } from './techdaily-service'

let root: string
let data: string
let services: TechDailyService[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'techdaily-space-'))
  data = await mkdtemp(join(tmpdir(), 'techdaily-data-'))
})
afterEach(async () => {
  for (const s of services) s.close()
  services = []
  await rm(root, { recursive: true, force: true })
  await rm(data, { recursive: true, force: true })
})

const WORDS = `enabled: true
search_provider: web_search
daily_call_limit: 80
domains:
  - id: model_cap
    name: 模型能力
    queries: {zh: ["大模型 发布"], en: ["LLM release"]}
  - id: corp
    name: 科技巨头动态
    match: ["OpenAI"]
    queries: {zh: [], en: ["OpenAI Anthropic Google"]}
`

function make(
  search: (input: { query: string }) => Promise<unknown[]>,
  extra: Partial<ConstructorParameters<typeof TechDailyService>[0]> = {},
) {
  const credentials = new Map<string, Record<string, string>>()
  const service = new TechDailyService({
    dataDirectory: data,
    personalRoot: () => root,
    webSearch: {
      search: async (input, options) => {
        options.consumeRequest?.()
        return (await search(input)) as never
      },
      readiness: () => ({ ready: true }),
    },
    credentials: {
      resolve: (id) => credentials.get(id) ?? null,
      set: async (id, fields) => void credentials.set(id, fields),
      remove: async (id) => void credentials.delete(id),
    },
    credentialId: 'extension:searxng:default',
    timezone: async () => 'Asia/Shanghai',
    now: () => new Date('2026-11-25T02:00:00Z'),
    ...extra,
  })
  services.push(service)
  return { service, credentials }
}

const hit = (title: string, url: string, date: string | null = null) => ({
  title,
  url,
  snippet: '',
  summary: '',
  date,
})

describe('TechDailyService', () => {
  it('protects the confirmed trial revision, honors unlimited runs', async () => {
    const input = { workspacePath: root }
    const file = join(root, '科技日报/设置.yaml')
    const search = vi.fn(async () => [])
    const { service } = make(search)
    expect(await service.getStatus(input)).toMatchObject({ provider: 'web_search' })
    await mkdir(join(root, '科技日报'))
    await writeFile(file, WORDS.replace('80', '0'))
    const { revision } = await service.getSettings(input)
    expect(await service.collect({ ...input, revision })).toMatchObject({ upstreamRequests: 3 })
    await writeFile(file, WORDS.replace('80', '1'))
    await expect(service.collect({ ...input, revision })).rejects.toThrow('重新读取')
    expect(search).toHaveBeenCalledTimes(3)
    expect(await service.collect(input)).toMatchObject({ upstreamRequests: 1 })
    expect(await service.getStatus(input)).toMatchObject({ callsToday: 4 })
  })

  it('keeps historical calls and candidates after reopening a legacy SQLite store', async () => {
    const path = join(data, 'techdaily.sqlite')
    const day = '2026-11-25'
    const url = 'https://example.com/article'
    const legacy = new TechDailyStore(path)
    try {
      legacy.addCall(day, 'deepseek')
      legacy.upsertArticles(
        [
          {
            key: url,
            url,
            normalizedUrl: url,
            title: '旧文章',
            content: '摘要',
            date: day,
            domain: 'model_cap',
            lang: 'zh',
            queries: ['大模型'],
            engines: [],
          },
        ],
        'deepseek',
        day,
      )
    } finally {
      legacy.close()
    }
    const store = new TechDailyStore(path)
    try {
      store.addCall(day, 'web_search')
      expect(store.callsOn(day)).toBe(2)
      expect(store.candidates(day, '2026-11-24')).toMatchObject([{ title: '旧文章', url }])
    } finally {
      store.close()
    }
    const { service } = make(async () => [])
    const status = await service.getStatus({ workspacePath: root })
    expect(status).toMatchObject({ provider: 'web_search', callsToday: 2 })
    expect(Object.keys(status.providers).sort()).toEqual(['searxng', 'web_search'])
  })

  it('continues after one unauthorized channel and an empty alternative, stops on route-wide failure', async () => {
    await mkdir(join(root, '科技日报'))
    await writeFile(join(root, '科技日报/设置.yaml'), WORDS)
    const search = vi
      .fn()
      .mockRejectedValueOnce(new WebSearchError('UPSTREAM', 'partial', 401, undefined, false))
      .mockRejectedValueOnce(new WebSearchError('UPSTREAM', 'all failed', 403))
    const { service } = make(search)
    expect(await service.collect({ workspacePath: root })).toMatchObject({
      upstreamRequests: 2,
      stoppedReason: 'all failed',
    })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('only serves My Space', async () => {
    const { service } = make(async () => [])
    await expect(service.getSettings({ workspacePath: '/elsewhere' })).rejects.toThrow(/我的空间/)
  })

  it('collects every query, filters, merges across domains and upserts idempotently', async () => {
    await mkdir(join(root, '科技日报'))
    await writeFile(join(root, '科技日报/设置.yaml'), WORDS)
    const search = vi.fn(async ({ query }: { query: string }) => {
      if (query === '大模型 发布')
        return [
          hit('大模型 发布潮', 'https://a.com/2026/11-24/1.html'),
          hit('百科', 'https://baike.baidu.com/item/x'),
        ]
      if (query === 'LLM release')
        return [hit('New LLM release by OpenAI', 'https://b.com/n?utm_source=x', '2026-11-24')]
      return [
        hit('OpenAI ships', 'https://b.com/n', '2026-11-24'),
        hit('OpenAI undated', 'https://d.com/x'),
        hit('Old OpenAI news', 'https://c.com/2026/10-01/x'),
      ]
    })
    const { service } = make(search)
    const first = await service.collect({ workspacePath: root })
    expect(search).toHaveBeenCalledTimes(3)
    expect(first).toMatchObject({
      requests: 3,
      articles: 2,
      dated: 2,
      inserted: 2,
      updated: 0,
      mergedAcrossDomains: 1,
    })
    expect(first.domains.find((d) => d.id === 'model_cap')).toMatchObject({
      raw: 3,
      denied: 1,
      kept: 2,
    })
    expect(first.domains.find((d) => d.id === 'corp')).toMatchObject({
      stale: 1,
      guarded: 1,
      kept: 0,
    })

    const second = await service.collect({ workspacePath: root })
    expect(second).toMatchObject({ inserted: 0, updated: 2 })
    const status = await service.getStatus({ workspacePath: root })
    expect(status).toMatchObject({
      ready: true,
      callsToday: 6,
      provider: 'web_search',
      providers: {
        web_search: { ready: true },
        searxng: { ready: false, reason: 'SearXNG 服务地址未配置' },
      },
    })
  })

  it('stops at the per-run cap and on a provider failure that would repeat', async () => {
    await mkdir(join(root, '科技日报'))
    await writeFile(
      join(root, '科技日报/设置.yaml'),
      WORDS.replace('daily_call_limit: 80', 'daily_call_limit: 2'),
    )
    const capped = await make(async ({ query }: { query: string }) => [
      hit(`${query} 新进展`, `https://a.com/2026/11-24/${encodeURIComponent(query)}`),
    ]).service.collect({ workspacePath: root })
    expect(capped.requests).toBe(2)
    // Results already found in the domain where the cap hit are kept, not dropped.
    expect(capped).toMatchObject({ articles: 2, inserted: 2 })
    expect(capped.domains.map((d) => d.id)).toEqual(['model_cap'])
    expect(capped.stoppedReason).toMatch(/上限 2/)

    const failing = await make(async () => {
      throw new WebSearchError('LIMIT_REACHED', 'monthly cap')
    }).service.collect({ workspacePath: root })
    expect(failing).toMatchObject({ requests: 1, failedRequests: 1 })
    expect(failing.stoppedReason).toBe('monthly cap')
  })

  it('refuses to collect when the provider is not ready', async () => {
    const { service } = make(async () => [], {
      webSearch: {
        search: async () => [],
        readiness: () => ({ ready: false, reason: '联网搜索未启用' }),
      },
    })
    await expect(service.collect({ workspacePath: root })).rejects.toThrow('联网搜索未启用')
  })

  it('charges SearXNG retries to the same per-run budget and does not call Studio', async () => {
    await mkdir(join(root, '科技日报'))
    await writeFile(
      join(root, '科技日报/设置.yaml'),
      WORDS.replace('web_search', 'searxng').replace('80', '2'),
    )
    const upstream = vi.fn(async () => new Response('', { status: 429 }))
    const search = vi.fn(async () => [])
    const { service } = make(search, {
      fetchImpl: upstream,
      sleep: async () => {},
      searxngDelayMs: 0,
    })
    await service.saveSearxng({
      baseUrl: 'https://search.example.org',
      engines: ['bing'],
      auth: { mode: 'none' },
    })
    const result = await service.collect({ workspacePath: root })
    expect(result.stoppedReason).toContain('上限 2')
    expect(upstream).toHaveBeenCalledTimes(2)
    expect(result.upstreamRequests).toBe(2)
    expect(search).not.toHaveBeenCalled()
  })

  it('stores SearXNG address on this machine and the password only in credentials', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            results: [
              { title: 'AI chip news', url: 'https://a.com/2026/11-24/x', engines: ['bing'] },
              { title: 'AI chip other', url: 'https://b.com/x', engines: ['google'] },
            ],
          }),
        ),
    )
    const { service, credentials } = make(async () => [], {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const input = {
      baseUrl: 'https://searx.example.com/',
      engines: ['bing'],
      auth: { mode: 'basic' as const, username: 'me', password: 'secret' },
    }
    expect((await service.testSearxng(input)).ok).toBe(true)
    const saved = await service.saveSearxng(input)
    // A test run before saving is kept once the same address is saved.
    expect(saved.lastTest?.allowedCount).toBe(1)
    expect(saved).toMatchObject({
      configured: true,
      baseUrl: 'https://searx.example.com',
      username: 'me',
      hasPassword: true,
    })
    expect(JSON.stringify(saved)).not.toContain('secret')
    const file = await readFile(join(data, 'searxng.json'), 'utf8')
    expect(file).not.toContain('secret')
    expect(credentials.get('extension:searxng:default')).toEqual({
      username: 'me',
      password: 'secret',
    })

    const test = await service.testSearxng({ ...input, auth: { mode: 'keep' } })
    expect(test).toMatchObject({
      ok: true,
      rawCount: 2,
      allowedCount: 1,
      datedCount: 1,
      engines: { bing: 1, google: 1 },
    })
    expect((await service.getSearxng()).lastTest?.allowedCount).toBe(1)

    await service.saveSearxng({ ...input, auth: { mode: 'none' } })
    expect(credentials.has('extension:searxng:default')).toBe(false)
  })
})

describe('TechDailyService automatic generation (ADR 0029)', () => {
  const runFile = (status: string) =>
    JSON.stringify({ day: '2026-11-25', runId: 'x', status, startedAt: '', steps: [] })

  it('is on by default and off only when 设置.yaml says enabled: false', async () => {
    const { service } = make(async () => [])
    // No 设置.yaml yet: the defaults generate daily at 06:10.
    expect(await service.readAutoSchedule()).toEqual({
      time: '06:10',
      timezone: 'Asia/Shanghai',
      catchUp: true,
    })
    expect(await service.getStatus({ workspacePath: root })).toMatchObject({ autoOff: 'not-ready' })
    await mkdir(join(root, '科技日报'))
    await writeFile(
      join(root, '科技日报/设置.yaml'),
      WORDS.replace('enabled: true', 'enabled: false'),
    )
    expect(await service.readAutoSchedule()).toBeNull()
    expect(await service.autoGenerate('catch-up')).toBe('科技日报未开启')
    expect(await service.getStatus({ workspacePath: root })).toMatchObject({ autoOff: 'disabled' })
    await writeFile(join(root, '科技日报/设置.yaml'), WORDS)
    expect(await service.readAutoSchedule()).toEqual({
      time: '06:10',
      timezone: 'Asia/Shanghai',
      catchUp: true,
    })
    await writeFile(
      join(root, '科技日报/设置.yaml'),
      WORDS + "generate_at: '07:45'\ncatch_up: false\n",
    )
    expect(await service.readAutoSchedule()).toMatchObject({ time: '07:45', catchUp: false })
  })

  it('skips when today already has a report or a finished, running or stopped run', async () => {
    const { service } = make(async () => [])
    await mkdir(join(root, '科技日报/2026/11'), { recursive: true })
    await writeFile(join(root, '科技日报/设置.yaml'), WORDS)
    await writeFile(join(root, '科技日报/2026/11/1125.md'), '# 日报\n')
    expect(await service.autoGenerate('scheduled')).toBe('今天已有科技日报')
    await rm(join(root, '科技日报/2026/11/1125.md'))
    await mkdir(join(data, 'runs/2026-11-25'), { recursive: true })
    for (const status of ['completed', 'empty', 'stopped']) {
      await writeFile(join(data, 'runs/2026-11-25/run.json'), runFile(status))
      expect(await service.autoGenerate('catch-up')).toBe(`今天的运行记录为 ${status}`)
    }
  })

  it('retries after a failed run and records the trigger on the new run', async () => {
    const onScheduleChanged = vi.fn()
    const { service } = make(async () => [], { onScheduleChanged })
    await mkdir(join(data, 'runs/2026-11-25'), { recursive: true })
    await mkdir(join(root, '科技日报'))
    await writeFile(join(root, '科技日报/设置.yaml'), WORDS)
    await writeFile(join(data, 'runs/2026-11-25/run.json'), runFile('failed'))
    expect(await service.autoGenerate('catch-up')).toBeNull()
    // No local AI in this test: the run ends at the check step, as a visible failure.
    await vi.waitFor(async () => {
      const run = await service.getRun({ workspacePath: root, day: '2026-11-25' })
      expect(run).toMatchObject({ trigger: 'catch-up', status: 'failed' })
    })
    const snapshot = await service.getSettings({ workspacePath: root })
    await service.saveSettings({
      workspacePath: root,
      revision: snapshot.revision,
      options: {
        enabled: true,
        search_provider: 'web_search',
        freshness_days: 3,
        keep_undated: true,
        results_per_query: 15,
        daily_call_limit: 80,
        generate_at: '08:00',
        catch_up: true,
      },
    })
    expect(onScheduleChanged).toHaveBeenCalledTimes(1)
    expect(await service.readAutoSchedule()).toMatchObject({ time: '08:00' })
  })
})
