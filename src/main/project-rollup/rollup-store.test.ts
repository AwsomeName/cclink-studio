import { mkdtemp, realpath, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { RollupStore } from './rollup-store'
it('defaults off and quarantines invalid state', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'store-')))
  try {
    const store = new RollupStore(root, 'source')
    expect((await store.settings()).autoEnabled).toBe(false)
    const dir = join(root, 'project-panorama', 'source', 'rollup')
    await writeFile(join(dir, 'state.json'), '{')
    await expect(store.state()).rejects.toThrow('隔离')
    await expect(store.state()).rejects.toThrow('隔离')
    expect(await readdir(dir)).toEqual([expect.stringContaining('damaged')])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
