import { describe, expect, it } from 'vitest'
import { buildHostEntries, filterHostEntries } from './host-entries'

const host = {
  id: 'h1',
  name: '副机',
  address: '192.168.1.8',
  port: 22,
  user: 'root',
  alias: 'mac2',
  note: '训练',
  links: { codexhost: 'm1' },
}
const sources = {
  hosts: [
    host,
    { ...host, id: 'h2', name: '公网', address: '8.8.8.8', alias: undefined, links: {} },
  ],
  probes: { h1: { reachable: true, latencyMs: 4, message: '', checkedAt: 1 } },
  machines: [
    { id: 'm1', name: 'linked', originKind: 'lan' },
    { id: 'm2', name: 'solo', originKind: 'lan' },
  ],
  machineProbes: { m2: { kind: 'probing' } },
  servers: [{ id: 's1', name: 'cc', hostname: 'cc.local', os: 'mac', status: 'online' }],
  serversStale: false,
  shares: [{ id: 'd1', name: '共享机', online: false }],
} as unknown as Parameters<typeof buildHostEntries>[0]

describe('host entries', () => {
  const entries = buildHostEntries(sources)
  it('merges a linked device into its SSH host and lists the rest once', () => {
    expect(entries.map((entry) => entry.id)).toEqual([
      'h1',
      'h2',
      'codexhost:m2',
      'cclink:s1',
      'share:d1',
      'local',
    ])
    expect(entries[0]!.codexhost?.machine.id).toBe('m1')
    expect(entries.map((entry) => entry.status)).toEqual([
      'online',
      'unknown',
      'checking',
      'online',
      'offline',
      'online',
    ])
    expect(entries[0]!.statusText).toBe('在线 · 4 ms')
  })

  it('does not claim a stale CCLink device is online', () => {
    const stale = buildHostEntries({ ...sources, serversStale: true })
    expect(stale.find((entry) => entry.id === 'cclink:s1')?.status).toBe('unknown')
  })

  it('filters by kind, status, name, address, alias and note', () => {
    const ids = (...args: [Parameters<typeof filterHostEntries>[1], string]) =>
      filterHostEntries(entries, ...args).map((entry) => entry.id)
    expect(ids('ssh', '')).toEqual(['h1', 'h2'])
    expect(ids('collab', '')).toEqual(['h1', 'codexhost:m2', 'cclink:s1', 'share:d1'])
    expect(ids('online', '')).toEqual(['h1', 'cclink:s1', 'local'])
    expect(ids('all', ' MAC2 ')).toEqual(['h1'])
    expect(ids('all', '8.8.8')).toEqual(['h2'])
    expect(ids('all', '训练')).toEqual(['h1', 'h2'])
  })
})
