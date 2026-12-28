import { expect, it } from 'vitest'
import type { CodexHostAddress } from '../../shared/compute-slots'
import { desktopHostCandidates } from './host-candidates'
function route(
  kind: CodexHostAddress['kind'],
  address: string,
  status: CodexHostAddress['status'] = 'pending',
) {
  return { kind, address, status }
}
it('prefers selected direct, LAN, Tailscale, Serve, linked SSH, then mDNS and drops ports and duplicates', () => {
  const addresses = [
    route('https', 'https://www.example.com'),
    route('https', 'https://mac.ts.net:4000'),
    route('tailscale', 'http://100.64.0.1:3001'),
    route('lan', 'http://[fd00::1]:9001'),
    route('lan', 'http://10.2.3.4:3000', 'selected'),
    route('lan', 'http://mac.local', 'blocked'),
    route('lan', 'http://10.2.3.4'),
    route('lan', 'bad url'),
  ]
  expect(
    desktopHostCandidates({
      addresses,
      sshAddresses: [
        '10.2.3.4',
        '192.168.0.1',
        '8.8.8.8',
        '100.127.1.1',
        '100.128.1.1',
        'Work.ts.net',
        'Mini.local',
      ],
      hostname: 'CC.local',
    }),
  ).toEqual({
    candidates: [
      '10.2.3.4',
      'fd00::1',
      '100.64.0.1',
      'mac.ts.net',
      '192.168.0.1',
      '100.127.1.1',
      'work.ts.net',
      'mini.local',
      'cc.local',
    ],
    reason: null,
  })
  expect(
    desktopHostCandidates({
      addresses: [
        route('lan', 'http://10.0.0.1'),
        route('tailscale', 'http://100.64.0.1', 'selected'),
      ],
    }).candidates[0],
  ).toBe('100.64.0.1')
})
it('excludes IDN mDNS names, unvalidated hostnames and non-local CCLink names', () => {
  expect(
    desktopHostCandidates({
      addresses: [route('lan', 'http://副Mac.local')],
      sshAddresses: ['副Mac.local', 'xn--my-mac.local', 'bad name.local'],
      hostname: 'example.org',
    }),
  ).toEqual({ candidates: [], reason: 'unknown' })
})
it('explains unavailable routes', () => {
  expect(desktopHostCandidates({ loopback: true }).reason).toBe('loopback')
  expect(desktopHostCandidates({ addresses: [route('relay-v2', 'Relay v2')] }).reason).toBe('relay')
  expect(desktopHostCandidates({ addresses: [route('https', 'https://example.org')] }).reason).toBe(
    'public',
  )
  expect(desktopHostCandidates({}).reason).toBe('unknown')
})
