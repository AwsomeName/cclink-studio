import { keepViewRendering } from '../browser/browser-view-rendering'
import { serializeDebuggerAccess } from '../browser/browser-debugger-access'
import { EventEmitter, getEventListeners } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Browser } from 'playwright-core'
import { createViewConnector, type ViewTransport } from './in-process-playwright'
import { PlaywrightViewConnection } from './playwright-view-connection'

vi.mock('./in-process-playwright', () => ({ createViewConnector: vi.fn() }))

function fixture() {
  const controller = new AbortController()
  let owned = true
  let attached = false
  const debuggerClient = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: vi.fn(() => {
      attached = true
    }),
    detach: vi.fn(() => {
      attached = false
    }),
    sendCommand: vi.fn(async () => ({ targetInfo: { type: 'page', targetId: 'native' } })),
  })
  const contents = Object.assign(new EventEmitter(), {
    debugger: debuggerClient,
    isDestroyed: () => false,
    getBackgroundThrottling: vi.fn(() => true),
    setBackgroundThrottling: vi.fn(),
    getOrCreateDevToolsTargetId: () => 'native',
  })
  const page = { isClosed: () => false }
  const browser = {
    contexts: () => [{ pages: () => [page] }],
    isConnected: () => false,
  } as unknown as Browser
  const connect = vi.fn(async (_transport: ViewTransport) => browser)
  vi.mocked(createViewConnector).mockReturnValue(connect)
  const connection = new PlaywrightViewConnection({
    contents: contents as unknown as WebContents,
    signal: controller.signal,
    isCurrent: () => owned,
  })
  const released = () => {
    expect(debuggerClient.listenerCount('detach')).toBe(0)
    expect(debuggerClient.listenerCount('message')).toBe(0)
    expect(contents.listenerCount('destroyed')).toBe(0)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  }
  return {
    controller,
    debuggerClient,
    contents,
    connect,
    connection,
    released,
    revoke: () => {
      owned = false
    },
  }
}

describe('isolated Playwright connection', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
  })
  it('refuses stale authorization and an occupied debugger without detaching its owner', async () => {
    const a = fixture()
    a.revoke()
    await expect(a.connection.acquire()).rejects.toThrow('授权')
    expect(a.debuggerClient.attach).not.toHaveBeenCalled()
    const b = fixture()
    b.debuggerClient.attach()
    await expect(b.connection.acquire()).rejects.toThrow('占用')
    await b.connection.release()
    expect(b.debuggerClient.detach).not.toHaveBeenCalled()
    b.released()
  })
  it('coalesces acquire and release, rejects reuse after termination', async () => {
    const t = fixture()
    const first = t.connection.acquire()
    expect(t.connection.acquire()).toBe(first)
    await first
    const release = t.connection.release()
    expect(t.connection.release()).toBe(release)
    await release
    expect(t.debuggerClient.detach).toHaveBeenCalledTimes(1)
    expect(t.contents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]])
    await expect(t.connection.acquire()).rejects.toThrow('释放')
    t.released()
  })
  it('rejects a late result when cancelled during attachment', async () => {
    const t = fixture()
    const pending = t.connection.acquire()
    t.controller.abort()
    await expect(pending).rejects.toThrow('失效')
    expect(t.debuggerClient.detach).toHaveBeenCalledTimes(1)
    t.released()
  })
  it('does not detach a new owner after native disconnection', async () => {
    const t = fixture()
    await t.connection.acquire()
    t.debuggerClient.emit('detach')
    t.debuggerClient.attach()
    expect(t.connection.current).toBe(false)
    await t.connection.release()
    expect(t.debuggerClient.detach).not.toHaveBeenCalled()
    t.released()
  })
  it('fails closed if the view loses its task before a queued command', async () => {
    const t = fixture()
    await t.connection.acquire()
    const transport = t.connect.mock.calls[0][0]
    transport.send({ method: 'Browser.getVersion', id: 1 })
    t.revoke()
    await Promise.resolve()
    expect(t.debuggerClient.sendCommand).not.toHaveBeenCalled()
    expect(t.debuggerClient.detach).toHaveBeenCalledTimes(1)
    t.released()
  })
  it('does not forward commands for other targets or unknown sessions', async () => {
    const t = fixture()
    await t.connection.acquire()
    const transport = t.connect.mock.calls[0][0]
    const messages = vi.fn()
    transport.onmessage = messages
    transport.send({ id: 1, method: 'Target.attachToTarget', params: { targetId: 'different' } })
    transport.send({ id: 2, method: 'Runtime.evaluate', sessionId: 'unknown' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(messages).toHaveBeenCalledTimes(2)
    for (const [result] of messages.mock.calls) expect(result.error.code).toBe(-32000)
    expect(t.debuggerClient.sendCommand).not.toHaveBeenCalled()
    await t.connection.release()
    t.released()
  })
  it('allows only descendants announced as iframes and removes the subtree on detach', async () => {
    const t = fixture()
    await t.connection.acquire()
    const wire = t.connect.mock.calls[0][0]
    const messages = vi.fn()
    wire.onmessage = messages
    wire.send({ id: 1, method: 'Target.setAutoAttach' })
    const flush = () => new Promise((resolve) => setImmediate(resolve))
    await flush()
    const attach = (sessionId: string, type: string, parent = '') =>
      t.debuggerClient.emit(
        'message',
        {},
        'Target.attachedToTarget',
        { sessionId, targetInfo: { type } },
        parent,
      )
    attach('worker', 'worker')
    attach('popup', 'page')
    attach('unknown', 'iframe', 'untrusted')
    attach('parent', 'iframe')
    attach('nested', 'iframe', 'parent')
    const send = (sessionId: string) => wire.send({ id: 2, sessionId, method: 'Runtime.enable' })
    for (const id of ['worker', 'popup', 'unknown', 'nested']) send(id)
    await flush()
    expect(t.debuggerClient.sendCommand).toHaveBeenCalledWith('Runtime.enable', {}, 'nested')
    expect(t.debuggerClient.sendCommand).toHaveBeenCalledTimes(2)
    t.debuggerClient.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'parent' }, '')
    send('nested')
    await flush()
    expect(messages.mock.calls.at(-1)?.[0].error.code).toBe(-32000)
    expect(t.debuggerClient.sendCommand).toHaveBeenCalledTimes(2)
    await t.connection.release()
    t.released()
  })
  it('does not attach after release while a native capture is using the debugger', async () => {
    const t = fixture()
    let finish!: () => void
    const native = serializeDebuggerAccess(
      t.debuggerClient,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const rejected = expect(t.connection.acquire()).rejects.toThrow('授权已失效')
    await t.connection.release()
    await rejected
    finish()
    await native
    expect(t.debuggerClient.attach).not.toHaveBeenCalled()
    t.released()
  })
  it('keeps rendering until both a fit retry and a task have released the page', async () => {
    const t = fixture()
    const restore = keepViewRendering(t.contents as unknown as WebContents)
    await t.connection.acquire()
    await t.connection.release()
    expect(t.contents.setBackgroundThrottling.mock.calls).toEqual([[false]])
    restore()
    restore()
    expect(t.contents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]])
  })
  it('bounds a stalled connection and drops its native listeners', async () => {
    vi.useFakeTimers()
    const t = fixture()
    t.connect.mockImplementation(() => new Promise(() => {}))
    const rejected = expect(t.connection.acquire()).rejects.toThrow('超时')
    await vi.advanceTimersByTimeAsync(5000)
    await rejected
    await t.connection.release()
    expect(t.debuggerClient.detach).toHaveBeenCalledOnce()
    t.released()
  })
})
