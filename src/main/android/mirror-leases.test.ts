import { afterEach, expect, it, vi } from 'vitest'
import { MirrorLeases } from './mirror-leases'

afterEach(() => {
  vi.useRealTimers()
})
it('串行等待首次连接，交接重放，旧投屏卸载不释放自动测租约', async () => {
  vi.useFakeTimers()
  const close = vi.fn(async () => {})
  const replay = vi.fn()
  let connected!: () => void
  const open = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        connected = resolve
      }),
  )
  const mirror = new MirrorLeases(open, close, replay)
  const tasks = [
    mirror.acquire('usb', 'tab'),
    mirror.release('tab'),
    mirror.acquire('usb', 'embed'),
    mirror.acquire('usb', 'agent'),
  ]
  await Promise.resolve()
  expect(open).toHaveBeenCalledOnce()
  connected()
  await Promise.all(tasks)
  expect(replay.mock.calls.flat()).toEqual(['tab', 'embed', 'agent'])
  await mirror.release('embed')
  await mirror.release('tab')
  await vi.advanceTimersByTimeAsync(2000)
  expect(close).not.toHaveBeenCalled()
  await mirror.release('agent')
  await mirror.acquire('usb', 'next')
  await vi.advanceTimersByTimeAsync(2000)
  expect(open).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  await mirror.release('next')
  await vi.advanceTimersByTimeAsync(1100)
  expect(close).toHaveBeenCalledOnce()
})

it('失败可重试，换机等上次 close 完成，迟到的 release 无效', async () => {
  vi.useFakeTimers()
  const open = vi.fn(async (_serial: string) => {}).mockRejectedValueOnce(Error('offline'))
  const close = vi.fn(async () => {})
  const mirror = new MirrorLeases(open, close, vi.fn())
  await expect(mirror.acquire('A', 'old')).rejects.toThrow('offline')
  await mirror.acquire('A', 'old')
  await expect(mirror.acquire('B', 'new')).rejects.toThrow('变化')
  let done!: () => void
  close.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        done = resolve
      }),
  )
  const reset = mirror.disconnect()
  const next = mirror.acquire('B', 'new')
  await Promise.resolve()
  expect(open).toHaveBeenCalledTimes(2)
  done()
  await Promise.all([reset, next])
  await mirror.release('old')
  await vi.advanceTimersByTimeAsync(1100)
  expect(close).toHaveBeenCalledTimes(2)
  expect(open).toHaveBeenLastCalledWith('B')
  await mirror.disconnect()
})

it('仅向有效视图下发视频，自动测不占渲染进程带宽', async () => {
  const leases = new MirrorLeases(vi.fn(), vi.fn(), vi.fn())
  await leases.acquire('A', 'view:one')
  await leases.acquire('A', 'agent:test')
  await leases.acquire('A', 'view:two')
  await leases.release('view:one')
  const send = vi.fn()
  leases.forEachView(send)
  expect(send.mock.calls).toEqual([['two']])
  await leases.disconnect()
})
