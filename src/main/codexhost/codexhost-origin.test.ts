import { hostname, networkInterfaces } from 'node:os'
import { describe, expect, it } from 'vitest'
import { isOwnOrigin } from './codexhost-origin'

describe('isOwnOrigin', () => {
  it('recognizes loopback, this computer’s addresses and its host name', () => {
    expect(isOwnOrigin('http://127.0.0.1:4410')).toBe(true)
    const name = hostname().replace(/\.local$/i, '')
    expect(isOwnOrigin(`https://${name}.local:4410`)).toBe(true)
    const address = Object.values(networkInterfaces())
      .flatMap((items) => items ?? [])
      .find((item) => item.family === 'IPv4' && !item.internal)?.address
    if (address) expect(isOwnOrigin(`https://${address}:4410`)).toBe(true)
  })

  it('does not claim another computer or an unreadable address', () => {
    expect(isOwnOrigin('http://192.168.255.254:4410')).toBe(false)
    expect(isOwnOrigin('https://example.com')).toBe(false)
    expect(isOwnOrigin('not a url')).toBe(false)
  })
})
