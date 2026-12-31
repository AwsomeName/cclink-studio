import { it, expect } from 'vitest'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { BackendStore } from './store'
import { fixture } from './fixture.test-support'
it('protects configuration and rejects stale writes or unknown versions', async () => {
  const { root, config, clean } = await fixture()
  try {
    const store = new BackendStore(root)
    await store.load()
    await store.save(config.id, undefined, config)
    await expect(store.save(config.id, 2)).rejects.toThrow()
    const file = root + '/local-backends.json'
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    for (const bytes of ['{', '{"version":2,"items":[]}']) {
      await writeFile(file, bytes)
      await expect(store.load()).rejects.toThrow()
      await expect(store.save(config.id, 1)).rejects.toThrow()
      expect(await readFile(file, 'utf8')).toBe(bytes)
    }
  } finally {
    await clean()
  }
})
