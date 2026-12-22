import { it, expect, vi, afterEach } from 'vitest'
import type { CloudBinding } from '../../shared/ipc/cloud-services'
import { observe } from './observability'

const target: CloudBinding = {
  account: 'a'.repeat(32),
  kind: 'Worker',
  name: 'demo',
  key: 'demo',
  environment: 'staging',
  alias: 'api',
  id: 'id',
}
function respond(reply: unknown) {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json(reply))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => vi.unstubAllGlobals())

it('queries a bounded window and projects only safe fields from matching Worker events', async () => {
  const sample = {
    timestamp: Date.now() - 1000,
    dataset: 'cloudflare-workers',
    $metadata: { service: 'demo', message: 'private', url: 'private', statusCode: 500 },
    $workers: {
      scriptName: 'demo',
      outcome: 'exception',
      eventType: 'fetch',
      cpuTimeMs: 7,
      event: { request: 'private' },
    },
  }
  const fetch = respond({
    success: true,
    result: {
      events: {
        events: [
          sample,
          { ...sample, timestamp: 0 },
          { ...sample, dataset: 'other' },
          { ...sample, $workers: { scriptName: 'other' } },
          { ...sample, $metadata: { service: 'demo', account: 'wrong' } },
          { ...sample, $metadata: { service: 'other' } },
          { ...sample, $workers: { eventType: 'private', outcome: 'private' } },
        ],
      },
    },
  })
  const result = await observe(target, 'secret', 'logs')
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe(
    'https://api.cloudflare.com/client/v4/accounts/' +
      target.account +
      '/workers/observability/telemetry/query',
  )
  expect(JSON.parse(String(init.body))).toMatchObject({
    limit: 100,
    timeframe: { from: result.checked - 3600000, to: result.checked },
    parameters: { filters: [{ key: '$metadata.service', operation: 'eq', value: 'demo' }] },
  })
  expect(result.logs).toHaveLength(2)
  expect(result.logs![0]).toMatchObject({
    level: 'ERROR',
    text: 'fetch · exception · HTTP 500 · CPU 7 ms',
  })
  expect(JSON.stringify(result)).not.toMatch(/secret|private/)
})

it('sorts valid worker buckets, distinguishes no data from errors, rejects other resources', async () => {
  const rows = [2, 1].map((n) => ({
    dimensions: { key: target.key, time: '2026-11-01T0' + n + ':00:00Z' },
    sum: { requests: n, errors: 0 },
  }))
  const result = { data: { viewer: { accounts: [{ rows }] } } }
  const fetch = respond(result)
  const usage = await observe(target, 'secret', 'usage')
  expect(usage.series?.map((row) => row.values)).toEqual([
    [1, 0],
    [2, 0],
  ])
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).variables).toMatchObject({
    account: target.account,
    id: target.key,
  })
  rows[0].dimensions.key = 'other'
  await expect(observe(target, 'secret', 'usage')).rejects.toMatchObject({ code: 'scope' })
  rows.length = 0
  expect((await observe(target, 'secret', 'usage')).series).toEqual([])
  respond({ ...result, errors: [{ message: 'private' }] })
  await expect(observe(target, 'secret', 'usage')).rejects.toMatchObject({ code: 'analytics' })
})

it('keeps Pages preview separate from production, without raw build output', async () => {
  const fetch = respond({
    success: true,
    result: [
      {
        project_id: target.key,
        project_name: target.name,
        id: 'preview-one',
        environment: 'preview',
        created_on: '2026-12-01T00:00:00Z',
        latest_stage: { name: 'build', status: 'failure', text: 'private' },
      },
    ],
  })
  const pages = { ...target, kind: 'Pages' as const }
  const metrics = await observe(pages, 'secret', 'logs')
  expect(fetch.mock.calls[0][0]).toContain('/pages/projects/demo/deployments?env=preview')
  expect(metrics.series?.[0].values).toEqual([1, 1, 0])
  expect(metrics.logs?.[0].text).toBe('preview · build · failure')
  await expect(
    observe({ ...pages, environment: 'production' }, 'secret', 'usage'),
  ).rejects.toThrow()
})

it('summarizes D1 activity without SQL or credentials', async () => {
  const fetch = respond({
    data: {
      viewer: {
        accounts: [
          {
            rows: [
              {
                dimensions: { key: 'db', time: '2026-12-01' },
                sum: { readQueries: 4, writeQueries: 3, rowsRead: 80, rowsWritten: 11 },
              },
            ],
          },
        ],
      },
    },
  })
  const db = { ...target, kind: 'D1' as const, key: 'db' }
  expect((await observe(db, 'secret', 'usage')).series?.[0].values).toEqual([4, 3, 80, 11])
  expect((await observe(db, 'secret', 'logs')).logs?.[0].text).toContain('读取行数 80')
  for (const [url, init] of fetch.mock.calls) {
    expect(url).toBe('https://api.cloudflare.com/client/v4/graphql')
    expect(String(init.body)).not.toMatch(/sql|secret/i)
  }
})

it('rejects a recreated Pages project that reused the same name', async () => {
  respond({
    success: true,
    result: [
      {
        project_id: 'different',
        project_name: target.name,
        id: 'new-deployment',
        environment: 'preview',
        created_on: '2026-12-01T00:00:00Z',
        latest_stage: { name: 'deploy', status: 'success' },
      },
    ],
  })
  await expect(observe({ ...target, kind: 'Pages' }, 'secret', 'logs')).rejects.toThrow()
})
