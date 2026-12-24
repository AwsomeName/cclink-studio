import { XMLParser } from 'fast-xml-parser'
import { boundedBody } from './providers'

export interface FrontierItem {
  kind: 'open_source' | 'paper'
  title: string
  url: string
  date: string
  /** Stars for repos; 0 for papers. */
  stars: number
  /** Description or abstract, ≤ 300 chars. */
  raw: string
}

// Atom entries can contain attributes, alternate namespace prefixes and CDATA.
const atom = new XMLParser({
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (_name, path) => path === 'feed.entry',
})
const field = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''

export function parseArxivAtom(xml: string, cutoff: string, limit: number): FrontierItem[] {
  const invalid = new Error('arXiv 返回格式异常，请稍后重试')
  if (/<!DOCTYPE/i.test(xml)) throw invalid
  let document: { feed?: { entry?: Record<string, unknown>[]; title?: unknown } | string }
  try {
    document = atom.parse(xml, true)
  } catch {
    throw invalid
  }
  const { feed } = document
  if (feed === '') return []
  if (!feed || typeof feed !== 'object') throw invalid
  if (field(feed.title) === 'Error') throw Error('arXiv 查询失败，请检查关键词')
  const out: FrontierItem[] = []
  for (const entry of feed.entry ?? []) {
    const id = field(entry.id).replace(/^http:/, 'https:')
    const title = field(entry.title)
    if (
      id.startsWith('https://arxiv.org/api/errors') ||
      (title === 'Error' && !id.startsWith('https://arxiv.org/abs/'))
    )
      throw Error('arXiv 查询失败，请检查关键词')
    const published = field(entry.published).slice(0, 10)
    if (!published || published < cutoff || !id.startsWith('https://arxiv.org/abs/')) continue
    out.push({
      kind: 'paper',
      title,
      url: id,
      date: published,
      stars: 0,
      raw: field(entry.summary).slice(0, 300),
    })
    if (out.length >= limit) break
  }
  return out
}

/** Both TechDaily and explicit user queries use the same fixed, public endpoints. */
async function request(fetchImpl: typeof fetch, url: URL, name: string, signal?: AbortSignal) {
  try {
    const response = await fetchImpl(url, {
      headers: {
        'User-Agent': 'CCLinkStudio/1.0',
        Accept: name === 'GitHub' ? 'application/vnd.github+json' : 'application/atom+xml',
      },
      signal: signal ?? AbortSignal.timeout(15_000),
      redirect: 'error',
    })
    if (!response.ok) {
      const limited = response.status === 429 || response.status === 403
      throw new Error(
        name + (limited ? ' 请求受限，请稍后重试' : ' 查询失败，HTTP ' + response.status),
      )
    }
    return await boundedBody(response)
  } catch (e) {
    if (e instanceof Error && e.message.startsWith(name)) throw e
    throw new Error(name + ' 连接失败或请求超时')
  }
}

export async function searchGithub(
  fetchImpl: typeof fetch,
  query: string,
  options: { stars?: boolean; signal?: AbortSignal } = {},
): Promise<FrontierItem[]> {
  const url = new URL('https://api.github.com/search/repositories')
  url.searchParams.set('q', query)
  url.searchParams.set('per_page', '10')
  if (options.stars) {
    url.searchParams.set('sort', 'stars')
    url.searchParams.set('order', 'desc')
  }
  const body = await request(fetchImpl, url, 'GitHub', options.signal)
  const parsed = JSON.parse(body) as { items?: Array<Record<string, unknown>> }
  if (!Array.isArray(parsed?.items)) throw Error('GitHub 返回格式异常')
  const items: FrontierItem[] = []
  for (const item of parsed.items) {
    const name = String(item?.full_name ?? '')
    const link = String(item?.html_url ?? '')
    if (!name || !link.startsWith('https://github.com/')) continue
    items.push({
      kind: 'open_source',
      title: name,
      url: link,
      date: String(item.created_at ?? '').slice(0, 10),
      stars: Number(item.stargazers_count ?? 0),
      raw: String(item.description ?? '').slice(0, 200),
    })
    if (items.length >= 10) break
  }
  return items
}

export async function searchArxiv(
  fetchImpl: typeof fetch,
  query: string,
  options: { cutoff?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<FrontierItem[]> {
  const url = new URL('https://export.arxiv.org/api/query')
  url.searchParams.set('search_query', query)
  if (options.cutoff) {
    url.searchParams.set('sortBy', 'submittedDate')
    url.searchParams.set('sortOrder', 'descending')
  }
  url.searchParams.set('max_results', options.cutoff ? '20' : '10')
  const xml = await request(fetchImpl, url, 'arXiv', options.signal)
  return parseArxivAtom(xml, options.cutoff ?? '', options.limit ?? 10)
}
