/** Only display metadata and typed connection templates cross the directory boundary.
 * Also used by the offline catalog builder, so keep this module dependency-free. */
export const categories = ['开发', '浏览器', '文档', '数据', '国内服务', '其他'] as const
export type McpCategory = (typeof categories)[number]
export type McpTemplate = {
  transport: 'stdio' | 'http' | 'sse'
  url?: string
  command?: string
  args?: string[]
  fields?: string[]
  required?: string[]
  needsPath?: boolean
  blocked?: string
}
export interface McpListing {
  id: string
  label: string
  description: string
  version?: string
  repo: string
  category: McpCategory
  source: 'official' | 'github' | 'curated' | 'configured'
  options: McpTemplate[]
  license?: string
  archived?: boolean
  access?: string
  serverId?: string
}
export type DirectoryQuery =
  | { kind: 'local'; query: string; category?: McpCategory; offset: number }
  | { kind: 'refresh' }
  | { kind: 'github'; query: string; cursor?: string }
export interface DirectoryPage {
  items: McpListing[]
  total: number
  cursor?: string
  updated?: string
  warning?: string
  runners?: string[]
}

type Fields = Record<string, unknown>
function object(v: unknown): Fields {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : {}
}
function array(v: unknown) {
  return Array.isArray(v) ? v.map(object) : []
}
function clean(v: unknown, limit: number) {
  return typeof v === 'string'
    ? v
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .trim()
        .slice(0, limit)
    : ''
}
function inputs(value: unknown) {
  if (value !== undefined && (!Array.isArray(value) || value.length > 32))
    return { blocked: '参数格式需要手动核对' }
  const list = array(value)
  const keys = list
    .map((i) => i.name)
    .filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9._-]{0,100}$/i.test(x))
  const required = keys.filter((k) => list.some((i) => i.name === k && i.isRequired === true))
  if (
    keys.length !== list.length ||
    new Set(keys.map((k) => k.toLowerCase())).size !== keys.length ||
    keys.some((k) => ['constructor', 'prototype'].includes(k))
  )
    return { blocked: '参数格式需要手动核对' }
  return keys.length ? { fields: keys, ...(required.length ? { required } : {}) } : {}
}
function remote(row: Fields): McpTemplate | undefined {
  if (row.type !== 'streamable-http' && row.type !== 'sse') return
  if (
    typeof row.url !== 'string' ||
    row.url.length > 2048 ||
    !/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[^\s?#{}\\]*)?$/i.test(row.url)
  )
    return
  let url: URL
  try {
    url = new URL(row.url)
  } catch {
    return
  }
  if (!url.hostname.includes('.') || /(\.local|\.localhost|\.\d+|\.)$/i.test(url.hostname)) return
  if (['mcp.notion.com', 'mcp.linear.app', 'mcp.figma.com'].includes(url.hostname))
    return {
      transport: row.type === 'sse' ? 'sse' : 'http',
      url: url.href,
      blocked: '需 OAuth 登录，当前暂不支持',
    }
  return { transport: row.type === 'sse' ? 'sse' : 'http', url: url.href, ...inputs(row.headers) }
}
function local(row: Fields): McpTemplate | undefined {
  // Registry-supplied commands, custom registries, runtime flags and arbitrary argv
  // must never be interpreted as installation instructions.
  const { identifier: id, version: v, registryType: kind } = row
  if (
    typeof id !== 'string' ||
    id.length > 180 ||
    typeof v !== 'string' ||
    v.length > 64 ||
    object(row.transport).type !== 'stdio'
  )
    return
  if (!/^\d+(?:\.\d+){1,3}(?:[-+.][a-z0-9.-]+)?$/i.test(v)) return
  const npm = kind === 'npm'
  if (
    npm
      ? !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(id)
      : kind !== 'pypi' || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)
  )
    return
  if (
    row.registryBaseUrl &&
    String(row.registryBaseUrl).replace(/\/$/, '') !==
      (npm ? 'https://registry.npmjs.org' : 'https://pypi.org')
  )
    return
  const blocked =
    (row.runtimeHint && row.runtimeHint !== (npm ? 'npx' : 'uvx')) ||
    array(row.runtimeArguments).length ||
    array(row.packageArguments).some((i) => i.isRequired || i.value)
  return {
    transport: 'stdio',
    command: npm ? 'npx' : 'uvx',
    args: npm ? ['-y', id + '@' + v] : [id + '==' + v],
    ...inputs(row.environmentVariables),
    ...(blocked ? { blocked: '含自定义启动参数，请查看来源并手动配置' } : {}),
  }
}

export function categoryFor(text: string): McpCategory {
  if (/amap|aliyun|alibaba|tencent|baidu|feishu|larksuite|高德|飞书|钉钉|腾讯|阿里云/i.test(text))
    return '国内服务'
  if (/chrome|playwright|webscrap|puppeteer|browser|crawler|网页|浏览器/i.test(text))
    return '浏览器'
  if (/database|analytics|postgres|mongo|mysql|redis|sql|数据库|数据分析/i.test(text)) return '数据'
  if (/docs|document|notion|wiki|knowledge|office|markdown|pdf|文档|知识库/i.test(text))
    return '文档'
  if (/developer|git|code|debug|deploy|cloud|api |test|开发|代码/i.test(text)) return '开发'
  return '其他'
}

export function directoryListing(
  value: unknown,
  source: 'official' | 'github',
): McpListing | undefined {
  const s = object(value)
  const id = s.name
  if (typeof id !== 'string' || id.length > 255 || !/^[a-z0-9][a-z0-9.-]*\/[a-z0-9._-]+$/i.test(id))
    return
  const link = clean(object(s.repository).url, 400)
  const repo = /^https:\/\/github\.com\/[\w-][\w.-]*\/[\w-][\w.-]*\/?$/i.test(link)
    ? link
        .slice(19)
        .replace(/\/$/, '')
        .replace(/\.git$/, '')
    : ''
  const label = clean(s.title, 96) || id.split('/')[1]
  const description = clean(s.description, 320)
  const options = [
    ...array(s.remotes).slice(0, 16).map(remote),
    ...array(s.packages).slice(0, 16).map(local),
  ]
    .filter((opt): opt is McpTemplate => !!opt)
    .slice(0, 8)
  return {
    id,
    label,
    description,
    repo,
    source,
    version: clean(s.version, 64),
    options,
    category: categoryFor([id, label, description].join(' ')),
  }
}

export function officialMetadata(row: unknown) {
  return object(object(object(row)._meta)['io.modelcontextprotocol.registry/official'])
}

export function githubPage(page: unknown): DirectoryPage {
  const data = object(page)
  if (!Array.isArray(data.servers)) throw Error('GitHub 目录格式已变化')
  const items: McpListing[] = []
  for (const row of array(data.servers).slice(0, 50)) {
    const meta = officialMetadata(row)
    if ((meta.status && meta.status !== 'active') || meta.isLatest === false) continue
    const entry = directoryListing(row.server, 'github')
    if (entry) items.push(entry)
  }
  const cursor = object(data.metadata).nextCursor
  return {
    items,
    total: items.length,
    ...(typeof cursor === 'string' && cursor.length <= 2048 ? { cursor } : {}),
  }
}

// The first line describes the rest of the file. One server per line allows
// bounded parsing in the main process and small incremental Git deltas.
export function encodeSnapshot(snapshot: { schema: number; updated: string; servers: unknown[] }) {
  const { schema, updated, servers } = snapshot
  return (
    [
      JSON.stringify({ schema, updated, count: servers.length }),
      ...servers.map((s) => JSON.stringify(s)),
    ].join('\n') + '\n'
  )
}
