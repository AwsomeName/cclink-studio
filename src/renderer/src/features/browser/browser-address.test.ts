import { describe, expect, it } from 'vitest'
import { normalizeBrowserAddress } from './browser-address'

describe('browser address input', () => {
  it.each([
    '192.168.31.1',
    '192.168.31.1/cgi-bin/luci/web',
    '10.0.0.1:8080/admin?next=%2F#login',
    '172.16.0.1',
    '172.31.255.254',
    '127.0.0.1:5173',
    '169.254.10.1',
    'localhost:3000',
    'dev.localhost:8080',
    'router.local',
    'ROUTER.LOCAL.',
    '[::1]:3000',
    '[fd12:3456::1]:8080',
    '[fc00::1]',
    '[fe80::1]',
    '[febf::1]',
  ])('defaults an explicit local address to HTTP: %s', (address) => {
    expect(normalizeBrowserAddress(`  ${address}  `)).toBe(`http://${address}`)
  })

  it.each([
    'example.com',
    'example.com/path/192.168.31.1',
    '192.168.31.1.example.com',
    'router.local.example.com',
    '172.15.255.255',
    '172.32.0.1',
    '192.169.0.1',
    '8.8.8.8',
    '[2001:db8::1]',
    '[fec0::1]',
    '192.168.31.1@example.com',
    'user:password@192.168.31.1',
  ])('keeps HTTPS for other addresses: %s', (address) => {
    expect(normalizeBrowserAddress(address)).toBe(`https://${address}`)
  })

  it.each(['https://192.168.31.1/', 'HTTPS://router.local', 'http://example.com/', ''])(
    'preserves an explicit protocol or empty input: %s',
    (address) => expect(normalizeBrowserAddress(` ${address} `)).toBe(address),
  )

  it.each([
    ['github', 'github'],
    ['如何学习 TypeScript', '如何学习 TypeScript'],
    ['vue 3 composition api', 'vue 3 composition api'],
    ['1.5', '1.5'],
    ['天气', '天气'],
  ])('searches non-address input: %s', (input, query) => {
    expect(normalizeBrowserAddress(input)).toBe(
      `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
    )
  })

  it('forces a search with a leading question mark', () => {
    expect(normalizeBrowserAddress('? example.com')).toBe(
      'https://www.bing.com/search?q=example.com',
    )
    expect(normalizeBrowserAddress('?')).toBe('')
  })

  it.each(['github.com', 'sub.example.co.uk/a?b=1', '中文.中国', 'example.xn--fiqs8s'])(
    'opens domain-like input directly: %s',
    (address) => expect(normalizeBrowserAddress(address)).toBe(`https://${address}`),
  )
})
