import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedClaudeSdkCatalogEntry } from './claude-runtime-catalog'
import { ClaudeSdkManager } from './claude-sdk-manager'
import { RuntimeComponentManager } from './runtime-component-manager'
import { RuntimeComponentInstallError } from './runtime-install-error'

const PKG_JSON = Buffer.from(
  JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.211' }),
)
const SDK_MJS = Buffer.from('export function query() { return (async function*(){})() }\n')
const LICENSE_MD = Buffer.from('© Anthropic PBC. All rights reserved.\n')
const EXTRA_FILE = Buffer.from('should-not-be-extracted')

const temporaryDirectories: string[] = []

async function temporaryRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  temporaryDirectories.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function fixtureCatalog(): ManagedClaudeSdkCatalogEntry {
  return {
    componentId: 'claude-sdk',
    sdkVersion: '0.3.211',
    packageName: '@anthropic-ai/claude-agent-sdk',
    packageVersion: '0.3.211',
    tarballUrl: 'https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/fixture.tgz',
    tarballIntegrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
    files: {
      'package.json': {
        archivePath: 'package/package.json',
        sha256: sha256(PKG_JSON),
        size: PKG_JSON.length,
      },
      'sdk.mjs': {
        archivePath: 'package/sdk.mjs',
        sha256: sha256(SDK_MJS),
        size: SDK_MJS.length,
      },
      'LICENSE.md': {
        archivePath: 'package/LICENSE.md',
        sha256: sha256(LICENSE_MD),
        size: LICENSE_MD.length,
      },
    },
  }
}

async function createTarball(
  path: string,
  entries: Array<{ name: string; type?: 'file' | 'symlink'; content?: Buffer; linkname?: string }>,
): Promise<void> {
  const archive = pack()
  const chunks: Buffer[] = []
  archive.on('data', (chunk: Buffer) => chunks.push(chunk))
  const finished = new Promise<void>((resolve, reject) => {
    archive.once('end', resolve)
    archive.once('error', reject)
  })
  for (const item of entries) {
    if (item.type === 'symlink') {
      archive.entry({ name: item.name, type: 'symlink', linkname: item.linkname ?? '/etc/passwd' })
    } else {
      const content = item.content ?? Buffer.alloc(0)
      archive.entry({ name: item.name, type: 'file', size: content.length }, content)
    }
  }
  archive.finalize()
  await finished
  await writeFile(path, gzipSync(Buffer.concat(chunks)))
}

function defaultEntries() {
  return [
    { name: 'package/package.json', content: PKG_JSON },
    { name: 'package/sdk.mjs', content: SDK_MJS },
    { name: 'package/LICENSE.md', content: LICENSE_MD },
    { name: 'package/bridge.mjs', content: EXTRA_FILE },
  ]
}

describe('ClaudeSdkManager', () => {
  it('installs only whitelisted files, verifies hashes, and reuses across restarts', async () => {
    const root = await temporaryRoot('cclink-claude-sdk-')
    const catalog = fixtureCatalog()
    const download = vi.fn(async (_url, destination) => {
      await createTarball(destination, defaultEntries())
    })
    const manager = new ClaudeSdkManager(root, {
      download,
      resolveCatalogEntry: () => catalog,
      now: () => 1_766_700_000_000,
    })

    await manager.initialize()
    expect(manager.getStatus().health).toBe('not-installed')

    const install = await manager.install()
    expect(install.success).toBe(true)
    expect(install.status.health).toBe('healthy')
    expect(install.status.installedVersion).toBe('0.3.211')
    expect(download).toHaveBeenCalledOnce()

    const resolved = await manager.resolve()
    expect(await readFile(resolved.entryPath)).toEqual(SDK_MJS)
    expect(await readFile(join(resolved.rootDir, 'package.json'))).toEqual(PKG_JSON)
    expect(await readFile(join(resolved.rootDir, 'LICENSE.md'))).toEqual(LICENSE_MD)
    await expect(readFile(join(resolved.rootDir, 'bridge.mjs'))).rejects.toThrow()

    // App restart simulation: new manager instance reuses verified directory without re-downloading.
    const nextManager = new ClaudeSdkManager(root, {
      download,
      resolveCatalogEntry: () => catalog,
    })
    await nextManager.initialize()
    expect(nextManager.getStatus().health).toBe('healthy')
    expect((await nextManager.install()).success).toBe(true)
    expect(download).toHaveBeenCalledOnce()
  })

  it('rejects path traversal, symlinks, missing files, and tampered sdk.mjs', async () => {
    const catalog = fixtureCatalog()
    const badCases: Array<{
      label: string
      entries: Array<{
        name: string
        type?: 'file' | 'symlink'
        content?: Buffer
        linkname?: string
      }>
      expectedCode: string
    }> = [
      {
        label: 'path traversal',
        entries: [...defaultEntries(), { name: '../escape.js', content: Buffer.from('x') }],
        expectedCode: 'PACKAGE_CONTENT_INVALID',
      },
      {
        label: 'symlink entry',
        entries: [
          ...defaultEntries(),
          { name: 'package/link', type: 'symlink', linkname: '/tmp/a' },
        ],
        expectedCode: 'PACKAGE_CONTENT_INVALID',
      },
      {
        label: 'missing LICENSE.md',
        entries: [
          { name: 'package/package.json', content: PKG_JSON },
          { name: 'package/sdk.mjs', content: SDK_MJS },
        ],
        expectedCode: 'PACKAGE_CONTENT_INVALID',
      },
      {
        label: 'tampered sdk.mjs',
        entries: [
          { name: 'package/package.json', content: PKG_JSON },
          {
            name: 'package/sdk.mjs',
            content: Buffer.from('export function query() { return 1 }\n'),
          },
          { name: 'package/LICENSE.md', content: LICENSE_MD },
        ],
        expectedCode: 'BINARY_INTEGRITY_FAILED',
      },
    ]

    for (const testCase of badCases) {
      const root = await temporaryRoot('cclink-claude-sdk-bad-')
      const manager = new ClaudeSdkManager(root, {
        download: async (_url, destination) => createTarball(destination, testCase.entries),
        resolveCatalogEntry: () => catalog,
      })
      await manager.initialize()
      const result = await manager.install()
      expect(result.success, testCase.label).toBe(false)
      expect(result.status.failure?.code, testCase.label).toBe(testCase.expectedCode)
      await expect(manager.resolve()).rejects.toThrow()
    }
  })

  it('keeps the existing healthy SDK intact when repair fails and recovers interrupted backups', async () => {
    const root = await temporaryRoot('cclink-claude-sdk-recover-')
    const catalog = fixtureCatalog()
    let shouldFail = false
    const manager = new ClaudeSdkManager(root, {
      download: async (_url, destination) => {
        if (shouldFail) {
          throw new RuntimeComponentInstallError('PACKAGE_INTEGRITY_FAILED', 'sha512 mismatch')
        }
        await createTarball(destination, defaultEntries())
      },
      resolveCatalogEntry: () => catalog,
    })

    await manager.initialize()
    expect((await manager.install()).success).toBe(true)

    shouldFail = true
    const repair = await manager.repair()
    expect(repair.success).toBe(false)
    expect(repair.status.health).toBe('healthy')
    expect(repair.error).toContain('已保留原版本')

    // Simulate crash right after moving published version to backup.
    const versionDir = join(root, 'claude-sdk', '0.3.211')
    const backupDir = join(root, 'claude-sdk', '.backup-0.3.211')
    await rename(versionDir, backupDir)

    const recovered = new ClaudeSdkManager(root, {
      resolveCatalogEntry: () => catalog,
    })
    await recovered.initialize()
    expect(recovered.getStatus().health).toBe('healthy')
    expect(await readFile((await recovered.resolve()).entryPath)).toEqual(SDK_MJS)
  })

  it('integrates with RuntimeComponentManager independently of platform runtime support', async () => {
    const root = await temporaryRoot('cclink-runtime-mgr-sdk-')
    const catalog = fixtureCatalog()
    const manager = new RuntimeComponentManager(root, {
      platform: 'linux',
      arch: 'x64',
      resolveCatalogEntry: () => null,
      resolveSdkCatalogEntry: () => catalog,
      downloadSdk: async (_url, destination) => createTarball(destination, defaultEntries()),
    })

    await manager.initialize()
    expect(manager.getManagedClaudeStatus().supported).toBe(false)
    expect(manager.getManagedClaudeSdkStatus().health).toBe('not-installed')

    const install = await manager.installManagedClaudeSdk()
    expect(install.success).toBe(true)
    expect(install.status.installedVersion).toBe('0.3.211')
    const resolved = await manager.resolveManagedClaudeSdk()
    expect(resolved.sdkVersion).toBe('0.3.211')

    // Runtime tampering detected by resolve() immediately flips manager status to damaged.
    await writeFile(resolved.entryPath, 'tampered-after-install')
    await expect(manager.resolveManagedClaudeSdk()).rejects.toThrow('校验失败')
    expect(manager.getManagedClaudeSdkStatus().health).toBe('damaged')

    const uninstall = await manager.uninstallManagedClaudeSdk()
    expect(uninstall.success).toBe(true)
    expect(manager.getManagedClaudeSdkStatus().health).toBe('not-installed')
  })
})
