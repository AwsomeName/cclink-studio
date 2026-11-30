import { createHash } from 'node:crypto'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeResourceCatalogEntry } from './runtime-resource-catalog'

const binary = Buffer.from('#!/bin/sh\necho fake-core\n')
const sha = (value: Buffer): string => createHash('sha256').update(value).digest('hex')
const fakeEntry: RuntimeResourceCatalogEntry = {
  componentId: 'proxy-core-mihomo',
  displayName: 'fake core',
  version: '1.0.0',
  activation: 'domain-managed',
  source: {
    kind: 'direct',
    url: 'https://example.invalid/core.gz',
    sha256: 'unused-by-fake-download',
    size: 1,
    archiveFormat: 'gz',
  },
  files: [{ installedPath: 'mihomo', sha256: sha(binary), size: binary.length, executable: true }],
}

vi.mock('./runtime-resource-catalog', () => ({
  listRuntimeResourceCatalogEntries: () => [fakeEntry],
  getRuntimeResourceCatalogEntry: () => fakeEntry,
}))

const { RuntimeResourceManager } = await import('./runtime-resource-manager')

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function managerWith(payload: Buffer) {
  const root = await mkdtemp(join(tmpdir(), 'cclink-gz-resource-'))
  roots.push(root)
  const downloadDirect = vi.fn(async (_url: string, destination: string) => {
    await writeFile(destination, payload)
  })
  const manager = new RuntimeResourceManager(root, { downloadDirect, downloadNpm: vi.fn() })
  await manager.initialize()
  return manager
}

describe('single-file gz runtime resources', () => {
  it('decompresses, verifies the pinned hash and marks the binary executable', async () => {
    const manager = await managerWith(gzipSync(binary))
    expect((await manager.install('proxy-core-mihomo')).success).toBe(true)
    const resolved = await manager.resolve('proxy-core-mihomo')
    const installed = resolved!.files['mihomo']
    expect((await stat(installed)).mode & 0o777).toBe(0o700)
  })

  it('rejects a payload that expands beyond the declared size', async () => {
    const manager = await managerWith(gzipSync(Buffer.concat([binary, Buffer.alloc(1024)])))
    const result = await manager.install('proxy-core-mihomo')
    expect(result.success).toBe(false)
    await expect(manager.resolve('proxy-core-mihomo')).resolves.toBeNull()
  })

  it('rejects content whose hash does not match the catalog', async () => {
    const tampered = Buffer.from(binary)
    tampered[0] = 0x23 ^ 0xff
    const manager = await managerWith(gzipSync(tampered))
    expect((await manager.install('proxy-core-mihomo')).success).toBe(false)
  })
})
