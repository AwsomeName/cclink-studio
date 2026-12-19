import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserPostProtection } from './browser-post-protection'

function setup() {
  vi.useFakeTimers()
  const close = vi.fn(async () => {})
  const posts = new BrowserPostProtection({
    closeAllConnections: close,
  } as unknown as Electron.Session)
  const controller = new AbortController()
  const owner = {
    matches: (url: string) => url === 'https://offline.test/submit',
    signal: controller.signal,
    isCurrent: vi.fn(() => true),
    failed: vi.fn(),
  }
  const release = posts.protect(1, owner)
  const start = (
    id: number,
    webContentsId = 1,
    method = 'POST',
    resourceType: Electron.OnBeforeSendHeadersListenerDetails['resourceType'] = 'xhr',
    url = 'https://offline.test/submit',
  ) => {
    const respond = vi.fn()
    posts.beforeSend({ id, method, resourceType, webContentsId, url }, respond)
    return respond
  }
  return { posts, close, owner, controller, release, start }
}

afterEach(() => vi.useRealTimers())

describe('publication POST connection reuse', () => {
  it('leaves other pages, reads, telemetry and released views alone', () => {
    const { start, close, release } = setup()
    expect(start(1, 2)).toHaveBeenCalledWith(true)
    expect(start(2, 1, 'GET')).toHaveBeenCalledWith(true)
    expect(start(3, 1, 'POST', 'ping')).toHaveBeenCalledWith(true)
    expect(start(5, 1, 'POST', 'xhr', 'https://other.test/submit')).toHaveBeenCalledWith(true)
    release()
    expect(start(4)).toHaveBeenCalledWith(true)
    expect(close).not.toHaveBeenCalled()
  })

  it('waits for all in-flight requests, serializes form POSTs and defers new traffic only during the pool close', async () => {
    const { posts, start, close } = setup()
    start(1, 2)
    start(2, 1, 'GET')
    const first = start(3, 1, 'POST', 'mainFrame')
    const second = start(4, 1, 'POST', 'subFrame')
    posts.settled(1)
    expect(close).not.toHaveBeenCalled()
    posts.settled(2)
    expect(close).toHaveBeenCalledOnce()
    const peer = start(5, 2)
    expect(peer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(first).toHaveBeenCalledWith(true)
    expect(peer).toHaveBeenCalledWith(true)
    expect(second).not.toHaveBeenCalled()
    posts.settled(3)
    expect(close).toHaveBeenCalledOnce()
    posts.settled(5)
    await vi.advanceTimersByTimeAsync(0)
    expect(second).toHaveBeenCalledWith(true)
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('cancels pending writes once on abort and ignores a late native completion', async () => {
    const { start, controller, owner, posts } = setup()
    const first = start(1)
    const second = start(2)
    controller.abort()
    await vi.runAllTimersAsync()
    expect(first.mock.calls).toEqual([[false]])
    expect(second.mock.calls).toEqual([[false]])
    expect(owner.failed).toHaveBeenCalledOnce()
    expect(() => posts.protect(1, owner)).toThrow()
    expect(start(3)).toHaveBeenCalledWith(true)
  })

  it('rejects a duplicate owner and rechecks the page when the close resolves', async () => {
    const { start, posts, owner } = setup()
    expect(() => posts.protect(1, owner)).toThrow()
    const write = start(1)
    owner.isCurrent.mockReturnValue(false)
    await vi.runAllTimersAsync()
    expect(write.mock.calls).toEqual([[false]])
    expect(owner.failed).toHaveBeenCalledOnce()
  })

  it('does not release queued writes or a later page retry after a timeout', async () => {
    const { start, posts, close, owner } = setup()
    start(1, 2)
    const write = start(2)
    await vi.advanceTimersByTimeAsync(4000)
    const later = start(3)
    await vi.advanceTimersByTimeAsync(1000)
    posts.settled(1)
    expect(write.mock.calls).toEqual([[false]])
    expect(later.mock.calls).toEqual([[false]])
    expect(start(4)).toHaveBeenCalledWith(false)
    expect(owner.failed).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
  })

  it('stops queued and subsequent page retries on transport loss without cancelling a peer', async () => {
    const { start, posts, owner, close } = setup()
    const original = start(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(original.mock.calls).toEqual([[true]])
    const retry = start(2)
    posts.settled(1, true)
    expect(retry.mock.calls).toEqual([[false]])
    expect(start(3)).toHaveBeenCalledWith(false)
    expect(start(4, 2)).toHaveBeenCalledWith(true)
    expect(start(5, 1, 'GET')).toHaveBeenCalledWith(true)
    expect(owner.failed).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('ignores late errors from a previous document', async () => {
    const { start, posts, owner, release } = setup()
    start(1)
    await vi.advanceTimersByTimeAsync(0)
    release()
    posts.protect(1, owner)
    posts.settled(1, true)
    const current = start(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(current.mock.calls).toEqual([[true]])
    expect(owner.failed).not.toHaveBeenCalled()
  })

  it.each(['reject', 'hang'])('keeps ordinary traffic working on native close %s', async (mode) => {
    const { start, close, owner } = setup()
    if (mode === 'reject') close.mockRejectedValueOnce(new Error('unavailable'))
    else close.mockImplementationOnce(() => new Promise<void>(() => {}))
    const write = start(1)
    const peer = start(2, 2)
    await vi.runAllTimersAsync()
    expect(write.mock.calls).toEqual([[false]])
    expect(peer.mock.calls).toEqual([[true]])
    expect(owner.failed).toHaveBeenCalledOnce()
  })
})
