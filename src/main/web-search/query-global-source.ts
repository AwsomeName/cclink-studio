import type { GlobalSearchQuery, GlobalSearchHit } from '../../shared/web-search/web-search-types'
import { publicUrl } from './providers'
import { searchGithub, searchArxiv } from './public-catalogs'
import type { WebSearchService } from './web-search-service'

/** Each IPC invocation represents one explicit group request, never a broadcast. */
export async function queryGlobalSource(
  input: GlobalSearchQuery,
  service: () => Pick<WebSearchService, 'getStatus' | 'search'>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<GlobalSearchHit[]> {
  const { query, source } = input
  if (input.source === 'web') {
    const web = service()
    const status = web.getStatus()
    if (status.state !== 'ready' && status.state !== 'cooldown')
      throw Error(status.reason || '请在设置中启用联网搜索')
    const hits = await web.search(
      { query },
      {
        source: 'global-search',
        signal,
        choice: input.provider ? { strategy: 'single', providers: [input.provider] } : undefined,
      },
    )
    return hits.map((item) => ({
      title: item.title || item.url,
      url: publicUrl(item.url),
      snippet: item.snippet || item.summary,
    }))
  }
  const hits =
    source === 'github'
      ? await searchGithub(fetchImpl, query)
      : await searchArxiv(fetchImpl, 'all:' + query)
  return hits.map((item) => ({ title: item.title, url: publicUrl(item.url), snippet: item.raw }))
}
