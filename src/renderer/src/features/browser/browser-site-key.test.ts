import { describe, expect, it } from 'vitest'
import { browserSiteKey } from './browser-site-key'

describe('browserSiteKey', () => {
  it('groups subdomains of the same registrable domain', () => {
    expect(browserSiteKey('https://www.jlc.com/newOrder/')).toBe('jlc.com')
    expect(browserSiteKey('https://member.jlc.com/')).toBe('jlc.com')
    expect(browserSiteKey('https://WWW.JLC.COM./')).toBe('jlc.com')
  })

  it('keeps different domains and multi-label suffixes apart', () => {
    expect(browserSiteKey('https://www.jlc-smt.com/order')).toBe('jlc-smt.com')
    expect(browserSiteKey('https://a.example.com.cn/')).toBe('example.com.cn')
    expect(browserSiteKey('https://alice.github.io/')).toBe('alice.github.io')
    expect(browserSiteKey('https://bob.github.io/')).not.toBe(
      browserSiteKey('https://alice.github.io/'),
    )
  })

  it('returns host-only keys for IPs and localhost, and null for non-web URLs', () => {
    expect(browserSiteKey('http://39.107.230.36:36893/')).toBe('39.107.230.36')
    expect(browserSiteKey('http://localhost:5173/')).toBe('localhost')
    expect(browserSiteKey('about:blank')).toBeNull()
    expect(browserSiteKey('file:///tmp/a.html')).toBeNull()
    expect(browserSiteKey('not a url')).toBeNull()
    expect(browserSiteKey(undefined)).toBeNull()
  })
})
