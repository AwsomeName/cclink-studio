import { describe, expect, it } from 'vitest'
import { buildBrowserAddressSuggestions } from './browser-address-suggestions'
import { normalizeBrowserAddress } from './browser-address'

describe('buildBrowserAddressSuggestions', () => {
  it('returns nothing for an empty query', () => {
    expect(
      buildBrowserAddressSuggestions({ query: '  ', engine: 'bing', bookmarks: [], history: [] }),
    ).toEqual([])
  })

  it('puts the Enter action first, using the configured search engine', () => {
    const [first] = buildBrowserAddressSuggestions({
      query: 'electron docs',
      engine: 'google',
      bookmarks: [],
      history: [],
    })
    expect(first).toMatchObject({
      kind: 'search',
      url: 'https://www.google.com/search?q=electron%20docs',
      detail: 'Google 搜索',
    })
  })

  it('treats a hostname as an address to open', () => {
    const [first] = buildBrowserAddressSuggestions({
      query: 'github.com',
      engine: 'bing',
      bookmarks: [],
      history: [],
    })
    expect(first).toMatchObject({ kind: 'open', url: 'https://github.com' })
  })

  it('ranks bookmarks and host-prefix matches above loose history matches and dedupes', () => {
    const suggestions = buildBrowserAddressSuggestions({
      query: 'git',
      engine: 'bing',
      bookmarks: [{ url: 'https://github.com/', title: 'GitHub', at: 1 }],
      history: [
        { url: 'https://github.com/', title: 'GitHub', at: 50 },
        { url: 'https://example.com/git-guide', title: 'Guide', at: 99 },
        { url: 'https://gitlab.com/', title: 'GitLab', at: 10 },
        { url: 'https://unrelated.com/', title: 'Nope', at: 100 },
      ],
    })
    expect(suggestions.map((item) => [item.kind, item.url])).toEqual([
      ['search', 'https://www.bing.com/search?q=git'],
      ['bookmark', 'https://github.com/'],
      ['history', 'https://gitlab.com/'],
      ['history', 'https://example.com/git-guide'],
    ])
  })

  it('requires every token to match and skips the current page and non-web urls', () => {
    const suggestions = buildBrowserAddressSuggestions({
      query: 'react hooks',
      engine: 'bing',
      currentUrl: 'https://react.dev/reference/hooks',
      bookmarks: [],
      history: [
        { url: 'https://react.dev/reference/hooks', title: 'Hooks', at: 3 },
        { url: 'https://react.dev/learn', title: 'Learn React hooks', at: 2 },
        { url: 'https://react.dev/blog', title: 'Blog', at: 1 },
        { url: 'file:///tmp/react-hooks.html', title: 'react hooks', at: 4 },
      ],
    })
    expect(suggestions.slice(1).map((item) => item.url)).toEqual(['https://react.dev/learn'])
  })
})

describe('normalizeBrowserAddress search engine', () => {
  it('defaults to Bing and honours the chosen engine', () => {
    expect(normalizeBrowserAddress('hello world')).toBe(
      'https://www.bing.com/search?q=hello%20world',
    )
    expect(normalizeBrowserAddress('hello', 'baidu')).toBe('https://www.baidu.com/s?wd=hello')
    expect(normalizeBrowserAddress('?example.com', 'duckduckgo')).toBe(
      'https://duckduckgo.com/?q=example.com',
    )
  })
})
