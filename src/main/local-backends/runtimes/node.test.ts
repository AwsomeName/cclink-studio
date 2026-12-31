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

it('公司识别只读根目录和一级清单，推荐生产命令且不从环境文件或代码猜端口', async () => {
  const { root, clean } = await fixture()
  try {
    await mkdir(root + '/frontend/dist', { recursive: true })
    await mkdir(root + '/data')
    await writeFile(
      root + '/package.json',
      JSON.stringify({ scripts: { dev: 'node server.js', start: 'node server.js --production' } }),
    )
    await writeFile(root + '/frontend/package.json', JSON.stringify({ scripts: { dev: 'vite' } }))
    await writeFile(root + '/server.js', 'server.listen(45678)')
    await writeFile(root + '/.env', 'PORT=45679\nFIXTURE=unrelated')
    await writeFile(
      root + '/data/package.json',
      JSON.stringify({ scripts: { start: 'node private.js' } }),
    )
    const drafts = await nodeAdapter.detect(root, { manifestsOnly: true })
    expect(drafts.map((d) => [d.kind, d.draft.start.cwd, d.draft.start.script?.name])).toEqual([
      ['backend', '.', 'start'],
      ['backend', '.', 'dev'],
      ['frontend', 'frontend', 'dev'],
    ])
    expect(drafts[0].frontendBuild).toBe(true)
    expect(drafts[0].draft.environment).toBe('production')
    expect(drafts[1].draft.environment).toBe('staging')
    expect(drafts[2].draft.open.mode).toBe('normal')
    for (const { draft, ports, keys } of drafts) {
      expect(draft.port).toBeUndefined()
      expect(draft.autoStart).toBe(false)
      expect([draft.envFiles, draft.dataDirs, ports, keys]).toEqual([[], [], [], []])
    }
    const preview = await prepare(root, 'project', drafts[0].draft.start)
    expect(preview.args).toEqual(['server.js', '--production'])
    expect(preview.command).toContain('node server.js --production')
    await writeFile(
      root + '/package.json',
      JSON.stringify({ scripts: { start: 'node changed.js' } }),
    )
    expect((await prepare(root, 'project', drafts[0].draft.start)).fingerprint).not.toBe(
      preview.fingerprint,
    )
  } finally {
    await clean()
  }
})
