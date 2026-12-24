import { describe, expect, it, vi } from 'vitest'
import { webSearchIpcContracts } from '../../shared/ipc/web-search-contract'
import { edaIpcContracts } from '../../shared/ipc/eda-contract'
import { queryGlobalSource } from './query-global-source'

const noWeb = () => {
  throw Error('public catalogs should not access configured services')
}

describe('global search boundary', () => {
  it('accepts a bounded keyword and never takes a target URL, workspace or credentials', () => {
    const parse = webSearchIpcContracts.query.parseArgs
    expect(parse([{ source: 'web', query: '  电源  ', provider: 'exa' }])).toEqual([
      { source: 'web', query: '电源', provider: 'exa' },
    ])
    for (const input of [
      { source: 'web', query: ' ' },
      { source: 'web', query: 'x'.repeat(129) },
      { source: 'google', query: 'abc' },
      { source: 'github', query: 'esp', provider: 'exa' },
      { source: 'web', query: 'test', path: '/tmp' },
      { source: 'arxiv', query: 'abc', url: 'https://other.test/' },
      { source: 'web', query: 'x', key: 'not-a-key' },
    ])
      expect(() => parse([input])).toThrow()
    expect(() => parse([{ source: 'web', query: 'x' }, {}])).toThrow()
    expect(edaIpcContracts.searchSymbols.parseArgs([null, 'LM358'])).toEqual([null, 'LM358'])
    expect(() => edaIpcContracts.getLibrarySymbol.parseArgs([{ root: '/other' }, 'A:B'])).toThrow()
  })
  it('keeps the GitHub query intact, drops foreign links and projects only public fields', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        items: [
          {
            full_name: 'esp/idf',
            description: 'sdk',
            html_url: 'https://github.com/esp/idf',
            irrelevant: 1,
          },
          { full_name: 'foo', html_url: 'https://other.test' },
        ],
      }),
    )
    const query = 'esp32 & a+# 中文'
    expect(await queryGlobalSource({ source: 'github', query }, noWeb, fetchImpl)).toEqual([
      { title: 'esp/idf', snippet: 'sdk', url: 'https://github.com/esp/idf' },
    ])
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: 'api.github.com',
        searchParams: new URLSearchParams({ q: query, per_page: '10' }),
      }),
      expect.objectContaining({ redirect: 'error' }),
    )
  })
  it('returns arXiv results regardless of publication age and distinguishes errors from empty', async () => {
    const input = { source: 'arxiv', query: 'ESP32' } as const
    const xml =
      '<feed><entry><title>A &amp; B</title><id>http://arxiv.org/abs/1901.12345</id><published>2019-01-01</published><summary>Example</summary></entry></feed>'
    expect(await queryGlobalSource(input, noWeb, async () => new Response(xml))).toEqual([
      { title: 'A & B', url: 'https://arxiv.org/abs/1901.12345', snippet: 'Example' },
    ])
    expect(
      await queryGlobalSource(input, noWeb, async () => new Response('<feed></feed>')),
    ).toEqual([])
    await expect(queryGlobalSource(input, noWeb, async () => new Response('bad'))).rejects.toThrow(
      'arXiv',
    )
    await expect(
      queryGlobalSource(input, noWeb, async () => new Response('', { status: 429 })),
    ).rejects.toThrow('受限')
  })
  it('reads Atom entries with attributes and keeps feed failures distinct from zero hits', async () => {
    const load = (xml: string) =>
      queryGlobalSource({ source: 'arxiv', query: 'esp32' }, noWeb, async () => new Response(xml))
    const article =
      '<entry xml:lang="en"><id>https://arxiv.org/abs/1901.12345</id><published>2019-01-01</published><title type="text">ESP32</title></entry>'
    expect(await load('<feed>' + article + '</feed>')).toMatchObject([{ title: 'ESP32' }])
    await expect(
      load(
        '<feed><entry><title type="text">Error</title><id>https://arxiv.org/api/errors#badquery</id></entry></feed>',
      ),
    ).rejects.toThrow('arXiv')
    await expect(load('<feed><entry>')).rejects.toThrow('arXiv')
  })
})
