import { createHash, hash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { sessionKey, matchesSession, projectSession } from './codexhost-session-key'

vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  return { ...crypto, createHash: vi.fn(crypto.createHash) }
})
const target = (id: string) => ({ machineId: 'machine', workspacePath: '/w', id })
it('perf D1 hashes ten thousand calls once and reuses the list projection', () => {
  const row = target('same')
  const spy = vi.mocked(createHash).mockClear()
  const start = performance.now()
  const key = sessionKey(row)
  for (let i = 1; i < 10000; i++) matchesSession(row, key)
  const count = spy.mock.calls.length
  const ms = performance.now() - start
  spy.mockClear()
  const list = Array.from(
    { length: 50 },
    (_, i) => target('row' + i) as Parameters<typeof projectSession>[0],
  )
  const refresh = () => {
    list.forEach(sessionKey)
    return list.map(projectSession)
  }
  refresh()
  const cold = spy.mock.calls.length
  list[0]!.title = 'new'
  expect(refresh()[0]!.title).toBe('new')
  const hot = spy.mock.calls.length - cold
  console.info('perf D1', { count, cold, hot, ms })
  expect([count, cold, hot]).toEqual([1, 50, 0])
})
it('keeps exact tuple boundaries and follows in-place changes', () => {
  const row = target('🙂')
  const keys = new Set()
  for (const [machineId, workspacePath] of [
    ['a:b', 'c'],
    ['a', 'b:c'],
    ['a', 'c'],
    ['a', '文'],
    ['b', '文'],
  ] as const) {
    Object.assign(row, { machineId, workspacePath })
    const key = sessionKey(row)
    expect(key).toBe(
      'ch1:' + hash('sha256', JSON.stringify([machineId, workspacePath, row.id]), 'base64url'),
    )
    keys.add(key)
  }
  expect(keys.size).toBe(5)
})
it('evicts least recently used tuples at 512 and bypasses oversized inputs', () => {
  for (let i = 0; i < 512; i++) sessionKey(target('cache' + i))
  const spy = vi.mocked(createHash).mockClear()
  sessionKey(target('cache0'))
  sessionKey(target('cache512'))
  sessionKey(target('cache0'))
  sessionKey(target('cache1'))
  expect(spy).toHaveBeenCalledTimes(2)
  for (let i = 0; i < 2; i++) sessionKey(target('x'.repeat(4096)))
  expect(spy).toHaveBeenCalledTimes(4)
})
