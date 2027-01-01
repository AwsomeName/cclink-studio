import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputeSlotBoard, ComputeSlotNode, ComputeSlotResult } from '@shared/compute-slots'
import { useCclinkStore } from '../../stores/cclink-store'
import { isCclinkListStale, quotaHost } from './remote-hosts'
import { hostTone } from './remote-host-view'

type Result = ComputeSlotResult<ComputeSlotBoard>

function node(nodeId: string, overrides: Partial<ComputeSlotNode> = {}): ComputeSlotNode {
  return {
    source: 'codexhost',
    nodeId,
    name: nodeId,
    online: true,
    status: 'online',
    observedAt: 1000,
    probedAt: 1000,
    endpointSummary: '',
    thisMachine: false,
    platform: null,
    sourceVersion: null,
    capabilities: {
      canRename: false,
      canRemove: true,
      canUpdateAuth: true,
      reportsAccounts: true,
      reportsQuotas: true,
    },
    runtimes: [],
    errorCode: null,
    detail: null,
    diagnostics: [],
    ...overrides,
  }
}

const board = (...nodes: ComputeSlotNode[]): ComputeSlotBoard => ({
  nodes,
  sources: [],
  refreshedAt: null,
})
const ok = (value: ComputeSlotBoard): Result => ({ success: true, value })
const fail: Result = { success: false, error: { code: 'UNKNOWN', message: '读取失败' } }

function deferred() {
  let resolve!: (result: Result) => void
  const promise = new Promise<Result>((done) => (resolve = done))
  return { promise, resolve }
}

const getBoard = vi.fn<() => Promise<Result>>()
let changed = () => {}

async function freshStore() {
  vi.resetModules()
  return (await import('./runtime-quota-store')).useRuntimeQuotaStore
}

beforeEach(() => {
  getBoard.mockReset()
  vi.stubGlobal('window', {
    cclinkStudio: {
      computeSlots: {
        getBoard,
        onChanged: (listener: () => void) => {
          changed = listener
          return () => {}
        },
      },
    },
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('额度快照乱序与恢复', () => {
  it('并发刷新的晚到结果触发只读对账，不让旧快照覆盖', async () => {
    const store = await freshStore()
    store.setState({ board: board(node('a'), node('b')) })
    const a = deferred()
    const b = deferred()
    const first = store.getState().run('a', () => a.promise)
    const second = store.getState().run('b', () => b.promise)
    const latest = board(node('a', { probedAt: 3000 }), node('b', { probedAt: 3000 }))
    getBoard.mockResolvedValue(ok(latest))
    b.resolve(ok(board(node('a'), node('b', { probedAt: 2000 }))))
    await second
    a.resolve(ok(board(node('a', { status: 'probing' }), node('b'))))
    await first
    expect(store.getState().board).toBe(latest)
    expect(getBoard).toHaveBeenCalledTimes(1)
  })

  it('晚回的后台读取不会让已移除主机回来', async () => {
    const store = await freshStore()
    getBoard.mockResolvedValueOnce(ok(board(node('a'))))
    await store.getState().load()
    const slow = deferred()
    getBoard.mockReturnValueOnce(slow.promise).mockResolvedValue(ok(board()))
    changed()
    await store.getState().run('a', async () => ok(board()))
    slow.resolve(ok(board(node('a'))))
    await vi.waitFor(() => expect(getBoard).toHaveBeenCalledTimes(3))
    expect(store.getState().board?.nodes).toEqual([])
  })

  it('读取期间又收到通知时，不提交过期结果', async () => {
    const store = await freshStore()
    getBoard.mockResolvedValueOnce(ok(board()))
    await store.getState().load()
    const slow = deferred()
    const next = deferred()
    getBoard.mockReturnValueOnce(slow.promise).mockReturnValueOnce(next.promise)
    changed()
    changed()
    slow.resolve(ok(board(node('a'))))
    await vi.waitFor(() => expect(getBoard).toHaveBeenCalledTimes(3))
    expect(store.getState().board?.nodes).toEqual([])
    next.resolve(ok(board()))
  })

  it.each(['a', '*', 'this-machine'])('%s 成功但对账失败时结束 probing', async (key) => {
    const store = await freshStore()
    const thisMachine = key === 'this-machine'
    store.setState({ board: board(node('a', { thisMachine })) })
    const action = deferred()
    const running = store.getState().run(key, () => action.promise)
    getBoard.mockResolvedValue(fail)
    store.getState().acceptBoard(board(node('a', { thisMachine, status: 'probing' }), node('b')))
    action.resolve(ok(board(node('a', { thisMachine, probedAt: 2000 }))))
    expect(await running).toBe(true)
    expect(store.getState().board?.nodes.map((n) => [n.nodeId, n.status])).toEqual([
      ['a', 'online'],
      ['b', 'online'],
    ])
  })

  it('全量刷新成功不清除期间发生的主机失败', async () => {
    const store = await freshStore()
    store.setState({ board: board(node('a'), node('b')) })
    await store.getState().run('a', async () => fail)
    const all = deferred()
    const running = store.getState().run('*', () => all.promise)
    await store.getState().run('b', async () => fail)
    all.resolve(ok(board(node('a'), node('b'))))
    await running
    expect([...store.getState().nodeErrors.keys()]).toEqual(['b'])
    expect(store.getState().error).toBe('读取失败')
  })

  it('对话框保存的快照随后与主进程对账', async () => {
    const store = await freshStore()
    const latest = board(node('a'), node('b'))
    getBoard.mockResolvedValue(ok(latest))
    store.getState().acceptBoard(board(node('b')), 'b')
    await vi.waitFor(() => expect(store.getState().board).toBe(latest))
  })

  it('读取拒绝不抛出，成功后清除读取错误', async () => {
    const store = await freshStore()
    getBoard.mockRejectedValueOnce(new Error('ipc'))
    await store.getState().load()
    expect(store.getState().localError).not.toBeNull()
    getBoard.mockRejectedValueOnce(new Error('ipc'))
    changed()
    getBoard.mockResolvedValue(ok(board()))
    await store.getState().load()
    expect(store.getState()).toMatchObject({ error: null, localError: null })
  })

  it('只有更新的成功探测清除该主机错误，保留其他错误', async () => {
    const store = await freshStore()
    store.setState({ board: board(node('a'), node('b')) })
    await store.getState().run('this-machine', async () => fail)
    await store.getState().run('b', async () => fail)
    await store.getState().run('a', async () => fail)
    getBoard.mockResolvedValueOnce(ok(board(node('a'), node('b'))))
    await store.getState().load()
    expect([...store.getState().nodeErrors.keys()]).toEqual(['b', 'a'])
    getBoard.mockResolvedValueOnce(ok(board(node('a', { probedAt: Date.now() + 1000 }), node('b'))))
    await store.getState().load()
    expect([...store.getState().nodeErrors.keys()]).toEqual(['b'])
    expect(store.getState().localError).toBe('读取失败')
  })
})

describe('远程主机可信状态', () => {
  it('CCLink 清单过期、缺时间、断线前读取或本机离线均待核实', () => {
    const state = {
      session: {},
      realtime: { state: 'online' },
      serversStale: false,
      serversCheckedAt: 100_000,
    }
    expect(isCclinkListStale(state, 160_000)).toBe(false)
    expect(isCclinkListStale(state, 160_001)).toBe(true)
    expect(isCclinkListStale({ ...state, serversCheckedAt: null }, 100_000)).toBe(true)
    expect(isCclinkListStale({ ...state, serversStale: true }, 100_000)).toBe(true)
    expect(isCclinkListStale({ ...state, session: { offline: true } }, 100_000)).toBe(true)
  })

  it('断线前发起的主机清单请求不能写入，恢复后可重新刷新', async () => {
    let status = (_: { state: string }) => {}
    const listServers = vi.fn()
    vi.stubGlobal('window', {
      cclinkStudio: {
        auth: {
          onSessionChanged: () => {},
          getServiceStatus: async () => ({ configured: false }),
        },
        cclink: {
          onRealtimeStatus: (listener: typeof status) => (status = listener),
          onRealtimeEvent: () => {},
          listServers,
        },
      },
    })
    await useCclinkStore.getState().initialize(true)
    useCclinkStore.setState({ serversCheckedAt: 1, serversStale: false })
    let resolve!: (servers: never[]) => void
    listServers.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    const old = useCclinkStore.getState().refreshServers(true)
    status({ state: 'offline' })
    status({ state: 'online' })
    resolve([])
    expect(await old).toBeNull()
    expect(useCclinkStore.getState()).toMatchObject({ serversCheckedAt: 1, serversStale: true })
    listServers.mockResolvedValueOnce([])
    await useCclinkStore.getState().refreshServers(true)
    expect(useCclinkStore.getState().serversStale).toBe(false)
  })

  it('地址核验刷新了 probedAt 也不算读过额度，按额度观测时间判断是否重读', async () => {
    const store = await freshStore()
    const refreshNodes = vi.fn(async () => {})
    const now = Date.now()
    const open = (observedAt: number | null) => {
      store.setState({
        board: board(node('codexhost:a', { probedAt: now, observedAt })),
        refreshNodes,
      })
      store.getState().refreshIfStale({ nodeId: 'codexhost:a' })
    }
    open(now)
    expect(refreshNodes).not.toHaveBeenCalled()
    open(null)
    open(now - 120_000)
    expect(refreshNodes).toHaveBeenCalledTimes(2)
  })

  it('中断前的成功探测待核实，重新检查成功后恢复单次可达', () => {
    expect(quotaHost(node('codexhost:a'), undefined, 3000, 2000, false)).toMatchObject({
      status: 'unchecked',
      label: '待核实',
      high: false,
      canRefresh: false,
      disabled: false,
    })
    expect(
      quotaHost(node('codexhost:a', { probedAt: 2500 }), undefined, 3000, 2000, false),
    ).toMatchObject({ status: 'checked', label: '上次可达' })
  })

  it('单次可达但额度失败时单独显示失败', () => {
    const host = quotaHost(node('codexhost:a'), undefined, 3000, 0, false, 'failed')
    expect(host).toMatchObject({ status: 'checked', quotaFailed: true })
    expect(hostTone(host)).toBe('qfail')
  })
})
