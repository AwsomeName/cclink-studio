import { expect, it } from 'vitest'
import { join } from 'node:path'
import { readdir, stat, writeFile } from 'node:fs/promises'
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
