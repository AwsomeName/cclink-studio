import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { TimAdapter } from './tim-transport'
import { attachTimWorkerPort, type TimWorkerPort } from './tim-worker'
import {
  CclinkTimComponentMissingError,
  TimWorkerAdapter,
  type TimWorkerChildLike,
} from './tim-worker-adapter'
import type { TimWorkerMessage, TimWorkerRequest } from './tim-worker-protocol'

function createLinkedWorkerHarness(createAdapter: (entryPath: string) => TimAdapter) {
  const mainEmitter = new EventEmitter()
  const workerEmitter = new EventEmitter()
  let killed = false

  const workerPort: TimWorkerPort = {
    on(event, listener) {
      workerEmitter.on(event, listener)
    },
    postMessage(message: TimWorkerMessage) {
      if (!killed) queueMicrotask(() => mainEmitter.emit('message', message))
    },
  }
  attachTimWorkerPort(workerPort, createAdapter)

  const child: TimWorkerChildLike & { crash(code?: number): void } = {
    postMessage(message: TimWorkerRequest) {
      if (killed) throw new Error('worker closed')
      queueMicrotask(() => workerEmitter.emit('message', { data: message }))
    },
    kill() {
      if (killed) return false
      killed = true
      workerEmitter.emit('close')
      queueMicrotask(() => mainEmitter.emit('exit', 0))
      return true
    },
    on(event, listener) {
      mainEmitter.on(event, listener as (...args: unknown[]) => void)
      return child
    },
    crash(code = 1) {
      killed = true
      mainEmitter.emit('exit', code)
    },
  }

  return child
}

describe('TimWorkerAdapter + isolated tim-worker', () => {
  it('fails cleanly with CclinkTimComponentMissingError without forking when component is absent', async () => {
    const forkWorker = vi.fn()
    const adapter = new TimWorkerAdapter({
      acquireSdkEntry: async () => null,
      forkWorker,
    })

    await expect(
      adapter.login({ sdkAppId: 1400, userId: 'u1', userSig: 'sig-secret' }),
    ).rejects.toBeInstanceOf(CclinkTimComponentMissingError)
    expect(forkWorker).not.toHaveBeenCalled()
  })

  it('forwards login, custom messages, image upload progress, abort, and releases lease on logout', async () => {
    const release = vi.fn()
    const emitMessage = vi.fn<(msg: { from: string; payload: string }) => void>()
    const messageListeners = new Set<(msg: { from: string; payload: string }) => void>()
    const statusListeners = new Set<(status: 'online' | 'offline') => void>()
    let observedEntryPath = ''
    let observedLogin: { sdkAppId: number; userId: string; userSig: string } | null = null
    const sendCustomMessage = vi.fn(async () => undefined)
    const logout = vi.fn(async () => undefined)

    const mockInnerAdapter: TimAdapter = {
      async login(options) {
        observedLogin = options
        for (const listener of statusListeners) listener('online')
      },
      logout,
      sendCustomMessage,
      async uploadImage(_peerId, _image, options) {
        options?.onProgress?.(2, 4)
        if (options?.signal?.aborted) throw new Error('图片上传已取消')
        return 'https://cos.example/uploaded.png'
      },
      onCustomMessage(listener) {
        messageListeners.add(listener)
        return () => {
          messageListeners.delete(listener)
        }
      },
      onStatus(listener) {
        statusListeners.add(listener)
        return () => {
          statusListeners.delete(listener)
        }
      },
    }

    const adapter = new TimWorkerAdapter({
      acquireSdkEntry: async () => ({ entryPath: '/verified/index.js', release }),
      forkWorker: () =>
        createLinkedWorkerHarness((entryPath) => {
          observedEntryPath = entryPath
          return mockInnerAdapter
        }),
    })

    const received: Array<{ from: string; payload: string }> = []
    const statuses: Array<'online' | 'offline'> = []
    adapter.onCustomMessage((msg) => {
      emitMessage(msg)
      received.push(msg)
    })
    adapter.onStatus((status) => statuses.push(status))

    await adapter.login({ sdkAppId: 1400001, userId: 'studio-u1', userSig: 'memory-sig' })
    expect(observedEntryPath).toBe('/verified/index.js')
    expect(observedLogin).toEqual({
      sdkAppId: 1400001,
      userId: 'studio-u1',
      userSig: 'memory-sig',
    })

    await adapter.sendCustomMessage('agent-1', '{"cc_type":"ping"}')
    expect(sendCustomMessage).toHaveBeenCalledWith('agent-1', '{"cc_type":"ping"}')

    for (const listener of messageListeners) {
      listener({ from: 'agent-1', payload: '{"cc_type":"pong"}' })
    }
    await new Promise((r) => setTimeout(r, 10))
    expect(received).toEqual([{ from: 'agent-1', payload: '{"cc_type":"pong"}' }])

    const progress = vi.fn()
    const url = await adapter.uploadImage(
      'agent-1',
      { id: 'img1', name: 'a.png', mediaType: 'image/png', data: 'AQIDBA==', size: 4 },
      { onProgress: progress },
    )
    expect(url).toBe('https://cos.example/uploaded.png')
    expect(progress).toHaveBeenCalledWith(2, 4)

    await adapter.logout()
    expect(logout).toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
    expect(statuses).toContain('online')
    expect(statuses.at(-1)).toBe('offline')
  })

  it('releases lease, rejects pending RPCs, and emits offline when worker crashes unexpectedly', async () => {
    const release = vi.fn()
    let childRef: (TimWorkerChildLike & { crash(code?: number): void }) | null = null
    const mockInnerAdapter: TimAdapter = {
      login: async () => undefined,
      logout: async () => undefined,
      sendCustomMessage: () => new Promise<void>(() => undefined),
      onCustomMessage: () => () => undefined,
      onStatus: () => () => undefined,
    }

    const adapter = new TimWorkerAdapter({
      acquireSdkEntry: async () => ({ entryPath: '/verified/index.js', release }),
      forkWorker: () => {
        childRef = createLinkedWorkerHarness(() => mockInnerAdapter)
        return childRef
      },
    })

    const statuses: Array<'online' | 'offline'> = []
    adapter.onStatus((status) => statuses.push(status))

    await adapter.login({ sdkAppId: 1400001, userId: 'studio-u1', userSig: 'memory-sig' })
    const inFlight = adapter.sendCustomMessage('agent-1', '{}')
    childRef!.crash(137)

    await expect(inFlight).rejects.toThrow('异常退出')
    expect(release).toHaveBeenCalledOnce()
    expect(statuses).toContain('offline')
  })

  it('aborts cleanly and releases lease without forking if logout races with acquireSdkEntry', async () => {
    const release = vi.fn()
    const forkWorker = vi.fn()
    let resolveAcquire!: (value: { entryPath: string; release: () => void }) => void
    const adapter = new TimWorkerAdapter({
      acquireSdkEntry: () =>
        new Promise((resolve) => {
          resolveAcquire = resolve
        }),
      forkWorker,
    })

    const loginPromise = adapter.login({
      sdkAppId: 1400001,
      userId: 'studio-u1',
      userSig: 'memory-sig',
    })
    await Promise.resolve()
    await adapter.logout()
    resolveAcquire({ entryPath: '/verified/index.js', release })

    await expect(loginPromise).rejects.toThrow('已取消')
    expect(release).toHaveBeenCalledOnce()
    expect(forkWorker).not.toHaveBeenCalled()
  })

  it('releases lease when forkWorker throws synchronously and deduplicates concurrent logout calls', async () => {
    const releaseOnThrow = vi.fn()
    const failingAdapter = new TimWorkerAdapter({
      acquireSdkEntry: async () => ({ entryPath: '/verified/index.js', release: releaseOnThrow }),
      forkWorker: () => {
        throw new Error('fork boom')
      },
    })
    await expect(
      failingAdapter.login({ sdkAppId: 1400001, userId: 'u1', userSig: 'sig' }),
    ).rejects.toThrow('fork boom')
    expect(releaseOnThrow).toHaveBeenCalledOnce()

    const release = vi.fn()
    const innerLogout = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 25)))
    const mockInner: TimAdapter = {
      login: async () => undefined,
      logout: innerLogout,
      sendCustomMessage: async () => undefined,
      onCustomMessage: () => () => undefined,
      onStatus: () => () => undefined,
    }
    const adapter = new TimWorkerAdapter({
      acquireSdkEntry: async () => ({ entryPath: '/verified/index.js', release }),
      forkWorker: () => createLinkedWorkerHarness(() => mockInner),
    })
    const statuses: Array<'online' | 'offline'> = []
    adapter.onStatus((status) => statuses.push(status))

    await adapter.login({ sdkAppId: 1400001, userId: 'u1', userSig: 'sig' })
    await Promise.all([adapter.logout(), adapter.logout()])
    expect(innerLogout).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    expect(statuses.filter((s) => s === 'offline')).toHaveLength(1)
  })
})
