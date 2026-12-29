import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
export async function fixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'capability-')))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  await mkdir(root)
  return { base, root, user: join(base, 'user') }
}
