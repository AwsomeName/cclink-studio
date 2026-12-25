import { createHash, randomUUID } from 'node:crypto'
import { constants, watch, type FSWatcher } from 'node:fs'
import { lstat, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ZodError } from 'zod'
import {
  buildSettingsAgentsMarkdown,
  diffGeneralDeclarativeSettings,
  diffKeybindingsDeclarativeSettings,
  generalDeclarativeSettingsSchema,
  keybindingsDeclarativeSettingsSchema,
  SETTINGS_AGENTS_MD_FILE,
  SETTINGS_GENERAL_FILE,
  SETTINGS_KEYBINDINGS_FILE,
  toGeneralDeclarativeSettings,
  toKeybindingsDeclarativeSettings,
} from '../../shared/settings-declarative-schema'
import type {
  AppSettings,
  SettingsDeclarativeFileState,
  SettingsDeclarativeFileStatus,
  SettingsSyncDiagnosticsSnapshot,
  SettingsSyncIssue,
} from '../../shared/ipc/settings'
import {
  checkDeclarativeSettingsPrivilegeEscalation,
  scanDeclarativeSettingsSecrets,
} from './settings-security-guards'

const MAX_DECLARATIVE_FILE_BYTES = 256 * 1024
const DEFAULT_WATCH_DEBOUNCE_MS = 150
const WATCHED_DECLARATIVE_FILES = [SETTINGS_GENERAL_FILE, SETTINGS_KEYBINDINGS_FILE] as const
type DeclarativeFileName = (typeof WATCHED_DECLARATIVE_FILES)[number]

export type ExternalSettingsApplyOutcome =
  | { ok: true }
  | { ok: false; code: 'RUNTIME_SWITCH_PENDING' | 'APPLY_FAILED'; message: string }

export interface SettingsWorkspaceSyncDependencies {
  getSettings: () => AppSettings
  applyExternalUpdate: (partial: Partial<AppSettings>) => Promise<ExternalSettingsApplyOutcome>
  onDiagnosticsChanged?: (snapshot: SettingsSyncDiagnosticsSnapshot) => void
  debounceMs?: number
  now?: () => Date
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function formatZodIssues(
  fileName: string,
  error: ZodError,
  detectedAt: string,
): SettingsSyncIssue[] {
  return error.issues.slice(0, 16).map((issue) => ({
    file: fileName,
    fieldPath: issue.path.length > 0 ? issue.path.map(String).join('.') : '$',
    code: 'SCHEMA_INVALID',
    message: issue.message,
    detectedAt,
  }))
}

export const EMPTY_SETTINGS_SYNC_DIAGNOSTICS: SettingsSyncDiagnosticsSnapshot = {
  workspacePath: null,
  bound: false,
  watching: false,
  files: WATCHED_DECLARATIVE_FILES.map((file) => ({
    file,
    status: 'uninitialized',
    revision: null,
    updatedAt: null,
  })),
  issues: [],
}

/**
 * 协调 `~/CCLink Studio/设置` 固定空间内的声明式配置文件与主进程唯一状态所有者双向热同步。
 * 本服务不持有第二份业务设置状态，仅管理文件安全读取、自写回声过滤、防抖监听与字段级诊断账本。
 */
export class SettingsWorkspaceSyncService {
  private workspacePath: string | null = null
  private watcher: FSWatcher | null = null
  private disposed = false
  private queue: Promise<void> = Promise.resolve()
  private readonly timers = new Map<DeclarativeFileName, ReturnType<typeof setTimeout>>()
  private readonly lastSelfWriteDigest = new Map<string, string>()
  private readonly lastMemoryProjectionDigest = new Map<DeclarativeFileName, string>()
  private readonly fileStates = new Map<DeclarativeFileName, SettingsDeclarativeFileState>()
  private readonly fileIssues = new Map<DeclarativeFileName, SettingsSyncIssue[]>()
  private readonly debounceMs: number
  private readonly now: () => Date

  constructor(private readonly deps: SettingsWorkspaceSyncDependencies) {
    this.debounceMs = deps.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS
    this.now = deps.now ?? (() => new Date())
    for (const file of WATCHED_DECLARATIVE_FILES) {
      this.fileStates.set(file, {
        file,
        status: 'uninitialized',
        revision: null,
        updatedAt: null,
      })
      this.fileIssues.set(file, [])
    }
  }

  getDiagnostics(): SettingsSyncDiagnosticsSnapshot {
    return {
      workspacePath: this.workspacePath,
      bound: this.workspacePath !== null,
      watching: this.watcher !== null,
      files: WATCHED_DECLARATIVE_FILES.map((file) => ({ ...this.fileStates.get(file)! })),
      issues: WATCHED_DECLARATIVE_FILES.flatMap((file) =>
        (this.fileIssues.get(file) ?? []).map((issue) => ({ ...issue })),
      ),
    }
  }

  /**
   * 绑定已通过 `WorkspaceStateService.resolveFixedSpace('settings')` 校验的设置空间目录。
   * 幂等：同一路径重复调用直接复用现有 watcher。
   */
  async attach(workspacePath: string): Promise<void> {
    if (this.disposed) return
    const canonicalRoot = await realpath(workspacePath)
    if (this.workspacePath === canonicalRoot && this.watcher) return

    await this.enqueue(async () => {
      if (this.disposed) return
      if (this.workspacePath === canonicalRoot && this.watcher) return
      this.closeWatcher()
      this.workspacePath = canonicalRoot

      await this.materializeAgentsGuide(canonicalRoot)
      for (const file of WATCHED_DECLARATIVE_FILES) {
        await this.initializeOrReconcileFile(canonicalRoot, file)
      }
      this.startWatcher(canonicalRoot)
      this.emitDiagnostics()
    })
  }

  /**
   * 当主进程设置通过可信 UI IPC 更新后，按声明式字段投影同步落盘。
   * 若仅变化了 `lastWorkspacePath` 等仅留 `userData` 的运行态字段，则跳过写盘。
   */
  async syncFromMemory(settings: AppSettings): Promise<void> {
    if (this.disposed || !this.workspacePath) return
    await this.enqueue(async () => {
      const root = this.workspacePath
      if (this.disposed || !root) return
      let changed = false
      for (const file of WATCHED_DECLARATIVE_FILES) {
        const currentStatus = this.fileStates.get(file)?.status
        // 遵守 ADR 0094 不变量：磁盘文件处于 invalid / blocked 时绝不反向覆盖用户或 Agent 编辑中的文件。
        if (currentStatus === 'invalid' || currentStatus === 'blocked') {
          continue
        }
        const serialized = this.serializeDeclarativeFile(file, settings)
        const digest = sha256(serialized)
        if (this.lastMemoryProjectionDigest.get(file) === digest) {
          continue
        }
        try {
          await this.writeDeclarativeFileAtomically(root, file, serialized, digest)
          this.lastMemoryProjectionDigest.set(file, digest)
          this.setFileState(file, 'synced', digest, [])
          changed = true
        } catch (error) {
          const nowIso = this.now().toISOString()
          this.setFileState(file, 'degraded', this.fileStates.get(file)?.revision ?? null, [
            {
              file,
              fieldPath: '$',
              code: 'APPLY_FAILED',
              message:
                '设置已生效并保存在 userData，但同步写入设置空间文件失败：' +
                (error instanceof Error ? error.message : String(error)),
              detectedAt: nowIso,
            },
          ])
          changed = true
        }
      }
      if (changed) this.emitDiagnostics()
    })
  }

  /** 立即对账所有受管声明文件（供测试与诊断手动触发）。 */
  async reconcileNow(): Promise<void> {
    if (this.disposed || !this.workspacePath) return
    await this.enqueue(async () => {
      const root = this.workspacePath
      if (this.disposed || !root) return
      for (const file of WATCHED_DECLARATIVE_FILES) {
        await this.reconcileExternalFileChange(root, file)
      }
      this.emitDiagnostics()
    })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.closeWatcher()
    await this.queue.catch(() => undefined)
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task, task)
    this.queue = next.catch(() => undefined)
    return next
  }

  private startWatcher(root: string): void {
    try {
      this.watcher = watch(root, { persistent: false }, (_eventType, rawFilename) => {
        if (this.disposed || !rawFilename) return
        const name = String(rawFilename)
        if (name === SETTINGS_GENERAL_FILE || name === SETTINGS_KEYBINDINGS_FILE) {
          this.scheduleFileReconcile(name)
        }
      })
      this.watcher.on('error', (error) => {
        console.warn('[SettingsWorkspaceSync] 文件监听器异常，已降级:', error)
        this.closeWatcher()
        this.emitDiagnostics()
      })
    } catch (error) {
      console.warn('[SettingsWorkspaceSync] 无法启动设置目录监听，保持 IPC 单向运行:', error)
      this.watcher = null
    }
  }

  private scheduleFileReconcile(file: DeclarativeFileName): void {
    const existing = this.timers.get(file)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.timers.delete(file)
      if (this.disposed || !this.workspacePath) return
      const expectedRoot = this.workspacePath
      void this.enqueue(async () => {
        if (this.disposed || this.workspacePath !== expectedRoot) return
        await this.reconcileExternalFileChange(expectedRoot, file)
        this.emitDiagnostics()
      })
    }, this.debounceMs)
    this.timers.set(file, timer)
  }

  private closeWatcher(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    try {
      this.watcher?.close()
    } catch {
      // ignore watcher close errors
    }
    this.watcher = null
  }

  private serializeDeclarativeFile(file: DeclarativeFileName, settings: AppSettings): string {
    const payload =
      file === SETTINGS_GENERAL_FILE
        ? toGeneralDeclarativeSettings(settings)
        : toKeybindingsDeclarativeSettings(settings)
    return JSON.stringify(payload, null, 2) + '\n'
  }

  private async materializeAgentsGuide(root: string): Promise<void> {
    const targetPath = join(root, SETTINGS_AGENTS_MD_FILE)
    let existingContent: string | undefined
    const existing = await this.readSafeFile(root, SETTINGS_AGENTS_MD_FILE)
    if (existing.kind === 'ok') {
      existingContent = existing.content
    } else if (existing.kind === 'unsafe') {
      return
    }
    const nextContent = buildSettingsAgentsMarkdown(existingContent)
    if (existingContent === nextContent) return
    await this.writeSafeAtomically(root, targetPath, nextContent, 0o644)
  }

  private async initializeOrReconcileFile(root: string, file: DeclarativeFileName): Promise<void> {
    const settings = this.deps.getSettings()
    const serialized = this.serializeDeclarativeFile(file, settings)
    const memoryDigest = sha256(serialized)
    this.lastMemoryProjectionDigest.set(file, memoryDigest)

    const readResult = await this.readSafeFile(root, file)
    if (readResult.kind === 'missing') {
      await this.writeDeclarativeFileAtomically(root, file, serialized, memoryDigest)
      this.setFileState(file, 'synced', memoryDigest, [])
      return
    }
    await this.applyReadResult(file, readResult, true)
  }

  private async reconcileExternalFileChange(
    root: string,
    file: DeclarativeFileName,
  ): Promise<void> {
    const readResult = await this.readSafeFile(root, file)
    if (readResult.kind === 'missing') {
      // 原子保存过程中可能短暂观察到 ENOENT，或用户误删文件；重新从当前主进程状态补齐，不丢失运行配置。
      const settings = this.deps.getSettings()
      const serialized = this.serializeDeclarativeFile(file, settings)
      const digest = sha256(serialized)
      await this.writeDeclarativeFileAtomically(root, file, serialized, digest)
      this.lastMemoryProjectionDigest.set(file, digest)
      this.setFileState(file, 'synced', digest, [])
      return
    }
    if (readResult.kind === 'ok' && this.lastSelfWriteDigest.get(file) === readResult.digest) {
      return
    }
    await this.applyReadResult(file, readResult, false)
  }

  private async applyReadResult(
    file: DeclarativeFileName,
    readResult: Exclude<
      Awaited<ReturnType<SettingsWorkspaceSyncService['readSafeFile']>>,
      { kind: 'missing' }
    >,
    isInitialAttach: boolean,
  ): Promise<void> {
    const nowIso = this.now().toISOString()
    if (readResult.kind === 'unsafe') {
      this.setFileState(file, 'blocked', null, [
        {
          file,
          fieldPath: '$',
          code: 'UNSAFE_FILE',
          message: readResult.message,
          detectedAt: nowIso,
        },
      ])
      return
    }

    let rawJson: unknown
    try {
      rawJson = JSON.parse(readResult.content)
    } catch (error) {
      this.setFileState(file, 'invalid', readResult.digest, [
        {
          file,
          fieldPath: '$',
          code: 'INVALID_JSON',
          message:
            'JSON 语法解析失败，已保留原运行态且未覆盖文件：' +
            (error instanceof Error ? error.message : String(error)),
          detectedAt: nowIso,
        },
      ])
      return
    }

    const secretIssues = scanDeclarativeSettingsSecrets(rawJson, file, nowIso)
    if (secretIssues.length > 0) {
      this.setFileState(file, 'blocked', readResult.digest, secretIssues)
      return
    }

    const currentSettings = this.deps.getSettings()
    let diff: Partial<AppSettings>
    if (file === SETTINGS_GENERAL_FILE) {
      const parsed = generalDeclarativeSettingsSchema.safeParse(rawJson)
      if (!parsed.success) {
        this.setFileState(
          file,
          'invalid',
          readResult.digest,
          formatZodIssues(file, parsed.error, nowIso),
        )
        return
      }
      diff = diffGeneralDeclarativeSettings(currentSettings, parsed.data)
    } else {
      const parsed = keybindingsDeclarativeSettingsSchema.safeParse(rawJson)
      if (!parsed.success) {
        this.setFileState(
          file,
          'invalid',
          readResult.digest,
          formatZodIssues(file, parsed.error, nowIso),
        )
        return
      }
      diff = diffKeybindingsDeclarativeSettings(currentSettings, parsed.data)
    }

    if (Object.keys(diff).length === 0) {
      this.lastSelfWriteDigest.set(file, readResult.digest)
      if (!isInitialAttach) {
        const latestSerialized = this.serializeDeclarativeFile(file, currentSettings)
        this.lastMemoryProjectionDigest.set(file, sha256(latestSerialized))
      }
      this.setFileState(file, 'synced', readResult.digest, [])
      return
    }

    const privilegeIssues = checkDeclarativeSettingsPrivilegeEscalation(
      currentSettings,
      diff,
      file,
      nowIso,
    )
    if (privilegeIssues.length > 0) {
      this.setFileState(file, 'blocked', readResult.digest, privilegeIssues)
      return
    }

    const outcome = await this.deps.applyExternalUpdate(diff)
    if (!outcome.ok) {
      this.setFileState(
        file,
        outcome.code === 'RUNTIME_SWITCH_PENDING' ? 'degraded' : 'invalid',
        readResult.digest,
        [
          {
            file,
            fieldPath: Object.keys(diff)[0] ?? '$',
            code: outcome.code,
            message: outcome.message,
            detectedAt: nowIso,
          },
        ],
      )
      return
    }

    const updatedSettings = this.deps.getSettings()
    const updatedSerialized = this.serializeDeclarativeFile(file, updatedSettings)
    this.lastMemoryProjectionDigest.set(file, sha256(updatedSerialized))
    this.lastSelfWriteDigest.set(file, readResult.digest)
    this.setFileState(file, 'synced', readResult.digest, [])
  }

  private setFileState(
    file: DeclarativeFileName,
    status: SettingsDeclarativeFileStatus,
    revision: string | null,
    issues: SettingsSyncIssue[],
  ): void {
    this.fileStates.set(file, {
      file,
      status,
      revision,
      updatedAt: this.now().toISOString(),
    })
    this.fileIssues.set(file, issues)
  }

  private emitDiagnostics(): void {
    this.deps.onDiagnosticsChanged?.(this.getDiagnostics())
  }

  private async readSafeFile(
    canonicalRoot: string,
    fileName: string,
  ): Promise<
    | { kind: 'ok'; content: string; digest: string }
    | { kind: 'missing' }
    | { kind: 'unsafe'; message: string }
  > {
    const filePath = join(canonicalRoot, fileName)
    let stat
    try {
      stat = await lstat(filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { kind: 'missing' }
      return {
        kind: 'unsafe',
        message:
          '无法检查设置文件状态：' + (error instanceof Error ? error.message : String(error)),
      }
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { kind: 'unsafe', message: '拒绝读取符号链接或非普通设置文件' }
    }
    if (stat.size > MAX_DECLARATIVE_FILE_BYTES) {
      return { kind: 'unsafe', message: '设置文件体积超过 256 KiB 安全上限，已拒绝加载' }
    }
    const parentReal = await realpath(dirname(filePath)).catch(() => null)
    if (parentReal !== canonicalRoot) {
      return { kind: 'unsafe', message: '设置文件父目录超出固定设置空间边界，已拒绝加载' }
    }

    let handle
    try {
      handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
      const handleStat = await handle.stat()
      if (!handleStat.isFile() || handleStat.size > MAX_DECLARATIVE_FILE_BYTES) {
        return { kind: 'unsafe', message: '打开后的设置文件类型或大小异常，已拒绝加载' }
      }
      const content = await handle.readFile({ encoding: 'utf8' })
      if (content.includes('\0')) {
        return { kind: 'unsafe', message: '设置文件包含非法二进制空字节，已拒绝加载' }
      }
      return { kind: 'ok', content, digest: sha256(content) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { kind: 'missing' }
      return {
        kind: 'unsafe',
        message:
          '安全打开设置文件失败：' + (error instanceof Error ? error.message : String(error)),
      }
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  private async writeDeclarativeFileAtomically(
    canonicalRoot: string,
    file: DeclarativeFileName,
    content: string,
    digest: string,
  ): Promise<void> {
    const targetPath = join(canonicalRoot, file)
    this.lastSelfWriteDigest.set(file, digest)
    await this.writeSafeAtomically(canonicalRoot, targetPath, content, 0o600)
  }

  private async writeSafeAtomically(
    canonicalRoot: string,
    targetPath: string,
    content: string,
    mode: number,
  ): Promise<void> {
    const parentReal = await realpath(dirname(targetPath))
    if (parentReal !== canonicalRoot) {
      throw new Error('设置空间目录指向已变化，拒绝写入')
    }
    const existing = await lstat(targetPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (existing?.isSymbolicLink()) {
      throw new Error('目标设置文件是符号链接，拒绝覆盖')
    }
    const tmpPath = join(canonicalRoot, `.settings-sync-${randomUUID()}.tmp`)
    try {
      await writeFile(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode })
      await rename(tmpPath, targetPath)
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined)
      throw error
    }
  }
}
