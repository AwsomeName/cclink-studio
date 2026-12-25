import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import type {
  ManagedClaudeInstallErrorCode,
  ManagedClaudeInstallFailure,
  ManagedClaudeInstallPhase,
  ManagedClaudeInstallProgress,
  ManagedClaudeSdkOperationResult,
  ManagedClaudeSdkStatus,
  RuntimeComponentHealth,
} from '../../shared/ipc/runtime-components'
import {
  getManagedClaudeSdkCatalogEntry,
  type ManagedClaudeSdkCatalogEntry,
  type ManagedClaudeSdkFileName,
} from './claude-runtime-catalog'
import { RuntimeComponentInstallError } from './runtime-install-error'
import { downloadPackage } from './runtime-package-download'

const INSTALL_RECORD_SCHEMA_VERSION = 1
const MAX_SDK_ARCHIVE_ENTRIES = 64
const MAX_SDK_EXPANDED_BYTES = 16 * 1024 * 1024
const DOWNLOAD_ATTEMPTS = 3

const WHITELIST_FILES: readonly ManagedClaudeSdkFileName[] = [
  'package.json',
  'sdk.mjs',
  'LICENSE.md',
]

interface ManagedClaudeSdkInstallRecord {
  schemaVersion: 1
  componentId: 'claude-sdk'
  sdkVersion: string
  packageName: '@anthropic-ai/claude-agent-sdk'
  packageVersion: string
  tarballIntegrity: string
  files: Record<ManagedClaudeSdkFileName, { sha256: string; size: number }>
  installedAt: number
}

export interface ResolvedManagedClaudeSdk {
  rootDir: string
  entryPath: string
  sdkVersion: string
  sha256: string
}

export interface ClaudeSdkManagerDependencies {
  now?: () => number
  download?: typeof downloadPackage
  resolveCatalogEntry?: () => ManagedClaudeSdkCatalogEntry
}

/**
 * Manages the pinned, integrity-verified `@anthropic-ai/claude-agent-sdk` files
 * under `<runtimeComponentsRoot>/claude-sdk/<version>/` (ADR 0093).
 *
 * Only extracts the three whitelisted static files (`package.json`, `sdk.mjs`, `LICENSE.md`),
 * never runs npm CLI or install scripts, and never loads the downloaded JS in the main process.
 */
export class ClaudeSdkManager {
  private readonly root: string
  private readonly now: () => number
  private readonly download: typeof downloadPackage
  private readonly resolveCatalogEntry: () => ManagedClaudeSdkCatalogEntry
  private phase: ManagedClaudeInstallPhase = 'idle'
  private progress: ManagedClaudeInstallProgress | null = null
  private failure: ManagedClaudeInstallFailure | null = null
  private installedVersion: string | null = null
  private health: RuntimeComponentHealth = 'not-installed'
  private operationPromise: Promise<ManagedClaudeSdkOperationResult> | null = null
  private initialized = false
  private initializationPromise: Promise<void> | null = null

  constructor(root: string, dependencies: ClaudeSdkManagerDependencies = {}) {
    this.root = resolve(root)
    this.now = dependencies.now ?? Date.now
    this.download = dependencies.download ?? downloadPackage
    this.resolveCatalogEntry = dependencies.resolveCatalogEntry ?? getManagedClaudeSdkCatalogEntry
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    if (this.initializationPromise) return this.initializationPromise
    const operation = (async () => {
      try {
        await mkdir(this.componentRoot(), { recursive: true, mode: 0o700 })
        const entry = this.resolveCatalogEntry()
        await this.recoverInterruptedReplacement(entry)
        await this.refreshStatus(entry, false)
        this.initialized = true
      } catch (error) {
        const failure = toInstallFailure(error)
        this.initialized = false
        this.phase = 'failed'
        this.health = 'damaged'
        this.failure = failure
        throw error
      }
    })()
    this.initializationPromise = operation
    try {
      await operation
    } finally {
      if (this.initializationPromise === operation) this.initializationPromise = null
    }
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.initialized) return true
    try {
      await this.initialize()
      return true
    } catch {
      return false
    }
  }

  getStatus(): ManagedClaudeSdkStatus {
    const entry = this.resolveCatalogEntry()
    return {
      componentId: 'claude-sdk',
      constrainedVersion: entry.sdkVersion,
      availableVersion: entry.sdkVersion,
      health: this.health,
      installedVersion: this.installedVersion,
      phase: this.phase,
      progress: this.progress ? { ...this.progress } : null,
      failure: this.failure ? { ...this.failure } : null,
    }
  }

  install(): Promise<ManagedClaudeSdkOperationResult> {
    return this.startOperation(() => this.performInstall(false))
  }

  repair(): Promise<ManagedClaudeSdkOperationResult> {
    return this.startOperation(() => this.performInstall(true))
  }

  check(): Promise<ManagedClaudeSdkOperationResult> {
    return this.startOperation(async () => {
      const entry = this.resolveCatalogEntry()
      await this.refreshStatus(entry, true)
      return {
        success: this.health !== 'damaged',
        status: this.getStatus(),
        ...(this.health === 'damaged'
          ? {
              error: `${this.failure?.code ?? 'INSTALL_FAILED'}: ${this.failure?.message ?? 'Claude 适配组件损坏'}`,
            }
          : {}),
      }
    })
  }

  uninstall(): Promise<ManagedClaudeSdkOperationResult> {
    return this.startOperation(async () => {
      const entry = this.resolveCatalogEntry()
      this.phase = 'uninstalling'
      this.failure = null
      this.progress = null
      try {
        await rm(this.versionRoot(entry), { recursive: true, force: true })
        await rm(this.backupRoot(entry), { recursive: true, force: true })
        this.installedVersion = null
        this.health = 'not-installed'
        this.phase = 'idle'
        return { success: true, status: this.getStatus() }
      } catch (error) {
        return this.fail('INSTALL_FAILED', `Claude 适配组件卸载失败：${describeError(error)}`)
      }
    })
  }

  async resolve(): Promise<ResolvedManagedClaudeSdk> {
    if (!(await this.ensureInitialized())) {
      throw new RuntimeComponentInstallError(
        this.failure?.code ?? 'INSTALL_FAILED',
        this.failure?.message ?? 'Claude 适配组件初始化失败',
      )
    }
    const entry = this.resolveCatalogEntry()
    const versionRoot = this.versionRoot(entry)
    try {
      await this.verifyInstalledEntryAtRoot(entry, versionRoot)
    } catch (error) {
      this.installedVersion = null
      const code =
        error instanceof Error && 'code' in error ? (error as NodeJS.ErrnoException).code : null
      if (code === 'ENOENT' && !(await pathExists(versionRoot))) {
        this.health = 'not-installed'
        this.phase = 'idle'
        this.failure = null
      } else {
        this.health = 'damaged'
        this.phase = 'failed'
        this.failure = toInstallFailure(error)
      }
      throw error
    }
    return {
      rootDir: versionRoot,
      entryPath: join(versionRoot, 'sdk.mjs'),
      sdkVersion: entry.sdkVersion,
      sha256: entry.files['sdk.mjs'].sha256,
    }
  }

  private startOperation(
    operation: () => Promise<ManagedClaudeSdkOperationResult>,
  ): Promise<ManagedClaudeSdkOperationResult> {
    if (this.operationPromise) {
      return Promise.resolve({
        success: false,
        status: this.getStatus(),
        error: 'INSTALL_BUSY: Claude 适配组件正在执行其他操作',
      })
    }
    this.operationPromise = (async () => {
      if (!(await this.ensureInitialized())) {
        return {
          success: false,
          status: this.getStatus(),
          error: `${this.failure?.code ?? 'INSTALL_FAILED'}: ${this.failure?.message ?? 'Claude 适配组件初始化失败'}`,
        }
      }
      return operation()
    })().finally(() => {
      this.operationPromise = null
    })
    return this.operationPromise
  }

  private async performInstall(force: boolean): Promise<ManagedClaudeSdkOperationResult> {
    const entry = this.resolveCatalogEntry()
    this.failure = null
    this.progress = null
    try {
      await mkdir(this.componentRoot(), { recursive: true, mode: 0o700 })
      await this.recoverInterruptedReplacement(entry)
      if (!force && (await this.tryVerify(entry))) {
        this.installedVersion = entry.sdkVersion
        this.health = 'healthy'
        this.phase = 'installed'
        return { success: true, status: this.getStatus() }
      }

      const stagingRoot = join(this.componentRoot(), `.install-${entry.sdkVersion}-${randomUUID()}`)
      await mkdir(stagingRoot, { mode: 0o700 })
      const packagePath = join(stagingRoot, 'package.tgz')

      try {
        this.phase = 'downloading'
        await downloadWithRetry(
          this.download,
          entry.tarballUrl,
          packagePath,
          entry.tarballIntegrity,
          (progress) => {
            this.progress = progress
          },
        )

        this.phase = 'verifying'
        await extractWhitelistedSdkFiles(packagePath, stagingRoot, entry)

        this.phase = 'installing'
        await rm(packagePath, { force: true })
        await writeFile(
          join(stagingRoot, 'install-record.json'),
          JSON.stringify(createInstallRecord(entry, this.now()), null, 2),
          { encoding: 'utf8', mode: 0o600 },
        )
        await this.commitStagedVersion(entry, stagingRoot)
      } catch (error) {
        await rm(stagingRoot, { recursive: true, force: true })
        throw error
      }

      this.installedVersion = entry.sdkVersion
      this.health = 'healthy'
      this.phase = 'installed'
      this.progress = null
      return { success: true, status: this.getStatus() }
    } catch (error) {
      const failure = toInstallFailure(error)
      if (force) {
        await this.refreshStatus(entry, false)
        if (this.health === 'healthy') {
          this.failure = failure
          return {
            success: false,
            status: this.getStatus(),
            error: `${failure.code}: ${failure.message}；已保留原版本`,
          }
        }
      }
      return this.fail(failure.code, failure.message)
    }
  }

  private fail(
    code: ManagedClaudeInstallErrorCode,
    message: string,
  ): ManagedClaudeSdkOperationResult {
    this.phase = 'failed'
    this.progress = null
    this.failure = { code, message }
    return {
      success: false,
      status: this.getStatus(),
      error: `${code}: ${message}`,
    }
  }

  private async refreshStatus(
    entry: ManagedClaudeSdkCatalogEntry,
    exposeCheckingPhase: boolean,
  ): Promise<void> {
    if (exposeCheckingPhase) this.phase = 'checking'
    this.progress = null
    this.failure = null
    try {
      await this.verifyInstalledEntryAtRoot(entry, this.versionRoot(entry))
      this.installedVersion = entry.sdkVersion
      this.health = 'healthy'
      this.phase = 'installed'
    } catch (error) {
      this.installedVersion = null
      if (await pathExists(this.versionRoot(entry))) {
        this.health = 'damaged'
        this.phase = 'failed'
        this.failure = toInstallFailure(error)
      } else {
        this.health = 'not-installed'
        this.phase = 'idle'
      }
    }
  }

  private componentRoot(): string {
    return join(this.root, 'claude-sdk')
  }

  private versionRoot(entry: ManagedClaudeSdkCatalogEntry): string {
    return join(this.componentRoot(), entry.sdkVersion)
  }

  private backupRoot(entry: ManagedClaudeSdkCatalogEntry): string {
    return join(this.componentRoot(), `.backup-${entry.sdkVersion}`)
  }

  private async recoverInterruptedReplacement(entry: ManagedClaudeSdkCatalogEntry): Promise<void> {
    const backupRoot = this.backupRoot(entry)
    if (!(await pathExists(backupRoot))) return

    try {
      await this.verifyInstalledEntryAtRoot(entry, this.versionRoot(entry))
      await rm(backupRoot, { recursive: true, force: true })
      return
    } catch {
      // Published directory missing or damaged; restore verified backup.
    }

    try {
      await this.verifyInstalledEntryAtRoot(entry, backupRoot)
    } catch {
      await rm(backupRoot, { recursive: true, force: true })
      return
    }

    const versionRoot = this.versionRoot(entry)
    await rm(versionRoot, { recursive: true, force: true })
    await rename(backupRoot, versionRoot)
  }

  private async commitStagedVersion(
    entry: ManagedClaudeSdkCatalogEntry,
    stagingRoot: string,
  ): Promise<void> {
    const versionRoot = this.versionRoot(entry)
    const backupRoot = this.backupRoot(entry)
    await rm(backupRoot, { recursive: true, force: true })
    const hadExistingVersion = await pathExists(versionRoot)

    try {
      if (hadExistingVersion) await rename(versionRoot, backupRoot)
      await rename(stagingRoot, versionRoot)
      await this.verifyInstalledEntryAtRoot(entry, versionRoot)
      await rm(backupRoot, { recursive: true, force: true })
    } catch (error) {
      await rm(versionRoot, { recursive: true, force: true })
      if (hadExistingVersion && (await pathExists(backupRoot))) {
        await rename(backupRoot, versionRoot)
      }
      throw error
    }
  }

  private async tryVerify(entry: ManagedClaudeSdkCatalogEntry): Promise<boolean> {
    try {
      await this.verifyInstalledEntryAtRoot(entry, this.versionRoot(entry))
      return true
    } catch {
      return false
    }
  }

  private async verifyInstalledEntryAtRoot(
    entry: ManagedClaudeSdkCatalogEntry,
    versionRoot: string,
  ): Promise<void> {
    const rootStat = await lstat(versionRoot)
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new RuntimeComponentInstallError('BINARY_INTEGRITY_FAILED', 'Claude 适配组件目录无效')
    }
    const recordPath = join(versionRoot, 'install-record.json')
    const record = parseInstallRecord(JSON.parse(await readFile(recordPath, 'utf8')))
    assertRecordMatchesCatalog(record, entry)

    for (const fileName of WHITELIST_FILES) {
      const expected = entry.files[fileName]
      const filePath = join(versionRoot, fileName)
      const fileStat = await lstat(filePath)
      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size !== expected.size) {
        throw new RuntimeComponentInstallError(
          'BINARY_INTEGRITY_FAILED',
          `Claude 适配组件文件 ${fileName} 大小校验失败`,
        )
      }
      if ((await sha256File(filePath)) !== expected.sha256) {
        throw new RuntimeComponentInstallError(
          'BINARY_INTEGRITY_FAILED',
          `Claude 适配组件文件 ${fileName} SHA-256 校验失败`,
        )
      }
    }
  }
}

async function extractWhitelistedSdkFiles(
  packagePath: string,
  stagingRoot: string,
  entry: ManagedClaudeSdkCatalogEntry,
): Promise<void> {
  const archive = extract()
  const byArchivePath = new Map<string, ManagedClaudeSdkFileName>(
    WHITELIST_FILES.map((fileName) => [entry.files[fileName].archivePath, fileName]),
  )
  const seen = new Map<ManagedClaudeSdkFileName, { sha256: string; size: number }>()
  let entryCount = 0
  let expandedBytes = 0

  archive.on('entry', (header, stream, next) => {
    void (async () => {
      entryCount += 1
      expandedBytes += header.size ?? 0
      assertSafeArchiveEntry(header.name, header.type, entryCount, expandedBytes)

      const targetName = byArchivePath.get(header.name)
      if (!targetName) {
        stream.resume()
        await new Promise<void>((resolveEntry, rejectEntry) => {
          stream.once('end', resolveEntry)
          stream.once('error', rejectEntry)
        })
        next()
        return
      }
      if (seen.has(targetName) || header.type !== 'file') {
        throw new RuntimeComponentInstallError(
          'PACKAGE_CONTENT_INVALID',
          `Claude 适配组件 npm 包中 ${targetName} 无效或重复`,
        )
      }
      const hash = createHash('sha256')
      let size = 0
      const tracker = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length
          hash.update(chunk)
          callback(null, chunk)
        },
      })
      const destination = join(stagingRoot, targetName)
      await pipeline(stream, tracker, createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
      seen.set(targetName, { sha256: hash.digest('hex'), size })
      next()
    })().catch((error) =>
      archive.destroy(error instanceof Error ? error : new Error(String(error))),
    )
  })

  try {
    await pipeline(createReadStream(packagePath), createGunzip(), archive)
  } catch (error) {
    if (error instanceof RuntimeComponentInstallError) throw error
    throw new RuntimeComponentInstallError(
      'PACKAGE_CONTENT_INVALID',
      `Claude 适配组件 npm 包解包失败：${describeError(error)}`,
    )
  }

  for (const fileName of WHITELIST_FILES) {
    const actual = seen.get(fileName)
    if (!actual) {
      throw new RuntimeComponentInstallError(
        'PACKAGE_CONTENT_INVALID',
        `Claude 适配组件 npm 包缺少必需文件：${fileName}`,
      )
    }
    const expected = entry.files[fileName]
    if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
      throw new RuntimeComponentInstallError(
        'BINARY_INTEGRITY_FAILED',
        `Claude 适配组件文件 ${fileName} 大小或 SHA-256 校验失败`,
      )
    }
  }
}

function assertSafeArchiveEntry(
  name: string,
  type: string | null | undefined,
  entryCount: number,
  expandedBytes: number,
): void {
  const normalized = posix.normalize(name)
  if (
    entryCount > MAX_SDK_ARCHIVE_ENTRIES ||
    expandedBytes > MAX_SDK_EXPANDED_BYTES ||
    posix.isAbsolute(name) ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized !== name ||
    (type !== 'file' && type !== 'directory')
  ) {
    throw new RuntimeComponentInstallError('PACKAGE_CONTENT_INVALID', 'npm 包结构不安全')
  }
}

function createInstallRecord(
  entry: ManagedClaudeSdkCatalogEntry,
  installedAt: number,
): ManagedClaudeSdkInstallRecord {
  return {
    schemaVersion: INSTALL_RECORD_SCHEMA_VERSION,
    componentId: 'claude-sdk',
    sdkVersion: entry.sdkVersion,
    packageName: entry.packageName,
    packageVersion: entry.packageVersion,
    tarballIntegrity: entry.tarballIntegrity,
    files: {
      'package.json': {
        sha256: entry.files['package.json'].sha256,
        size: entry.files['package.json'].size,
      },
      'sdk.mjs': {
        sha256: entry.files['sdk.mjs'].sha256,
        size: entry.files['sdk.mjs'].size,
      },
      'LICENSE.md': {
        sha256: entry.files['LICENSE.md'].sha256,
        size: entry.files['LICENSE.md'].size,
      },
    },
    installedAt,
  }
}

function parseInstallRecord(value: unknown): ManagedClaudeSdkInstallRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RuntimeComponentInstallError('INSTALL_FAILED', '安装记录不是对象')
  }
  const record = value as Partial<ManagedClaudeSdkInstallRecord>
  if (
    record.schemaVersion !== INSTALL_RECORD_SCHEMA_VERSION ||
    record.componentId !== 'claude-sdk' ||
    typeof record.sdkVersion !== 'string' ||
    record.packageName !== '@anthropic-ai/claude-agent-sdk' ||
    typeof record.packageVersion !== 'string' ||
    typeof record.tarballIntegrity !== 'string' ||
    typeof record.installedAt !== 'number' ||
    !record.files ||
    typeof record.files !== 'object'
  ) {
    throw new RuntimeComponentInstallError('INSTALL_FAILED', '安装记录字段无效')
  }
  for (const fileName of WHITELIST_FILES) {
    const file = record.files[fileName]
    if (!file || typeof file.sha256 !== 'string' || typeof file.size !== 'number') {
      throw new RuntimeComponentInstallError(
        'INSTALL_FAILED',
        `安装记录缺少文件校验项：${fileName}`,
      )
    }
  }
  return record as ManagedClaudeSdkInstallRecord
}

function assertRecordMatchesCatalog(
  record: ManagedClaudeSdkInstallRecord,
  entry: ManagedClaudeSdkCatalogEntry,
): void {
  if (
    record.sdkVersion !== entry.sdkVersion ||
    record.packageName !== entry.packageName ||
    record.packageVersion !== entry.packageVersion ||
    record.tarballIntegrity !== entry.tarballIntegrity
  ) {
    throw new RuntimeComponentInstallError(
      'INSTALL_FAILED',
      'Claude 适配组件安装记录与允许目录不匹配',
    )
  }
  for (const fileName of WHITELIST_FILES) {
    const actual = record.files[fileName]
    const expected = entry.files[fileName]
    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) {
      throw new RuntimeComponentInstallError(
        'INSTALL_FAILED',
        `Claude 适配组件文件记录与允许目录不匹配：${fileName}`,
      )
    }
  }
}

async function downloadWithRetry(
  download: typeof downloadPackage,
  url: string,
  destination: string,
  integrity: string,
  onProgress: (progress: ManagedClaudeInstallProgress) => void,
): Promise<void> {
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      await download(url, destination, integrity, onProgress)
      return
    } catch (error) {
      const retryable =
        error instanceof RuntimeComponentInstallError && error.code === 'DOWNLOAD_FAILED'
      if (!retryable || attempt === DOWNLOAD_ATTEMPTS) throw error
      await rm(destination, { force: true })
      onProgress({ receivedBytes: 0, totalBytes: null, percent: null })
      await new Promise((resolveRetry) => setTimeout(resolveRetry, attempt * 250))
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return false
    }
    throw error
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function toInstallFailure(error: unknown): ManagedClaudeInstallFailure {
  if (error instanceof RuntimeComponentInstallError) {
    return { code: error.code, message: error.message }
  }
  return { code: 'INSTALL_FAILED', message: describeError(error) }
}

function describeError(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : String(error)
}
