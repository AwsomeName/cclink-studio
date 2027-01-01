import { localWorkspaceRef, type ProjectRef } from '@shared/workspace-ref'
import { it, expect, vi, afterEach } from 'vitest'
import type { FsWatchDirEvent } from '@shared/ipc/fs'
import type { ProductScan as ProductSnapshot } from '@shared/app-development'
import { observeProduct } from './product-observer'

afterEach(() => {
  vi.useRealTimers()
})
it('ignores build churn outside product, rejects a dirty scan and resubscribes on invalidation', async () => {
  vi.useFakeTimers()
  let emit!: (e: FsWatchDirEvent) => void
  const stop = vi.fn()
  const watchDir = vi.fn(async (_path: string | ProjectRef, send: typeof emit) => {
    emit = send
    return stop
  })
  const snapshot: ProductSnapshot = {
    workspacePath: '/x',
    workspaceRef: localWorkspaceRef('/x'),
    canReadBinary: true,
    documents: {},
    productRoot: 'product',
    activationGeneration: 1,
    scanSequence: 1,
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
  const session = observeProduct(
    { watchDir, scanProduct, cancelProductScan: vi.fn() },
    localWorkspaceRef('/x'),
    1,
    publish,
    vi.fn(),
  )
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

it('cancels just the active request and never publishes a late result after closing', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const cancelProductScan = vi.fn(async () => true)
  const scanProduct = vi.fn(async (_root: ProjectRef, _id: string): Promise<ProductSnapshot> => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    return {
      workspacePath: '/a',
      workspaceRef: localWorkspaceRef('/a'),
      canReadBinary: true,
      documents: {},
      productRoot: 'product',
      activationGeneration: 1,
      scanSequence: 1,
      complete: true,
      productId: 'p',
      status: 'empty',
      nodes: [],
      issues: [],
    }
  })
  const publish = vi.fn()
  const session = observeProduct(
    { watchDir: async () => stop, scanProduct, cancelProductScan },
    localWorkspaceRef('/a'),
    1,
    publish,
    vi.fn(),
  )
  await vi.advanceTimersByTimeAsync(5)
  session.stop()
  session.stop()
  expect(stop).toHaveBeenCalledOnce()
  expect(cancelProductScan).toHaveBeenCalledWith(scanProduct.mock.calls[0]![1])
  await vi.advanceTimersByTimeAsync(250)
  expect(publish).not.toHaveBeenCalled()
})

it('drops a late remote reply after disconnect, coalesces notifications and stops fallback checks', async () => {
  vi.useFakeTimers()
  const ref: ProjectRef = {
    kind: 'remote',
    transport: 'cclink',
    workspaceId: 'ws',
    endpointId: 'device',
    path: '/p',
  }
  let emit!: (e: FsWatchDirEvent) => void
  const snapshot: ProductSnapshot = {
    workspaceRef: ref,
    workspacePath: ref.path,
    activationGeneration: 8,
    productRoot: 'product',
    scanSequence: 1,
    complete: true,
    nodes: [],
    productId: 'p',
    status: 'empty',
    issues: [],
    canReadBinary: false,
    documents: {},
  }
  const scanProduct = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    return snapshot
  })
  const cancelProductScan = vi.fn(async () => true)
  const publish = vi.fn()
  const session = observeProduct(
    {
      watchDir: async (_, send) => {
        emit = send
        return vi.fn()
      },
      scanProduct,
      cancelProductScan,
    },
    ref,
    8,
    publish,
    vi.fn(),
  )
  await vi.advanceTimersByTimeAsync(5)
  const event = { watchId: 'test', event: 'change' as const, filePath: ref.path }
  emit({ ...event, offline: true })
  await vi.advanceTimersByTimeAsync(500)
  expect(cancelProductScan).toHaveBeenCalledOnce()
  expect(publish.mock.calls).toEqual([[null, expect.stringContaining('离线')]])
  for (let i = 0; i < 10; i++) emit(event)
  await vi.advanceTimersByTimeAsync(250)
  expect(scanProduct).toHaveBeenCalledTimes(2)
  expect(publish).toHaveBeenLastCalledWith(snapshot, '')
  await vi.advanceTimersByTimeAsync(60200)
  expect(scanProduct).toHaveBeenCalledTimes(3)
  session.stop()
  await vi.advanceTimersByTimeAsync(61000)
  expect(scanProduct).toHaveBeenCalledTimes(3)
})
