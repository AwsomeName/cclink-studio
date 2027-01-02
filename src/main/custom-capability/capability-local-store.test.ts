import { expect, it } from 'vitest'
import { join } from 'node:path'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { CapabilityLocalStore, projectKey } from './capability-local-store'
import { fixture } from './test-fixture'
it('serializes updates, stores private JSON and quarantines the entire damaged registry', async () => {
  const { root, user } = await fixture()
  const store = new CapabilityLocalStore(user)
  const key = projectKey(root)
  await Promise.all([
    store.transaction(key, 'demo', (e) => {
      e.sessions = { work: 'w', design: 'd' }
    }),
    store.transaction(key, 'demo', (e) => {
      e.selection = { id: '1', title: 'text' }
    }),
  ])
  expect(await store.transaction(key, 'demo')).toMatchObject({
    sessions: { work: 'w', design: 'd' },
    selection: { id: '1' },
  })
  const path = join(store.directory, 'registry.json')
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  await writeFile(path, '{"version":1,"entries":{"bad":true}}')
  expect(await store.transaction(key, 'demo')).toEqual({})
  expect(await readdir(store.directory)).toEqual([expect.stringMatching(/^registry.json.corrupt-/)])
})

it('keeps the v1 registry readable, isolates home choices and preserves them on failed commits', async () => {
  const { root, user } = await fixture()
  const store = new CapabilityLocalStore(user)
  const a = { key: projectKey(root), assertCurrent: () => {} }
  const b = { ...a, key: '1'.repeat(64) }
  const registry = join(store.directory, 'registry.json')
  await store.transaction(a.key, 'demo', (e) => {
    e.sessions = { work: 'old' }
  })
  const original = await readFile(registry, 'utf8')
  expect(await store.home(a)).toBeNull()
  await Promise.all([store.home(a, 'demo'), store.home(b, 'two')])
  expect(await readFile(registry, 'utf8')).toBe(original)
  const restored = new CapabilityLocalStore(user)
  expect(await restored.home(b)).toBe('two')
  let checks = 0
  await expect(
    restored.home(
      {
        ...a,
        assertCurrent: () => {
          if (++checks > 1) throw Error('stale')
        },
      },
      'another',
    ),
  ).rejects.toThrow('stale')
  expect(await restored.home(a)).toBe('demo')
  expect(await restored.home(a, null)).toBeNull()
  expect(await restored.home(b)).toBe('two')
})
