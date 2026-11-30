import { describe, expect, it } from 'vitest'
import { buildProxyCoreConfig, parseSubscriptionUrl, redactSubscription } from './proxy-core-config'

describe('buildProxyCoreConfig', () => {
  const config = buildProxyCoreConfig({
    mixedPort: 17890,
    controllerPort: 17891,
    secret: 'abc',
    subscriptionUrl: 'https://sub.example.com/api?token=SECRET',
  })

  it('only listens on loopback and never enables TUN or LAN access', () => {
    expect(config['bind-address']).toBe('127.0.0.1')
    expect(config['allow-lan']).toBe(false)
    expect(config['external-controller']).toBe('127.0.0.1:17891')
    expect(config.secret).toBe('abc')
    expect(config.tun).toEqual({ enable: false })
    for (const key of ['port', 'socks-port', 'redir-port', 'tproxy-port', 'listeners']) {
      expect(config).not.toHaveProperty(key)
    }
  })

  it('uses fixed rules without GEOIP/GEOSITE so the core never downloads geo databases', () => {
    const rules = config.rules as string[]
    expect(rules.at(-1)).toBe('MATCH,节点选择')
    expect(rules.some((rule) => /GEOIP|GEOSITE/.test(rule))).toBe(false)
    expect(config['geo-auto-update']).toBe(false)
  })
})

describe('subscription handling', () => {
  it('accepts http(s) links and exposes only the host', () => {
    expect(parseSubscriptionUrl(' https://sub.example.com/x?token=1 ')).toEqual({
      ok: true,
      url: 'https://sub.example.com/x?token=1',
      host: 'sub.example.com',
    })
    expect(parseSubscriptionUrl('ss://abc').ok).toBe(false)
    expect(parseSubscriptionUrl('').ok).toBe(false)
  })

  it('redacts tokens from logs', () => {
    const url = 'https://sub.example.com/api?token=SECRET'
    const text = `pull ${url} failed; also https://other.example.org/p?k=TOP`
    const redacted = redactSubscription(text, url)
    expect(redacted).not.toContain('SECRET')
    expect(redacted).not.toContain('TOP')
    expect(redacted).toContain('<订阅:sub.example.com>')
    expect(redacted).toContain('https://other.example.org/…')
  })
})
