import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { identityColorIndex } from './identity-color'
import {
  remoteHostColor,
  remoteHostFromKey,
  resetRemoteHostToneCacheForTests,
} from './remote-host-tone'

const key = 'cclink-studio:remote-host-tones:v1'
const uuid = '11111111-1111-4111-8111-111111111111'
const host = (endpointId: string) => ({ transport: 'codexhost' as const, endpointId })
const ids = [
  uuid,
  uuid.slice(0, -1) + '9',
  ...Array.from({ length: 6 }, (_, i) => uuid.slice(0, -1) + (i + 2)),
]
let stored: string | null
const storage = {
  getItem: vi.fn((name: string) => (name === key ? stored : null)),
  setItem: vi.fn((name: string, value: string) => {
    if (name === key) stored = value
  }),
}

beforeEach(() => {
  stored = null
  vi.stubGlobal('localStorage', storage)
})
afterEach(() => {
  resetRemoteHostToneCacheForTests()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('resolves colliding UUIDs and restores the first eight distinct colors in reverse order', () => {
  const colors = ids.map((id) => remoteHostColor(host(id)))
  expect(ids.slice(0, 2).map((id) => identityColorIndex('codexhost:' + id, 8))).toEqual([2, 2])
  expect(colors.slice(0, 2)).toEqual(['var(--remote-host-violet)', 'var(--remote-host-mint)'])
  expect(new Set(colors).size).toBe(8)
  expect(JSON.parse(stored!)).toMatchObject({ ['codexhost:' + uuid]: 'violet' })
  resetRemoteHostToneCacheForTests()
  expect([...ids].reverse().map((id) => remoteHostColor(host(id)))).toEqual([...colors].reverse())
  expect(storage.setItem).toHaveBeenCalledTimes(8)
})

it('balances allocations after eight and evicts the least recently used entry at capacity', () => {
  for (let i = 0; i < 128; i++) remoteHostColor(host('host-' + i))
  const colors = Object.values(JSON.parse(stored!))
  expect(new Set(colors).size).toBe(8)
  for (const tone of new Set(colors)) expect(colors.filter((c) => c === tone)).toHaveLength(16)
  const first = remoteHostColor(host('host-0'))
  remoteHostColor(host('new'))
  const table = JSON.parse(stored!)
  expect(Object.keys(table)).toHaveLength(128)
  expect(table['codexhost:host-1']).toBeUndefined()
  expect(table['codexhost:new']).toBeDefined()
  resetRemoteHostToneCacheForTests()
  expect(remoteHostColor(host('host-0'))).toBe(first)
})

it('skips missing identity before accessing storage and preserves opaque IDs', () => {
  for (const id of ['', '  ', '\t']) expect(remoteHostColor(host(id))).toBeUndefined()
  expect(storage.getItem).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(remoteHostFromKey('codexhost:remote-peer:Mac')).toEqual(host('remote-peer:Mac'))
  expect(remoteHostFromKey('lan:Mac')).toBeUndefined()
  expect(remoteHostFromKey('Mac')).toBeUndefined()
  expect(
    new Set(['Mac', 'mac', 'remote-peer:Mac'].map((id) => remoteHostColor(host(id)))).size,
  ).toBe(3)
})

it('ignores invalid persisted tones, unsupported keys and malformed JSON', () => {
  stored = JSON.stringify({
    ['codexhost:' + uuid]: 'bogus',
    'lan:ignored': 'violet',
    'cclink: ': 'violet',
  })
  expect(remoteHostColor(host(uuid))).toBe('var(--remote-host-violet)')
  expect(Object.keys(JSON.parse(stored!))).toEqual(['codexhost:' + uuid])
  resetRemoteHostToneCacheForTests()
  stored = '{'
  expect(remoteHostColor(host(uuid))).toBe('var(--remote-host-violet)')
})

it.each([
  undefined,
  {
    getItem: () => {
      throw Error('disabled')
    },
    setItem: () => {
      throw Error('quota')
    },
  },
])('keeps an in-memory table if storage is missing or blocked', (unavailable) => {
  vi.stubGlobal('localStorage', unavailable)
  const colors = ids.map((id) => remoteHostColor(host(id)))
  expect(new Set(colors).size).toBe(8)
  expect(remoteHostColor(host(ids[1]))).toBe(colors[1])
})

it('rejects bad palette sizes and keeps legacy tab assignments', () => {
  for (const size of [0, -1, NaN, Infinity, -Infinity, 0.7])
    expect(identityColorIndex(uuid, size)).toBe(0)
  expect(identityColorIndex('device-1', 8, 'legacy')).toBe(1)
  expect(identityColorIndex('device-1', 8)).toBe(6)
})
