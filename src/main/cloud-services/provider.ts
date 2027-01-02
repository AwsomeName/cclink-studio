import { z } from 'zod'
import {
  resourceSchema,
  cloudChecks,
  type CloudChecks,
  type CloudResource,
  type CloudDraft,
  type HistoricalVersion,
  type Observation,
} from '../../shared/ipc/cloud-services'

export class CloudError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly codes: number[] = [],
    readonly retryAfterMs?: number,
    readonly insufficientScope = false,
  ) {
    super(message)
  }
}
export class VerificationError extends CloudError {
  constructor(
    message: string,
    readonly checks: CloudChecks,
  ) {
    super('access', message)
  }
}
function readFailure(error: unknown) {
  return error instanceof CloudError && error.code === 'http-403' && error.insufficientScope
    ? 'denied'
    : 'unknown'
}
export function reason(error: unknown) {
  return error instanceof CloudError ? error.message : '无法读取数据，请检查服务响应和本机存储。'
}

async function errorCodes(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return []
  try {
    const parts: Uint8Array[] = []
    let size = 0
    while (size < 65536) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.length > 65536 - size) return []
      parts.push(value)
      size += value.length
    }
    const { errors } = JSON.parse(Buffer.concat(parts).toString('utf8'))
    return Array.isArray(errors)
      ? errors.flatMap((e) => (Number.isSafeInteger(e?.code) ? [e.code as number] : []))
      : []
  } catch {
    return []
  } finally {
    void reader.cancel().catch(() => {})
  }
}
function retryDelay(value: string | null) {
  if (!value) return
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER)
  const at = Date.parse(value)
  if (Number.isFinite(at)) return Math.max(0, at - Date.now())
}

// Only our two fixed API origins may receive credentials. Never echo response bodies.
export async function request(
  url: string,
  token: string,
  body?: object,
  options?: {
    method?: 'POST' | 'GET' | 'PUT' | 'DELETE'
    signal?: AbortSignal
    timeoutMs?: number
    script?: boolean
    create?: boolean
  },
): Promise<unknown> {
  const github = url.startsWith('https://api.github.com/repos/')
  if (
    !github &&
    url !== 'https://api.cloudflare.com/client/v4/graphql' &&
    !url.startsWith('https://api.cloudflare.com/client/v4/accounts/')
  )
    throw new CloudError('origin', '服务地址无效')
  const provider = github ? 'GitHub' : 'Cloudflare'
  const timeout = AbortSignal.timeout(options?.timeoutMs ?? 15000)
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
      method: options?.method ?? (body ? 'POST' : 'GET'),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        'User-Agent': 'CCLink-Studio',
        ...(github ? { 'X-GitHub-Api-Version': '2026-03-10' } : {}),
        ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(options?.create ? { 'If-None-Match': '*' } : {}),
      },
      ...(body
        ? {
            body: body instanceof FormData ? body : JSON.stringify(body),
          }
        : {}),
    })
    if (!response.ok) {
      const status = response.status
      throw new CloudError(
        'http-' + status,
        provider +
          ' ' +
          status +
          ' · ' +
          ([401, 403].includes(status)
            ? '请核对账号、Token 权限或请求额度'
            : status === 404
              ? '目标不存在或无访问权限'
              : status === 429
                ? '请求过多，请稍后重查'
                : '请求未成功'),
        await errorCodes(response),
        retryDelay(response.headers.get('Retry-After')),
        /\berror="?insufficient_scope\b/i.test(response.headers.get('WWW-Authenticate') ?? ''),
      )
    }
    const reader = response.body?.getReader()
    if (!reader) return null
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 4 * 1024 * 1024) {
        await reader.cancel()
        throw new CloudError('limit', provider + ' 响应过大')
      }
      parts.push(value)
    }
    const bytes = Buffer.concat(parts)
    if (options?.script) {
      const type = response.headers.get('content-type') ?? ''
      if (!type.includes('multipart/')) return bytes.toString('utf8')
      const form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData()
      const module = form.get('reader.mjs')
      if ([...form.keys()].some((k) => !['reader.mjs', 'metadata'].includes(k)) || !module)
        return null
      return typeof module === 'string' ? module : module.text()
    }
    return bytes.length ? JSON.parse(bytes.toString('utf8')) : null
  } catch (e) {
    if (e instanceof CloudError) throw e
    if (timeout.aborted || (e instanceof Error && e.name === 'TimeoutError'))
      throw new CloudError('timeout', provider + ' 请求超时')
    throw new CloudError('network', provider + ' 网络或响应异常，请稍后重查')
  }
}

export const pagesEnvironment = (binding: CloudDraft) =>
  binding.environment === 'production' ? 'production' : 'preview'

export async function pagesDeployments(b: CloudDraft, token: string) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(b.name)) throw new CloudError('scope', 'Pages 项目名称无效')
  const env = pagesEnvironment(b)
  const reply = await request(
    'https://api.cloudflare.com/client/v4/accounts/' +
      b.account +
      '/' +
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
            project_id: z.literal(b.key),
            project_name: z.literal(b.name),
            environment: z.literal(env),
            id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
            modified_on: z.string().datetime({ offset: true }).optional(),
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
  rows.sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))
  return { env, rows } as const
}

const paths = { Worker: 'workers/scripts', Pages: 'pages/projects', D1: 'd1/database' }
type Kind = CloudResource['kind']
const record = z.object({
  id: z.string().optional(),
  uuid: z.string().optional(),
  name: z.string().optional(),
  modified_on: z.string().optional(),
  file_size: z.number().optional(),
})
const page = z.object({
  success: z.literal(true),
  result: z.array(record),
  result_info: z
    .object({ total_pages: z.number().optional(), total_count: z.number().optional() })
    .nullable()
    .optional(),
})
const versions = z.object({
  deployments: z.array(
    z.object({
      created_on: z.string(),
      annotations: z.object({ 'workers/message': z.string().optional() }).nullable().optional(),
      versions: z.array(
        z.object({ version_id: z.string().uuid(), percentage: z.number().min(0).max(100) }),
      ),
    }),
  ),
})
export class Cloudflare {
  constructor(
    private account: string,
    private token: string,
  ) {}
  private get(path: string) {
    return request(
      'https://api.cloudflare.com/client/v4/accounts/' + this.account + '/' + path,
      this.token,
    )
  }
  async list(kind: Kind, firstOnly = false) {
    const rows: { resource: CloudResource; data: z.infer<typeof record> }[] = []
    for (let n = 1; n <= 30; n++) {
      const suffix = kind === 'Worker' ? '' : '?page=' + n + '&per_page=10'
      const { result, result_info: info } = page.parse(await this.get(paths[kind] + suffix))
      for (const data of result) {
        const key = kind === 'D1' ? data.uuid : data.id
        const resource = resourceSchema.parse({
          account: this.account,
          kind,
          key,
          name: kind === 'Worker' ? key : data.name,
        })
        rows.push({ resource, data })
      }
      if (
        firstOnly ||
        kind === 'Worker' ||
        !result.length ||
        (info?.total_pages !== undefined
          ? n >= info.total_pages
          : info?.total_count !== undefined
            ? rows.length >= info.total_count
            : result.length < 10)
      )
        return rows
    }
    throw new CloudError('limit', kind + ' 资源超过分页上限，请缩小授权范围')
  }
  async discover(firstOnly = false) {
    const checks: CloudChecks = {
      account: this.account,
      checkedAt: Date.now(),
      Worker: 'unknown',
      D1: 'unknown',
      Pages: 'unknown',
      AISearch: 'unknown',
      accessOrg: 'unknown',
      accessApps: 'unknown',
    }
    const warnings: string[] = [],
      resources: CloudResource[] = [],
      access: (Kind | 'AISearch')[] = []
    await Promise.all(
      (Object.keys(paths) as Kind[]).map(async (kind) => {
        try {
          const rows = await this.list(kind, firstOnly)
          resources.push(...rows.map((x) => x.resource))
          access.push(kind)
          checks[kind] = 'readable'
        } catch (e) {
          checks[kind] = readFailure(e)
          warnings.push(kind + ' · ' + reason(e))
        }
      }),
    )
    try {
      page.parse(await this.get('ai-search/namespaces/default/instances?page=1&per_page=1'))
      access.push('AISearch')
      checks.AISearch = 'readable'
    } catch (e) {
      checks.AISearch = readFailure(e)
      if (!access.length) warnings.push('AISearch · ' + reason(e))
    }
    if (firstOnly) {
      await Promise.all(
        (['accessOrg', 'accessApps'] as const).map(async (key) => {
          try {
            if (key === 'accessOrg')
              z.object({
                success: z.literal(true),
                result: z.object({
                  auth_domain: z.string().regex(/^[a-z0-9-]+\.cloudflareaccess\.com$/),
                }),
              }).parse(await this.get('access/organizations'))
            else page.parse(await this.get('access/apps?per_page=5'))
            checks[key] = 'readable'
          } catch (e) {
            checks[key] = readFailure(e)
          }
        }),
      )
      const evidence = cloudChecks.parse({ ...checks, checkedAt: Date.now() })
      if (!access.length) throw new VerificationError(warnings.join('；'), evidence)
      return { warnings, resources, access, checks: evidence }
    }
    if (!access.length) throw new CloudError('access', warnings.join('；'))
    return { warnings, resources, access }
  }
  async assertResource(target: CloudResource) {
    const row = (await this.list(target.kind)).find(
      ({ resource: r }) => r.key === target.key && r.name === target.name,
    )
    if (!row) throw new CloudError('missing', '资源已改名、移除或不可访问，请核对关联')
    return row
  }
  history: HistoricalVersion[] = []
  receipt?: 'current' | 'superseded'
  async inspect(
    target: CloudDraft,
    operation?: { operation: string; sha: string },
  ): Promise<Observation> {
    const row = await this.assertResource(target)
    const checked = Date.now()
    if (target.kind === 'D1')
      return { checked, summary: '数据库可读取元数据', bytes: row.data.file_size }
    if (target.kind === 'Pages') {
      const { env, rows } = await pagesDeployments(target, this.token)
      const deployment = rows[0]
      const label = env === 'production' ? '生产' : '预览'
      return {
        checked: Date.now(),
        pagesEnvironment: env,
        summary: deployment
          ? '最近' +
            label +
            '部署 · ' +
            deployment.latest_stage.name +
            ' · ' +
            deployment.latest_stage.status
          : '暂无' + label + '部署',
        version: deployment?.id,
        updated: deployment?.modified_on ?? deployment?.created_on,
      }
    }
    const response = z
      .object({ success: z.literal(true), result: versions })
      .parse(await this.get('workers/scripts/' + target.key + '/deployments'))
    this.history = []
    this.receipt = undefined
    if (operation) {
      const index = response.result.deployments.findIndex(
        (d) =>
          d.annotations?.['workers/message'] ===
          'CCLink ' + operation.operation + ' ' + operation.sha,
      )
      if (index >= 0) this.receipt = index === 0 ? 'current' : 'superseded'
    }
    const live = response.result.deployments[0]
    if (!live?.versions.length) return { checked, summary: '暂无流量版本' }
    const seen = new Set(live.versions.map((v) => v.version_id))
    for (const { versions, created_on } of response.result.deployments.slice(1, 100)) {
      const v = versions[0]
      if (versions.length !== 1 || v.percentage !== 100 || seen.has(v.version_id)) continue
      seen.add(v.version_id)
      this.history.push({ version: v.version_id, at: created_on })
    }
    const current = live.versions[0]
    return {
      checked: Date.now(),
      summary: live.versions.length === 1 ? '当前流量版本' : '多版本分流',
      updated: live.created_on,
      version: live.versions
        .slice(0, 6)
        .map((x) => x.version_id)
        .join(', '),
      traffic: live.versions.length === 1 ? current.percentage : undefined,
    }
  }
}
