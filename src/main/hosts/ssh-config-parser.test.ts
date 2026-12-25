import { describe, expect, it } from 'vitest'
import { parseSshConfig } from './ssh-config-parser'

describe('parseSshConfig', () => {
  it('reads aliases with their address, user and port', () => {
    const { hosts, warnings } = parseSshConfig(
      ['Host gpu', '  HostName 192.168.1.8', '  User root', '  Port 2222', ''].join('\n'),
    )
    expect(hosts).toEqual([
      { alias: 'gpu', address: '192.168.1.8', port: 2222, user: 'root', proxied: false },
    ])
    expect(warnings).toEqual([])
  })

  it('lists every alias of one block and skips wildcard and negated patterns', () => {
    const { hosts } = parseSshConfig('Host a b !c *.example.com web?\n HostName 10.0.0.1\nHost *\n')
    expect(hosts.map((host) => host.alias)).toEqual(['a', 'b'])
  })

  it('applies defaults from Host * with the first value winning, like ssh', () => {
    const { hosts } = parseSshConfig(
      'User first\nHost a\n HostName a.test\n User second\nHost *\n Port 2200\n User third\n',
    )
    expect(hosts[0]).toMatchObject({ user: 'first', port: 2200, address: 'a.test' })
  })

  it('accepts equals signs, quotes, comments, CRLF and a BOM', () => {
    const { hosts } = parseSshConfig(
      '\uFEFFHost="box"\r\n  HostName = box.local # office\r\n  User "me"\r\n',
    )
    expect(hosts).toEqual([
      { alias: 'box', address: 'box.local', port: 22, user: 'me', proxied: false },
    ])
  })

  it('marks hosts behind a jump host, except ProxyJump none', () => {
    const { hosts } = parseSshConfig('Host a\n ProxyJump none\nHost b\n ProxyJump gate\n')
    expect(hosts.map((host) => host.proxied)).toEqual([false, true])
  })

  it('warns about broken lines, Match and Include, and never evaluates Match', () => {
    const { hosts, warnings } = parseSshConfig(
      '???\nInclude other\nMatch exec "touch /tmp/x"\n HostName evil\nHost ok\n Port abc\n',
    )
    expect(hosts).toEqual([{ alias: 'ok', address: 'ok', port: 22, proxied: false }])
    expect(warnings).toHaveLength(3)
  })

  it('returns nothing for an empty file and never exposes identity files', () => {
    expect(parseSshConfig('').hosts).toEqual([])
    expect(
      JSON.stringify(parseSshConfig('Host a\n IdentityFile ~/.ssh/key\n').hosts),
    ).not.toContain('.ssh/key')
  })
})
