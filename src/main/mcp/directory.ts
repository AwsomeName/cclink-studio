import { app } from 'electron'
import { constants } from 'node:fs'
import { access, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { join, delimiter, isAbsolute } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import {
  directoryListing,
  githubPage,
  type DirectoryPage,
  type DirectoryQuery,
  type McpListing,
} from '../../shared/mcp-directory'

const snapshotUrl =
  'https://raw.githubusercontent.com/AwsomeName/cclink-studio/mcp-catalog/catalog.ndjson'
const maxBytes = 90 * 1024 * 1024
const maxAge = 24 * 60 * 60 * 1000
const githubLimit = 25

async function fetchBounded(url: URL, limit: number, ms: number) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(ms),
    headers: { accept: 'application/json' },
  })
  if (!response.ok || !response.body)
    throw Error(
      response.status === 429 || response.status === 403
        ? '目录限流，请稍后重试'
        : '目录暂时无法连接',
    )
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw Error('目录内容过大')
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function probeRunners() {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((p) => isAbsolute(p))
  const names = process.platform === 'win32' ? ['npx.cmd', 'uvx.exe'] : ['npx', 'uvx']
  const available = await Promise.all(
    names.map(async (name) => {
      for (const dir of dirs) {
        const path = join(dir, name)
        try {
          await access(path, constants.X_OK)
          if ((await stat(path)).isFile()) return name.split('.')[0]
        } catch {
          continue
        }
      }
      return ''
    }),
  )
  return available.filter(Boolean)
}

type Index = {
  updated: string
  data: Buffer
  rows: Array<{ start: number; end: number; category: McpListing['category']; text: string }>
}

function parseRow(data: Buffer, start: number, end: number) {
  if (end <= start || end - start > 65536) throw Error('目录条目无效')
  const item = directoryListing(JSON.parse(data.toString('utf8', start, end)), 'official')
  if (!item) throw Error('目录条目无效')
  return item
}

async function buildIndex(data: Buffer): Promise<Index> {
  const head = data.indexOf(10)
  if (head <= 0 || head > 512) throw Error('目录格式无效')
  const { schema, count, updated } = JSON.parse(data.toString('utf8', 0, head))
  if (
    schema !== 1 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 400000 ||
    typeof updated !== 'string' ||
    !Number.isFinite(Date.parse(updated)) ||
    Date.parse(updated) > Date.now() + 300000
  )
    throw Error('目录格式无效')
  const rows: Index['rows'] = []
  const ids = new Set<string>()
  let start = head + 1
  while (start < data.length) {
    if (rows.length % 512 === 0) await setImmediate()
    const end = data.indexOf(10, start)
    const item = parseRow(data, start, end)
    if (ids.has(item.id) || rows.length >= count) throw Error('目录条目重复')
    ids.add(item.id)
    rows.push({
      start,
      end,
      category: item.category,
      text: [
        item.id,
        item.label,
        item.description,
        item.repo,
        item.category,
        ...item.options.flatMap((o) => o.args ?? []),
      ]
        .join(' ')
        .toLowerCase(),
    })
    start = end + 1
  }
  if (rows.length !== count) throw Error('目录下载不完整')
  return { updated, rows, data }
}

export class McpDirectory {
  private index?: Index
  private reading?: Promise<void>
  private refreshing?: Promise<DirectoryPage>
  private checked = 0
  private githubCache = new Map<string, { at: number; page: DirectoryPage }>()
  private lookup?: Promise<DirectoryPage>
  constructor(
    private readonly cacheFile?: string,
    private readonly request = fetchBounded,
  ) {}
  private get file() {
    return this.cacheFile ?? join(app.getPath('userData'), 'mcp-directory-v1.ndjson')
  }
  private async load() {
    try {
      const info = await stat(this.file)
      if (info.size > maxBytes) return
      this.index = await buildIndex(await readFile(this.file))
      this.checked = info.mtimeMs
    } catch {
      /* A missing or damaged cache leaves the built-in catalog available. */
    }
  }
  private async refresh(): Promise<DirectoryPage> {
    const old = this.index
    if (old && Date.now() - this.checked < maxAge)
      return { items: [], total: old.rows.length, updated: old.updated }
    const tmp = this.file + '.' + process.pid + '.tmp'
    try {
      const data = await this.request(new URL(snapshotUrl), maxBytes, 45000)
      const next = await buildIndex(data)
      if (
        old &&
        (Date.parse(old.updated) > Date.parse(next.updated) ||
          next.rows.length < old.rows.length * 0.7)
      )
        throw Error('目录缺失')
      await writeFile(tmp, data, { mode: 0o600 })
      await rename(tmp, this.file)
      this.index = next
      this.checked = Date.now()
      return { items: [], total: next.rows.length, updated: next.updated }
    } catch {
      return {
        items: [],
        total: old?.rows.length ?? 0,
        updated: old?.updated,
        warning: old ? '更新失败，已保留上次目录' : '暂时无法更新，使用内置目录',
      }
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
    }
  }

  private async github(input: Extract<DirectoryQuery, { kind: 'github' }>): Promise<DirectoryPage> {
    const url = new URL('https://api.mcp.github.com/v0.1/servers')
    url.searchParams.set('version', 'latest')
    url.searchParams.set('limit', String(githubLimit))
    if (input.query.trim()) url.searchParams.set('search', input.query.trim())
    if (input.cursor) url.searchParams.set('cursor', input.cursor)
    const key = url.href
    const cached = this.githubCache.get(key)
    if (cached && Date.now() - cached.at < 300000) return cached.page
    if (this.lookup) throw Error('请等待上次 GitHub 查询结束')
    this.lookup = (async () => {
      const bytes = await this.request(url, 12 * 1024 * 1024, 15000)
      const page = githubPage(JSON.parse(bytes.toString('utf8')))
      if (this.githubCache.size >= 12)
        this.githubCache.delete(this.githubCache.keys().next().value!)
      this.githubCache.set(key, { at: Date.now(), page })
      return page
    })()
    try {
      return await this.lookup
    } finally {
      this.lookup = undefined
    }
  }

  async query(input: DirectoryQuery): Promise<DirectoryPage> {
    if (input.kind === 'github') return this.github(input)
    await (this.reading ??= this.load())
    if (input.kind === 'refresh') {
      return (this.refreshing ??= this.refresh().finally(() => {
        this.refreshing = undefined
      }))
    }
    const runners = await probeRunners()
    const index = this.index
    const terms = input.query.toLowerCase().split(/\s+/).filter(Boolean)
    const items: McpListing[] = []
    let total = 0
    if (!index) return { items, total, runners }
    let scanned = 0
    for (const { text, category, start, end } of index.rows) {
      if (++scanned % 8192 === 0) await setImmediate()
      if (input.category && category !== input.category) continue
      if (!terms.every((t) => text.includes(t))) continue
      if (total++ >= input.offset && items.length < 60) items.push(parseRow(index.data, start, end))
    }
    return { items, total, updated: index?.updated, runners }
  }
}
