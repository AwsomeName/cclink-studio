import { describe, expect, it, vi } from 'vitest'
import type { ComputeSlotNode } from '../../shared/compute-slots'
import { ComputeSlotService } from './compute-slot-service'
import type { ComputeSlotNodeDescriptor, ComputeSlotSourceAdapter } from './source-adapter'

const descriptor: ComputeSlotNodeDescriptor = {
  nodeId: 'codexhost:a',
  name: 'A',
  endpointSummary: '127.0.0.1:1',
  capabilities: {
    canRename: true,
    canRemove: true,
    canUpdateAuth: true,
    reportsAccounts: true,
    reportsQuotas: true,
  },
}

function node(overrides: Partial<ComputeSlotNode> = {}): ComputeSlotNode {
  return {
    source: 'codexhost',
    nodeId: 'codexhost:a',
    name: 'A',
    online: true,
    status: 'online',
    observedAt: 100,
    probedAt: 100,
    endpointSummary: '127.0.0.1:1',
    platform: 'darwin',
    sourceVersion: '1',
    capabilities: descriptor.capabilities,
    runtimes: [
      {
        runtimeId: 'pi',
        name: 'Pi',
        status: 'ready',
        version: null,
        executionScope: 'host-mediated',
        isolationNote: null,
        accounts: [],
        observedAt: 100,
        errorCode: null,
        detail: null,
      },
    ],
    errorCode: null,
    detail: null,
    diagnostics: [],
    ...overrides,
  }
}

function fakeAdapter(probe: ComputeSlotSourceAdapter['probeNode']): ComputeSlotSourceAdapter {
  return {
    source: 'codexhost',
    getSourceStatus: async () => ({ source: 'codexhost', state: 'ready', nodeCount: 1 }),
    listNodes: async () => [descriptor],
    probeNode: probe,
    dispose: async () => {},
  }
}

describe('ComputeSlotService', () => {
  it('读取看板不探测：未刷新的节点显示“未探测”', async () => {
    const probe = vi.fn()
    const service = new ComputeSlotService([fakeAdapter(probe)], null)
    const board = await service.getBoard()
    expect(board.nodes[0]).toMatchObject({ status: 'not-probed', probedAt: null })
    expect(board.refreshedAt).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })

  it('并发刷新同一节点只探测一次', async () => {
    let release: (value: ComputeSlotNode) => void = () => {}
    const probe = vi.fn(() => new Promise<ComputeSlotNode>((resolve) => (release = resolve)))
    const service = new ComputeSlotService([fakeAdapter(probe)], null, () => 200)
    const first = service.refresh()
    const second = service.refresh('codexhost:a')
    await Promise.resolve()
    await Promise.resolve()
    release(node())
    const [board] = await Promise.all([first, second])
    expect(probe).toHaveBeenCalledTimes(1)
    expect(board.nodes[0].status).toBe('online')
    expect(board.refreshedAt).toBe(200)
  })

  it('探测失败时保留上次看到的运行时（灰显）和原观测时间', async () => {
    const results = [
      node(),
      node({
        online: false,
        status: 'unreachable',
        observedAt: null,
        probedAt: 300,
        runtimes: [],
        errorCode: 'UNREACHABLE',
        detail: 'ECONNREFUSED',
      }),
    ]
    const service = new ComputeSlotService([fakeAdapter(async () => results.shift()!)], null)
    await service.refresh()
    const board = await service.refresh()
    expect(board.nodes[0]).toMatchObject({
      status: 'unreachable',
      observedAt: 100,
      probedAt: 300,
      errorCode: 'UNREACHABLE',
    })
    expect(board.nodes[0].runtimes[0].status).toBe('node-offline')
  })

  it('取消会中止在途探测并保留原结果', async () => {
    let calls = 0
    const service = new ComputeSlotService(
      [
        fakeAdapter(
          (_id, { signal }) =>
            new Promise((resolve) => {
              calls += 1
              if (calls === 1) return resolve(node())
              signal.addEventListener('abort', () =>
                resolve(node({ online: false, status: 'unreachable', errorCode: 'CANCELLED' })),
              )
            }),
        ),
      ],
      null,
    )
    await service.refresh()
    const pending = service.refresh()
    await Promise.resolve()
    await Promise.resolve()
    service.cancel()
    const board = await pending
    expect(board.nodes[0]).toMatchObject({ status: 'online', errorCode: null })
  })

  it('不支持的节点拒绝改名、删除', async () => {
    const service = new ComputeSlotService([fakeAdapter(vi.fn())], null)
    await expect(service.removeNode('local')).rejects.toThrow('不支持')
  })
})
