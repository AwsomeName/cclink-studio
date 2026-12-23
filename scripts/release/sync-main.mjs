// Explicit sync-only entry for the release session. Development never imports it.
import { delivery } from './delivery.mjs'
import { mainLock, publisherLock, withLock } from './coordination.mjs'
import { command } from './source-checks.mjs'
import { resolve } from 'node:path'

const common = resolve(command('git', ['rev-parse', '--git-common-dir']).trim())
const repo = delivery()
await withLock(publisherLock(common), { kind: 'release' }, async () => {
  const { head } = repo.status()
  await repo.checkLocal(head)
  await withLock(mainLock(common), { kind: 'release' }, () => repo.flush(head))
  console.log('已同步 main', head)
})
