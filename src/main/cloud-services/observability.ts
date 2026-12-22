import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { CloudBinding, CloudLog, CloudMetrics } from '../../shared/ipc/cloud-services'
import { CloudError, request } from './provider'

const hour = 3600000
const date = (time: number) => new Date(time).toISOString().slice(0, 10)
const count = z.number().nonnegative()
const graphs = 'https://api.cloudflare.com/client/v4/graphql'
const workers = `query Usage($account:string!,$id:string!,$start:Time!,$end:Time!){
 viewer{accounts(filter:{accountTag:$account}){
 rows:workersInvocationsAdaptive(limit:25, filter:{scriptName:$id,datetime_geq:$start,datetime_lt:$end}){
 dimensions{key:scriptName time:datetimeHour} sum{requests errors}
 }}}}`
const databases = `query Usage($account:string!,$id:string!,$start:Date!,$end:Date!){
 viewer{accounts(filter:{accountTag:$account}){
 rows:d1AnalyticsAdaptiveGroups(limit:7,filter:{databaseId:$id,date_geq:$start,date_leq:$end}){
 dimensions{key:databaseId time:date} sum{readQueries writeQueries rowsRead rowsWritten}
 }}}}`
const graphResponse = z.object({
  data: z.object({
    viewer: z.object({
      accounts: z
        .array(
          z.object({
            rows: z
              .array(
                z.object({
                  dimensions: z.object({ key: z.string(), time: z.string() }),
                  sum: z.record(z.string(), count),
                }),
              )
              .max(25),
          }),
        )
        .length(1),
    }),
  }),
})

async function usage(b: CloudBinding, token: string, checked: number): Promise<CloudMetrics> {
  const worker = b.kind === 'Worker'
  const start = worker ? new Date(checked - 24 * hour).toISOString() : date(checked - 144 * hour)
  const end = worker ? new Date(checked).toISOString() : date(checked)
  const result = await request(graphs, token, {
    query: worker ? workers : databases,
    variables: { account: b.account, id: b.key, start, end },
  })
  if (z.object({ errors: z.array(z.unknown()).min(1) }).safeParse(result).success)
    throw new CloudError(
      'analytics',
      'Cloudflare 未返回完整指标，请核对账户 Analytics 读取权限及可用数据集',
    )
  const { rows } = graphResponse.parse(result).data.viewer.accounts[0]
  const keys = worker
    ? ['requests', 'errors']
    : ['readQueries', 'writeQueries', 'rowsRead', 'rowsWritten']
  const series = rows
    .map(({ dimensions: d, sum }) => {
      if (d.key !== b.key || !Number.isFinite(Date.parse(d.time)))
        throw new CloudError('scope', '指标与目标不匹配')
      return { time: new Date(d.time).toISOString(), values: keys.map((k) => count.parse(sum[k])) }
    })
    .sort((a, b) => a.time.localeCompare(b.time))
  return {
    checked,
    series,
    source: worker
      ? 'Workers Analytics · 近 24 小时，按小时统计'
      : 'D1 Analytics · 近 7 个 UTC 自然日',
    labels: worker ? ['请求数', '错误数'] : ['读查询', '写查询', '读取行数', '写入行数'],
  }
}
const event = z.object({
  timestamp: count,
  dataset: z.string(),
  $metadata: z.object({
    service: z.string(),
    level: z.string().nullish(),
    statusCode: z.number().int().min(100).max(599).nullish(),
    account: z.string().nullish(),
  }),
  $workers: z
    .object({
      scriptName: z.string().optional(),
      eventType: z.string().optional(),
      outcome: z.string().optional(),
      cpuTimeMs: count.optional(),
      wallTimeMs: count.optional(),
    })
    .optional(),
})
async function workerLogs(
  base: string,
  b: CloudBinding,
  token: string,
  checked: number,
): Promise<CloudMetrics> {
  const from = checked - hour
  const data = await request(base + 'workers/observability/telemetry/query', token, {
    queryId: randomUUID(),
    view: 'events',
    dry: true,
    limit: 100,
    timeframe: { from, to: checked },
    parameters: {
      datasets: ['cloudflare-workers'],
      filterCombination: 'and',
      filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: b.key }],
    },
  })
  const entries = z
    .object({
      success: z.literal(true),
      result: z.object({ events: z.object({ events: z.array(z.unknown()).max(100) }) }),
    })
    .parse(data).result.events.events
  const logs: CloudLog[] = []
  for (const row of entries) {
    const x = event.safeParse(row)
    if (!x.success) continue
    const { timestamp: at, dataset, $metadata: m, $workers: w } = x.data
    if (
      dataset !== 'cloudflare-workers' ||
      m.service !== b.key ||
      (w?.scriptName && w.scriptName !== b.key) ||
      (m.account && m.account !== b.account) ||
      at < from ||
      at > checked
    )
      continue
    // Project only fixed diagnostic fields. Request payloads, headers, console messages and URLs can contain secrets.
    const type =
      ['fetch', 'scheduled', 'queue', 'alarm', 'email', 'rpc', 'websocket'].find(
        (t) => t === w?.eventType,
      ) ?? 'Worker'
    const outcome = [
      'ok',
      'exception',
      'exceededCpu',
      'exceededMemory',
      'canceled',
      'unknown',
      'responseStreamDisconnected',
      'scriptNotFound',
    ].find((t) => t === w?.outcome)
    const severity = m.level?.toLowerCase()
    const level =
      severity === 'error' ||
      severity === 'fatal' ||
      (m.statusCode ?? 0) >= 500 ||
      (outcome && outcome !== 'ok')
        ? 'ERROR'
        : severity === 'warn' || severity === 'warning' || (m.statusCode ?? 0) >= 400
          ? 'WARN'
          : 'INFO'
    const text = [
      type,
      outcome,
      m.statusCode && 'HTTP ' + m.statusCode,
      w?.cpuTimeMs !== undefined && 'CPU ' + w.cpuTimeMs + ' ms',
      w?.wallTimeMs !== undefined && '耗时 ' + w.wallTimeMs + ' ms',
    ]
      .filter(Boolean)
      .join(' · ')
    logs.push({ at, level, text })
  }
  if (entries.length && !logs.length) throw new CloudError('logs', '未取得可核对来源的 Worker 日志')
  return {
    checked,
    logs: logs.sort((a, b) => b.at - a.at),
    source: 'Workers Logs · 近 1 小时，最多 100 条 · 仅显示结构化字段',
  }
}
async function pages(
  base: string,
  b: CloudBinding,
  token: string,
  checked: number,
): Promise<CloudMetrics> {
  if (!/^[a-z0-9-]+$/i.test(b.name)) throw new CloudError('scope', 'Pages 项目名称无效')
  const env = b.environment === 'production' ? 'production' : 'preview'
  const reply = await request(
    base +
      'pages/projects/' +
      encodeURIComponent(b.name) +
      '/deployments?env=' +
      env +
      '&per_page=10',
    token,
  )
  const rows = z
    .object({
      success: z.literal(true),
      result: z
        .array(
          z.object({
            environment: z.literal(env),
            created_on: z.string().datetime({ offset: true }),
            latest_stage: z.object({
              name: z.enum(['queued', 'initialize', 'clone_repo', 'build', 'deploy']),
              status: z.enum(['success', 'failure', 'active', 'canceled', 'idle', 'skipped']),
            }),
          }),
        )
        .max(10),
    })
    .parse(reply).result
  const series = new Map<string, number[]>()
  const logs = rows.map(({ created_on, latest_stage }): CloudLog => {
    const at = Date.parse(created_on)
    const time = date(at)
    const values = series.get(time) ?? [0, 0, 0]
    values[0]++
    if (latest_stage.status === 'failure') values[1]++
    if (latest_stage.status === 'canceled') values[2]++
    series.set(time, values)
    return {
      at,
      level:
        latest_stage.status === 'failure'
          ? 'ERROR'
          : latest_stage.status === 'canceled'
            ? 'WARN'
            : 'INFO',
      text: env + ' · ' + latest_stage.name + ' · ' + latest_stage.status,
    }
  })
  return {
    checked,
    source: 'Pages · ' + env + ' · 最近 10 次部署，按 UTC 日分组',
    logs,
    labels: ['部署次数', '失败', '取消'],
    series: [...series].sort().map(([time, values]) => ({ time, values })),
  }
}
export async function observe(
  b: CloudBinding,
  token: string,
  action: 'usage' | 'logs',
): Promise<CloudMetrics> {
  const checked = Date.now()
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + b.account + '/'
  if (b.kind === 'Pages') return pages(base, b, token, checked)
  if (action === 'logs' && b.kind === 'Worker') return workerLogs(base, b, token, checked)
  const data = await usage(b, token, checked)
  if (action === 'usage') return data
  return {
    checked,
    source: data.source + ' · 每日活动摘要，不读取 SQL 或表内容',
    logs: data.series
      ?.map(({ time, values }) => ({
        at: Date.parse(time),
        level: 'INFO' as const,
        text: data.labels!.map((label, i) => label + ' ' + values[i]).join(' · '),
      }))
      .reverse(),
  }
}
