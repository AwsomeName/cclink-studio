import { describe, expect, it, vi } from 'vitest'
import type { ComputeSlotNode } from '../../shared/compute-slots'
import { quotaStatus } from '../../shared/compute-slots'
import type { CodexHostSlotAdapter } from '../codexhost/codexhost-slot-adapter'
import { ComputeSlotService } from './compute-slot-service'
import type { ComputeSlotNodeDescriptor, ComputeSlotSourceAdapter } from './source-adapter'

const descriptor: ComputeSlotNodeDescriptor = {
  nodeId: 'codexhost:a',
  name: 'A',
  endpointSummary: '127.0.0.1:1',
  thisMachine: false,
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
    thisMachine: false,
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
  it('远端对话结束沿用刷新节流，只刷新已查看的对应主机', async () => {
    let now = 1000
    const probe = vi.fn(async (nodeId: string) => node({ nodeId, probedAt: now }))
    const service = new ComputeSlotService([fakeAdapter(probe)], null, () => now)
    service.noteAgentRunSettled(descriptor.nodeId)
    await service.refresh(descriptor.nodeId)
    service.noteAgentRunSettled(descriptor.nodeId)
    expect(probe).toHaveBeenCalledTimes(1)
    now += 180_000
    service.noteAgentRunSettled('codexhost:b')
    service.noteAgentRunSettled(descriptor.nodeId)
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2))
    expect(probe.mock.calls.map(([id]) => id)).toEqual([descriptor.nodeId, descriptor.nodeId])
    await service.dispose()
  })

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

  it('地址恢复仅说明主机可达，探测失败时保留的额度直到重新读到才算当前值', async () => {
    const snapshot = node()
    snapshot.runtimes[0].accounts = [
      {
        accountId: 'a',
        authState: 'authenticated',
        displayLabel: 'A',
        plan: null,
        balance: null,
        observedAt: 100,
        windows: [
          {
            windowId: 'week',
            label: '周',
            scope: null,
            periodType: 'weekly',
            usedPercent: 100,
            resetsAt: null,
            observedAt: 100,
          },
        ],
      },
    ]
    const probe = vi
      .fn()
      .mockResolvedValueOnce(snapshot)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(snapshot)
    let verifiedAt = 0
    const host = {
      addresses: () => [{ status: 'selected' }],
      routes: { verifiedAt: () => verifiedAt },
    } as unknown as CodexHostSlotAdapter
    const service = new ComputeSlotService([fakeAdapter(probe)], host, () => 200)
    const windows = (board: Awaited<ReturnType<typeof service.getBoard>>) =>
      board.nodes[0].runtimes[0].accounts[0].windows
    const initial = await service.refresh()
    expect(quotaStatus(windows(initial))).toBe('exhausted')
    await service.refresh()
    verifiedAt = 300
    const restored = await service.getBoard()
    expect(restored.nodes[0]).toMatchObject({ online: true, observedAt: 100 })
    expect(windows(restored)[0]).toMatchObject({ usedPercent: 100, observedAt: 100 })
    expect(quotaStatus(windows(restored))).toBe('quota-unknown')
    expect(quotaStatus(windows(initial))).toBe('exhausted')
    expect(quotaStatus(windows(await service.refresh()))).toBe('exhausted')
    await service.dispose()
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

  it('探测抛错时远端转为不可达，旧读数灰显且不更新观测时间', async () => {
    const probe = vi
      .fn()
      .mockResolvedValueOnce(node())
      .mockRejectedValueOnce(new Error('ENOENT: /Users/someone/.secret/token'))
    const service = new ComputeSlotService([fakeAdapter(probe)], null, () => 300)
    await service.refresh()
    const board = await service.refresh()
    expect(board.nodes[0]).toMatchObject({
      online: false,
      status: 'unreachable',
      observedAt: 100,
      probedAt: 300,
      errorCode: 'UNKNOWN',
      detail: '读取节点信息失败，请稍后重试',
    })
    expect(JSON.stringify(board)).not.toContain('.secret')
    expect(board.nodes[0].runtimes[0].status).toBe('node-offline')
  })

  it('首次探测抛错也记录失败状态', async () => {
    const probe = vi.fn().mockRejectedValue(new Error('boom'))
    const service = new ComputeSlotService([fakeAdapter(probe)], null, () => 300)
    const board = await service.refresh()
    expect(board.nodes[0]).toMatchObject({
      online: false,
      status: 'unreachable',
      observedAt: null,
      probedAt: 300,
      errorCode: 'UNKNOWN',
    })
  })

  it.each([
    ['超时', 'timeout', 'TIMEOUT'],
    ['显式取消', 'online', null],
  ] as const)('%s 后适配器抛错按各自语义处理', async (kind, status, errorCode) => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const service = new ComputeSlotService(
        [
          fakeAdapter((_id, { signal }) => {
            if (++calls === 1) return Promise.resolve(node())
            return new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason)),
            )
          }),
        ],
        null,
      )
      await service.refresh()
      const pending = service.refresh()
      await vi.advanceTimersByTimeAsync(0)
      if (kind === '超时') await vi.advanceTimersByTimeAsync(20_000)
      else service.cancel()
      const board = await pending
      expect(board.nodes[0]).toMatchObject({ status, errorCode, observedAt: 100 })
      await service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['迟到的成功结果按超时处理', node({ probedAt: 500 }), '节点探测超时', 300],
    [
      '保留适配器给出的超时结果',
      node({
        online: false,
        status: 'timeout',
        observedAt: null,
        probedAt: 500,
        runtimes: [],
        errorCode: 'TIMEOUT',
        detail: '适配器超时说明',
      }),
      '适配器超时说明',
      500,
    ],
  ])('忽略 abort 时%s', async (_name, late, detail, probedAt) => {
    vi.useFakeTimers()
    try {
      let release: (value: ComputeSlotNode) => void = () => {}
      const probe = vi
        .fn()
        .mockResolvedValueOnce(node())
        .mockImplementationOnce(
          () => new Promise<ComputeSlotNode>((resolve) => (release = resolve)),
        )
      const service = new ComputeSlotService([fakeAdapter(probe)], null, () => 300)
      await service.refresh()
      const pending = service.refresh()
      await vi.advanceTimersByTimeAsync(20_000)
      release(late)
      const board = await pending
      expect(board.nodes[0]).toMatchObject({
        online: false,
        status: 'timeout',
        errorCode: 'TIMEOUT',
        detail,
        probedAt,
        observedAt: 100,
      })
      expect(board.nodes[0].runtimes[0].status).toBe('node-offline')
      await service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('超时后适配器返回 null 时不写缓存，也不制造超时', async () => {
    vi.useFakeTimers()
    try {
      let release: (value: null) => void = () => {}
      const probe = vi
        .fn()
        .mockResolvedValueOnce(node())
        .mockImplementationOnce(() => new Promise<null>((resolve) => (release = resolve)))
      const service = new ComputeSlotService([fakeAdapter(probe)], null, () => 300)
      await service.refresh()
      const pending = service.refresh()
      await vi.advanceTimersByTimeAsync(20_000)
      release(null)
      const board = await pending
      expect(board.nodes[0]).toMatchObject({ status: 'online', errorCode: null, observedAt: 100 })
      await service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('取消后迟到的结果不写回缓存', async () => {
    let release: (value: ComputeSlotNode) => void = () => {}
    const probe = () => new Promise<ComputeSlotNode>((resolve) => (release = resolve))
    const service = new ComputeSlotService([fakeAdapter(probe)], null)
    const pending = service.refresh()
    await Promise.resolve()
    await Promise.resolve()
    service.cancel()
    release(node())
    const board = await pending
    expect(board.nodes[0]).toMatchObject({ status: 'not-probed', probedAt: null })
  })

  it('this-machine 范围只探测本机节点，不碰远端', async () => {
    const remote = { ...descriptor, nodeId: 'codexhost:far', thisMachine: false }
    const loopback = { ...descriptor, nodeId: 'codexhost:near', thisMachine: true }
    const probe = vi.fn(async (nodeId: string) => node({ nodeId }))
    const adapter: ComputeSlotSourceAdapter = {
      ...fakeAdapter(probe),
      listNodes: async () => [remote, loopback],
    }
    const service = new ComputeSlotService([adapter], null)
    const board = await service.refresh(undefined, 'this-machine')
    expect(probe.mock.calls.map(([nodeId]) => nodeId)).toEqual(['codexhost:near'])
    // A partial refresh is not a full one.
    expect(board.refreshedAt).toBeNull()
  })

  it('刷新会广播变更：开始探测一次、结束一次', async () => {
    const service = new ComputeSlotService([fakeAdapter(async () => node())], null)
    const revisions: number[] = []
    service.onChanged((revision) => revisions.push(revision))
    await service.refresh('codexhost:a')
    expect(revisions).toEqual([1, 2])
  })

  it('Run 结束后：用户查过额度且超过 3 分钟才刷新本机节点', async () => {
    let now = 1_000
    const local = { ...descriptor, nodeId: 'local', thisMachine: true }
    const probe = vi.fn(async () => node({ nodeId: 'local', probedAt: now }))
    const adapter: ComputeSlotSourceAdapter = {
      ...fakeAdapter(probe),
      listNodes: async () => [local],
    }
    const service = new ComputeSlotService([adapter], null, () => now)
    service.noteAgentRunSettled()
    await Promise.resolve()
    expect(probe).not.toHaveBeenCalled() // never looked at quotas yet
    await service.refresh('local')
    expect(probe).toHaveBeenCalledTimes(1)
    now += 60_000
    service.noteAgentRunSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(probe).toHaveBeenCalledTimes(1) // within 3 minutes
    now += 3 * 60_000
    service.noteAgentRunSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('发现本机 CodexHost 只返回地址和版本，导入时才在主进程读令牌', async () => {
    const readToken = vi.fn(async (origin: string) => ({ origin, token: 't'.repeat(32) }))
    const codexHost = {
      nodeIdForOrigin: vi.fn(() => null),
      importLocal: vi.fn(async () => 'codexhost:a'),
    }
    const service = new ComputeSlotService(
      [fakeAdapter(async () => node())],
      codexHost as never,
      Date.now,
      {
        discover: async () => ({ origin: 'http://127.0.0.1:4400', version: '0.35.1' }),
        readToken,
      },
    )
    const candidate = await service.discoverLocalCodexHost()
    expect(candidate).toEqual({
      origin: 'http://127.0.0.1:4400',
      version: '0.35.1',
      existingNodeId: null,
    })
    expect(JSON.stringify(candidate)).not.toContain('ttttt')
    expect(readToken).not.toHaveBeenCalled()
    const board = await service.importLocalCodexHost('http://127.0.0.1:4400')
    expect(readToken).toHaveBeenCalledWith('http://127.0.0.1:4400')
    expect(codexHost.importLocal).toHaveBeenCalledWith(
      { origin: 'http://127.0.0.1:4400', token: 't'.repeat(32) },
      expect.any(AbortSignal),
    )
    expect(board.nodes[0].status).toBe('online')
  })

  it('不支持的节点拒绝改名、删除', async () => {
    const service = new ComputeSlotService([fakeAdapter(vi.fn())], null)
    await expect(service.removeNode('local')).rejects.toThrow('不支持')
  })
})
