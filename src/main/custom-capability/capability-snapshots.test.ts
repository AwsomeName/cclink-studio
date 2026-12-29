import { expect, it } from 'vitest'
import { CapabilityLocalStore, projectRef } from './capability-local-store'
import { CapabilitySnapshots } from './capability-snapshots'
import { fingerprint } from './capability-definition'
import { fixture } from './test-fixture'
it('deduplicates consecutive versions and retains the last ready snapshot within 20', async () => {
  const { root, user } = await fixture()
  const snapshots = new CapabilitySnapshots(
    new CapabilityLocalStore(user),
    projectRef(root),
    'demo',
  )
  for (let i = 0; i < 22; i++) {
    const files = new Map([['main.html', Buffer.from(String(i))]])
    const bytes = { files, ...fingerprint(files) }
    const item = await snapshots.save(bytes, 'design')
    if (!i) {
      await snapshots.mark(bytes.hash, 'ready')
      expect((await snapshots.save(bytes, 'rename')).snapshotId).toBe(item.snapshotId)
    }
  }
  const items = await snapshots.list()
  expect(items).toHaveLength(20)
  expect(items.at(-1)).toMatchObject({ health: 'ready', version: 1 })
  expect(items[0].version).toBe(22)
})
