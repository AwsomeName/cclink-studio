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

const ipcMain = vi.hoisted(() => ({ handle: vi.fn(), removeHandler: vi.fn() }))
vi.mock('electron', () => ({ ipcMain }))

it('limits global cancellation to the trusted requesting renderer and cleans up listeners', async () => {
  const { EventEmitter } = await import('node:events')
  const { registerWebSearchIpc } = await import('./web-search-ipc')
  const { TrustedIpcRegistrationScope } = await import('../ipc/trusted-renderer-guard')
  const { WebSearchService, DEFAULT_WEB_SEARCH_SETTINGS } = await import('./web-search-service')
  const ipcRegistrations = new TrustedIpcRegistrationScope()
  const sender = Object.assign(new EventEmitter(), { id: 1 })
  let release!: (r: Response) => void
  const upstream = vi.fn(
    async (_url: unknown, _init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        release = resolve
      }),
  )
  const service = new WebSearchService({
    statePath: 'unused',
    resolveAgentKey: () => 'fixture',
    resolveOwnKey: () => null,
    fetch: upstream,
  })
  await service.saveSettings({ ...DEFAULT_WEB_SEARCH_SETTINGS, enabled: true })
  registerWebSearchIpc(() => service, { assert: vi.fn(), isTrusted: () => true, ipcRegistrations })
  const call = (channel: string) => ipcMain.handle.mock.calls.find(([name]) => name === channel)![1]
  const cancel = call(webSearchIpcContracts.cancelQuery.channel)
  try {
    const query = call(webSearchIpcContracts.query.channel)(
      { sender },
      { source: 'web', query: 'x', requestId: 5 },
    )
    const signal = upstream.mock.calls[0][1]!.signal!
    expect(await cancel({ sender }, -1)).toMatchObject({ success: false })
    await cancel({ sender: { id: 2 } }, 5)
    expect(signal.aborted).toBe(false)
    await cancel({ sender }, 5)
    expect(signal.aborted).toBe(true)
    release(Response.json({ results: [] }))
    await expect(query).resolves.toMatchObject({ success: false, error: '已取消' })
    expect(sender.listenerCount('destroyed')).toBe(0)
  } finally {
    ipcRegistrations.dispose()
  }
})
