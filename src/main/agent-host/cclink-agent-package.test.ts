import { createHash } from 'node:crypto'
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPackageStore, extractNpmArchive, placeHostComponents } from './cclink-agent-package'

type Entry = { name: string; body?: string; mode?: number; type?: 'symlink'; linkname?: string }

async function tarball(entries: Entry[]): Promise<Buffer> {
  const archive = pack()
  for (const { body = '', ...header } of entries) archive.entry(header, body)
  archive.finalize()
  const chunks: Buffer[] = []
  for await (const chunk of archive) chunks.push(chunk as Buffer)
  return gzipSync(Buffer.concat(chunks))
}

const integrity = (data: Buffer): string =>
  `sha512-${createHash('sha512').update(data).digest('base64')}`

describe('AgentPackageStore', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'agent-store-'))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    return rm(root, { recursive: true, force: true })
  })

  it('resolves latest through the shared registry fallback and keeps the mirror integrity', async () => {
    const dist = {
      tarball: 'https://registry.npmmirror.com/chatcc-agent/-/chatcc-agent-1.2.3.tgz',
      integrity: integrity(Buffer.from('agent')),
    }
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ name: 'chatcc-agent', version: '1.2.3', dist }))
    vi.stubGlobal('fetch', fetch)
    await expect(new AgentPackageStore(root).latest()).resolves.toEqual({
      version: '1.2.3',
      ...dist,
    })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://registry.npmjs.org/chatcc-agent/latest',
      'https://registry.npmmirror.com/chatcc-agent/latest',
    ])
  })

  async function storeWith(lockEntry: Record<string, unknown> = {}, name = 'chatcc-agent') {
    const dependency = await tarball([{ name: 'package/package.json', body: '{"name":"ws"}' }])
    const agent = await tarball([
      { name: 'package/package.json', body: JSON.stringify({ name, version: '1.2.3' }) },
      {
        name: 'package/npm-shrinkwrap.json',
        body: JSON.stringify({
          packages: {
            '': {},
            'node_modules/ws': {
              resolved: 'https://registry.npmjs.org/ws',
              integrity: integrity(dependency),
              ...lockEntry,
            },
            'node_modules/jest': { dev: true, resolved: 'https://registry.npmjs.org/jest' },
            'node_modules/sdk': { optional: true, resolved: 'https://registry.npmjs.org/sdk' },
          },
        }),
      },
    ])
    const requested: string[] = []
    const store = new AgentPackageStore(join(root, 'versions'), {
      fetchJson: async () => ({
        name: 'chatcc-agent',
        version: '1.2.3',
        dist: { tarball: 'https://registry.npmjs.org/agent', integrity: integrity(agent) },
      }),
      download: async (url, destination) => {
        requested.push(url)
        await writeFile(destination, url.endsWith('/agent') ? agent : dependency)
      },
    })
    return { store, requested }
  }

  it('installs the package with only its required locked dependencies', async () => {
    const { store, requested } = await storeWith()
    const progress: string[] = []
    await store.install(await store.latest(), (text) => progress.push(text))
    expect(requested).toEqual(['https://registry.npmjs.org/agent', 'https://registry.npmjs.org/ws'])
    expect(await store.isInstalled('1.2.3')).toBe(true)
    expect(
      await readFile(join(store.packageRoot('1.2.3'), 'node_modules/ws/package.json'), 'utf8'),
    ).toContain('ws')
    expect(progress.at(-1)).toBe('正在下载依赖 1/1')
    expect(await readdir(join(root, 'versions'))).toEqual(['1.2.3'])
  })

  it.each([
    ['a dependency without SHA-512', { integrity: 'sha1-abc' }, undefined],
    ['another package name', {}, 'other'],
  ])('refuses %s and leaves nothing behind', async (_label, lockEntry, name) => {
    const { store } = await storeWith(lockEntry, name)
    await expect(store.install(await store.latest(), () => undefined)).rejects.toThrow()
    expect(await store.isInstalled('1.2.3')).toBe(false)
    expect(await readdir(join(root, 'versions'))).toEqual([])
  })

  it('refuses a dependency path outside node_modules', async () => {
    const { store } = await storeWith()
    const bad = await tarball([
      { name: 'package/package.json', body: '{"name":"chatcc-agent","version":"1.2.3"}' },
      {
        name: 'package/npm-shrinkwrap.json',
        body: JSON.stringify({
          packages: { 'node_modules/../../x': { resolved: 'https://x', integrity: 'sha512-x' } },
        }),
      },
    ])
    const hostile = new AgentPackageStore(join(root, 'versions'), {
      download: (_url, destination) => writeFile(destination, bad),
    })
    await expect(hostile.install(await store.latest(), () => undefined)).rejects.toThrow(
      '无法校验的条目',
    )
  })

  it.each<[string, Entry]>([
    ['path traversal', { name: 'package/../../evil', body: 'x' }],
    ['a symlink', { name: 'package/link', type: 'symlink', linkname: '/etc/passwd' }],
  ])('rejects an archive with %s', async (_label, entry) => {
    const archive = join(root, 'bad.tgz')
    await writeFile(archive, await tarball([entry]))
    await expect(extractNpmArchive(archive, join(root, 'out'))).rejects.toThrow('不允许的内容')
  })

  it('rejects registry answers for another package or an unsafe version', async () => {
    for (const data of [null, { name: 'x' }, { name: 'chatcc-agent', version: '../1' }]) {
      const store = new AgentPackageStore(root, { fetchJson: async () => data })
      await expect(store.latest()).rejects.toThrow('版本信息无效')
    }
    expect(() => new AgentPackageStore(root).packageRoot('../../etc')).toThrow()
  })

  it('places native parts where the Agent looks and reports only what is missing', async () => {
    const { store } = await storeWith()
    await store.install(await store.latest(), () => undefined)
    const helper = join(root, 'helper')
    await copyFile('/bin/echo', helper)
    const components = {
      nodePtyRoot: join(process.cwd(), 'node_modules/node-pty'),
      claudeAgentSdkRoot: join(root, 'absent'),
      fileHelper: helper,
    }
    if (process.platform === 'linux') {
      // node-pty builds spawn-helper only on Mac. Check the real missing part,
      // then exercise the complete package layout without changing node_modules.
      expect(await placeHostComponents(store, '1.2.3', components)).toEqual(['终端', 'Claude'])
      const fixture = join(root, 'pty')
      await mkdir(join(fixture, 'build/Release'), { recursive: true })
      for (const part of ['package.json', 'lib', 'build/Release/pty.node']) {
        await cp(join(components.nodePtyRoot, part), join(fixture, part), { recursive: true })
      }
      await copyFile(helper, join(fixture, 'build/Release/spawn-helper'))
      components.nodePtyRoot = fixture
    }
    const missing = await placeHostComponents(store, '1.2.3', components)
    expect(missing).toEqual(['Claude'])
    const spawnHelper = join(store.modulesRoot('1.2.3'), 'node-pty/build/Release/spawn-helper')
    expect((await stat(spawnHelper)).mode & 0o111).not.toBe(0)
  })
})
