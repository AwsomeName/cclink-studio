import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { TransientImageAttachment } from '../../shared/image-attachment'
import type { ImageUploadOptions } from './request-router'
import type { TimAdapter } from './tim-transport'
import type { TimWorkerMessage, TimWorkerRequest } from './tim-worker-protocol'

export const CCLINK_TIM_COMPONENT_MISSING_CODE = 'TIM_COMPONENT_REQUIRED'
export const CCLINK_TIM_COMPONENT_MISSING_MESSAGE =
  '连接 CCLink 远程服务前需按需下载第三方实时通信组件（腾讯 IM SDK v3.6.6）'

export class CclinkTimComponentMissingError extends Error {
  readonly code = CCLINK_TIM_COMPONENT_MISSING_CODE

  constructor(message = CCLINK_TIM_COMPONENT_MISSING_MESSAGE) {
    super(message)
    this.name = 'CclinkTimComponentMissingError'
  }
}

export interface AcquiredTimSdkEntry {
  entryPath: string
  release(): void
}

export interface TimWorkerChildLike {
  postMessage(message: TimWorkerRequest): void
  kill(): boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  stdout?: { resume(): void } | null
  stderr?: { resume(): void } | null
}

export interface TimWorkerAdapterDependencies {
  acquireSdkEntry: () => Promise<AcquiredTimSdkEntry | null>
  workerPath?: string
  forkWorker?: (workerPath: string) => TimWorkerChildLike
}

interface PendingRpc {
  resolve(value: string | undefined): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

export function resolveTimWorkerPath(baseDir = __dirname): string {
  return baseDir.endsWith('cclink-remote')
    ? join(baseDir, '..', 'cclink-tim-worker.js')
    : join(baseDir, 'cclink-tim-worker.js')
}

function defaultForkWorker(workerPath: string): TimWorkerChildLike {
  const child: UtilityProcess = utilityProcess.fork(workerPath, [], {
    serviceName: 'CCLink remote IM worker',
    stdio: 'pipe',
  })
  // Never echo SDK internals or signed URLs to main logs.
  child.stdout?.resume()
  child.stderr?.resume()
  return child
}

/**
 * Runs the user-downloaded Tencent IM SDK inside a dedicated Electron utilityProcess
 * so no non-GPL SDK is loaded in Studio's main process.
 */
export class TimWorkerAdapter implements TimAdapter {
  private readonly acquireSdkEntry: () => Promise<AcquiredTimSdkEntry | null>
  private readonly workerPath: string
  private readonly forkWorker: (workerPath: string) => TimWorkerChildLike
  private child: TimWorkerChildLike | null = null
  private lease: AcquiredTimSdkEntry | null = null
  private readonly pending = new Map<string, PendingRpc>()
  private readonly uploadProgressListeners = new Map<
    string,
    (loaded: number, total: number) => void
  >()
  private readonly listeners = new Set<(message: { from: string; payload: string }) => void>()
  private readonly statusListeners = new Set<(status: 'online' | 'offline') => void>()
  private stopping = false
  private lifecycleGeneration = 0
  private logoutPromise: Promise<void> | null = null

  constructor(dependencies: TimWorkerAdapterDependencies) {
    this.acquireSdkEntry = dependencies.acquireSdkEntry
    this.workerPath = dependencies.workerPath ?? resolveTimWorkerPath()
    this.forkWorker = dependencies.forkWorker ?? defaultForkWorker
  }

  async login(options: { sdkAppId: number; userId: string; userSig: string }): Promise<void> {
    await this.logout()
    const generation = ++this.lifecycleGeneration
    const acquired = await this.acquireSdkEntry()
    if (!acquired?.entryPath) {
      acquired?.release()
      throw new CclinkTimComponentMissingError()
    }
    if (generation !== this.lifecycleGeneration) {
      acquired.release()
      throw new Error('腾讯 IM 连接已取消')
    }
    this.lease = acquired
    this.stopping = false
    try {
      const child = this.forkWorker(this.workerPath)
      this.child = child
      child.on('message', (raw) => this.handleWorkerMessage(raw))
      child.on('exit', (code) => {
        if (this.child !== child) return
        const wasStopping = this.stopping
        this.cleanupProcessState()
        this.rejectAllPending(
          new Error(
            wasStopping ? '腾讯 IM 子进程已关闭' : `腾讯 IM 隔离子进程异常退出（code ${code}）`,
          ),
        )
        if (!wasStopping) this.emitStatus('offline')
      })

      await this.invoke(
        {
          id: randomUUID(),
          type: 'login',
          entryPath: acquired.entryPath,
          sdkAppId: options.sdkAppId,
          userId: options.userId,
          userSig: options.userSig,
        },
        35_000,
      )
    } catch (error) {
      await this.logout()
      throw error
    }
  }

  async logout(): Promise<void> {
    this.lifecycleGeneration += 1
    if (this.logoutPromise) return this.logoutPromise
    const child = this.child
    if (!child) {
      this.releaseLease()
      return
    }
    const operation = (async () => {
      this.stopping = true
      try {
        await this.invoke({ id: randomUUID(), type: 'logout' }, 3_000)
      } catch {
        // Force kill below if the isolated worker does not acknowledge shutdown in time.
      }
      try {
        child.kill()
      } catch {
        // Process may have already exited.
      }
      this.cleanupProcessState()
      this.rejectAllPending(new Error('腾讯 IM 连接已关闭'))
      this.emitStatus('offline')
    })()
    this.logoutPromise = operation
    try {
      await operation
    } finally {
      if (this.logoutPromise === operation) this.logoutPromise = null
    }
  }

  async sendCustomMessage(peerId: string, payload: string): Promise<void> {
    if (!this.child) throw new Error('腾讯 IM 尚未连接')
    await this.invoke({ id: randomUUID(), type: 'sendCustomMessage', peerId, payload }, 20_000)
  }

  async uploadImage(
    peerId: string,
    image: TransientImageAttachment,
    options: ImageUploadOptions = {},
  ): Promise<string> {
    options.signal?.throwIfAborted()
    if (!this.child) throw new Error('腾讯 IM 尚未连接')
    const uploadId = randomUUID()
    if (options.onProgress) this.uploadProgressListeners.set(uploadId, options.onProgress)
    const onAbort = (): void => {
      try {
        this.child?.postMessage({ type: 'abortUpload', uploadId })
      } catch {
        // Ignore if worker already exited.
      }
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const url = await this.invoke(
        { id: randomUUID(), type: 'uploadImage', uploadId, peerId, image },
        310_000,
      )
      options.signal?.throwIfAborted()
      if (!url) throw new Error('腾讯 IM 图片上传成功但未返回图片地址')
      return url
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      this.uploadProgressListeners.delete(uploadId)
    }
  }

  onCustomMessage(listener: (message: { from: string; payload: string }) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onStatus(listener: (status: 'online' | 'offline') => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  private invoke(
    request: Exclude<TimWorkerRequest, { type: 'abortUpload' }>,
    timeoutMs: number,
  ): Promise<string | undefined> {
    const child = this.child
    if (!child) return Promise.reject(new Error('腾讯 IM 子进程尚未启动'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.id)
        reject(new Error('腾讯 IM 子进程响应超时'))
      }, timeoutMs)
      this.pending.set(request.id, { resolve, reject, timer })
      try {
        child.postMessage(request)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(request.id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private handleWorkerMessage(raw: unknown): void {
    const message = raw as TimWorkerMessage | undefined
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return
    if (message.type === 'response') {
      const pending = this.pending.get(message.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(message.id)
      if (message.ok) pending.resolve(message.result)
      else pending.reject(new Error(message.error || '腾讯 IM 子进程执行失败'))
      return
    }
    if (message.type === 'customMessage') {
      for (const listener of this.listeners) {
        listener({ from: message.from, payload: message.payload })
      }
      return
    }
    if (message.type === 'status') {
      if (!this.stopping) this.emitStatus(message.status)
      return
    }
    if (message.type === 'uploadProgress') {
      this.uploadProgressListeners.get(message.uploadId)?.(message.loaded, message.total)
    }
  }

  private emitStatus(status: 'online' | 'offline'): void {
    for (const listener of this.statusListeners) listener(status)
  }

  private cleanupProcessState(): void {
    this.child = null
    this.stopping = false
    this.uploadProgressListeners.clear()
    this.releaseLease()
  }

  private releaseLease(): void {
    const lease = this.lease
    this.lease = null
    lease?.release()
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(error)
    }
  }
}
