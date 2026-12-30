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
    const state = await store.state()
    expect(state.consumed).toEqual([])
    await store.saveState(state)
    expect(await store.state()).toEqual(state)
    expect(await readdir(dir)).toContainEqual(expect.stringMatching(/^state\.json\.corrupt-\d+$/))
    expect(await store.recoveryWarning('2026-12-30')).toContain('隔离')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
