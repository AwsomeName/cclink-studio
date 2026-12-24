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

const decode = (s: string): string =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()

const tag = (entry: string, name: string): string =>
  decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1] ?? '')

export function parseArxivAtom(xml: string, cutoff: string, limit: number): FrontierItem[] {
  const out: FrontierItem[] = []
  for (const match of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const entry = match[1]
    const published = tag(entry, 'published').slice(0, 10)
    const id = tag(entry, 'id')
    if (!published || published < cutoff || !/^https?:\/\//.test(id)) continue
    out.push({
      kind: 'paper',
      title: tag(entry, 'title'),
      url: id.replace(/^http:/, 'https:'),
      date: published,
      stars: 0,
      raw: tag(entry, 'summary').slice(0, 300),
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
  if (!/<feed[\s>]/.test(xml) || /<title>\s*Error\s*<\/title>/i.test(xml))
    throw Error('arXiv 查询失败，请检查关键词')
  return parseArxivAtom(xml, options.cutoff ?? '', options.limit ?? 10).filter((item) =>
    item.url.startsWith('https://arxiv.org/abs/'),
  )
}
