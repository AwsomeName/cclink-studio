import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, normalize, relative, resolve } from 'node:path'
import vm from 'node:vm'
import type { PublishingPlatformId } from '../publishing-page-types'
import type { PlatformPublishingAdapter, PublicationReceipt } from '../publishing-platform-contract'
import {
  OFFICIAL_PUBLISHING_PACK_API_VERSION,
  officialPublishingPackManifestSchema,
  type LoadOfficialPublishingPackResult,
  type OfficialPublishingPackErrorCode,
  type OfficialPublishingPackVerifyOptions,
} from './pack-contract'

const ALLOWED_PACK_BUILTIN_MODULES = new Set([
  'buffer',
  'crypto',
  'fs/promises',
  'node:buffer',
  'node:crypto',
  'node:fs/promises',
  'node:path',
  'node:url',
  'node:util',
  'path',
  'url',
  'util',
  'playwright-core',
])

const hostRequire = createRequire(__filename)

function fail(
  code: OfficialPublishingPackErrorCode,
  message: string,
): LoadOfficialPublishingPackResult {
  return { ok: false, code, message }
}

function compareSemver(left: string, right: string): number {
  const parse = (value: string) =>
    value
      .split('-')[0]
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0)
  }
  return 0
}

function resolveSafeEntryPath(packDir: string, entry: string): string | null {
  if (isAbsolute(entry) || entry.includes('\0')) return null
  const normalized = normalize(entry)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('..')) return null
  const resolvedRoot = resolve(packDir)
  const resolvedEntry = resolve(resolvedRoot, normalized)
  const rel = relative(resolvedRoot, resolvedEntry)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return resolvedEntry
}

function createRestrictedPackRequire(): NodeJS.Require {
  const restricted = ((specifier: string) => {
    if (!ALLOWED_PACK_BUILTIN_MODULES.has(specifier)) {
      throw new Error(`官方适配包禁止加载受限模块：${specifier}`)
    }
    return hostRequire(specifier)
  }) as NodeJS.Require
  return restricted
}

function isAdapterLike(
  value: unknown,
  expectedId: PublishingPlatformId,
): value is PlatformPublishingAdapter<PublicationReceipt> {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    record.platformId === expectedId &&
    typeof record.probe === 'function' &&
    typeof record.probeDraftList === 'function' &&
    typeof record.verifyBody === 'function'
  )
}

/**
 * Signs raw manifest.json bytes with an Ed25519 private key PEM and returns base64 signature text.
 */
export function signOfficialPackManifest(manifestBytes: Buffer, privateKeyPem: string): string {
  const privateKey = createPrivateKey(privateKeyPem)
  return sign(null, manifestBytes, privateKey).toString('base64')
}

/**
 * Verifies manifest.json signature (Ed25519), strict schema, API/host compatibility,
 * and SHA-256 of the single-file bundle in memory, then executes the already-verified
 * memory bytes directly (no second disk read after hash verification).
 */
export async function verifyAndLoadOfficialPackFromDir(
  packDir: string,
  options: OfficialPublishingPackVerifyOptions,
): Promise<LoadOfficialPublishingPackResult> {
  const rootDir = resolve(packDir)
  let manifestBytes: Buffer
  try {
    manifestBytes = await readFile(resolve(rootDir, 'manifest.json'))
  } catch {
    return fail('missing-manifest', '未找到官方适配包 manifest.json')
  }

  let signatureRaw: string
  try {
    signatureRaw = (await readFile(resolve(rootDir, 'manifest.sig'), 'utf8')).trim()
  } catch {
    return fail('missing-signature', '未找到官方适配包签名文件 manifest.sig')
  }
  if (!signatureRaw) {
    return fail('invalid-signature', '官方适配包签名文件为空')
  }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    return fail('invalid-manifest', '官方适配包 manifest.json 不是合法 JSON')
  }

  const parsed = officialPublishingPackManifestSchema.safeParse(rawJson)
  if (!parsed.success) {
    return fail(
      'invalid-manifest',
      `官方适配包 manifest 校验失败：${parsed.error.issues[0]?.message ?? '结构无效'}`,
    )
  }
  const manifest = parsed.data

  if (options.revokedKeyIds?.has(manifest.keyId)) {
    return fail('revoked-key', `官方适配包签名密钥已撤销：${manifest.keyId}`)
  }

  const publicKeyPem = options.trustedPublicKeys[manifest.keyId]
  if (!publicKeyPem) {
    return fail('untrusted-key', `官方适配包签名密钥不受信任：${manifest.keyId}`)
  }

  let signatureValid = false
  try {
    const publicKey = createPublicKey(publicKeyPem)
    const signatureBytes = Buffer.from(signatureRaw, 'base64')
    signatureValid = verify(null, manifestBytes, publicKey, signatureBytes)
  } catch {
    signatureValid = false
  }
  if (!signatureValid) {
    return fail('invalid-signature', '官方适配包 manifest.json Ed25519 验签失败')
  }

  if (manifest.apiVersion !== OFFICIAL_PUBLISHING_PACK_API_VERSION) {
    return fail(
      'incompatible-api',
      `官方适配包 apiVersion=${manifest.apiVersion} 与宿主不兼容（期望 ${OFFICIAL_PUBLISHING_PACK_API_VERSION}）`,
    )
  }

  if (
    manifest.minHostVersion &&
    options.hostVersion &&
    compareSemver(options.hostVersion, manifest.minHostVersion) < 0
  ) {
    return fail(
      'incompatible-host',
      `当前 Studio 版本 ${options.hostVersion} 低于适配包最低要求 ${manifest.minHostVersion}`,
    )
  }

  if (options.revokedVersions?.has(manifest.version)) {
    return fail('revoked-version', `官方适配包版本已撤回：${manifest.version}`)
  }

  const entryPath = resolveSafeEntryPath(rootDir, manifest.entry)
  if (!entryPath) {
    return fail('invalid-entry-path', `官方适配包入口路径非法：${manifest.entry}`)
  }

  let entryBytes: Buffer
  try {
    entryBytes = await readFile(entryPath)
  } catch {
    return fail('missing-entry', `未找到官方适配包入口文件：${manifest.entry}`)
  }

  const actualSha256 = createHash('sha256').update(entryBytes).digest()
  const expectedSha256 = Buffer.from(manifest.entrySha256, 'hex')
  if (
    actualSha256.length !== expectedSha256.length ||
    !timingSafeEqual(actualSha256, expectedSha256)
  ) {
    return fail('hash-mismatch', '官方适配包入口文件 SHA-256 校验失败，已拒绝加载')
  }

  // Execute the already-verified memory bytes directly (eliminates TOCTOU).
  let moduleExports: Record<string, unknown>
  try {
    const source = entryBytes.toString('utf8')
    const wrapper = `(function (exports, require, module, __filename, __dirname) {\n${source}\n})`
    const script = new vm.Script(wrapper, { filename: entryPath })
    const fn = script.runInThisContext() as (
      exports: Record<string, unknown>,
      require: NodeJS.Require,
      module: { exports: Record<string, unknown> },
      filename: string,
      dirname: string,
    ) => void
    const moduleObj: { exports: Record<string, unknown> } = { exports: {} }
    fn(moduleObj.exports, createRestrictedPackRequire(), moduleObj, entryPath, rootDir)
    moduleExports = moduleObj.exports
  } catch (error) {
    return fail(
      'load-failed',
      `官方适配包内存加载失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const factory = moduleExports?.createPlatformAdapterPack
  if (typeof factory !== 'function') {
    return fail('invalid-exports', '官方适配包缺少 createPlatformAdapterPack 导出函数')
  }

  let created: unknown
  try {
    created = (factory as () => unknown)()
  } catch (error) {
    return fail(
      'load-failed',
      `官方适配包初始化失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }

  if (!created || typeof created !== 'object') {
    return fail('invalid-exports', '官方适配包初始化返回结构无效')
  }

  const packObject = created as {
    apiVersion?: unknown
    adapters?: Record<string, unknown>
  }
  if (packObject.apiVersion !== OFFICIAL_PUBLISHING_PACK_API_VERSION || !packObject.adapters) {
    return fail('invalid-exports', '官方适配包导出 apiVersion 或 adapters 无效')
  }

  const adapters: Partial<
    Record<PublishingPlatformId, PlatformPublishingAdapter<PublicationReceipt>>
  > = {}
  for (const platformId of manifest.platforms) {
    const candidate = packObject.adapters[platformId]
    if (!isAdapterLike(candidate, platformId)) {
      return fail('invalid-exports', `官方适配包声明的平台 ${platformId} 缺少有效适配器实现`)
    }
    adapters[platformId] = candidate
  }

  return {
    ok: true,
    pack: {
      manifest,
      adapters,
      verifiedAt: new Date().toISOString(),
      sourceDir: rootDir,
    },
  }
}
