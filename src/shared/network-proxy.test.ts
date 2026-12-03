import { describe, expect, it } from 'vitest'
import { parseNetworkProxyBypass, parseNetworkProxyUrl } from './network-proxy'

describe('parseNetworkProxyUrl', () => {
  it('accepts host:port and defaults to http', () => {
    expect(parseNetworkProxyUrl('127.0.0.1:7890')).toEqual({
      ok: true,
      proxy: { scheme: 'http', host: '127.0.0.1', port: 7890, url: 'http://127.0.0.1:7890' },
    })
  })

  it('normalizes socks5h to socks5', () => {
    const result = parseNetworkProxyUrl('socks5h://localhost:7891')
    expect(result.ok && result.proxy.url).toBe('socks5://localhost:7891')
  })

  it.each([
    ['', '请填写代理地址'],
    ['https://127.0.0.1:7890', '只支持'],
    ['http://user:pass@127.0.0.1:7890', '账号密码'],
    ['http://127.0.0.1', '端口'],
    ['http://127.0.0.1:7890/path', '只能包含'],
  ])('rejects %s', (input, message) => {
    const result = parseNetworkProxyUrl(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(message)
  })
})

describe('parseNetworkProxyBypass', () => {
  it('splits, dedupes and drops invalid entries', () => {
    expect(parseNetworkProxyBypass('*.cn, intranet.local\n*.cn;bad host!')).toEqual([
      '*.cn',
      'intranet.local',
      'bad',
    ])
  })
})
