import { describe, expect, it } from 'vitest'
import { browserSiteKey } from './browser-site-key'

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
