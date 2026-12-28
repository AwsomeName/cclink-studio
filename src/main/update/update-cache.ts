import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import {
  updateArchitectureSchema,
  updateManifestSchema,
  type UpdateArchitecture,
  type UpdateManifest,
  type UpdateSnapshot,
} from '../../shared/update'
import type { ResolvedUpdateAsset, ResolvedUpdateRelease } from './update-provider'
import { compareStableVersions } from './version'
import {
  UpdateAssetVerificationError,
  logVerificationFailure,
  verificationFailure,
} from './update-verification-error'

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)

const verifiedUpdateRecordSchema = z
  .object({
    schemaVersion: z.literal(3),
    manifest: updateManifestSchema,
    manifestDigest: sha256Schema,
    architecture: updateArchitectureSchema,
    publishedAt: z.string().datetime({ offset: true }),
    releaseNotes: z.string().max(100_000),
    prerelease: z.boolean(),
    asset: z
      .object({
        name: z.string().min(1).max(255),
        size: z.number().int().positive(),
        sha256: sha256Schema,
      })
      .strict(),
    verifiedAt: z.string().datetime({ offset: true }),
  })
  .strict()

type VerifiedUpdateRecord = z.infer<typeof verifiedUpdateRecordSchema>

export interface UpdateDownloadTarget {
  directory: string
  finalPath: string
  partialPath: string
}

export interface RestoredVerifiedUpdate {
  filePath: string
  releaseSummary: NonNullable<UpdateSnapshot['availableRelease']>
  record: VerifiedUpdateRecord
}

export interface UpdateCacheOptions {
  cacheRoot: string
  currentVersion: string
  architecture: UpdateArchitecture
  systemVersion: string
  track: 'stable' | 'beta'
}

export class UpdateCache {
  constructor(private readonly options: UpdateCacheOptions) {}

  setTrack(track: 'stable' | 'beta'): void {
    this.options.track = track
  }

  async start(): Promise<void> {
    await fs.mkdir(this.options.cacheRoot, { recursive: true, mode: 0o700 })
    await this.assertDirectory(this.options.cacheRoot)
    await this.cleanupPartialDownloads()
  }

  private async assertDirectory(path: string): Promise<void> {
    const stat = await fs.lstat(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new UpdateAssetVerificationError('download_corrupt', '更新缓存目录无效，请重新下载')
    }
  }

  async prepareDownload(directory: string): Promise<void> {
    this.assertCacheDirectory(directory)
    await this.assertDirectory(this.options.cacheRoot)
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    await this.assertDirectory(directory)
  }

  createDownloadTarget(
    release: ResolvedUpdateRelease,
    asset: ResolvedUpdateAsset,
  ): UpdateDownloadTarget {
    const digest = digestManifest(release.manifest)
    const directory = join(
      this.options.cacheRoot,
      `${release.manifest.version}-${release.architecture}-${digest.slice(0, 12)}`,
    )
    const finalPath = join(directory, basename(asset.name))
    return {
      directory,
      finalPath,
      partialPath: `${finalPath}.part`,
    }
  }

  async commitVerified(
    release: ResolvedUpdateRelease,
    asset: ResolvedUpdateAsset,
    filePath: string,
  ): Promise<RestoredVerifiedUpdate> {
    const record = verifiedUpdateRecordSchema.parse({
      schemaVersion: 3,
      manifest: release.manifest,
      manifestDigest: digestManifest(release.manifest),
      architecture: release.architecture,
      publishedAt: release.publishedAt,
      releaseNotes: release.releaseNotes,
      prerelease: release.prerelease,
      asset: { name: asset.name, size: asset.size, sha256: asset.sha256 },
      verifiedAt: new Date().toISOString(),
    })
    const recordPath = join(dirname(filePath), 'verified.json')
    const temporaryRecordPath = `${recordPath}.part`
    await fs.writeFile(temporaryRecordPath, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    })
    await fs.rename(temporaryRecordPath, recordPath)
    return {
      filePath,
      releaseSummary: summarizeRecord(record),
      record,
    }
  }

  async restore(): Promise<RestoredVerifiedUpdate | null> {
    await this.assertDirectory(this.options.cacheRoot)
    const entries = await fs.readdir(this.options.cacheRoot, { withFileTypes: true })
    const candidates: Array<RestoredVerifiedUpdate & { directory: string }> = []

    for (const entry of entries) {
      // Installation receipts are not download caches; the new process must acknowledge them.
      if (entry.name === 'installations') continue
      if (!entry.isDirectory()) continue
      const directory = join(this.options.cacheRoot, entry.name)
      try {
        const candidate = await this.verifyDirectory(directory)
        candidates.push({ ...candidate, directory })
      } catch (error) {
        logVerificationFailure(null, error)
        if (error instanceof UpdateAssetVerificationError && error.code === 'download_corrupt') {
          await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
        }
      }
    }

    candidates.sort((left, right) => {
      const versionOrder = compareStableVersions(
        right.record.manifest.version,
        left.record.manifest.version,
      )
      return versionOrder || right.record.verifiedAt.localeCompare(left.record.verifiedAt)
    })
    const selected = candidates[0] ?? null
    await Promise.all(
      candidates
        .slice(1)
        .map((candidate) =>
          fs.rm(candidate.directory, { recursive: true, force: true }).catch(() => undefined),
        ),
    )
    if (!selected) return null
    const { directory: _directory, ...restored } = selected
    return restored
  }

  async revalidate(candidate: RestoredVerifiedUpdate): Promise<RestoredVerifiedUpdate> {
    const directory = dirname(candidate.filePath)
    this.assertCacheDirectory(directory)
    try {
      const verified = await this.verifyDirectory(directory)
      if (
        verified.filePath !== candidate.filePath ||
        verified.record.manifestDigest !== candidate.record.manifestDigest
      ) {
        throw verificationFailure(
          '缓存句柄复验',
          new UpdateAssetVerificationError('download_corrupt', '更新缓存记录已变化，请重新下载'),
        )
      }
      return verified
    } catch (error) {
      if (error instanceof UpdateAssetVerificationError && error.code === 'download_corrupt') {
        await this.invalidate(candidate).catch(() => undefined)
      }
      throw error
    }
  }

  async invalidate(candidate: RestoredVerifiedUpdate): Promise<void> {
    const directory = dirname(candidate.filePath)
    this.assertCacheDirectory(directory)
    await this.assertDirectory(this.options.cacheRoot)
    await fs.rm(directory, { recursive: true, force: true })
  }

  private async verifyDirectory(directory: string): Promise<RestoredVerifiedUpdate> {
    let step = '缓存记录读取'
    try {
      await this.assertDirectory(this.options.cacheRoot)
      await this.assertDirectory(directory)
      const recordPath = join(directory, 'verified.json')
      if (!(await fs.lstat(recordPath)).isFile())
        throw new UpdateAssetVerificationError('download_corrupt', '更新缓存记录无效，请重新下载')
      const rawRecord = await fs.readFile(recordPath, 'utf8')
      step = '缓存记录解析'
      const record = verifiedUpdateRecordSchema.parse(JSON.parse(rawRecord))
      if (
        basename(directory) !==
          `${record.manifest.version}-${record.architecture}-${record.manifestDigest.slice(0, 12)}` ||
        record.architecture !== this.options.architecture ||
        record.manifestDigest !== digestManifest(record.manifest) ||
        compareStableVersions(record.manifest.version, this.options.currentVersion) <= 0 ||
        (this.options.track === 'stable' && record.prerelease) ||
        compareStableVersions(
          normalizeSystemVersion(this.options.systemVersion),
          normalizeSystemVersion(record.manifest.minimumSystemVersion),
        ) < 0
      ) {
        throw new UpdateAssetVerificationError('download_corrupt', '更新缓存已不适用，请重新下载')
      }

      const expectedAsset = record.manifest.assets[record.architecture].dmg
      if (
        record.asset.name !== expectedAsset.name ||
        record.asset.size !== expectedAsset.size ||
        record.asset.sha256 !== expectedAsset.sha256
      ) {
        throw new UpdateAssetVerificationError('download_corrupt', '更新缓存记录不一致，请重新下载')
      }

      const filePath = join(directory, basename(record.asset.name))
      step = '缓存文件检查'
      const stats = await fs.lstat(filePath)
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size !== record.asset.size) {
        throw new UpdateAssetVerificationError('download_corrupt', '更新缓存文件无效，请重新下载')
      }
      step = '缓存哈希复验'
      if ((await hashFile(filePath)) !== record.asset.sha256) {
        throw new UpdateAssetVerificationError('download_corrupt', '更新缓存哈希不匹配，请重新下载')
      }
      return {
        filePath,
        releaseSummary: summarizeRecord(record),
        record,
      }
    } catch (error) {
      const systemCode = (error as NodeJS.ErrnoException | null)?.code
      const invalid =
        error instanceof SyntaxError ||
        error instanceof z.ZodError ||
        ['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(systemCode ?? '')
      throw verificationFailure(step, error, invalid ? 'download_corrupt' : 'verification_failed')
    }
  }

  private async cleanupPartialDownloads(): Promise<void> {
    const entries = await fs.readdir(this.options.cacheRoot, { withFileTypes: true })
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const directory = join(this.options.cacheRoot, entry.name)
          const children = await fs.readdir(directory).catch(() => [])
          await Promise.all(
            children
              .filter((name) => name.endsWith('.part'))
              .map((name) => fs.rm(join(directory, name), { force: true })),
          )
        }),
    )
  }

  private assertCacheDirectory(directory: string): void {
    const cacheRoot = resolve(this.options.cacheRoot)
    const candidate = resolve(directory)
    const childPath = relative(cacheRoot, candidate)
    if (!childPath || childPath.startsWith('..') || childPath.includes('/')) {
      throw verificationFailure(
        '缓存目录边界',
        new UpdateAssetVerificationError('download_corrupt', '更新缓存句柄无效，请重新下载'),
      )
    }
  }
}

export function digestManifest(manifest: UpdateManifest): string {
  return createHash('sha256').update(stableStringify(manifest)).digest('hex')
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

function summarizeRecord(
  record: VerifiedUpdateRecord,
): NonNullable<UpdateSnapshot['availableRelease']> {
  return {
    tag: record.manifest.tag,
    version: record.manifest.version,
    channel: record.manifest.channel,
    architecture: record.architecture,
    minimumSystemVersion: record.manifest.minimumSystemVersion,
    publishedAt: record.publishedAt,
    releaseNotes: record.releaseNotes,
    prerelease: record.prerelease,
    asset: {
      kind: 'dmg',
      name: record.asset.name,
      size: record.asset.size,
    },
  }
}

function normalizeSystemVersion(value: string): string {
  const parts = value.split('.').slice(0, 3)
  while (parts.length < 3) parts.push('0')
  return parts.join('.')
}
