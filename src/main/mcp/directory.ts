import { app } from 'electron'
import { constants } from 'node:fs'
import { access, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { join, delimiter, isAbsolute } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import {
  directoryListing,
  serverPage,
  skillPage,
  type OnlineQuery,
  type DirectoryPage,
  type DirectoryQuery,
  type McpListing,
} from '../../shared/mcp-directory'

const snapshotUrl =
  'https://raw.githubusercontent.com/AwsomeName/cclink-studio/mcp-catalog/catalog.ndjson'
const maxBytes = 90 * 1024 * 1024
const maxAge = 24 * 60 * 60 * 1000
const endpoints = {
  github: 'https://api.mcp.github.com/v0.1/servers',
  registry: 'https://registry.modelcontextprotocol.io/v0.1/servers',
  skills: 'https://skills.sh/api/search',
}
class DirectoryBusy extends Error {}

async function fetchBounded(url: URL, limit: number, ms: number) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(ms),
    headers: { accept: 'application/json' },
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 403 || response.status === 429) throw new DirectoryBusy()
    throw Error('目录暂时无法连接')
  }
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
  private onlineCache = new Map<string, { at: number; page: DirectoryPage }>()
  private pending = new Map<string, Promise<DirectoryPage>>()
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

  private async online(input: OnlineQuery): Promise<DirectoryPage> {
    const url = new URL(endpoints[input.kind])
    const skills = input.kind === 'skills'
    if (skills) {
      url.searchParams.set('q', input.query)
      url.searchParams.set('limit', '30')
    } else {
      url.searchParams.set('version', 'latest')
      url.searchParams.set('limit', '25')
      url.searchParams.set('search', input.query)
      if (input.cursor) url.searchParams.set('cursor', input.cursor)
    }
    const key = url.href
    const cached = this.onlineCache.get(key)
    if (cached && Date.now() - cached.at < 300000) return cached.page
    const pending = this.pending.get(key)
    if (pending) return pending
    if (this.pending.size >= 6) return { items: [], total: 0, failure: 'limited' }
    const lookup = async (): Promise<DirectoryPage> => {
      let bytes: Buffer
      try {
        bytes = await this.request(url, (skills ? 1 : 12) * 1024 * 1024, 15000)
      } catch (error) {
        return {
          items: [],
          total: 0,
          failure: error instanceof DirectoryBusy ? 'limited' : 'unavailable',
        }
      }
      try {
        const data: unknown = JSON.parse(bytes.toString('utf8'))
        const page = input.kind === 'skills' ? skillPage(data) : serverPage(data, input.kind)
        if (this.onlineCache.size >= 12)
          this.onlineCache.delete(this.onlineCache.keys().next().value!)
        this.onlineCache.set(key, { at: Date.now(), page })
        return page
      } catch {
        return { items: [], total: 0, failure: 'invalid' }
      }
    }
    const task = lookup().finally(() => this.pending.delete(key))
    this.pending.set(key, task)
    return task
  }

  async query(input: DirectoryQuery): Promise<DirectoryPage> {
    if (input.kind !== 'local' && input.kind !== 'refresh') return this.online(input)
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
