import { it, expect, vi, afterEach } from 'vitest'
import type { FsWatchDirEvent } from '@shared/ipc/fs'
import type { ProductSnapshot } from '@shared/app-development'
import { observeProduct } from './product-observer'

afterEach(() => {
  vi.useRealTimers()
})
it('ignores build churn outside product, rejects a dirty scan and resubscribes on invalidation', async () => {
  vi.useFakeTimers()
  let emit!: (e: FsWatchDirEvent) => void
  const stop = vi.fn()
  const watchDir = vi.fn(async (_path: string, send: typeof emit) => {
    emit = send
    return stop
  })
  const snapshot: ProductSnapshot = {
    complete: true,
    productId: 'p',
    nodes: [],
    status: 'empty',
    issues: [],
  }
  let finish!: (value: ProductSnapshot) => void
  const scanProduct = vi
    .fn(async () => snapshot)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
  const publish = vi.fn()
  const session = observeProduct({ watchDir, scanProduct }, '/x', publish, vi.fn())
  await vi.advanceTimersByTimeAsync(10)
  const changed = (filePath: string) => emit({ event: 'add', watchId: 'test', filePath })
  changed('/x/node_modules/out')
  changed('/x/product-other/file')
  changed('/x/product/build/node.yaml')
  finish(snapshot)
  await vi.advanceTimersByTimeAsync(5)
  expect(publish).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(150)
  expect(publish).toHaveBeenCalledTimes(1)
  changed('/x/dist/out')
  await vi.advanceTimersByTimeAsync(300)
  expect(scanProduct).toHaveBeenCalledTimes(2)
  emit({ event: 'change', watchId: 'test', filePath: '/x', invalidated: true })
  await vi.advanceTimersByTimeAsync(20)
  expect(watchDir).toHaveBeenCalledTimes(2)
  expect(stop).toHaveBeenCalledOnce()
  changed('/x/product')
  session.stop()
  await vi.advanceTimersByTimeAsync(400)
  expect(stop).toHaveBeenCalledTimes(2)
  expect(publish).toHaveBeenCalledTimes(2)
})
