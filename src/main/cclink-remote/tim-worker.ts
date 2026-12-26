import { TencentChatAdapter } from './tencent-chat-adapter'
import { loadIsolatedTencentChatSdk } from './tencent-chat-sdk-context'
import type { TimAdapter } from './tim-transport'
import type { TimWorkerMessage, TimWorkerRequest } from './tim-worker-protocol'

export interface TimWorkerPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  on(event: 'close', listener: () => void): void
  postMessage(message: TimWorkerMessage): void
  start?(): void
}

export function attachTimWorkerPort(
  port: TimWorkerPort,
  createAdapter: (entryPath: string) => TimAdapter = (entryPath) =>
    new TencentChatAdapter(async () => (await loadIsolatedTencentChatSdk(entryPath)) as never),
): void {
  let adapter: TimAdapter | null = null
  let unsubMessage: (() => void) | null = null
  let unsubStatus: (() => void) | null = null
  const uploadControllers = new Map<string, AbortController>()

  const cleanupAdapter = async (): Promise<void> => {
    for (const controller of uploadControllers.values()) controller.abort()
    uploadControllers.clear()
    unsubMessage?.()
    unsubMessage = null
    unsubStatus?.()
    unsubStatus = null
    const current = adapter
    adapter = null
    if (current) {
      try {
        await current.logout()
      } catch {
        // Ignore partial SDK disposal failures on worker shutdown.
      }
    }
  }

  const sendResponse = (id: string, ok: true, result?: string): void => {
    port.postMessage(
      result === undefined ? { type: 'response', id, ok } : { type: 'response', id, ok, result },
    )
  }

  const sendError = (id: string, error: unknown): void => {
    const message = error instanceof Error && error.message.trim() ? error.message : String(error)
    port.postMessage({ type: 'response', id, ok: false, error: message })
  }

  const handleRequest = async (request: TimWorkerRequest): Promise<void> => {
    if (request.type === 'abortUpload') {
      uploadControllers.get(request.uploadId)?.abort()
      return
    }
    if (request.type === 'login') {
      let next: TimAdapter | null = null
      try {
        await cleanupAdapter()
        next = createAdapter(request.entryPath)
        adapter = next
        unsubMessage = next.onCustomMessage((message) => {
          port.postMessage({ type: 'customMessage', from: message.from, payload: message.payload })
        })
        unsubStatus = next.onStatus((status) => {
          port.postMessage({ type: 'status', status })
        })
        await next.login({
          sdkAppId: request.sdkAppId,
          userId: request.userId,
          userSig: request.userSig,
        })
        if (adapter !== next) {
          await next.logout().catch(() => undefined)
          sendError(request.id, new Error('腾讯 IM 登录已取消'))
          return
        }
        sendResponse(request.id, true)
      } catch (error) {
        if (next && adapter === next) await cleanupAdapter()
        sendError(request.id, error)
      }
      return
    }
    if (request.type === 'logout') {
      await cleanupAdapter()
      sendResponse(request.id, true)
      return
    }
    if (request.type === 'sendCustomMessage') {
      if (!adapter) {
        sendError(request.id, new Error('腾讯 IM 尚未连接'))
        return
      }
      try {
        await adapter.sendCustomMessage(request.peerId, request.payload)
        sendResponse(request.id, true)
      } catch (error) {
        sendError(request.id, error)
      }
      return
    }
    if (request.type === 'uploadImage') {
      if (!adapter?.uploadImage) {
        sendError(request.id, new Error('腾讯 IM 尚未连接或不支持图片上传'))
        return
      }
      const controller = new AbortController()
      uploadControllers.set(request.uploadId, controller)
      try {
        const url = await adapter.uploadImage(request.peerId, request.image, {
          signal: controller.signal,
          onProgress: (loaded, total) => {
            port.postMessage({
              type: 'uploadProgress',
              uploadId: request.uploadId,
              loaded,
              total,
            })
          },
        })
        sendResponse(request.id, true, url)
      } catch (error) {
        sendError(request.id, error)
      } finally {
        uploadControllers.delete(request.uploadId)
      }
    }
  }

  port.on('message', (event) => {
    const data = event?.data as TimWorkerRequest | undefined
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return
    void handleRequest(data)
  })
  port.on('close', () => {
    void cleanupAdapter().finally(() => {
      if (typeof process !== 'undefined' && process.parentPort) process.exit(0)
    })
  })
  port.start?.()
}

if (typeof process !== 'undefined' && process.parentPort) {
  attachTimWorkerPort(process.parentPort as unknown as TimWorkerPort)
}
