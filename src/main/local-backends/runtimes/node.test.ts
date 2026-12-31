import { it, expect } from 'vitest'
import { writeFile, mkdir, access } from 'node:fs/promises'
import { nodeAdapter, prepare, childEnv } from './node'
import { fixture } from '../fixture.test-support'
it('detects only root and first level without executing package scripts', async () => {
  const { root, clean } = await fixture()
  try {
    expect(await nodeAdapter.detect(root)).toEqual([])
    await mkdir(root + '/a/b', { recursive: true })
    for (const path of ['', '/a', '/a/b'])
      await writeFile(
        root + path + '/package.json',
        JSON.stringify({
          scripts: { prestart: 'touch side', start: 'node server.js', poststart: 'echo done' },
        }),
      )
    const drafts = await nodeAdapter.detect(root)
    expect(drafts).toHaveLength(2)
    const info = await prepare(root, 'test', drafts[0].draft.start)
    expect(info.command).toContain('touch side')
    expect(info.command).toContain('echo done')
    expect(childEnv(drafts[0].draft.start)).not.toHaveProperty('NODE_OPTIONS')
    await expect(access(root + '/side')).rejects.toThrow()
  } finally {
    await clean()
  }
})

it('never returns secret flags from project scripts in a detection draft or approval', async () => {
  const { root, config, clean } = await fixture()
  try {
    for (const line of [
      'node server.js --token=fixture123',
      'node server.js --password fixture123',
    ]) {
      await writeFile(root + '/package.json', JSON.stringify({ scripts: { start: line } }))
      expect(await nodeAdapter.detect(root)).toEqual([])
      await expect(
        prepare(root, 'test', { ...config.start, script: { manager: 'npm', name: 'start' } }),
      ).rejects.toThrow('敏感')
    }
  } finally {
    await clean()
  }
})
