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

  it('keeps a host online when only its SSH channel is down', () => {
    const down = { reachable: false, message: '连接失败', checkedAt: 1 }
    const build = (kind: string) =>
      buildHostEntries({
        ...sources,
        probes: { h1: down, h2: down },
        machineProbes: {
          m1:
            kind === 'online'
              ? { kind, data: { filesAvailable: true } }
              : { kind, category: 'offline', code: 'unreachable' },
        },
      } as unknown as Parameters<typeof buildHostEntries>[0])
    const [linked, sshOnly] = build('online')
    expect(linked).toMatchObject({
      status: 'online',
      statusText: '在线 · CodexHost',
      sshChannel: { status: 'offline', statusText: '未连通 · 连接失败' },
    })
    expect(sshOnly).toMatchObject({ status: 'offline', statusText: '离线 · 连接失败' })
    expect(filterHostEntries(build('online'), 'online', '').map((e) => e.id)).toContain('h1')
    expect(build('probing')[0]!.status).toBe('checking')
    expect(build('error')[0]).toMatchObject({ status: 'offline', statusText: '离线 · 连接失败' })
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

  it('projects live Android devices and offline remembered Wi-Fi devices without duplicating online addresses', () => {
    const withAndroid = buildHostEntries({
      ...sources,
      adbAvailable: true,
      activeAndroidSerial: '192.168.31.104:41927',
      androidDevices: [
        {
          serial: '192.168.31.104:41927',
          state: 'device',
          isEmulator: false,
          model: 'Pixel 8',
          androidVersion: '15',
          transport: 'wifi',
        },
        {
          serial: 'R5CX209K7LM',
          state: 'unauthorized',
          isEmulator: false,
          transport: 'usb',
        },
      ],
      knownAndroidDevices: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Pixel 8 · 测试主力',
          address: '192.168.31.104:41927',
          note: '日常回归',
          createdAt: '2026-12-27T00:00:00.000Z',
          updatedAt: '2026-12-27T00:00:00.000Z',
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          name: 'OnePlus 12 · 展厅机',
          address: '192.168.31.156:38412',
          note: '离线记忆',
          createdAt: '2026-12-27T00:00:00.000Z',
          updatedAt: '2026-12-27T00:00:00.000Z',
        },
      ],
    })

    const androidOnly = filterHostEntries(withAndroid, 'android', '')
    expect(androidOnly.map((e) => e.id)).toEqual([
      'android:192.168.31.104:41927',
      'android:R5CX209K7LM',
      'android-known:22222222-2222-4222-8222-222222222222',
    ])
    expect(androidOnly[0]).toMatchObject({
      name: 'Pixel 8 · 测试主力',
      status: 'online',
      android: { active: true, transport: 'wifi' },
    })
    expect(androidOnly[1]).toMatchObject({ status: 'unauthorized' })
    expect(androidOnly[2]).toMatchObject({
      name: 'OnePlus 12 · 展厅机',
      status: 'offline',
      statusText: '离线 · 已记忆',
    })
    expect(filterHostEntries(withAndroid, 'all', '日常回归').map((e) => e.id)).toEqual([
      'android:192.168.31.104:41927',
    ])
  })
})
