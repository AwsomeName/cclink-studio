import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PublishingAdapterRegistry } from '../publishing-adapter'
import {
  OFFICIAL_PUBLISHING_PACK_API_VERSION,
  OFFICIAL_PUBLISHING_PACK_ID,
  OFFICIAL_PUBLISHING_PACK_SCHEMA_VERSION,
  type OfficialPublishingPackManifest,
} from './pack-contract'
import { signOfficialPackManifest, verifyAndLoadOfficialPackFromDir } from './pack-loader'
import { OfficialPublishingPackManager } from './pack-manager'

const ROOT_DIR = resolve(import.meta.dirname, '../../../..')
const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function createTempPackDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cclink-pub-pack-test-'))
  tempDirs.push(dir)
  return dir
}

function createKeyPair() {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

async function writeSignedPack(
  dir: string,
  entrySource: string,
  privateKeyPem: string,
  manifestOverrides: Partial<OfficialPublishingPackManifest> = {},
) {
  const entryName = manifestOverrides.entry ?? 'pack.cjs'
  const entryBytes = Buffer.from(entrySource, 'utf8')
  const sha256 = createHash('sha256').update(entryBytes).digest('hex')
  if (!entryName.includes('..') && !entryName.startsWith('/')) {
    await writeFile(join(dir, entryName), entryBytes)
  }
  const manifest: OfficialPublishingPackManifest = {
    schemaVersion: OFFICIAL_PUBLISHING_PACK_SCHEMA_VERSION,
    packId: OFFICIAL_PUBLISHING_PACK_ID,
    version: '1.0.0',
    apiVersion: OFFICIAL_PUBLISHING_PACK_API_VERSION,
    platforms: ['zhihu'],
    entry: entryName,
    entrySha256: sha256,
    builtAt: '2026-12-26T00:00:00.000Z',
    keyId: 'key-1',
    ...manifestOverrides,
  }
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await writeFile(join(dir, 'manifest.json'), manifestBytes)
  const sig = signOfficialPackManifest(manifestBytes, privateKeyPem)
  await writeFile(join(dir, 'manifest.sig'), `${sig}\n`, 'utf8')
  return { manifest, manifestBytes }
}

function validMinimalPackSource(marker = 'v1'): string {
  return `
exports.createPlatformAdapterPack = function createPlatformAdapterPack() {
  return {
    apiVersion: 1,
    platforms: ['zhihu'],
    adapters: {
      zhihu: {
        platformId: 'zhihu',
        probe: async () => ({
          adapterId: 'zhihu',
          adapterVersion: 1,
          observedAt: '${marker}',
          url: 'https://zhuanlan.zhihu.com/p/1/edit',
          pageKind: 'editor',
          editor: { recognized: true, bodyTextLength: 1, imageEnumerationComplete: true, images: [] },
          title: { value: '${marker}' },
          selectors: {},
          saveState: 'saved',
          publishedLinks: [],
        }),
        probeDraftList: async () => ({
          adapterId: 'zhihu',
          adapterVersion: 1,
          observedAt: '${marker}',
          pageSupported: true,
          candidates: [],
        }),
        verifyBody: async () => ({
          matches: true,
          textMatches: true,
          textEvidence: '${marker}',
          expectedImages: 0,
          actualImages: 0,
          images: [],
        }),
      },
    },
  };
};
`
}

describe('Official article-publishing adapter pack loader & idle-switch manager', () => {
  it('verifies Ed25519 signature + SHA-256 and executes memory bytes cleanly', async () => {
    const dir = await createTempPackDir()
    const { privateKeyPem, publicKeyPem } = createKeyPair()
    await writeSignedPack(dir, validMinimalPackSource('pack-v1'), privateKeyPem)

    const loaded = await verifyAndLoadOfficialPackFromDir(dir, {
      trustedPublicKeys: { 'key-1': publicKeyPem },
      hostVersion: '0.3.20',
    })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.pack.manifest.version).toBe('1.0.0')
    const zhihu = loaded.pack.adapters.zhihu
    expect(zhihu).toBeDefined()
    const probe = await zhihu!.probe({} as never)
    expect(probe.title.value).toBe('pack-v1')
  })

  it('rejects tampered bundle bytes (hash-mismatch) without executing code', async () => {
    const dir = await createTempPackDir()
    const { privateKeyPem, publicKeyPem } = createKeyPair()
    await writeSignedPack(dir, validMinimalPackSource(), privateKeyPem)
    await writeFile(
      join(dir, 'pack.cjs'),
      'globalThis.__SHOULD_NEVER_RUN__ = true; throw new Error("executed");',
      'utf8',
    )

    const result = await verifyAndLoadOfficialPackFromDir(dir, {
      trustedPublicKeys: { 'key-1': publicKeyPem },
    })
    expect(result).toMatchObject({ ok: false, code: 'hash-mismatch' })
    expect((globalThis as Record<string, unknown>).__SHOULD_NEVER_RUN__).toBeUndefined()
  })

  it('rejects tampered manifest, untrusted keys, revoked keys/versions, incompatible API/host, and path traversal', async () => {
    const { privateKeyPem, publicKeyPem } = createKeyPair()

    // 1. Tampered manifest -> invalid-signature
    const d1 = await createTempPackDir()
    const { manifest } = await writeSignedPack(d1, validMinimalPackSource(), privateKeyPem)
    await writeFile(join(d1, 'manifest.json'), JSON.stringify({ ...manifest, version: '9.9.9' }))
    expect(
      await verifyAndLoadOfficialPackFromDir(d1, { trustedPublicKeys: { 'key-1': publicKeyPem } }),
    ).toMatchObject({ ok: false, code: 'invalid-signature' })

    // 2. Untrusted keyId
    const d2 = await createTempPackDir()
    await writeSignedPack(d2, validMinimalPackSource(), privateKeyPem, { keyId: 'unknown-key' })
    expect(
      await verifyAndLoadOfficialPackFromDir(d2, { trustedPublicKeys: { 'key-1': publicKeyPem } }),
    ).toMatchObject({ ok: false, code: 'untrusted-key' })

    // 3. Revoked keyId
    const d3 = await createTempPackDir()
    await writeSignedPack(d3, validMinimalPackSource(), privateKeyPem)
    expect(
      await verifyAndLoadOfficialPackFromDir(d3, {
        trustedPublicKeys: { 'key-1': publicKeyPem },
        revokedKeyIds: new Set(['key-1']),
      }),
    ).toMatchObject({ ok: false, code: 'revoked-key' })

    // 4. Revoked version
    expect(
      await verifyAndLoadOfficialPackFromDir(d3, {
        trustedPublicKeys: { 'key-1': publicKeyPem },
        revokedVersions: new Set(['1.0.0']),
      }),
    ).toMatchObject({ ok: false, code: 'revoked-version' })

    // 5. Incompatible apiVersion
    const d4 = await createTempPackDir()
    await writeSignedPack(d4, validMinimalPackSource(), privateKeyPem, { apiVersion: 2 })
    expect(
      await verifyAndLoadOfficialPackFromDir(d4, { trustedPublicKeys: { 'key-1': publicKeyPem } }),
    ).toMatchObject({ ok: false, code: 'incompatible-api' })

    // 6. Incompatible minHostVersion
    const d5 = await createTempPackDir()
    await writeSignedPack(d5, validMinimalPackSource(), privateKeyPem, { minHostVersion: '0.4.0' })
    expect(
      await verifyAndLoadOfficialPackFromDir(d5, {
        trustedPublicKeys: { 'key-1': publicKeyPem },
        hostVersion: '0.3.20',
      }),
    ).toMatchObject({ ok: false, code: 'incompatible-host' })

    // 7. Path traversal entry
    const d6 = await createTempPackDir()
    await writeSignedPack(d6, validMinimalPackSource(), privateKeyPem, { entry: '../evil.cjs' })
    expect(
      await verifyAndLoadOfficialPackFromDir(d6, { trustedPublicKeys: { 'key-1': publicKeyPem } }),
    ).toMatchObject({ ok: false, code: 'invalid-entry-path' })
  })

  it('blocks restricted Node/Electron requires inside the verified pack VM loader', async () => {
    const { privateKeyPem, publicKeyPem } = createKeyPair()
    for (const forbidden of [
      'electron',
      'node:child_process',
      'child_process',
      'fs/promises',
      'node:fs/promises',
    ]) {
      const dir = await createTempPackDir()
      await writeSignedPack(dir, `require(${JSON.stringify(forbidden)});`, privateKeyPem)
      const result = await verifyAndLoadOfficialPackFromDir(dir, {
        trustedPublicKeys: { 'key-1': publicKeyPem },
      })
      expect(result).toMatchObject({ ok: false, code: 'load-failed' })
      if (!result.ok) expect(result.message).toContain(forbidden)
    }
  })

  it('stages updates while busy and switches atomically only when idle', async () => {
    const { privateKeyPem, publicKeyPem } = createKeyPair()
    const v1Dir = await createTempPackDir()
    const v2Dir = await createTempPackDir()
    await writeSignedPack(v1Dir, validMinimalPackSource('v1'), privateKeyPem, { version: '1.0.0' })
    await writeSignedPack(v2Dir, validMinimalPackSource('v2'), privateKeyPem, { version: '1.1.0' })

    let busy = false
    const registry = new PublishingAdapterRegistry()
    const manager = new OfficialPublishingPackManager({
      registry,
      verifyOptions: { trustedPublicKeys: { 'key-1': publicKeyPem } },
      isBusy: () => busy,
    })

    // Load v1 while idle -> applies immediately
    const r1 = await manager.loadOrStageFromDir(v1Dir)
    expect(r1).toEqual({ ok: true, applied: true, version: '1.0.0' })
    expect((await registry.get('zhihu').probe({} as never)).title.value).toBe('v1')

    // Load v2 while busy -> stages without disrupting active v1
    busy = true
    const r2 = await manager.loadOrStageFromDir(v2Dir)
    expect(r2).toEqual({ ok: true, applied: false, version: '1.1.0' })
    expect(manager.getStatus().pendingVersion).toBe('1.1.0')
    expect(manager.applyPendingIfIdle()).toBe(false)
    expect((await registry.get('zhihu').probe({} as never)).title.value).toBe('v1')

    // Once idle -> applies v2 atomically
    busy = false
    expect(manager.applyPendingIfIdle()).toBe(true)
    expect(manager.getStatus()).toMatchObject({
      source: 'external-pack',
      pendingVersion: null,
      activeManifest: { version: '1.1.0' },
    })
    expect((await registry.get('zhihu').probe({} as never)).title.value).toBe('v2')

    // Failed load leaves active v2 intact and records lastError
    const badDir = await createTempPackDir()
    const bad = await manager.loadOrStageFromDir(badDir)
    expect(bad).toMatchObject({ ok: false, code: 'missing-manifest' })
    expect((await registry.get('zhihu').probe({} as never)).title.value).toBe('v2')
    expect(manager.getStatus().lastError?.code).toBe('missing-manifest')

    // Unload while busy is refused; once idle reverts to builtin
    busy = true
    expect(manager.unloadExternalPackIfIdle()).toBe(false)
    busy = false
    expect(manager.unloadExternalPackIfIdle()).toBe(true)
    expect(manager.getStatus().source).toBe('builtin')
  })

  it('builds the real 7-platform single-file esbuild pack, signs, verifies, and loads all 7 adapters from memory', async () => {
    const outDir = await createTempPackDir()
    const { privateKeyPem, publicKeyPem } = createKeyPair()

    const requireFromRoot = createRequire(join(ROOT_DIR, 'package.json'))
    const viteEntry = requireFromRoot.resolve('vite')
    const esbuild = createRequire(viteEntry)('esbuild') as {
      build: (options: Record<string, unknown>) => Promise<unknown>
    }

    const entryOut = join(outDir, 'pack.cjs')
    await esbuild.build({
      entryPoints: [join(ROOT_DIR, 'src/main/article-publishing/platforms/index.ts')],
      outfile: entryOut,
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node22',
      minify: true,
      keepNames: false,
      external: ['playwright-core'],
    })

    const entryBytes = await readFile(entryOut)
    const manifest: OfficialPublishingPackManifest = {
      schemaVersion: 1,
      packId: OFFICIAL_PUBLISHING_PACK_ID,
      version: '0.1.0-test',
      apiVersion: 1,
      platforms: ['bilibili', 'toutiao', 'weibo', 'jike', 'juejin', 'zhihu', 'csdn'],
      entry: 'pack.cjs',
      entrySha256: createHash('sha256').update(entryBytes).digest('hex'),
      builtAt: new Date().toISOString(),
      keyId: 'release-test-1',
    }
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    await writeFile(join(outDir, 'manifest.json'), manifestBytes)
    await writeFile(
      join(outDir, 'manifest.sig'),
      `${signOfficialPackManifest(manifestBytes, privateKeyPem)}\n`,
      'utf8',
    )

    const loaded = await verifyAndLoadOfficialPackFromDir(outDir, {
      trustedPublicKeys: { 'release-test-1': publicKeyPem },
    })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(Object.keys(loaded.pack.adapters).sort()).toEqual([
      'bilibili',
      'csdn',
      'jike',
      'juejin',
      'toutiao',
      'weibo',
      'zhihu',
    ])
    expect(loaded.pack.adapters.bilibili?.selectors?.bodyReady).toBeTruthy()
    expect(loaded.pack.adapters.toutiao?.selectors?.disableMusic).toBeTruthy()
    expect(typeof loaded.pack.adapters.csdn?.openInitialDraftSaveSession).toBe('function')
    expect(typeof loaded.pack.adapters.juejin?.writeBody).toBe('function')
    expect(typeof loaded.pack.adapters.zhihu?.writeBody).toBe('function')
    expect(typeof loaded.pack.adapters.weibo?.openPublicationSession).toBe('function')
    expect(typeof loaded.pack.adapters.jike?.openPublicationSession).toBe('function')
    // Ensure spy/override precedence in PublishingAdapterRegistry stays intact
    const customProbe = vi.fn()
    const registry = new PublishingAdapterRegistry({
      zhihu: { probe: customProbe, probeDraftList: vi.fn(), verifyBody: vi.fn() },
    })
    registry.setExternalPackAdapters(loaded.pack.adapters)
    expect(registry.get('zhihu').probe).toBe(customProbe)
    expect(registry.get('bilibili')).toBe(loaded.pack.adapters.bilibili)
  })
})
