import { homedir } from 'node:os'
import { hostMaintenance } from './codexhost-bundle'
import {
  EXTERNAL_TOOLS,
  EXTERNAL_TOOL_IDS,
  EXTERNAL_TOOL_INSTALL_ACTIVE,
  type ExternalToolId,
  type ExternalToolInstall,
  type ExternalToolStatus,
} from '../../shared/external-tools'
import type { InstallProgress, InstallReceipt, UserAppRelease } from './user-app-installer'

export interface ExternalToolProbeResult {
  state: 'ready' | 'missing' | 'unusable'
  installCommand?: string
  installAction?: ExternalToolStatus['installAction']
  path?: string | null
  version?: string | null
  detail?: string | null
}

export type ExternalToolProbe = (signal: AbortSignal) => Promise<ExternalToolProbeResult>

export interface ExternalToolInstaller {
  /** The pinned build Studio may install for this tool, or null when only guidance is offered. */
  release(toolId: ExternalToolId): UserAppRelease | null | Promise<UserAppRelease>
  install(
    release: UserAppRelease,
    signal: AbortSignal,
    onProgress: (progress: InstallProgress) => void,
  ): Promise<InstallReceipt>
  uninstall(toolId: ExternalToolId): Promise<void>
  readReceipt(toolId: ExternalToolId): Promise<InstallReceipt | null>
}

export interface ExternalToolServiceOptions {
  probes: Record<ExternalToolId, ExternalToolProbe>
  workspaceGeneration?: () => number
  /** Opens a system file dialog and saves the chosen executable; null when cancelled. */
  choosePath?: (toolId: ExternalToolId) => Promise<string | null>
  openWebsite: (toolId: ExternalToolId) => Promise<void>
  installer?: ExternalToolInstaller
  /**
   * Opens the operating system's own installer for a tool with `systemInstall` (Git: Apple's
   * Command Line Tools). Resolves once the system window is open; the user finishes it there.
   */
  systemInstall?: (toolId: ExternalToolId) => Promise<void>
  /** How often to re-detect while waiting on a system installer, and for how long. */
  systemInstallPollMs?: number
  systemInstallWaitMs?: number
  now?: () => number
  timeoutMs?: number
  home?: string
}

/**
 * The one owner of "is this third-party program installed here": it runs each tool's existing
 * detector, remembers the last answer, and owns the one-click install / uninstall of the few
 * tools with a pinned official build (one at a time per tool, progress kept in memory).
 */
export class ExternalToolService {
  private readonly statuses = new Map<
    ExternalToolId,
    { generation: number; status: ExternalToolStatus }
  >()
  private readonly installs = new Map<ExternalToolId, ExternalToolInstall>()
  private readonly controllers = new Map<ExternalToolId, AbortController>()
  private readonly receipts = new Map<ExternalToolId, string | null>()
  private readonly inFlight = new Map<ExternalToolId, { generation: number; task: Promise<void> }>()
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly home: string

  constructor(private readonly options: ExternalToolServiceOptions) {
    this.now = options.now ?? Date.now
    // Each installed copy may take up to COPY_CHECK_TIMEOUT_MS (40 s); room for one copy that
    // hangs that long plus a first launch of the next (about 15 s), with margin for a third.
    this.timeoutMs = options.timeoutMs ?? 100_000
    this.home = options.home ?? homedir()
  }

  private generation(id: ExternalToolId): number {
    return EXTERNAL_TOOLS[id].projectDependency ? (this.options.workspaceGeneration?.() ?? 0) : 0
  }

  private cached(id: ExternalToolId) {
    const entry = this.statuses.get(id)
    return entry?.generation === this.generation(id) ? entry.status : undefined
  }

  /** Last known status of every tool; tools never checked are detected now. */
  async list(): Promise<ExternalToolStatus[]> {
    await Promise.all(EXTERNAL_TOOL_IDS.map((id) => (this.cached(id) ? undefined : this.check(id))))
    // A focused card may already have started installing while slower tools were probed.
    return EXTERNAL_TOOL_IDS.map((id) => this.view(id))
  }

  async check(id: ExternalToolId): Promise<ExternalToolStatus> {
    const generation = this.generation(id)
    let running = this.inFlight.get(id)
    if (running?.generation !== generation) {
      const task = this.probe(id, generation).finally(() => {
        if (this.inFlight.get(id)?.task === task) this.inFlight.delete(id)
      })
      running = { generation, task }
      this.inFlight.set(id, running)
    }
    await running.task
    return this.view(id)
  }

  /** Starts the install in the background and returns at once; progress shows up in list(). */
  async install(id: ExternalToolId): Promise<ExternalToolStatus> {
    if (EXTERNAL_TOOLS[id].systemInstall && this.options.systemInstall) {
      return this.startSystemInstall(id, this.options.systemInstall)
    }
    const installer = this.options.installer
    if (this.isBusy(id)) return this.view(id)
    const release = await installer?.release(id)
    if (!installer || !release) throw new Error('这个工具不支持一键安装，请打开官网手动安装')
    if (this.isBusy(id)) return this.view(id)
    const previousStatus = this.cached(id)
    if (!previousStatus || previousStatus.installAction) await this.check(id)
    const current = this.view(id)
    if (
      this.isBusy(id) ||
      current.installAction === 'blocked' ||
      (current.state === 'ready' && current.installAction !== 'update')
    )
      return current
    const controller = new AbortController()
    this.controllers.set(id, controller)
    // A paused download resumes from its kept bytes; show them until the installer reports.
    const previous = this.installs.get(id)
    const kept =
      previous?.phase === 'cancelled' ? Math.min(previous.receivedBytes, release.sizeBytes) : 0
    this.installs.set(id, {
      phase: 'downloading',
      percent: Math.floor((kept / release.sizeBytes) * 100),
      receivedBytes: kept,
      totalBytes: release.sizeBytes,
      message: null,
    })
    void installer
      .install(release, controller.signal, (progress) => {
        this.installs.set(id, {
          phase: progress.phase,
          percent:
            progress.phase === 'downloading'
              ? Math.floor((progress.receivedBytes / progress.totalBytes) * 100)
              : null,
          receivedBytes: progress.receivedBytes,
          totalBytes: progress.totalBytes,
          message: null,
        })
      })
      .then(async (receipt) => {
        this.receipts.set(id, this.displayPath(receipt.path))
        // Re-check before clearing the install: the card polls only while an install is active,
        // so its last poll must already carry the new status.
        await this.inFlight.get(id)?.task
        const verified = await this.check(id)
        if (verified.state !== 'ready')
          throw new Error(verified.detail || '安装完成后复检未通过，请重新检测')
        this.installs.delete(id)
      })
      .catch((error: unknown) => {
        const current = this.installs.get(id)
        this.installs.set(id, {
          phase: controller.signal.aborted ? 'cancelled' : 'failed',
          percent: null,
          receivedBytes: current?.receivedBytes ?? 0,
          totalBytes: current?.totalBytes ?? null,
          message: controller.signal.aborted
            ? '已暂停；已下载的部分会保留，再次点击安装会接着下载'
            : this.displayPath(error instanceof Error ? error.message : String(error)).slice(
                0,
                400,
              ),
        })
      })
      .finally(() => this.controllers.delete(id))
    return this.view(id)
  }

  /** The system installer runs on its own; Studio only opens it and re-detects until it is done. */
  private async startSystemInstall(
    id: ExternalToolId,
    open: (toolId: ExternalToolId) => Promise<void>,
  ): Promise<ExternalToolStatus> {
    if (this.isBusy(id)) return this.view(id)
    if ((await this.check(id)).state === 'ready') return this.view(id)
    await open(id)
    const controller = new AbortController()
    this.controllers.set(id, controller)
    this.installs.set(id, {
      phase: 'installing',
      percent: null,
      receivedBytes: 0,
      totalBytes: null,
      message: '已打开 Apple 的安装窗口：在窗口里点“安装”，装好后这里会自动变为就绪',
    })
    const pollMs = this.options.systemInstallPollMs ?? 5_000
    const deadline = this.now() + (this.options.systemInstallWaitMs ?? 60 * 60_000)
    void (async () => {
      while (!controller.signal.aborted && this.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, pollMs))
        if (controller.signal.aborted) break
        if ((await this.check(id).catch(() => null))?.state === 'ready') {
          this.installs.delete(id)
          return
        }
      }
      this.installs.set(id, {
        phase: controller.signal.aborted ? 'cancelled' : 'failed',
        percent: null,
        receivedBytes: 0,
        totalBytes: null,
        message: controller.signal.aborted
          ? '已停止等待；装好后点“重新检测”'
          : '等了 60 分钟仍未检测到，装好后点“重新检测”',
      })
    })().finally(() => this.controllers.delete(id))
    return this.view(id)
  }

  cancelInstall(id: ExternalToolId): Promise<ExternalToolStatus> {
    this.controllers.get(id)?.abort()
    return Promise.resolve(this.view(id))
  }

  async uninstall(id: ExternalToolId): Promise<ExternalToolStatus> {
    const installer = this.options.installer
    if (!installer) throw new Error('这个工具没有 Studio 安装的副本')
    if (this.isBusy(id)) return this.view(id)
    this.installs.set(id, {
      phase: 'uninstalling',
      percent: null,
      receivedBytes: 0,
      totalBytes: null,
      message: null,
    })
    try {
      await installer.uninstall(id)
      this.receipts.set(id, null)
      this.installs.delete(id)
    } catch (error) {
      this.installs.set(id, {
        phase: 'failed',
        percent: null,
        receivedBytes: 0,
        totalBytes: null,
        message: error instanceof Error ? error.message : String(error),
      })
    }
    await this.inFlight.get(id)?.task
    return this.check(id)
  }

  async choosePath(id: ExternalToolId): Promise<ExternalToolStatus | null> {
    if (!this.options.choosePath) throw new Error('这个工具不支持手动选择路径')
    const chosen = await this.options.choosePath(id)
    return chosen === null ? null : this.check(id)
  }

  openWebsite(id: ExternalToolId): Promise<void> {
    return this.options.openWebsite(id)
  }

  private async probe(id: ExternalToolId, generation: number): Promise<void> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let result: ExternalToolProbeResult
    try {
      result = await Promise.race([
        this.options.probes[id](controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            // Settle as a timeout first; aborting then stops the probe's child process.
            reject(new Error(`检测超过 ${Math.round(this.timeoutMs / 1000)} 秒未完成`))
            controller.abort()
          }, this.timeoutMs)
        }),
      ])
    } catch (error) {
      result = { state: 'unusable', detail: error instanceof Error ? error.message : String(error) }
    } finally {
      if (timer) clearTimeout(timer)
    }
    const status: ExternalToolStatus = {
      id,
      state: result.state,
      path: result.path ? this.displayPath(result.path) : null,
      version: result.version?.trim().slice(0, 120) || null,
      detail: result.detail ? this.displayPath(result.detail).slice(0, 400) : null,
      checkedAt: this.now(),
      ...(result.installCommand && { installCommand: result.installCommand }),
    }
    const receipt = await this.options.installer?.readReceipt(id).catch(() => null)
    if (id === 'codexhost') {
      status.installAction = result.installAction ?? 'blocked'
      if (status.installAction === 'repair') {
        if (!receipt) {
          status.installAction = 'blocked'
          status.detail = '组件目录缺少有效的安装记录，已保留原文件。'
        } else {
          const policy = hostMaintenance(receipt.version)
          status.installAction = policy.installAction
          if (policy.detail) status.detail = policy.detail
          if (policy.installAction !== 'blocked') status.version = receipt.version
        }
      }
    }
    if (generation !== this.generation(id)) return
    this.statuses.set(id, { generation, status })
    this.receipts.set(id, receipt ? this.displayPath(receipt.path) : null)
  }

  private isBusy(id: ExternalToolId): boolean {
    const phase = this.installs.get(id)?.phase
    return phase !== undefined && EXTERNAL_TOOL_INSTALL_ACTIVE.includes(phase)
  }

  private view(id: ExternalToolId): ExternalToolStatus {
    const status = this.cached(id) ?? {
      id,
      state: 'checking' as const,
      path: null,
      version: null,
      detail: null,
      checkedAt: null,
    }
    return {
      ...status,
      install: this.installs.get(id) ?? null,
      installedByStudio: this.receipts.get(id) ?? null,
    }
  }

  /** Paths are shown as `~/...` so screenshots and diagnostics don't carry the user name. */
  private displayPath(text: string): string {
    return this.home && this.home !== '/' ? text.split(this.home).join('~') : text
  }
}
