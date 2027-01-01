import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type {
  InstallationTrust,
  ManualUpdateAction,
  UpdateArchitecture,
  UpdateCommandResult,
  UpdateErrorCode,
  UpdateInstallAndRestartInput,
  UpdateInstallPreparation,
  UpdateManualInstallerResult,
  UpdateSnapshot,
  UpdateTrack,
} from '../../shared/update'
import {
  isAutomaticInstallPhase,
  parseUpdateCommandResult,
  parseUpdateManualInstallerResult,
  parseUpdateSnapshot,
} from '../../shared/update'
import type { ResolvedUpdateAsset, ResolvedUpdateRelease, UpdateProvider } from './update-provider'
import { UpdateProviderRequestError } from './github-release-provider'
import { UpdateCache, type RestoredVerifiedUpdate } from './update-cache'
import { compareStableVersions } from './version'
import { UpdateAssetVerificationError, type VerifiedDmgInspector } from './mac-dmg-verifier'
import { logVerificationFailure, verificationFailure } from './update-verification-error'
import {
  UpdateInstallFlushError,
  UpdateQuitCancelled,
  type UpdateInstallFlushFailureCode,
  type UpdateInstaller,
  type UpdateInstallLifecycle,
  type StagedUpdateInstallation,
} from './update-installer'

const FIRST_CHECK_DELAY_MS = 60_000
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const CACHE_WAIT_TIMEOUT_MS = 30_000
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000
const DOWNLOAD_SPACE_RESERVE_BYTES = 100 * 1024 * 1024
const PROGRESS_EMIT_INTERVAL_MS = 200

type SnapshotListener = (snapshot: UpdateSnapshot) => void
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

interface AvailableReleaseFallback {
  release: ResolvedUpdateRelease
  summary: NonNullable<UpdateSnapshot['availableRelease']>
  lastCheckedAt: string | null
}

export interface UpdateServiceOptions {
  currentVersion: string
  architecture: UpdateArchitecture
  systemVersion: string
  cacheRoot: string
  provider: UpdateProvider
  initialTrack?: UpdateTrack
  fetch?: FetchLike
  automaticChecks?: boolean
  firstCheckDelayMs?: number
  checkIntervalMs?: number
  installationTrust?: InstallationTrust
  installedInApplications?: boolean
  currentAppFolderLabel?: UpdateSnapshot['currentAppFolderLabel']
  dmgInspector?: VerifiedDmgInspector
  openPath?: (path: string) => Promise<string>
  installer?: UpdateInstaller
  installLifecycle?: UpdateInstallLifecycle
  confirmOpenWithUnsavedWork?: (
    failureCode: UpdateInstallFlushFailureCode,
    detail?: string,
  ) => Promise<boolean>
  pendingInstallStartup?: boolean
}

class WorkChanged extends Error {
  constructor(readonly impacts: UpdateInstallPreparation['impacts']) {
    super('Work changed during final save')
  }
}

class UpdateOperationError extends Error {
  constructor(
    readonly code: UpdateErrorCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'UpdateOperationError'
  }
}

export class UpdateService {
  private snapshot: UpdateSnapshot
  private readonly listeners = new Set<SnapshotListener>()
  private readonly fetchImpl: FetchLike
  private readonly automaticChecks: boolean
  private readonly firstCheckDelayMs: number
  private readonly checkIntervalMs: number
  private readonly updateCache: UpdateCache
  private resolvedRelease: ResolvedUpdateRelease | null = null
  private newerRelease: ResolvedUpdateRelease | null = null
  private manualActionBusy = false
  private verifiedUpdate: RestoredVerifiedUpdate | null = null
  private checkPromise: Promise<UpdateCommandResult> | null = null
  private checkController: AbortController | null = null
  private downloadController: AbortController | null = null
  private downloadPromise: Promise<UpdateCommandResult> | null = null
  private firstCheckTimer: NodeJS.Timeout | null = null
  private intervalTimer: NodeJS.Timeout | null = null
  private manualInstallerPromise: Promise<UpdateManualInstallerResult> | null = null
  private stopped = false
  private started = false
  private startPromise: Promise<void> | null = null
  private lifecycleGeneration = 0
  // stop invalidates publication, but cannot cancel filesystem work already in flight.
  private readonly cacheMaintenance = new Set<Promise<unknown>>()
  private readonly cacheIdleWaiters = new Set<() => void>()
  private installConfirmation: {
    token: string
    operationId: string | null
    expiresAt: number
  } | null = null
  private installPromise: Promise<UpdateCommandResult> | null = null
  private backupCleanup?: Promise<void>
  private backupCleanupController?: AbortController
  private pendingInstallStartup: boolean

  constructor(private readonly options: UpdateServiceOptions) {
    this.pendingInstallStartup = options.pendingInstallStartup ?? false
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.automaticChecks = options.automaticChecks ?? true
    this.firstCheckDelayMs = options.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS
    this.checkIntervalMs = options.checkIntervalMs ?? CHECK_INTERVAL_MS
    this.updateCache = new UpdateCache({
      cacheRoot: options.cacheRoot,
      currentVersion: options.currentVersion,
      track: options.initialTrack ?? 'stable',
      architecture: options.architecture,
      systemVersion: options.systemVersion,
    })
    const installationTrust = options.installationTrust ?? 'unknown'
    this.snapshot = parseUpdateSnapshot({
      schemaVersion: 1,
      phase: options.provider.id === 'noop' ? 'disabled' : 'idle',
      operationId: null,
      currentVersion: options.currentVersion,
      track: options.initialTrack ?? 'stable',
      availableRelease: null,
      progress: null,
      lastCheckedAt: null,
      ignoredVersion: null,
      error: null,
      installationTrust,
      installedInApplications: options.installedInApplications ?? false,
      currentAppFolderLabel: options.currentAppFolderLabel ?? null,
      newerRelease: null,
      readyCheck: null,
      manualGuide: null,
      canInstallAutomatically:
        installationTrust === 'official' && Boolean(options.installer && options.installLifecycle),
    })
  }

  start(): Promise<void> {
    if (!this.stopped && (this.started || this.startPromise))
      return this.startPromise ?? Promise.resolve()
    this.stopped = false
    const gen = ++this.lifecycleGeneration
    const currentPromise = this.initialize(gen).finally(() => {
      if (this.startPromise === currentPromise) this.startPromise = null
    })
    this.startPromise = currentPromise
    return currentPromise
  }

  private trackCacheMaintenance<T>(operation: Promise<T>): Promise<T> {
    this.cacheMaintenance.add(operation)
    const done = () => {
      this.cacheMaintenance.delete(operation)
      if (!this.cacheMaintenance.size) for (const wake of this.cacheIdleWaiters) wake()
    }
    void operation.then(done, done)
    return operation
  }

  private async initialize(gen: number): Promise<void> {
    const stale = () => this.stopped || this.lifecycleGeneration !== gen
    try {
      await this.trackCacheMaintenance(this.updateCache.start())
      if (stale()) return
      if (this.snapshot.phase !== 'disabled' && !this.pendingInstallStartup) {
        this.scheduleBackupCleanup()
        const restored = await this.trackCacheMaintenance(this.updateCache.restore())
        if (stale()) return
        if (restored) {
          const previousFailure = await this.options.installer
            ?.previousFailure?.()
            .catch(() => null)
          if (stale()) return
          this.verifiedUpdate = restored
          this.newerRelease = null
          this.resolvedRelease = null
          this.setSnapshot({
            ...this.snapshot,
            phase: 'readyToInstall',
            operationId: randomUUID(),
            availableRelease: restored.releaseSummary,
            newerRelease: null,
            readyCheck: null,
            manualGuide: null,
            progress: null,
            error: previousFailure
              ? { code: 'install_failed', userMessage: previousFailure, retryable: true }
              : null,
          })
        } else this.verifiedUpdate = null
      }
    } catch (error) {
      if (stale()) return
      console.error('[UpdateService] 更新缓存初始化失败，已降级为空闲状态:', error)
    }
    if (stale()) return
    this.started = true
    if (!this.automaticChecks || this.snapshot.phase === 'disabled') return
    this.firstCheckTimer = setTimeout(() => {
      void this.check(false)
    }, this.firstCheckDelayMs)
    this.intervalTimer = setInterval(() => {
      void this.check(false)
    }, this.checkIntervalMs)
  }

  async stop(): Promise<void> {
    const gen = ++this.lifecycleGeneration
    this.started = false
    this.startPromise = null
    this.stopped = true
    this.installConfirmation = null
    if (this.firstCheckTimer) clearTimeout(this.firstCheckTimer)
    if (this.intervalTimer) clearInterval(this.intervalTimer)
    this.firstCheckTimer = null
    this.intervalTimer = null
    this.checkController?.abort()
    this.downloadController?.abort()
    this.backupCleanupController?.abort()
    await Promise.allSettled(
      [this.checkPromise, this.downloadPromise, this.installPromise, this.backupCleanup].filter(
        Boolean,
      ),
    )
    if (this.lifecycleGeneration !== gen) return
    this.checkController = null
    this.downloadController = null
  }

  private get installInProgress(): boolean {
    return (
      isAutomaticInstallPhase(this.snapshot.phase) ||
      this.manualActionBusy ||
      !!this.manualInstallerPromise
    )
  }

  private scheduleBackupCleanup(): void {
    const installer = this.options.installer
    if (this.stopped || !installer?.cleanupBackups) return
    const controller = new AbortController()
    this.backupCleanupController = controller
    this.backupCleanup = installer.cleanupBackups(controller.signal).catch(() => {
      if (!controller.signal.aborted) console.warn('[UpdateService] 旧版备份清理失败，下次启动重试')
    })
  }

  getSnapshot(): UpdateSnapshot {
    return structuredClone(this.snapshot)
  }

  /** True only once, after the installer confirms the new workbench started. */
  async acknowledgeStartup(argv: string[]): Promise<boolean> {
    if (
      !this.pendingInstallStartup ||
      !argv.some((value) => value.startsWith('--cclink-update=')) ||
      !this.options.installer?.acknowledgeStartup ||
      !this.options.installLifecycle
    )
      return false
    const deadline = Date.now() + 30_000
    const generation = this.lifecycleGeneration
    const current = () => !this.stopped && generation === this.lifecycleGeneration
    while (Date.now() < deadline && current()) {
      try {
        await this.options.installLifecycle.flush()
        if (!current() || !(await this.options.installer.acknowledgeStartup(argv)) || !current())
          return false
        this.pendingInstallStartup = false
        this.scheduleBackupCleanup()
        // Only now may the caught-up download be removed. A failed boot must leave it for rollback.
        await this.trackCacheMaintenance(this.updateCache.restore()).catch((error) => {
          console.warn('[UpdateService] 更新已成功，清理下载缓存失败:', error)
        })
        return true
      } catch {
        if (Date.now() >= deadline) {
          console.error('[UpdateService] 更新启动回执未完成，已保留安装证据和旧版备份')
          return false
        }
        await new Promise((done) => setTimeout(done, 500))
      }
    }
    return false
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async setTrack(track: UpdateTrack): Promise<UpdateCommandResult> {
    if (this.installInProgress) return this.result(false)
    this.installConfirmation = null
    if (track === this.snapshot.track) return this.result(true)

    this.checkController?.abort()
    this.downloadController?.abort()
    const cached = this.verifiedUpdate
    this.resolvedRelease = null
    this.verifiedUpdate = null
    this.newerRelease = null
    this.updateCache.setTrack(track)
    this.setSnapshot({
      ...this.snapshot,
      phase: this.options.provider.id === 'noop' ? 'disabled' : 'idle',
      operationId: null,
      track,
      newerRelease: null,
      readyCheck: null,
      manualGuide: null,
      availableRelease: null,
      progress: null,
      lastCheckedAt: null,
      ignoredVersion: null,
      error: null,
    })
    await Promise.allSettled([this.checkPromise, this.downloadPromise].filter(Boolean))
    if (cached) {
      await this.updateCache.invalidate(cached).catch((error) => {
        console.warn('[UpdateService] 切换更新轨道时清理缓存失败:', error)
      })
    }
    return this.result(true)
  }

  check(manual = true): Promise<UpdateCommandResult> {
    if (this.pendingInstallStartup) return Promise.resolve(this.result(false))
    if (this.installInProgress) return Promise.resolve(this.result(false))
    if (this.checkPromise) return this.checkPromise
    if (
      this.stopped ||
      this.snapshot.manualGuide ||
      (!manual && this.snapshot.error?.packageFailure)
    )
      return Promise.resolve(this.result(false))
    const ready = this.snapshot.phase === 'readyToInstall' ? this.verifiedUpdate : null
    if (this.snapshot.phase === 'downloading' || this.snapshot.phase === 'verifying') {
      return Promise.resolve(this.result(false))
    }
    const fallback =
      this.snapshot.phase === 'available' && this.snapshot.availableRelease && this.resolvedRelease
        ? {
            release: this.resolvedRelease,
            summary: this.snapshot.availableRelease,
            lastCheckedAt: this.snapshot.lastCheckedAt,
          }
        : null
    const operationId = ready ? this.snapshot.operationId! : randomUUID()
    this.checkController = new AbortController()
    this.setSnapshot({
      ...this.snapshot,
      phase: ready ? 'readyToInstall' : 'checking',
      readyCheck: ready ? 'checking' : null,
      operationId,
      availableRelease: ready?.releaseSummary ?? fallback?.summary ?? null,
      progress: null,
      error: null,
    })

    this.checkPromise = this.performCheck(operationId, manual, fallback, ready).finally(() => {
      this.checkPromise = null
      this.checkController = null
    })
    return this.checkPromise
  }

  startDownload(): Promise<UpdateCommandResult> {
    if (this.stopped) return Promise.resolve(this.result(false))
    if (this.downloadPromise) return this.downloadPromise
    const canRetryDownload =
      this.snapshot.phase === 'failed' &&
      Boolean(this.snapshot.availableRelease) &&
      this.snapshot.error?.retryable
    if (this.checkPromise || this.installInProgress || this.snapshot.manualGuide)
      return Promise.resolve(this.result(false))
    const replacing = this.snapshot.phase === 'readyToInstall'
    const release = replacing ? this.newerRelease : this.resolvedRelease
    if ((!replacing && this.snapshot.phase !== 'available' && !canRetryDownload) || !release)
      return Promise.resolve(this.result(false))

    this.installConfirmation = null
    const operationId = replacing ? randomUUID() : (this.snapshot.operationId ?? randomUUID())
    this.downloadController = new AbortController()
    this.setSnapshot({
      ...this.snapshot,
      phase: 'downloading',
      availableRelease: summarizeRelease(release),
      readyCheck: null,
      newerRelease: null,
      operationId,
      progress: {
        fraction: 0,
        downloadedBytes: 0,
        totalBytes: release.assets.dmg.size,
        bytesPerSecond: 0,
      },
      error: null,
    })
    this.downloadPromise = this.performDownload(operationId, release, release.assets.dmg).finally(
      () => {
        this.downloadPromise = null
        this.downloadController = null
      },
    )
    return this.downloadPromise
  }

  async cancelDownload(): Promise<UpdateCommandResult> {
    if (!this.downloadPromise || !this.downloadController) return this.result(false)
    if (this.snapshot.phase !== 'downloading') return this.result(false)
    this.downloadController.abort()
    return this.downloadPromise
  }

  defer(): UpdateCommandResult {
    if (this.snapshot.phase === 'readyToInstall' && !this.installInProgress) {
      this.installConfirmation = null
      if (this.snapshot.manualGuide)
        this.setSnapshot({ ...this.snapshot, manualGuide: null, error: null })
      return this.result(true)
    }
    if (this.snapshot.phase !== 'available') return this.result(false)
    this.setSnapshot({
      ...this.snapshot,
      phase: 'idle',
      operationId: null,
      availableRelease: null,
      progress: null,
      error: null,
    })
    return this.result(true)
  }

  ignoreVersion(): UpdateCommandResult {
    if (this.snapshot.phase !== 'available' || !this.snapshot.availableRelease) {
      return this.result(false)
    }
    this.setSnapshot({
      ...this.snapshot,
      phase: 'idle',
      operationId: null,
      availableRelease: null,
      progress: null,
      ignoredVersion: this.snapshot.availableRelease.version,
      error: null,
    })
    return this.result(true)
  }

  openManualInstaller(): Promise<UpdateManualInstallerResult> {
    if (this.manualInstallerPromise) return this.manualInstallerPromise
    if (this.stopped || this.installInProgress || this.checkPromise)
      return Promise.resolve(
        this.manualInstallerResult(
          false,
          new UpdateOperationError('install_blocked', '正在准备自动安装，请等待', false),
        ),
      )
    this.installConfirmation = null
    this.manualInstallerPromise = this.performOpenManualInstaller().finally(() => {
      this.manualInstallerPromise = null
    })
    return this.manualInstallerPromise
  }

  async prepareInstall(): Promise<UpdateInstallPreparation> {
    this.installConfirmation = null
    const operationId = this.snapshot.operationId
    if (
      this.snapshot.phase !== 'readyToInstall' ||
      !this.snapshot.canInstallAutomatically ||
      this.checkPromise ||
      !this.options.installer ||
      !this.options.installLifecycle ||
      this.installInProgress ||
      this.manualInstallerPromise
    ) {
      return {
        ok: false,
        confirmationToken: null,
        impacts: [
          {
            kind: 'long_task',
            severity: 'blocked',
            label: '自动安装不可用',
            detail: '请使用正式签名版本，或打开安装包手工安装。',
          },
        ],
        snapshot: this.getSnapshot(),
      }
    }
    const impacts = await inspectWork(this.options.installLifecycle)
    const ok =
      !impacts.some((impact) => impact.severity === 'blocked') &&
      this.snapshot.phase === 'readyToInstall' &&
      this.snapshot.operationId === operationId &&
      !this.installInProgress
    const token = ok ? randomUUID() : null
    if (token) this.installConfirmation = { token, operationId, expiresAt: Date.now() + 60_000 }
    return { ok, confirmationToken: token, impacts, snapshot: this.getSnapshot() }
  }

  installAndRestart(input: UpdateInstallAndRestartInput): Promise<UpdateCommandResult> {
    if (this.installPromise) return Promise.resolve(this.result(false))
    this.installPromise = this.performInstall(input).finally(() => {
      this.installPromise = null
    })
    return this.installPromise
  }

  private async performInstall(input: UpdateInstallAndRestartInput): Promise<UpdateCommandResult> {
    const confirmation = this.installConfirmation
    this.installConfirmation = null
    if (
      !this.snapshot.canInstallAutomatically ||
      this.checkPromise ||
      !confirmation ||
      confirmation.token !== input.confirmationToken ||
      confirmation.expiresAt < Date.now() ||
      confirmation.operationId !== this.snapshot.operationId ||
      this.installInProgress ||
      this.manualInstallerPromise ||
      this.stopped ||
      this.snapshot.phase !== 'readyToInstall' ||
      !this.verifiedUpdate ||
      !this.options.installer ||
      !this.options.installLifecycle
    )
      return this.result(false)
    this.setSnapshot({ ...this.snapshot, phase: 'checkingInstaller', error: null })
    let staged: StagedUpdateInstallation | null = null
    let releaseWorkGuard: (() => void) | undefined
    try {
      const lifecycle = this.options.installLifecycle
      const assertReady = async (): Promise<void> => {
        const impacts = this.stopped ? [] : await lifecycle.inspect()
        const blocker = impacts.find((impact) => impact.severity === 'blocked')
        if (this.stopped || blocker) {
          const reason = blocker
            ? [blocker.label, blocker.kind === 'terminal' ? '请检查终端中的命令。' : blocker.detail]
                .join('。')
                .replace(/[\0\r\n]/g, ' ')
                .slice(0, 1500)
            : '更新服务已停止。'
          throw new UpdateOperationError(
            'install_blocked',
            `已暂停重启。${reason}处理后请重试安装。`,
            true,
          )
        }
      }
      await assertReady()
      try {
        this.verifiedUpdate = await this.updateCache.revalidate(this.verifiedUpdate)
      } catch (error) {
        throw verificationFailure('缓存完整性复验', error)
      }
      // Keep the workbench interactive through verification, copying and helper startup.
      await assertReady()
      await flushInstallWorkspace(lifecycle)
      if (this.stopped) throw new Error('Update stopped before staging')
      staged = await this.options.installer.stage({
        dmgPath: this.verifiedUpdate.filePath,
        expectedVersion: this.verifiedUpdate.record.manifest.version,
        onStage: (phase) => {
          if (!this.stopped) this.setSnapshot({ ...this.snapshot, phase })
        },
      })
      staged.observeFailure?.(() => {
        if (this.stopped || this.snapshot.phase !== 'installing') return
        releaseWorkGuard?.()
        releaseWorkGuard = undefined
        this.setSnapshot({
          ...this.snapshot,
          phase: 'readyToInstall',
          error: {
            code: 'install_failed',
            userMessage: '安装进程已停止，当前版本仍未退出。请稍后重试或打开安装包。',
            retryable: true,
          },
        })
      })
      await assertReady()
      await staged.arm()
      await assertReady()
      releaseWorkGuard = await this.guardFinalSave(lifecycle, assertReady)
      await staged.commit()
      this.setSnapshot({ ...this.snapshot, phase: 'installing' })
      lifecycle.quit()
      return this.result(true)
    } catch (error) {
      await staged?.cancel().catch(() => undefined)
      releaseWorkGuard?.()
      if (error instanceof UpdateAssetVerificationError) {
        logVerificationFailure(
          this.snapshot.operationId,
          verificationFailure('自动安装校验', error),
        )
      }
      const code =
        error instanceof UpdateAssetVerificationError || error instanceof UpdateOperationError
          ? error.code
          : 'install_failed'
      const message =
        error instanceof UpdateAssetVerificationError || error instanceof UpdateOperationError
          ? error.message
          : '自动安装准备失败（可能没有替换权限）；当前版本未退出，可重试或打开安装包'
      const invalidAsset = isInvalidUpdateAsset(code, error)
      if (invalidAsset && this.verifiedUpdate) {
        await this.updateCache.invalidate(this.verifiedUpdate).catch(() => undefined)
        this.verifiedUpdate = null
      }
      if (invalidAsset) {
        this.resolvedRelease = null
        this.newerRelease = null
      }
      this.setSnapshot({
        ...this.snapshot,
        phase: invalidAsset ? 'failed' : 'readyToInstall',
        availableRelease: invalidAsset ? null : this.snapshot.availableRelease,
        newerRelease: invalidAsset ? null : this.snapshot.newerRelease,
        error: invalidAsset
          ? packageError(code, message, this.snapshot.availableRelease!, true)
          : { code, userMessage: message, retryable: true },
      })
      return this.result(false)
    }
  }

  /** Freeze input and new work only during the final persistence barrier for either exit path. */
  private async guardFinalSave(
    lifecycle: UpdateInstallLifecycle,
    assertReady: () => Promise<void>,
  ) {
    this.setSnapshot({ ...this.snapshot, phase: 'savingWorkspace', manualGuide: null, error: null })
    let release: (() => void) | undefined
    try {
      release = await lifecycle.acquire?.()
    } catch (error) {
      if (error instanceof UpdateQuitCancelled)
        throw new UpdateOperationError('install_blocked', '已取消退出，更新尚未安装。', true)
      throw new UpdateOperationError(
        'install_blocked',
        '有任务刚刚开始，请等待任务结束后重试安装。',
        true,
      )
    }
    try {
      await assertReady()
      await flushInstallWorkspace(lifecycle)
      await assertReady()
      return release
    } catch (error) {
      release?.()
      throw error
    }
  }

  private async performOpenManualInstaller(): Promise<UpdateManualInstallerResult> {
    const candidate = this.verifiedUpdate
    if (
      this.snapshot.phase !== 'readyToInstall' ||
      !this.snapshot.availableRelease ||
      !candidate ||
      !this.options.dmgInspector ||
      !this.options.openPath
    ) {
      return this.manualInstallerResult(
        false,
        new UpdateOperationError('install_blocked', '当前构建无法验证并打开更新安装包', false),
      )
    }

    this.setSnapshot({
      ...this.snapshot,
      error: null,
      manualGuide: null,
      readyCheck: null,
      manualVerifying: true,
    })
    try {
      const verified = await this.updateCache.revalidate(candidate)
      await this.options.dmgInspector.verify({
        dmgPath: verified.filePath,
        expectedVersion: verified.record.manifest.version,
      })
    } catch (error) {
      return this.manualVerificationFailure(error, candidate)
    }

    if (this.options.installLifecycle) {
      try {
        await this.options.installLifecycle.flush({ patient: true })
      } catch (error) {
        const failureCode: UpdateInstallFlushFailureCode =
          error instanceof UpdateInstallFlushError ? error.code : 'workspace_flush_failed'
        const detail = error instanceof UpdateInstallFlushError ? error.detail : undefined
        const confirmOpen = this.options.confirmOpenWithUnsavedWork
        const confirmed = confirmOpen
          ? await confirmOpen(failureCode, ...(detail ? [detail] : [])).catch(() => false)
          : false
        if (!confirmed) {
          const mapped = new UpdateOperationError(
            'install_blocked',
            `工作现场保存失败，未打开安装包。${flushFailureReason(error)}`,
            true,
          )
          this.setSnapshot({
            ...this.snapshot,
            phase: 'readyToInstall',
            manualVerifying: false,
            error: { code: mapped.code, userMessage: mapped.message, retryable: mapped.retryable },
          })
          return this.manualInstallerResult(false, mapped)
        }
      }
    }

    // A save failure can leave a confirmation dialog open indefinitely. Rebind the
    // file to the same manifest and bytes immediately before handing it to Finder.
    try {
      await this.updateCache.revalidate(candidate)
    } catch (error) {
      return this.manualVerificationFailure(error, candidate)
    }
    if (this.stopped)
      return this.manualInstallerResult(
        false,
        new UpdateOperationError('install_blocked', '更新服务已停止', false),
      )
    let openError = ''
    try {
      openError = await this.options.openPath(candidate.filePath)
    } catch {
      openError = 'openPath failed'
    }
    if (openError) {
      const mapped = new UpdateOperationError(
        'install_failed',
        'macOS 未能打开更新安装包，请重试',
        true,
      )
      this.setSnapshot({
        ...this.snapshot,
        manualVerifying: false,
        error: {
          code: mapped.code,
          userMessage: mapped.message,
          retryable: true,
          packageFailure: 'open',
        },
      })
      return this.manualInstallerResult(false, mapped)
    }
    if (!this.snapshot.canInstallAutomatically && this.options.installLifecycle && !this.stopped) {
      const impacts = await inspectWork(this.options.installLifecycle)
      this.showManualGuide(impacts)
    } else this.setSnapshot({ ...this.snapshot, manualVerifying: false })
    return this.manualInstallerResult(true, null)
  }

  private async manualVerificationFailure(
    error: unknown,
    candidate: RestoredVerifiedUpdate,
  ): Promise<UpdateManualInstallerResult> {
    const failure = verificationFailure('安装包校验', error)
    logVerificationFailure(this.snapshot.operationId, failure)
    const invalidAsset = isInvalidUpdateAsset(failure.code, failure)
    const mapped = packageError(
      failure.code,
      failure.message,
      candidate.releaseSummary,
      invalidAsset,
    )
    if (invalidAsset) {
      await this.updateCache.invalidate(candidate).catch(() => undefined)
      this.verifiedUpdate = null
      this.resolvedRelease = null
      this.newerRelease = null
    }
    this.setSnapshot({
      ...this.snapshot,
      phase: invalidAsset ? 'failed' : 'readyToInstall',
      manualVerifying: false,
      availableRelease: invalidAsset ? null : candidate.releaseSummary,
      newerRelease: invalidAsset ? null : this.snapshot.newerRelease,
      error: mapped,
    })
    return this.manualInstallerResult(
      false,
      new UpdateOperationError(mapped.code, mapped.userMessage, mapped.retryable),
    )
  }

  private showManualGuide(
    impacts: UpdateInstallPreparation['impacts'],
    confirm = false,
    error: UpdateSnapshot['error'] = null,
  ) {
    this.setSnapshot({
      ...this.snapshot,
      phase: 'readyToInstall',
      error,
      manualVerifying: false,
      manualGuide: {
        id: randomUUID(),
        step: impacts.length ? 'work' : confirm ? 'confirm' : 'guide',
        impacts,
      },
    })
  }

  async manualAction({ action, guideId }: ManualUpdateAction): Promise<UpdateCommandResult> {
    const guide = this.snapshot.manualGuide
    const lifecycle = this.options.installLifecycle
    if (
      !guide ||
      guide.id !== guideId ||
      !lifecycle ||
      this.stopped ||
      this.installInProgress ||
      this.snapshot.phase !== 'readyToInstall' ||
      !this.verifiedUpdate ||
      this.snapshot.canInstallAutomatically ||
      (action === 'requestQuit' && guide.step !== 'guide') ||
      ((action === 'back' || action === 'confirmQuit') && guide.step !== 'confirm')
    )
      return this.result(false)
    this.manualActionBusy = true
    let release: (() => void) | undefined
    try {
      const impacts = await inspectWork(lifecycle)
      if (this.stopped) return this.result(false)
      if (impacts.length || action !== 'confirmQuit') {
        this.showManualGuide(impacts, action === 'requestQuit')
        return this.result(true)
      }
      release = await this.guardFinalSave(lifecycle, async () => {
        const changed = await inspectWork(lifecycle)
        if (this.stopped || changed.length) throw new WorkChanged(changed)
      })
      lifecycle.quit()
      return this.result(true)
    } catch (error) {
      release?.()
      if (error instanceof WorkChanged) {
        this.showManualGuide(error.impacts)
        return this.result(false)
      }
      this.showManualGuide(await inspectWork(lifecycle), false, {
        code: 'install_blocked',
        retryable: true,
        userMessage:
          error instanceof UpdateOperationError
            ? error.message
            : '工作现场已变化，当前版本未退出，请重新检查。',
      })
      return this.result(false)
    } finally {
      this.manualActionBusy = false
    }
  }

  private async performCheck(
    operationId: string,
    manual: boolean,
    fallback: AvailableReleaseFallback | null,
    ready: RestoredVerifiedUpdate | null,
  ): Promise<UpdateCommandResult> {
    try {
      const result = await this.options.provider.check({
        currentVersion: this.options.currentVersion,
        track: this.snapshot.track,
        architecture: this.options.architecture,
        signal: this.checkController!.signal,
      })
      if (this.stopped || this.snapshot.operationId !== operationId) return this.result(false)
      const checkedAt = new Date().toISOString()
      if (ready) {
        if (result.status === 'disabled')
          throw new UpdateOperationError('provider_unavailable', '更新服务暂时不可用', true)
        const candidate =
          result.status === 'available' &&
          compareStableVersions(result.release.manifest.version, ready.record.manifest.version) > 0
            ? result.release
            : null
        if (candidate) this.assertSystemVersion(candidate)
        this.newerRelease = candidate
        this.setSnapshot({
          ...this.snapshot,
          newerRelease: candidate ? summarizeRelease(candidate) : null,
          readyCheck: candidate || !manual ? null : 'latest',
          lastCheckedAt: checkedAt,
          error: null,
        })
        return this.result(true)
      }
      if (result.status === 'disabled') {
        this.resolvedRelease = null
        this.setSnapshot({
          ...this.snapshot,
          phase: 'disabled',
          operationId: null,
          availableRelease: null,
          progress: null,
          lastCheckedAt: checkedAt,
          error: null,
        })
        return this.result(true)
      }
      if (result.status === 'up-to-date') {
        this.resolvedRelease = null
        this.setSnapshot({
          ...this.snapshot,
          phase: 'idle',
          operationId: null,
          availableRelease: null,
          progress: null,
          lastCheckedAt: checkedAt,
          error: null,
        })
        return this.result(true)
      }

      this.assertSystemVersion(result.release)
      this.resolvedRelease = result.release
      const ignored = this.snapshot.ignoredVersion === result.release.manifest.version
      this.setSnapshot({
        ...this.snapshot,
        phase: !manual && ignored ? 'idle' : 'available',
        operationId: !manual && ignored ? null : operationId,
        availableRelease: !manual && ignored ? null : summarizeRelease(result.release),
        progress: null,
        lastCheckedAt: checkedAt,
        error: null,
      })
      return this.result(true)
    } catch (error) {
      if (this.stopped) return this.result(false)
      if (this.snapshot.operationId !== operationId) return this.result(false)
      const mapped = mapOperationError(error, '检查更新失败')
      if (ready) {
        this.setSnapshot({
          ...this.snapshot,
          readyCheck: 'failed',
          error: { code: mapped.code, userMessage: mapped.message, retryable: mapped.retryable },
        })
      } else if (fallback) {
        this.resolvedRelease = fallback.release
        this.setSnapshot({
          ...this.snapshot,
          phase: 'available',
          operationId,
          availableRelease: fallback.summary,
          progress: null,
          lastCheckedAt: fallback.lastCheckedAt,
          error: {
            code: mapped.code,
            userMessage: mapped.message,
            retryable: mapped.retryable,
          },
        })
      } else {
        this.fail(operationId, mapped)
      }
      return this.result(false)
    }
  }

  private assertSystemVersion(release: ResolvedUpdateRelease): void {
    if (
      compareStableVersions(
        normalizeSystemVersion(this.options.systemVersion),
        normalizeSystemVersion(release.manifest.minimumSystemVersion),
      ) < 0
    ) {
      throw new UpdateOperationError(
        'unsupported_system',
        `新版本需要 macOS ${release.manifest.minimumSystemVersion} 或更高版本`,
        false,
      )
    }
  }

  private async performDownload(
    operationId: string,
    release: ResolvedUpdateRelease,
    asset: ResolvedUpdateAsset,
  ): Promise<UpdateCommandResult> {
    const previous = this.verifiedUpdate
    let partialPath: string | undefined
    let file: fs.FileHandle | null = null
    try {
      // Both startup cleanup and restore can remove an unverified transfer.
      const signal = this.downloadController!.signal
      const deadline = Date.now() + CACHE_WAIT_TIMEOUT_MS
      while (this.cacheMaintenance.size) {
        signal.throwIfAborted()
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            clearTimeout(timer)
            this.cacheIdleWaiters.delete(wake)
            signal.removeEventListener('abort', wake)
          }
          const wake = () => {
            cleanup()
            resolve()
          }
          const timer = setTimeout(
            () => {
              cleanup()
              reject(
                new UpdateOperationError(
                  'provider_unavailable',
                  '更新缓存清理超时，请稍后重试',
                  true,
                ),
              )
            },
            Math.max(0, deadline - Date.now()),
          )
          this.cacheIdleWaiters.add(wake)
          signal.addEventListener('abort', wake, { once: true })
        })
      }
      signal.throwIfAborted()
      const target = this.updateCache.createDownloadTarget(release, asset)
      const { directory: releaseDirectory, finalPath } = target
      await this.updateCache.prepareDownload(releaseDirectory)
      partialPath = target.partialPath
      await this.assertDiskSpace(releaseDirectory, asset.size)
      await fs.rm(partialPath, { force: true })

      const timeoutController = new AbortController()
      const timeout = setTimeout(() => timeoutController.abort(), DOWNLOAD_TIMEOUT_MS)
      let response: Response
      try {
        response = await this.fetchDownload(asset.downloadUrl, {
          redirect: 'manual',
          signal: AbortSignal.any([this.downloadController!.signal, timeoutController.signal]),
          headers: { 'User-Agent': 'CCLink-Studio-Updater' },
        })
      } finally {
        clearTimeout(timeout)
      }
      if (!response.ok || !response.body) {
        throw new UpdateOperationError(
          response.status === 408 ? 'network_timeout' : 'network_offline',
          `下载服务返回 HTTP ${response.status}`,
          true,
        )
      }
      assertTrustedDownloadRedirect(response.url)
      const contentLength = Number(response.headers.get('content-length') ?? 0)
      if (!Number.isSafeInteger(contentLength) || contentLength !== asset.size) {
        throw new UpdateOperationError('download_corrupt', '下载文件大小与更新清单不一致', true)
      }

      file = await fs.open(partialPath, 'wx', 0o600)
      const reader = response.body.getReader()
      const hash = createHash('sha256')
      let downloadedBytes = 0
      let lastEmitAt = 0
      const startedAt = Date.now()

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (this.downloadController!.signal.aborted) {
          throw new UpdateOperationError('download_cancelled', '下载已取消', true)
        }
        if (downloadedBytes + value.byteLength > asset.size) {
          throw new UpdateOperationError('download_corrupt', '下载文件超过清单声明大小', true)
        }
        await file.writeFile(value)
        signal.throwIfAborted()
        hash.update(value)
        downloadedBytes += value.byteLength
        const now = Date.now()
        if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS || downloadedBytes === asset.size) {
          const elapsedSeconds = Math.max((now - startedAt) / 1000, 0.001)
          this.setSnapshot({
            ...this.snapshot,
            progress: {
              fraction: downloadedBytes / asset.size,
              downloadedBytes,
              totalBytes: asset.size,
              bytesPerSecond: downloadedBytes / elapsedSeconds,
            },
          })
          lastEmitAt = now
        }
      }

      await file.sync()
      await file.close()
      file = null
      signal.throwIfAborted()
      this.setSnapshot({ ...this.snapshot, phase: 'verifying', progress: null })

      const fileStat = await fs.stat(partialPath)
      if (fileStat.size !== asset.size) {
        throw new UpdateOperationError('download_corrupt', '下载文件大小校验失败', true)
      }
      const actualSha256 = hash.digest('hex')
      if (actualSha256 !== asset.sha256) {
        throw new UpdateOperationError('download_corrupt', '下载文件完整性校验失败', true)
      }
      await fs.rm(finalPath, { force: true })
      await fs.rename(partialPath, finalPath)
      signal.throwIfAborted()
      const committed = await this.updateCache.commitVerified(release, asset, finalPath)
      if (signal.aborted || this.snapshot.operationId !== operationId) {
        await this.updateCache.invalidate(committed)
        signal.throwIfAborted()
        return this.result(false)
      }
      this.verifiedUpdate = committed
      this.resolvedRelease = null
      this.newerRelease = null
      this.setSnapshot({
        ...this.snapshot,
        phase: 'readyToInstall',
        operationId,
        progress: null,
        error: null,
      })
      if (previous && previous.filePath !== committed.filePath)
        await this.updateCache.invalidate(previous).catch(() => undefined)
      return this.result(true)
    } catch (error) {
      await file?.close().catch(() => undefined)
      if (partialPath) await fs.rm(partialPath, { force: true }).catch(() => undefined)
      if (this.snapshot.operationId !== operationId) return this.result(false)
      const mapped = this.downloadController?.signal.aborted
        ? new UpdateOperationError('download_cancelled', '下载已取消', true)
        : mapOperationError(error, '下载更新失败')
      if (previous) {
        if (partialPath) await fs.rmdir(dirname(partialPath)).catch(() => undefined)
        if (this.snapshot.operationId !== operationId) return this.result(false)
        const cancelled = mapped.code === 'download_cancelled'
        if (!mapped.retryable) this.newerRelease = null
        this.setSnapshot({
          ...this.snapshot,
          phase: 'readyToInstall',
          progress: null,
          availableRelease: previous.releaseSummary,
          newerRelease: this.newerRelease ? summarizeRelease(this.newerRelease) : null,
          error: cancelled
            ? null
            : {
                code: mapped.code,
                userMessage: `v${release.manifest.version} 下载失败，已保留 v${previous.releaseSummary.version}。${mapped.message}`,
                retryable: mapped.retryable,
              },
        })
        return this.result(cancelled)
      }
      if (mapped.code === 'download_cancelled') {
        this.setSnapshot({
          ...this.snapshot,
          phase: 'available',
          operationId,
          progress: null,
          error: null,
        })
        return this.result(true)
      }
      this.fail(operationId, mapped)
      return this.result(false)
    }
  }

  private async fetchDownload(url: URL, init: RequestInit): Promise<Response> {
    for (let hops = 0; hops <= 5; hops++) {
      assertTrustedDownloadRedirect(url.href)
      const response = await this.fetchImpl(url, init)
      if (![301, 302, 303, 307, 308].includes(response.status)) return response
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) break
      url = new URL(location, url)
    }
    throw new UpdateOperationError('release_invalid', '安装包下载跳转异常', false)
  }

  private async assertDiskSpace(directory: string, assetSize: number): Promise<void> {
    const stats = await fs.statfs(directory)
    const available = stats.bavail * stats.bsize
    if (available < assetSize + DOWNLOAD_SPACE_RESERVE_BYTES) {
      throw new UpdateOperationError('disk_space_insufficient', '磁盘空间不足，无法下载更新', true)
    }
  }

  private fail(operationId: string, error: UpdateOperationError): void {
    this.setSnapshot({
      ...this.snapshot,
      phase: 'failed',
      operationId,
      progress: null,
      error: {
        code: error.code,
        ...(error.code === 'download_corrupt' ? { packageFailure: 'corrupt' as const } : {}),
        userMessage: error.message,
        retryable: error.retryable,
      },
    })
  }

  private setSnapshot(snapshot: UpdateSnapshot): void {
    this.snapshot = parseUpdateSnapshot(snapshot)
    const copy = this.getSnapshot()
    for (const listener of this.listeners) listener(copy)
  }

  private result(ok: boolean): UpdateCommandResult {
    return parseUpdateCommandResult({ ok, snapshot: this.getSnapshot() })
  }

  private manualInstallerResult(
    ok: boolean,
    error: UpdateOperationError | null,
  ): UpdateManualInstallerResult {
    return parseUpdateManualInstallerResult({
      ok,
      error: error
        ? {
            code: error.code,
            userMessage: error.message,
            retryable: error.retryable,
          }
        : null,
      snapshot: this.getSnapshot(),
    })
  }
}

function packageError(
  code: UpdateErrorCode,
  userMessage: string,
  failedRelease: NonNullable<UpdateSnapshot['availableRelease']>,
  invalid: boolean,
): NonNullable<UpdateSnapshot['error']> {
  const packageFailure =
    code === 'download_corrupt'
      ? 'corrupt'
      : code === 'current_publisher_mismatch'
        ? 'differentPublisher'
        : code === 'publisher_mismatch'
          ? 'publisher'
          : invalid
            ? 'rejected'
            : code === 'install_blocked'
              ? undefined
              : 'incomplete'
  return {
    code,
    userMessage,
    failedRelease,
    packageFailure,
    retryable: code !== 'install_blocked' && (!invalid || code === 'download_corrupt'),
  }
}

async function inspectWork(lifecycle: UpdateInstallLifecycle) {
  let impacts: UpdateInstallPreparation['impacts']
  try {
    impacts = await lifecycle.inspect()
  } catch {
    impacts = [
      {
        kind: 'long_task',
        severity: 'blocked',
        label: '无法确认工作现场',
        detail: '工作台未响应；当前版本不会退出，请稍后重试。',
      },
    ]
  }
  return impacts
}

function isInvalidUpdateAsset(code: UpdateErrorCode, error?: unknown): boolean {
  const diagnostic = error instanceof UpdateAssetVerificationError ? error.diagnostic : undefined
  if (
    code === 'verification_failed' &&
    diagnostic &&
    !diagnostic.timedOut &&
    !diagnostic.signal &&
    diagnostic.rejected
  )
    return true

  return [
    'download_corrupt',
    'publisher_mismatch',
    'current_publisher_mismatch',
    'release_invalid',
    'unsupported_arch',
  ].includes(code)
}

async function flushInstallWorkspace(lifecycle: UpdateInstallLifecycle): Promise<void> {
  try {
    await lifecycle.flush({ patient: true })
  } catch (error) {
    throw new UpdateOperationError(
      'install_blocked',
      `工作现场保存失败，当前版本没有退出。${flushFailureReason(error)}`,
      true,
    )
  }
}

function flushFailureReason(error: unknown): string {
  if (error instanceof UpdateInstallFlushError) {
    if (error.detail) return error.detail
    if (error.code === 'agent_conversations_too_large')
      return 'Agent 会话历史无法保存，请先在会话面板点“重试保存”后再试。'
  }
  return '没有拿到具体原因，请重试；会话面板如有“重试保存”，请先点它。'
}

function summarizeRelease(
  release: ResolvedUpdateRelease,
): NonNullable<UpdateSnapshot['availableRelease']> {
  const asset = release.assets.dmg
  return {
    tag: release.manifest.tag,
    version: release.manifest.version,
    channel: release.manifest.channel,
    architecture: release.architecture,
    minimumSystemVersion: release.manifest.minimumSystemVersion,
    publishedAt: release.publishedAt,
    releaseNotes: release.releaseNotes,
    prerelease: release.prerelease,
    asset: {
      kind: asset.kind,
      name: asset.name,
      size: asset.size,
    },
  }
}

function mapOperationError(error: unknown, fallback: string): UpdateOperationError {
  if (error instanceof UpdateOperationError) return error
  if (error instanceof UpdateProviderRequestError) {
    return new UpdateOperationError(error.kind, error.message, error.kind !== 'release_invalid')
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new UpdateOperationError('download_cancelled', '下载已取消', true)
  }
  return new UpdateOperationError('provider_unavailable', fallback, true)
}

function assertTrustedDownloadRedirect(value: string): void {
  const url = new URL(value)
  const trustedHost =
    url.hostname === 'github.com' ||
    url.hostname === 'objects.githubusercontent.com' ||
    url.hostname === 'release-assets.githubusercontent.com'
  if (url.protocol !== 'https:' || url.port || !trustedHost || url.username || url.password) {
    throw new UpdateOperationError('release_invalid', '下载重定向地址不受信任', false)
  }
}

function normalizeSystemVersion(value: string): string {
  const parts = value.split('.').slice(0, 3)
  while (parts.length < 3) parts.push('0')
  return parts.join('.')
}
