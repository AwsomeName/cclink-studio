import { it, expect } from 'vitest'
import { mkdtemp, writeFile, readFile, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { writeProjectManifest, writeStateFile } from './workspace-state-storage'

it.each([true, false])(
  'rotates a valid manifest only when preserveCurrent=%s',
  async (preserve) => {
    const dir = await mkdtemp(join(tmpdir(), 'manifest-'))
    try {
      const file = join(dir, 'project.json')
      const manifest = { version: 1 as const, projectId: 'own', createdAt: 1 }
      const original = JSON.stringify({ ...manifest, projectId: 'old' })
      await writeFile(file, original)
      await writeFile(file + '.bak', 'kept')
      await writeProjectManifest(file, manifest, preserve)
      expect(await readFile(file + '.bak', 'utf8')).toBe(preserve ? original : 'kept')
      expect(await readFile(file, 'utf8')).toBe(JSON.stringify(manifest, null, 2))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)
it('preserves V2 bytes and refuses a future primary independently of memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'central-'))
  try {
    const file = join(dir, 'workspace-state.json')
    const v2 = { version: 2, workspaces: {}, localWorkspaces: {} }
    const old = JSON.stringify(v2) + '\n'
    await writeFile(file, old)
    await writeStateFile(file, v2)
    expect(await readFile(file + '.bak', 'utf8')).toBe(old)
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(v2, null, 2))
    const future = '{"version":3}'
    await writeFile(file, future)
    await expect(writeStateFile(file, v2)).rejects.toThrow('较新版本')
    expect(await readFile(file, 'utf8')).toBe(future)
    expect(await readFile(file + '.bak', 'utf8')).toBe(old)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
