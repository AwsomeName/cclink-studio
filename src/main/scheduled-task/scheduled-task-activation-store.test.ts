import { it, expect } from 'vitest'
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScheduledTaskActivationStore } from './scheduled-task-activation-store'
it('upgrades once with private permissions and refuses corrupt primary despite a valid backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'activation-'))
  try {
    const file = join(dir, 'activations.json')
    const store = new ScheduledTaskActivationStore(file)
    const v1 = '{"schemaVersion":1,"activations":{}}'
    await writeFile(file, v1, { mode: 0o600 })
    expect(await store.load()).toEqual({ schemaVersion: 2, activations: {} })
    expect(await readFile(file + '.bak', 'utf8')).toBe(v1)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readFile(file, 'utf8')).toBe('{\n  "schemaVersion": 2,\n  "activations": {}\n}\n')
    await writeFile(file, '{')
    await expect(store.load()).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
