import { EventEmitter, once } from 'node:events'
import type { BrowserWindow } from 'electron'
import { app, shell } from 'electron'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { constants, existsSync, mkdirSync } from 'node:fs'
import { copyFile, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import {
  browserIpcEvents,
  type BrowserDownloadChangedPayload,
  type BrowserDownloadRecord,
  type SaveImageRequest,
  type ImageSaveErrorCode,
} from '../../shared/ipc/browser'

import {
  removeAgentTempFile,
  removeEmptyAgentDirectory,
  sweepAgentDownloadFiles,
} from './agent-download-files'

const TEMP_MAX_AGE = 7 * 24 * 60 * 60 * 1000

interface StartDownloadOptions {
  id: string
  trigger: 'user' | 'agent'
  taskRunId?: string
  tabId: string
  workspaceKey: string | null
  sourceUrl: string
  suggestedFilename: string
}

export class BrowserDownloadStore {
  private readonly filePath = join(app.getPath('userData'), 'browser-downloads.json')
  private readonly downloads = new Map<string, BrowserDownloadRecord>()
  private readonly tempRoot = resolve(app.getPath('userData'), 'agent-downloads')
  private loading?: Promise<void>
  private loaded = false
  private readonly handling = new Set<string>()
  private pendingSave: Promise<void> = Promise.resolve()
  private readonly nativeEvents = new EventEmitter()
  /** 仍在进行的 Electron DownloadItem 的取消句柄；不持久化，进程重启后自然失效。 */
  private readonly cancelHandles = new Map<string, () => void>()
  private readonly progressEmitAt = new Map<string, number>()

  constructor(
    private readonly mainWindow: BrowserWindow,
    private readonly getWorkspacePath?: (
      workspaceKey: string | null,
    ) => string | null | undefined | Promise<string | null | undefined>,
    private readonly sendToTabOwner?: (tabId: string, channel: string, payload: unknown) => boolean,
  ) {}

  beginImage(id: string, request: SaveImageRequest): void {
    const record: BrowserDownloadRecord = {
      id,
      tabId: request.sourceTabId ?? 'message-image',
      trigger: 'user',
      retention: 'kept',
      workspaceKey: request.workspaceKey,
      sourceUrl: request.sourceUrl,
      suggestedFilename: request.suggestedTitle || '图片',
      imageDestination: request.destination,
      status: 'downloading',
      createdAt: Date.now(),
    }
    this.downloads.set(id, record)
    this.emitDownloadChanged(record)
    this.persistSoon()
  }

  reserveImagePath(id: string, path: string): boolean {
    for (const other of this.downloads.values()) {
      if (other.id !== id && other.status === 'downloading' && other.savedPath === path)
        return false
    }
    this.requireDownload(id).savedPath = path
    return true
  }

  findSavedImage(
    sourceUrl: string,
    workspaceKey: string | null,
  ): BrowserDownloadRecord | undefined {
    const records = Array.from(this.downloads.values()).reverse()
    for (const record of records) {
      if (
        record.workspaceKey === workspaceKey &&
        record.sourceUrl === sourceUrl &&
        record.status === 'completed' &&
        record.savedPath &&
        !this.serializeRecord(record).fileMissing
      )
        return record
    }
    return undefined
  }

  load(): Promise<void> {
    return (this.loading ??= this.restoreDownloads())
  }

  private async restoreDownloads(): Promise<void> {
    let allowSweep = true
    const expired: BrowserDownloadRecord[] = []
    const cutoff = Date.now() - TEMP_MAX_AGE
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf-8'))
      if (!Array.isArray(parsed)) throw new Error('下载记录格式无效')
      for (const record of parsed as BrowserDownloadRecord[]) {
        // Electron may already have registered a live download during the disk read.
        if (!record?.id || !record.suggestedFilename || this.downloads.has(record.id)) continue
        if (record.status === 'pending' || record.status === 'downloading') {
          record.status = 'failed'
          record.errorMessage = '应用重启导致下载中断'
        }
        this.downloads.set(record.id, record)
        if (record.retention === 'temporary' && (record.completedAt ?? record.createdAt) < cutoff) {
          expired.push(record)
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        allowSweep = false
        console.warn('[BrowserDownloadStore] 加载失败:', (error as Error).message)
      }
    }
    if (allowSweep) {
      const expiring = new Set(expired)
      const referenced = new Set<string>()
      for (const record of this.downloads.values()) {
        const path = this.resolveReadablePath(record)
        if (path && !expiring.has(record)) referenced.add(resolve(path))
      }
      for (const record of expired) {
        try {
          if (record.tempPath && !referenced.has(resolve(record.tempPath))) {
            await removeAgentTempFile(this.tempRoot, record.tempPath)
          }
          record.retention = 'discarded'
          delete record.tempPath
        } catch (error) {
          console.warn('[BrowserDownloadStore] 过期下载清理失败:', record.id, error)
        }
      }
      await sweepAgentDownloadFiles(this.tempRoot, referenced, (directory) =>
        [...this.downloads.values()].some(
          (record) =>
            record.status === 'downloading' && record.tempPath?.startsWith(directory + sep),
        ),
      )
    }
    this.loaded = true
    if (allowSweep) this.persistSoon()
  }

  async startDownload(
    options: StartDownloadOptions,
  ): Promise<{ record: BrowserDownloadRecord; targetPath: string }> {
    return this.startDownloadNow(options)
  }

  /**
   * Electron 的 will-download 回调要求同步设置 savePath；因此下载记录和目标路径必须在
   * 回调返回前准备完成。目录很小且只在用户触发下载时执行，同步文件检查的边界可控。
   */
  startDownloadNow(options: StartDownloadOptions): {
    record: BrowserDownloadRecord
    targetPath: string
  } {
    const targetPath = this.resolveInitialPathNow(options)
    const record: BrowserDownloadRecord = {
      id: options.id,
      trigger: options.trigger,
      retention: options.trigger === 'agent' ? 'temporary' : 'kept',
      taskRunId: options.taskRunId,
      tabId: options.tabId,
      workspaceKey: options.workspaceKey,
      sourceUrl: options.sourceUrl,
      suggestedFilename: options.suggestedFilename,
      tempPath: options.trigger === 'agent' ? targetPath : undefined,
      savedPath: options.trigger === 'user' ? targetPath : undefined,
      status: 'downloading',
      createdAt: Date.now(),
    }
    this.downloads.set(record.id, record)
    this.emitDownloadChanged(record)
    this.persistSoon()
    this.nativeEvents.emit(`start:${record.tabId}`, { ...record })
    return { record: { ...record }, targetPath }
  }

  async waitForNativeDownload(tabId: string, signal: AbortSignal): Promise<BrowserDownloadRecord> {
    const [record] = await once(this.nativeEvents, `start:${tabId}`, { signal })
    return record
  }

  async waitForDownloadCompletion(id: string): Promise<void> {
    const record = this.requireDownload(id)
    if (record.status === 'downloading') await once(this.nativeEvents, `done:${id}`)
    if (record.status !== 'completed') throw new Error(record.errorMessage || '下载没有完成')
  }

  /** 由真实下载源（Electron DownloadItem）登记取消能力；下载结束时调用返回的释放函数。 */
  attachCancelHandle(id: string, cancel: () => void): () => void {
    this.cancelHandles.set(id, cancel)
    return () => {
      if (this.cancelHandles.get(id) === cancel) this.cancelHandles.delete(id)
      this.progressEmitAt.delete(id)
    }
  }

  /** 进度只推给界面，不落盘；按 250ms 节流，避免大文件刷屏 IPC。 */
  updateProgress(id: string, receivedBytes: number, totalBytes: number): void {
    const record = this.downloads.get(id)
    if (!record || record.status !== 'downloading') return
    record.receivedBytes = Math.max(0, receivedBytes)
    record.totalBytes = Math.max(0, totalBytes)
    const now = Date.now()
    if (now - (this.progressEmitAt.get(id) ?? 0) < 250) return
    this.progressEmitAt.set(id, now)
    this.emitDownloadChanged(record)
  }

  /**
   * 取消进行中的下载。状态仍以 DownloadItem 的 done 事件为准（failDownload 标记为
   * cancelled），这里只下发取消请求，不提前改写状态。
   */
  cancelDownload(id: string): BrowserDownloadRecord {
    const record = this.requireDownload(id)
    const cancel = this.cancelHandles.get(id)
    if (record.status !== 'downloading' || !cancel) {
      throw new Error('该下载已结束或无法取消')
    }
    cancel()
    return this.serializeRecord(record)
  }

  completeDownload(id: string, path: string): BrowserDownloadRecord {
    const record = this.requireDownload(id)
    record.status = 'completed'
    if (record.imageDestination) record.suggestedFilename = basename(path)
    record.completedAt = Date.now()
    if (record.trigger === 'agent') {
      record.tempPath = path
    } else {
      record.savedPath = path
    }
    this.emitDownloadChanged(record)
    this.persistSoon()
    return { ...record }
  }

  markDownloadSavedAs(id: string, path: string): BrowserDownloadRecord {
    const record = this.requireDownload(id)
    record.savedPath = path
    record.retention = 'kept'
    record.status = 'completed'
    record.completedAt = record.completedAt ?? Date.now()
    this.emitDownloadChanged(record)
    this.persistSoon()
    return { ...record }
  }

  failDownload(
    id: string,
    error: unknown,
    status: 'failed' | 'cancelled' = 'failed',
    imageErrorCode?: ImageSaveErrorCode,
  ): BrowserDownloadRecord {
    const record = this.requireDownload(id)
    record.status = status
    if (imageErrorCode) {
      record.imageErrorCode = imageErrorCode
      delete record.savedPath
    }
    record.errorMessage = error instanceof Error ? error.message : String(error)
    this.emitDownloadChanged(record)
    this.persistSoon()
    return { ...record }
  }

  listDownloads(): BrowserDownloadRecord[] {
    return Array.from(this.downloads.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((record) => this.serializeRecord(record))
  }

  getDownload(id: string): BrowserDownloadRecord | null {
    const record = this.downloads.get(id)
    return record ? this.serializeRecord(record) : null
  }

  async keepDownloadToWorkspace(id: string): Promise<BrowserDownloadRecord> {
    return this.handleCompletedDownload(id, async (record) => {
      const workspacePath = await this.getWorkspacePath?.(record.workspaceKey)
      if (!workspacePath) throw new Error('没有可用的本地工作空间，请使用「另存为」')
      const directory = join(
        workspacePath,
        '.cclink-studio',
        'downloads',
        sanitizeFilename(record.taskRunId ?? 'manual'),
      )
      await mkdir(directory, { recursive: true })
      const { name, ext } = splitFilename(sanitizeFilename(record.suggestedFilename))
      for (let index = 0; ; index++) {
        const target = join(directory, index ? `${name}-${index}${ext}` : name + ext)
        try {
          return await this.copyDownload(record, target, constants.COPYFILE_EXCL)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
    })
  }

  async saveDownloadAs(id: string, targetPath: string): Promise<BrowserDownloadRecord> {
    return this.handleCompletedDownload(id, async (record) => {
      await mkdir(dirname(targetPath), { recursive: true })
      return this.copyDownload(record, targetPath)
    })
  }

  private async copyDownload(
    record: BrowserDownloadRecord,
    target: string,
    flags = 0,
  ): Promise<BrowserDownloadRecord> {
    const source = this.resolveReadablePath(record)
    if (!source) throw new Error('下载文件尚未保存')
    const temporary = record.retention === 'temporary' ? record.tempPath : undefined
    await copyFile(source, target, flags)
    let savedPath = target
    let removeSource = false
    if (temporary) {
      try {
        // Keep the cache entry referenced when the selected destination aliases the source.
        if ((await realpath(temporary)) === (await realpath(target))) savedPath = temporary
        else removeSource = true
      } catch (error) {
        console.warn('[BrowserDownloadStore] 已复制文件，核对临时路径失败:', record.id, error)
      }
    }
    delete record.tempPath
    const kept = this.markDownloadSavedAs(record.id, savedPath)
    if (temporary && removeSource) {
      try {
        await this.removeTemporaryFile(record.id, temporary)
      } catch (error) {
        console.warn('[BrowserDownloadStore] 已保留文件，清理原临时文件失败:', record.id, error)
      }
    }
    return kept
  }

  private async removeTemporaryFile(id: string, path: string): Promise<void> {
    // Older downloads with the same filename can share a path.
    for (const other of this.downloads.values()) {
      if (other.id !== id && this.resolveReadablePath(other) === path) return
    }
    await removeAgentTempFile(this.tempRoot, path)
    const directory = dirname(path)
    const busy = [...this.downloads.values()].some(
      (record) =>
        record.status === 'downloading' &&
        record.tempPath &&
        dirname(record.tempPath) === directory,
    )
    if (!busy) {
      await removeEmptyAgentDirectory(this.tempRoot, directory).catch((error) => {
        console.warn('[BrowserDownloadStore] 空临时目录清理失败:', directory, error)
      })
    }
  }

  async discardDownload(id: string): Promise<BrowserDownloadRecord> {
    return this.handleCompletedDownload(id, async (record) => {
      if (record.retention !== 'temporary') throw new Error('只能丢弃已完成的临时下载')
      if (record.tempPath) await this.removeTemporaryFile(record.id, record.tempPath)
      delete record.tempPath
      record.retention = 'discarded'
      record.status = 'cancelled'
      this.emitDownloadChanged(record)
      this.persistSoon()
      return { ...record }
    })
  }

  private async handleCompletedDownload(
    id: string,
    handle: (record: BrowserDownloadRecord) => Promise<BrowserDownloadRecord>,
  ): Promise<BrowserDownloadRecord> {
    await this.load()
    const record = this.requireDownload(id)
    if (record.status !== 'completed' || record.retention === 'discarded')
      throw new Error('只能处理已完成的下载')
    if (this.handling.has(id)) throw new Error('正在处理该下载')
    this.handling.add(id)
    try {
      return await handle(record)
    } finally {
      this.handling.delete(id)
    }
  }

  async openDownload(id: string): Promise<void> {
    const path = this.resolveReadablePath(this.requireDownload(id))
    if (!path) throw new Error('下载文件尚未保存，无法打开')
    if (!existsSync(path)) throw new Error('下载文件已不存在，无法打开')
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  }

  revealDownload(id: string): void {
    const path = this.resolveReadablePath(this.requireDownload(id))
    if (!path) throw new Error('下载文件尚未保存，无法定位')
    if (!existsSync(path)) throw new Error('下载文件已不存在，无法定位')
    shell.showItemInFolder(path)
  }

  private resolveInitialPathNow(options: StartDownloadOptions): string {
    const folderName =
      options.trigger === 'agent'
        ? join(this.tempRoot, sanitizeFilename(options.taskRunId ?? 'unassigned'))
        : app.getPath('downloads')
    mkdirSync(folderName, { recursive: true })
    const safeName = sanitizeFilename(options.suggestedFilename || 'download')
    const parsed = splitFilename(safeName)
    let candidate = join(folderName, safeName)
    let index = 1
    const reserved = new Set(
      [...this.downloads.values()]
        .filter((r) => r.status === 'downloading')
        .map((r) => r.tempPath ?? r.savedPath),
    )
    while (existsSync(candidate) || reserved.has(candidate)) {
      candidate = join(folderName, `${parsed.name}-${index}${parsed.ext}`)
      index += 1
    }
    return candidate
  }

  private requireDownload(id: string): BrowserDownloadRecord {
    const record = this.downloads.get(id)
    if (!record) throw new Error(`下载记录不存在: ${id}`)
    return record
  }

  private resolveReadablePath(record: BrowserDownloadRecord): string | null {
    if (record.retention === 'discarded') return null
    return record.savedPath ?? record.tempPath ?? null
  }

  private serializeRecord(record: BrowserDownloadRecord): BrowserDownloadRecord {
    const path = this.resolveReadablePath(record)
    return {
      ...record,
      ...(record.imageDestination && path && record.status === 'completed'
        ? {
            imageDirectoryLabel:
              dirname(path) === join(homedir(), 'Downloads') ? '~/Downloads' : dirname(path),
          }
        : {}),
      fileMissing: Boolean(
        record.status === 'completed' &&
        record.retention !== 'discarded' &&
        path &&
        !existsSync(path),
      ),
      cancellable: record.status === 'downloading' && this.cancelHandles.has(record.id),
    }
  }

  private emitDownloadChanged(record: BrowserDownloadRecord): void {
    if (record.status !== 'downloading') this.nativeEvents.emit(`done:${record.id}`)
    if (this.mainWindow.isDestroyed()) return
    const payload: BrowserDownloadChangedPayload = { download: this.serializeRecord(record) }
    if (this.sendToTabOwner?.(record.tabId, browserIpcEvents.downloadChanged, payload)) return
    this.mainWindow.webContents.send(browserIpcEvents.downloadChanged, payload)
  }

  private persistSoon(): void {
    this.pendingSave = this.pendingSave.then(
      () => this.save(),
      () => this.save(),
    )
  }

  async flushPersistence(): Promise<void> {
    await this.pendingSave
  }

  private async save(): Promise<void> {
    if (!this.loaded) return
    try {
      await mkdir(dirname(this.filePath), { recursive: true })
      const records = this.listDownloads().filter(
        (record, index) => index < 300 || record.retention === 'temporary',
      )
      const staging = this.filePath + '.tmp'
      await writeFile(staging, JSON.stringify(records, null, 2), 'utf-8')
      await rename(staging, this.filePath)
    } catch (error) {
      console.warn('[BrowserDownloadStore] 保存失败:', (error as Error).message)
    }
  }
}

export function sanitizeFilename(filename: string): string {
  const safe = basename(filename)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
  return safe && safe !== '.' && safe !== '..' ? safe : 'download'
}

function splitFilename(filename: string): { name: string; ext: string } {
  const dot = filename.lastIndexOf('.')
  if (dot <= 0) return { name: filename, ext: '' }
  return { name: filename.slice(0, dot), ext: filename.slice(dot) }
}
