import { describe, expect, it } from 'vitest'
import { allowsAccountNavigation, browserSiteKey } from './browser-site-key'

describe('browserSiteKey', () => {
  it('groups subdomains of the same registrable domain', () => {
    expect(browserSiteKey('https://www.jlc.com/newOrder/')).toBe('https://jlc.com')
    expect(browserSiteKey('https://member.jlc.com/')).toBe('https://jlc.com')
    expect(browserSiteKey('https://WWW.JLC.COM./')).toBe('https://jlc.com')
  })

  it('keeps different domains and multi-label suffixes apart', () => {
    expect(browserSiteKey('https://www.jlc-smt.com/order')).toBe('https://jlc-smt.com')
    expect(browserSiteKey('https://a.example.com.cn/')).toBe('https://example.com.cn')
    expect(browserSiteKey('https://alice.github.io/')).toBe('https://alice.github.io')
    expect(browserSiteKey('https://bob.github.io/')).not.toBe(
      browserSiteKey('https://alice.github.io/'),
    )
  })

  it('returns exact origins for IPs and localhost, and null for non-web URLs', () => {
    expect(browserSiteKey('http://203.0.113.10:36893/')).toBe('http://203.0.113.10:36893')
    expect(browserSiteKey('http://localhost:5173/')).toBe('http://localhost:5173')
    expect(browserSiteKey('https://a.gitee.io')).not.toBe(browserSiteKey('https://b.gitee.io'))
    expect(browserSiteKey('https://a.team.internal')).not.toBe(
      browserSiteKey('https://b.team.internal'),
    )
    expect(browserSiteKey('http://localhost:3000')).not.toBe(
      browserSiteKey('http://localhost:3001'),
    )
    expect(browserSiteKey('http://www.aliyun.com')).not.toBe(
      browserSiteKey('https://www.aliyun.com'),
    )
    expect(browserSiteKey('about:blank')).toBeNull()
    expect(browserSiteKey('file:///tmp/a.html')).toBeNull()
    expect(browserSiteKey('not a url')).toBeNull()
    expect(browserSiteKey(undefined)).toBeNull()
  })
})

describe('账号导航范围', () => {
  const allowedOrigins = ['https://register.example.com', 'https://confirmed.other.net']
  const scope = { allowedOrigins, allowedSiteKey: 'https://example.com' }
  it('同站范围只适用于普通任务，人工确认的其他来源保持精确匹配', () => {
    expect(allowsAccountNavigation(scope, 'https://www.example.com/')).toBe(true)
    expect(allowsAccountNavigation({ allowedOrigins }, 'https://www.example.com/')).toBe(false)
    expect(
      allowsAccountNavigation({ ...scope, affairId: 'article' }, 'https://www.example.com/'),
    ).toBe(false)
    expect(allowsAccountNavigation(scope, 'https://confirmed.other.net/')).toBe(true)
    expect(allowsAccountNavigation(scope, 'https://user.other.net/')).toBe(false)
  })
  it.each([
    'http://www.example.com/',
    'https://www.example.com:8443/',
    'https://www.example.com.evil.net/',
    'https://user:password@register.example.com/',
    'blob:https://register.example.com/id',
    'about:blank',
    'wrong',
  ])('不为 %s 复用登录', (url) => {
    expect(allowsAccountNavigation(scope, url)).toBe(false)
  })
})
