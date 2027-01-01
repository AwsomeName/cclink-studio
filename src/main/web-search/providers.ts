import {
  SEARCH_NAMES,
  type SearchProviderId,
  type WebSearchResultItem,
} from '../../shared/web-search/web-search-types'

export class WebSearchError extends Error {
  constructor(
    readonly code:
      | 'COOLDOWN'
      | 'DISABLED'
      | 'MISSING_KEY'
      | 'LIMIT_REACHED'
      | 'INVALID_INPUT'
      | 'UPSTREAM'
      | 'TIMEOUT'
      | 'CANCELLED',
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
    readonly routeUnavailable = code === 'COOLDOWN' || [401, 402, 403, 429].includes(status ?? 0),
  ) {
    super(message)
  }
}

export function retryAfterMs(value: string | null, now: number) {
  if (!value?.trim()) return undefined
  const raw = value.trim()
  let ms: number
  if (/^\d+$/.test(raw)) ms = Number(raw) * 1000
  else {
    // Date.parse alone accepts arbitrary prefixes, local dates and overflowing days.
    const date = new Date(raw.endsWith('GMT') ? raw : raw + ' GMT')
    if (!Number.isFinite(date.getTime())) return undefined
    const utc = date.toUTCString()
    const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
      date.getUTCDay()
    ]
    const rfc850 = day + ', ' + utc.slice(5, 11).replace(' ', '-') + '-' + utc.slice(14)
    const asctime =
      utc.slice(0, 3) +
      ' ' +
      utc.slice(8, 11) +
      ' ' +
      String(date.getUTCDate()).padStart(2) +
      ' ' +
      utc.slice(17, 25) +
      ' ' +
      utc.slice(12, 16)
    if (raw === asctime || raw === utc || raw === rfc850) ms = date.getTime() - now
    else return undefined
  }
  return Math.min(86400000, Math.max(1000, ms))
}

export function canTryNext(error: unknown): error is WebSearchError {
  return error instanceof WebSearchError && ['UPSTREAM', 'TIMEOUT', 'COOLDOWN'].includes(error.code)
}

type Query = { query: string; count: number; needContent: boolean }
type Read = { url: string }
type Payload = Query | Read
type Fields = Record<string, unknown>
function obj(x: unknown): Fields {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Fields) : {}
}
const str = (value: unknown, max = 2000) => (typeof value === 'string' ? value.slice(0, max) : '')
const strings = (value: unknown) =>
  Array.isArray(value)
    ? value
        .slice(0, 10)
        .map((v) => str(v))
        .join(' ')
        .slice(0, 2000)
    : ''

export function publicUrl(input: string) {
  try {
    const url = new URL(input)
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.href.length <= 8192
    )
      return url.href
  } catch {
    /* invalid URL */
  }
  throw new WebSearchError('INVALID_INPUT', '只能读取不含账号密码且不超过 8192 字符的 http(s) 网址')
}

function request(id: SearchProviderId, key: string, input: Payload) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (id === 'exa') headers['x-api-key'] = key
  else if (key) headers.Authorization = 'Bearer ' + key
  const search = 'query' in input
  const post = (url: string, body: Fields) => ({ url, headers, body: JSON.stringify(body) })
  switch (id) {
    case 'deepseek':
      return search
        ? post('https://api.deepseek.com/v1/tools/search', {
            query: input.query,
            count: input.count,
            need_content: input.needContent,
          })
        : post('https://api.deepseek.com/v1/tools/fetch', input)
    case 'exa':
      return search
        ? post('https://api.exa.ai/search', {
            query: input.query,
            numResults: Math.min(input.count, 10),
            type: 'lite',
            contents: { text: { maxCharacters: input.needContent ? 8000 : 1000 } },
          })
        : post('https://api.exa.ai/contents', { urls: [input.url], text: true })
    case 'tavily':
      return search
        ? post('https://api.tavily.com/search', {
            query: input.query,
            max_results: Math.min(input.count, 20),
            search_depth: 'basic',
            auto_parameters: false,
            include_usage: true,
            include_raw_content: input.needContent,
          })
        : post('https://api.tavily.com/extract', {
            urls: [input.url],
            extract_depth: 'basic',
            include_usage: true,
          })
    case 'doubao':
      return search
        ? post('https://open.feedcoopapi.com/search_api/web_search', {
            Query: input.query,
            SearchType: 'web',
            Count: input.count,
            Filter: { NeedUrl: true },
          })
        : post('https://open.feedcoopapi.com/search_api/fetch', { Url: input.url })
    case 'you':
      // Stateless Streamable HTTP endpoint. Never forward arbitrary MCP parameters or tools.
      headers.Accept = 'application/json, text/event-stream'
      return post(key ? 'https://api.you.com/mcp' : 'https://api.you.com/mcp/free', {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: search
          ? {
              name: 'you-search',
              arguments: { query: input.query, count: Math.min(input.count, 20) },
            }
          : { name: 'you-extract', arguments: { url: input.url } },
      })
  }
}

function parseBody(id: SearchProviderId, text: string) {
  const data = text.trimStart().startsWith('{')
    ? text
    : text
        .split(/\r?\n/)
        .find((line) => line.startsWith('data:') && line.includes('"result"'))
        ?.slice(5)
  const body = obj(JSON.parse(data || ''))
  if (body.error || obj(body.ResponseMetadata).Error) throw Error()
  if (id !== 'you') return body
  const result = obj(body.result)
  if (result.isError || body.id !== 1) throw Error()
  if (result.structuredContent) return obj(result.structuredContent)
  const first = Array.isArray(result.content) ? obj(result.content[0]) : {}
  if (typeof first.text !== 'string') throw Error()
  return obj(JSON.parse(first.text))
}

function results(id: SearchProviderId, body: Fields, input: Query): WebSearchResultItem[] {
  const list =
    id === 'doubao'
      ? obj(body.Result).WebResults
      : id === 'you'
        ? obj(body.results).web
        : body.results
  if (!Array.isArray(list)) {
    if (id === 'doubao' && obj(body.Result).ResultCount === 0) return []
    throw Error()
  }
  const items: WebSearchResultItem[] = []
  for (const value of list.slice(0, input.count)) {
    const row = obj(value)
    let url: string
    try {
      url = publicUrl(str(row.url ?? row.Url, 8193))
    } catch {
      continue
    }
    const raw = id === 'tavily' ? row.raw_content : (row.content ?? row.Content ?? row.text)
    const snippet =
      str(
        row.snippet ?? row.Snippet ?? row.description ?? (id === 'tavily' ? row.content : row.text),
      ) || strings(row.snippets ?? row.highlights)
    items.push({
      url,
      title: str(row.title ?? row.Title, 500),
      snippet,
      summary: str(row.summary ?? row.Summary),
      ...(input.needContent && str(raw) ? { content: str(raw, 8000) } : {}),
      siteName: str(row.site_name ?? row.SiteName, 200) || null,
      date:
        str(row.date ?? row.publishedDate ?? row.PublishTime ?? row.published_date, 100) || null,
      providers: [id],
    })
  }
  return items
}

function page(id: SearchProviderId, body: Fields, input: Read) {
  const row =
    id === 'deepseek'
      ? body
      : id === 'you'
        ? obj(body.output)
        : id === 'doubao'
          ? obj(obj(body.Result).Data)
          : obj(Array.isArray(body.results) ? body.results[0] : null)
  if (id === 'doubao' && !(Number(row.StatusCode) >= 200 && Number(row.StatusCode) < 300))
    throw Error()
  const raw =
    id === 'you'
      ? obj(obj(row.contents).full_page).markdown
      : id === 'tavily'
        ? row.raw_content
        : id === 'exa'
          ? row.text
          : id === 'doubao'
            ? row.ContentText
            : row.content
  if (typeof raw !== 'string' || !raw.trim()) throw Error()
  return {
    url: input.url,
    title: str(row.title ?? row.Title, 500),
    content: raw.slice(0, 60000),
    truncated: raw.length > 60000,
    provider: SEARCH_NAMES[id],
  }
}

export async function boundedBody(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw Error()
  const decoder = new TextDecoder()
  let size = 0,
    text = ''
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) return text + decoder.decode()
      size += part.value.byteLength
      if (size > 16_000_000) {
        await reader.cancel()
        throw Error()
      }
      text += decoder.decode(part.value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

export async function callProvider(
  fetchImpl: typeof fetch,
  id: SearchProviderId,
  key: string,
  input: Payload,
  signal?: AbortSignal,
  now: () => number = Date.now,
) {
  const name = SEARCH_NAMES[id]
  const { url, headers, body } = request(id, key, input)
  const timeout = AbortSignal.timeout(30000)
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body,
      signal: abort,
    })
    if (signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
    if (!res.ok) {
      const reason: Record<number, string> = {
        401: 'Key 无效或已失效',
        402: '账户余额不足',
        403: '拒绝访问，请核对权限',
        404: '无法读取此页',
        429: '限流或额度已用尽',
      }
      throw new WebSearchError(
        'UPSTREAM',
        name + ' ' + (reason[res.status] ?? '请求失败') + '（HTTP ' + res.status + '）',
        res.status,
        retryAfterMs(res.headers.get('retry-after'), now()),
      )
    }
    // Do not pass upstream errors or echoed credentials to a caller.
    const text = await boundedBody(res)
    if (signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
    const parsed = parseBody(id, key ? text.replaceAll(key, '[redacted]') : text)
    const credits = id === 'tavily' ? obj(parsed.usage).credits : undefined
    return {
      value: 'query' in input ? results(id, parsed, input) : page(id, parsed, input),
      credits:
        typeof credits === 'number' && Number.isFinite(credits) && credits >= 0
          ? credits
          : undefined,
    }
  } catch (e) {
    if (signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
    if (timeout.aborted) throw new WebSearchError('TIMEOUT', name + ' 在 30 秒内没有响应')
    if (e instanceof WebSearchError) throw e
    throw new WebSearchError(
      'UPSTREAM',
      name +
        ('query' in input
          ? ' 搜索失败，请检查网络和接口权限'
          : ' 未能读取网页正文，请检查网络和读取权限'),
    )
  }
}
