import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArticlePublishingService } from '../article-publishing-service'
import { PublishingAdapter, PublishingAdapterRegistry } from '../publishing-adapter'
import {
  bootstrapOfficialPublishingPack,
  resolveOfficialPackDir,
  resolveOfficialPackVerifyOptions,
} from './pack-bootstrap'
import {
  OFFICIAL_PUBLISHING_PACK_API_VERSION,
  OFFICIAL_PUBLISHING_PACK_ID,
  OFFICIAL_PUBLISHING_PACK_SCHEMA_VERSION,
  type OfficialPublishingPackManifest,
} from './pack-contract'
import { signOfficialPackManifest } from './pack-loader'
import { OfficialPublishingPackManager } from './pack-manager'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function createTempDir(prefix = 'cclink-pack-bootstrap-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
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

async function writeValidZhihuPack(dir: string, privateKeyPem: string, keyId = 'dev-ephemeral-1') {
  const source = `
exports.createPlatformAdapterPack = function () {
  return {
    apiVersion: 1,
    platforms: ['zhihu'],
    adapters: {
      zhihu: {
        platformId: 'zhihu',
        probe: async () => ({
          adapterId: 'zhihu',
          adapterVersion: 1,
          observedAt: '2026-12-26T00:00:00.000Z',
          url: 'https://zhuanlan.zhihu.com/p/1/edit',
          pageKind: 'editor',
          editor: { recognized: true, bodyTextLength: 5, imageEnumerationComplete: true, images: [] },
          title: { value: '外置包标题' },
          selectors: {},
          saveState: 'saved',
          publishedLinks: [],
        }),
        probeDraftList: async () => ({
          adapterId: 'zhihu',
          adapterVersion: 1,
          observedAt: '2026-12-26T00:00:00.000Z',
          pageSupported: true,
          candidates: [],
        }),
        verifyBody: async () => ({
          matches: true,
          textMatches: true,
          textEvidence: 'ok',
          expectedImages: 0,
          actualImages: 0,
          images: [],
        }),
      },
    },
  };
};
`
  const entryBytes = Buffer.from(source, 'utf8')
  await writeFile(join(dir, 'pack.cjs'), entryBytes)
  const manifest: OfficialPublishingPackManifest = {
    schemaVersion: OFFICIAL_PUBLISHING_PACK_SCHEMA_VERSION,
    packId: OFFICIAL_PUBLISHING_PACK_ID,
    version: '1.2.3',
    apiVersion: OFFICIAL_PUBLISHING_PACK_API_VERSION,
    platforms: ['zhihu'],
    entry: 'pack.cjs',
    entrySha256: createHash('sha256').update(entryBytes).digest('hex'),
    builtAt: '2026-12-26T00:00:00.000Z',
    keyId,
  }
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await writeFile(join(dir, 'manifest.json'), manifestBytes)
  await writeFile(
    join(dir, 'manifest.sig'),
    `${signOfficialPackManifest(manifestBytes, privateKeyPem)}\n`,
    'utf8',
  )
}

describe('Official publishing pack main-process bootstrap & no-builtin graceful degradation (Step 4b)', () => {
  it('degrades cleanly without crashing when built with builtinFallback: false and no pack installed', async () => {
    const registry = new PublishingAdapterRegistry(undefined, { builtinFallback: false })
    const adapter = new PublishingAdapter(registry)
    const manager = new OfficialPublishingPackManager({
      registry,
      verifyOptions: { trustedPublicKeys: {} },
      isBusy: () => false,
    })

    expect(registry.isPlatformAvailable('zhihu')).toBe(false)
    expect(registry.getAvailablePlatformIds()).toEqual([])
    expect(manager.getStatus()).toMatchObject({
      source: 'none',
      availablePlatforms: [],
      activeManifest: null,
    })

    const fakePage = { url: () => 'https://zhuanlan.zhihu.com/p/1/edit' } as never
    const probe = await adapter.probe(fakePage, undefined, undefined, [], 'zhihu')
    expect(probe.pageKind).toBe('unsupported')
    expect(probe.publicationBlocker).toContain('官方文章发布适配包未安装或未通过校验')
    const body = await adapter.verifyBody(fakePage, '<p>test</p>', [], 'zhihu')
    expect(body.matches).toBe(false)

    // ArticlePublishingService rejects starting a task with ADAPTER_PACK_UNAVAILABLE without throwing
    const affairId = '11111111-1111-4111-8111-111111111111'
    const webAffairService = {
      getProjectSnapshot: vi.fn(() => ({
        success: true,
        data: {
          affairs: [
            {
              id: affairId,
              kind: 'article-publishing',
              articlePublishing: {
                adapterId: 'zhihu',
                source: { markdownPath: '/tmp/a.md' },
                fields: { title: '测试' },
                assets: [],
              },
            },
          ],
        },
      })),
    }
    const service = new ArticlePublishingService(
      {} as never,
      webAffairService as never,
      undefined,
      undefined,
      undefined,
      adapter,
    )
    const startResult = await service.startTask(
      {
        workspaceRef: { kind: 'local', path: '/tmp/ws' },
        affairId,
      },
      '22222222-2222-4222-8222-222222222222',
    )
    expect(startResult).toMatchObject({
      success: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: expect.stringContaining('官方文章发布适配包未安装或未通过校验'),
      },
    })
  })

  it('quietly skips missing default userData pack without recording an error', async () => {
    const userDataPath = await createTempDir('cclink-userdata-')
    const registry = new PublishingAdapterRegistry(undefined, { builtinFallback: false })
    const manager = new OfficialPublishingPackManager({
      registry,
      verifyOptions: { trustedPublicKeys: {} },
      isBusy: () => false,
    })
    const logs: string[] = []

    expect(resolveOfficialPackDir({ userDataPath, env: {} })).toEqual({
      dir: join(userDataPath, 'official-packs', 'article-publishing'),
      explicit: false,
    })

    await bootstrapOfficialPublishingPack({
      manager,
      userDataPath,
      env: {},
      log: (msg) => logs.push(msg),
    })

    expect(logs).toEqual([])
    expect(manager.getStatus()).toMatchObject({
      source: 'none',
      lastError: null,
    })
  })

  it('loads explicit dev pack when !isPackaged, but strictly ignores dev pubkey env when isPackaged === true', async () => {
    const packDir = await createTempDir('cclink-pack-dev-')
    const userDataPath = await createTempDir('cclink-userdata-')
    const { privateKeyPem, publicKeyPem } = createKeyPair()
    const pubKeyPath = join(packDir, 'dev-pub.pem')
    await writeFile(pubKeyPath, publicKeyPem, 'utf8')
    await writeValidZhihuPack(packDir, privateKeyPem, 'dev-ephemeral-1')

    const env = {
      CCLINK_ARTICLE_PUBLISHING_PACK_DIR: packDir,
      CCLINK_ARTICLE_PUBLISHING_PACK_DEV_PUBKEY_PATH: pubKeyPath,
    }

    // 1. Dev (!isPackaged) accepts dev public key and activates zhihu even with builtinFallback: false
    const devVerify = await resolveOfficialPackVerifyOptions({
      isPackaged: false,
      hostVersion: '0.3.20',
      env,
    })
    const devRegistry = new PublishingAdapterRegistry(undefined, { builtinFallback: false })
    const devManager = new OfficialPublishingPackManager({
      registry: devRegistry,
      verifyOptions: devVerify,
      isBusy: () => false,
    })
    const devLogs: string[] = []
    await bootstrapOfficialPublishingPack({
      manager: devManager,
      userDataPath,
      env,
      log: (msg) => devLogs.push(msg),
    })
    expect(devManager.getStatus()).toMatchObject({
      source: 'external-pack',
      availablePlatforms: ['zhihu'],
      activeManifest: { version: '1.2.3' },
    })
    expect(devRegistry.isPlatformAvailable('zhihu')).toBe(true)
    expect(devLogs[0]).toContain('v1.2.3')

    // 2. Packaged production build (isPackaged === true) MUST ignore dev pubkey env override
    const prodVerify = await resolveOfficialPackVerifyOptions({
      isPackaged: true,
      hostVersion: '0.3.20',
      env,
    })
    const prodRegistry = new PublishingAdapterRegistry(undefined, { builtinFallback: false })
    const prodManager = new OfficialPublishingPackManager({
      registry: prodRegistry,
      verifyOptions: prodVerify,
      isBusy: () => false,
    })
    const prodLogs: string[] = []
    await bootstrapOfficialPublishingPack({
      manager: prodManager,
      userDataPath,
      env,
      log: (msg) => prodLogs.push(msg),
    })
    expect(prodManager.getStatus()).toMatchObject({
      source: 'none',
      availablePlatforms: [],
      lastError: { code: 'untrusted-key' },
    })
    expect(prodRegistry.isPlatformAvailable('zhihu')).toBe(false)
    expect(prodLogs[0]).toContain('untrusted-key')
  })

  it('applies staged official pack automatically when ArticlePublishingService becomes idle', async () => {
    const packDir = await createTempDir('cclink-pack-idle-')
    const { privateKeyPem, publicKeyPem } = createKeyPair()
    await writeValidZhihuPack(packDir, privateKeyPem, 'key-1')

    const registry = new PublishingAdapterRegistry(undefined, { builtinFallback: false })
    const service = new ArticlePublishingService({} as never, {} as never)
    const manager = new OfficialPublishingPackManager({
      registry,
      verifyOptions: { trustedPublicKeys: { 'key-1': publicKeyPem } },
      isBusy: () => service.hasActiveRuntimes(),
    })
    service.onIdle(() => {
      manager.applyPendingIfIdle()
    })

    // Simulate an active runtime
    const activeMap = (service as unknown as { activeRuntimes: Map<string, unknown> })
      .activeRuntimes
    activeMap.set('attempt-1', { attemptId: 'attempt-1' })
    expect(service.hasActiveRuntimes()).toBe(true)

    const staged = await manager.loadOrStageFromDir(packDir)
    expect(staged).toEqual({ ok: true, applied: false, version: '1.2.3' })
    expect(registry.isPlatformAvailable('zhihu')).toBe(false)

    // Transition to idle via internal removeActiveRuntime
    ;(service as unknown as { removeActiveRuntime: (id: string) => void }).removeActiveRuntime(
      'attempt-1',
    )
    expect(service.hasActiveRuntimes()).toBe(false)
    expect(manager.getStatus()).toMatchObject({
      source: 'external-pack',
      pendingVersion: null,
      availablePlatforms: ['zhihu'],
    })
    expect(registry.isPlatformAvailable('zhihu')).toBe(true)
  })
})
