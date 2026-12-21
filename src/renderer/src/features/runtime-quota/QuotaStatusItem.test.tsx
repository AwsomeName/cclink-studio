// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
} from '@shared/compute-slots'
import { CodexHostHostsPanel } from '../../components/settings/compute-slots/CodexHostHostsPanel'
import { ComputeSlotsSettings } from '../../components/settings/compute-slots/ComputeSlotsSettings'
import { useAppPageStore } from '../../stores/app-page-store'
import { QuotaStatusItem } from './QuotaStatusItem'
import { useRuntimeQuotaStore } from './runtime-quota-store'

const NOW = Date.now()

function makeWindow(
  used: number | null,
  overrides: Partial<ComputeSlotQuotaWindow> = {},
): ComputeSlotQuotaWindow {
  return {
    windowId: `w-${used}-${overrides.scope ?? overrides.periodType ?? 'five_hour'}`,
    label: '5 小时',
    scope: null,
    periodType: 'five_hour',
    usedPercent: used,
    resetsAt: new Date(NOW + 2 * 3600_000).toISOString(),
    observedAt: NOW,
    ...overrides,
  }
}

function makeRuntime(
  runtimeId: string,
  name: string,
  windows: ComputeSlotQuotaWindow[],
  overrides: Partial<ComputeSlotRuntime> = {},
): ComputeSlotRuntime {
  return {
    runtimeId,
    name,
    status: 'ready',
    version: null,
    executionScope: 'studio-direct',
    isolationNote: null,
    accounts: [
      {
        accountId: runtimeId,
        authState: 'authenticated',
        displayLabel: 'te****er@example.com',
        plan: null,
        windows,
        balance: null,
        observedAt: NOW,
      },
    ],
    observedAt: NOW,
    errorCode: null,
    detail: null,
    ...overrides,
  }
}

function makePaygClaude(provider = 'deepseek'): ComputeSlotRuntime {
  return {
    runtimeId: 'claude-code',
    name: 'Claude Code',
    status: 'quota-unknown',
    version: null,
    executionScope: 'studio-direct',
    isolationNote: '只用 Studio 设置里的 API Key，与本机 Claude 订阅隔离；按量计费，没有订阅窗口',
    accounts: [
      {
        accountId: 'claude-code',
        authState: 'api-key',
        displayLabel: `API Key（${provider}）`,
        plan: '按量计费',
        windows: [],
        balance: null,
        observedAt: NOW,
      },
    ],
    observedAt: NOW,
    errorCode: null,
    detail: null,
  }
}

function makeNode(
  nodeId: string,
  runtimes: ComputeSlotRuntime[],
  overrides: Partial<ComputeSlotNode> = {},
): ComputeSlotNode {
  return {
    source: nodeId === 'local' ? 'local' : 'codexhost',
    nodeId,
    name: nodeId === 'local' ? '本机' : nodeId,
    online: true,
    status: 'online',
    observedAt: NOW,
    probedAt: NOW,
    endpointSummary: nodeId === 'local' ? '这台电脑' : '192.168.1.20:4400',
    thisMachine: nodeId === 'local',
    platform: 'darwin',
    sourceVersion: '0.35.1',
    capabilities: {
      canRename: nodeId !== 'local',
      canRemove: nodeId !== 'local',
      canUpdateAuth: nodeId !== 'local',
      reportsAccounts: true,
      reportsQuotas: true,
    },
    runtimes,
    errorCode: null,
    detail: null,
    diagnostics: [],
    ...overrides,
  }
}

const makeBoard = (nodes: ComputeSlotNode[]): ComputeSlotBoard => ({
  nodes,
  sources: [],
  refreshedAt: NOW,
})

let container: HTMLDivElement
let root: Root | null = null
let initialStoreState: ReturnType<typeof useRuntimeQuotaStore.getState>

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('React', React)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0)
    return 1
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
    computeSlots: {
      getBoard: vi.fn(async () => ({
        success: true as const,
        value: useRuntimeQuotaStore.getState().board ?? makeBoard([]),
      })),
      onChanged: vi.fn(() => () => {}),
      refresh: vi.fn(async () => ({
        success: true as const,
        value: useRuntimeQuotaStore.getState().board ?? makeBoard([]),
      })),
      cancel: vi.fn(),
      discoverLocalCodexHost: vi.fn(async () => ({
        success: true as const,
        value: useRuntimeQuotaStore.getState().candidate,
      })),
      importLocalCodexHost: vi.fn(async () => ({
        success: true as const,
        value: useRuntimeQuotaStore.getState().board ?? makeBoard([]),
      })),
    },
  }

  initialStoreState = useRuntimeQuotaStore.getState()
  useRuntimeQuotaStore.setState({
    board: null,
    error: null,
    busy: new Set(),
    candidate: null,
    lastThisMachineRefreshAt: NOW,
    lastFullRefreshAt: NOW,
    load: vi.fn(async () => {}),
    discoverLocal: vi.fn(async () => {}),
    refreshIfStale: vi.fn(),
    refreshAll: vi.fn(async () => true),
    refreshThisMachine: vi.fn(async () => true),
    refreshNodes: vi.fn(async () => {}),
  })

  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount()
    })
    root = null
  }
  container.remove()
  useRuntimeQuotaStore.setState(initialStoreState)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('QuotaStatusItem & QuotaPopover interactions', () => {
  it('打开远端仅按需刷新该机，显示真实窗口并区分上次记录', () => {
    const local = makeNode('local', [makeRuntime('claude-local', '本机 Claude', [makeWindow(15)])])
    const remote = makeNode(
      'codexhost:air',
      [
        makeRuntime('claude-code', 'Claude Code', [makeWindow(58)], {
          status: 'not-installed',
          executionScope: 'host-mediated',
        }),
      ],
      { probedAt: NOW - 70_000 },
    )
    useRuntimeQuotaStore.setState({
      board: makeBoard([local, remote]),
      refreshIfStale: initialStoreState.refreshIfStale,
    })
    root = createRoot(container)
    act(() => root?.render(<QuotaStatusItem />))
    act(() => container.querySelector<HTMLButtonElement>('.rq-remote-btn')?.click())
    const store = useRuntimeQuotaStore.getState()
    expect(store.refreshNodes).toHaveBeenCalledExactlyOnceWith([remote.nodeId])
    expect(store.refreshThisMachine).not.toHaveBeenCalled()
    const card = () => document.body.querySelector('.rq-remote-host .rq-card')?.textContent
    expect(card()).toContain('已用 58%')
    expect(card()).not.toContain('15%')
    const retained = makeRuntime(
      'claude-code',
      'Claude Code',
      [makeWindow(58, { retained: true })],
      {
        status: 'probe-failed',
        detail: '额度刷新失败，显示上次记录',
      },
    )
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([local, { ...remote, probedAt: Date.now(), runtimes: [retained] }]),
      })
      store.refreshIfStale({ nodeId: remote.nodeId })
    })
    expect(store.refreshNodes).toHaveBeenCalledTimes(1)
    expect(card()).toContain('上次 58%')
    expect(card()).toContain('额度刷新失败')
  })

  it('切换按钮只写当前选中主机且圆点为 ●，其他主机告警用右侧独立「! 远端：… / ! 本机：…」按钮', () => {
    const localBroken = makeNode('local', [
      makeRuntime('codex', 'Codex', [], { status: 'probe-failed', detail: '探测超时' }),
      makePaygClaude('deepseek'),
    ])
    const remoteAuthFailed = makeNode('codexhost:gpu', [], {
      name: 'prod-gpu',
      online: false,
      status: 'auth-failed',
      detail: '认证失败',
    })
    useRuntimeQuotaStore.setState({ board: makeBoard([localBroken, remoteAuthFailed]) })

    root = createRoot(container)
    act(() => {
      root?.render(<QuotaStatusItem />)
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-status-item="runtime-quota"]')
    act(() => {
      trigger?.click()
    })

    const switcher = document.body.querySelector<HTMLButtonElement>('.rq-switcher')
    expect(switcher?.textContent?.replace(/\s+/g, ' ').trim()).toBe('● 本机 ▾')
    expect(switcher?.textContent).not.toContain('远端')
    expect(switcher?.textContent).not.toContain('▲')
    expect(switcher?.querySelector('.rq-host-dot')?.classList.contains('rq-danger')).toBe(true)

    const warning = document.body.querySelector<HTMLButtonElement>('.rq-warning')
    expect(warning?.textContent?.replace(/\s+/g, ' ').trim()).toBe('! 远端：鉴权!')

    // 点击唯一远端告警按钮直接切到该远端主机，同时右侧告警变为本机故障
    act(() => {
      warning?.click()
    })
    expect(switcher?.textContent?.replace(/\s+/g, ' ').trim()).toBe('● prod-gpu ▾')
    expect(document.body.textContent).not.toMatch(/去更新连接|管理远程主机|添加远程主机/)
    expect(useRuntimeQuotaStore.getState().discoverLocal).not.toHaveBeenCalled()
    const localWarning = document.body.querySelector<HTMLButtonElement>('.rq-warning')
    expect(localWarning?.textContent?.replace(/\s+/g, ' ').trim()).toBe('! 本机：失败')
  })

  it('主机菜单作为 rq-head 内绝对叠层展开，弹窗内菜单外 pointerdown 收起菜单且不关弹窗', () => {
    const local = makeNode('local', [makeRuntime('codex', 'Codex', [makeWindow(15)])])
    const remote = makeNode(
      'codexhost:mac',
      [makeRuntime('antigravity', 'Antigravity CLI', [makeWindow(28)])],
      { name: 'mac-studio' },
    )
    useRuntimeQuotaStore.setState({ board: makeBoard([local, remote]) })

    root = createRoot(container)
    act(() => {
      root?.render(<QuotaStatusItem />)
    })

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-status-item="runtime-quota"]')?.click()
    })

    const switcher = document.body.querySelector<HTMLButtonElement>('.rq-switcher')
    act(() => {
      switcher?.click()
    })

    const menu = document.body.querySelector<HTMLDivElement>('.rq-head > .rq-host-menu')
    expect(menu).not.toBeNull()

    const scrollBody = document.body.querySelector<HTMLDivElement>('.rq-body-scroll')
    act(() => {
      scrollBody?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })

    expect(document.body.querySelector('.rq-host-menu')).toBeNull()
    expect(document.body.querySelector('.rq-popover-body')).not.toBeNull()
  })

  it('刷新/探测期间保持当前选中的远端主机不回跳本机，仅在节点被移除或归并 thisMachine 时回落本机', () => {
    const local = makeNode('local', [makeRuntime('codex', 'Codex', [makeWindow(10)])])
    const remote = makeNode('codexhost:mac', [makeRuntime('codex', 'Codex', [makeWindow(40)])], {
      name: 'mac-studio',
    })
    useRuntimeQuotaStore.setState({ board: makeBoard([local, remote]) })

    root = createRoot(container)
    act(() => {
      root?.render(<QuotaStatusItem />)
    })

    // 从状态栏远端胶囊打开，选中 mac-studio
    act(() => {
      container.querySelector<HTMLButtonElement>('.rq-remote-btn')?.click()
    })
    expect(
      document.body
        .querySelector<HTMLButtonElement>('.rq-switcher')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('● mac-studio ▾')

    // 模拟刷新中途一帧尚未返回远端节点（busy 非空）：必须保持选中 mac-studio 并显示检查中
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([local]),
        busy: new Set(['*']),
      })
    })
    expect(
      document.body
        .querySelector<HTMLButtonElement>('.rq-switcher')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('● mac-studio ▾')
    expect(document.body.querySelector('.rq-remote-host')?.textContent).toContain('检查中')

    // 刷新完成后主机离线但仍在配置中：依然停留在 mac-studio 并显示离线
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([local, { ...remote, online: false, status: 'offline' }]),
        busy: new Set(),
      })
    })
    expect(
      document.body
        .querySelector<HTMLButtonElement>('.rq-switcher')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('● mac-studio ▾')
    expect(document.body.querySelector('.rq-remote-host')?.textContent).toContain('已离线')

    // 节点真正从配置移除且不在刷新中：回落本机
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([local]),
        busy: new Set(),
      })
    })
    expect(document.body.querySelector('.rq-remote-host')).toBeNull()
    expect(document.body.querySelector('.rq-popover-body strong')?.textContent).toContain('本机')
  })

  it('agy 一个模型池占一个标题行、每个窗口一行；Claude 订阅只在有数据时显示', () => {
    const openSettings = vi.spyOn(useAppPageStore.getState(), 'openSettings')
    const agy = makeRuntime('antigravity', 'Antigravity（agy）', [
      makeWindow(96, {
        scope: 'Gemini Models',
        label: 'Gemini Models · 每周',
        periodType: 'weekly',
      }),
      makeWindow(0, {
        scope: 'Gemini Models',
        label: 'Gemini Models · 5 小时',
        periodType: 'five_hour',
        resetsAt: null,
      }),
    ])
    const paygClaude = makePaygClaude('deepseek')

    useRuntimeQuotaStore.setState({
      board: makeBoard([makeNode('local', [agy, paygClaude])]),
      candidate: { origin: 'http://127.0.0.1:4400', version: '0.35.1', existingNodeId: null },
    })

    root = createRoot(container)
    act(() => {
      root?.render(<QuotaStatusItem />)
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-status-item="runtime-quota"]')
    expect(trigger?.textContent).not.toContain('按量')
    act(() => {
      trigger?.click()
    })

    const popover = document.body.querySelector<HTMLDivElement>('.rq-popover-body')!
    // 同一模型池：一个标题行 + 5h 一行 + 一周一行
    const groups = Array.from(popover.querySelectorAll('.rq-window-group')).map(
      (el) => el.textContent,
    )
    expect(groups).toEqual(['Gemini 模型池'])
    const rows = Array.from(popover.querySelectorAll('.rq-window-row')).map((row) => [
      row.querySelector('.rq-window-label')?.textContent,
      row.querySelector('.rq-window-used')?.textContent,
    ])
    expect(rows).toEqual([
      ['5h', '已用 0%'],
      ['一周', '已用 96%'],
    ])
    expect(popover.textContent).toContain('未使用（首次调用后开始计时）')
    expect(popover.querySelector('.rq-foot')?.textContent).toContain(
      '内置 Claude 走按量 API（deepseek）· 按量 Token 统计 ↗',
    )
    // 没有 Claude 订阅数据时不显示占位卡和引导文案
    expect(popover.textContent).not.toContain('本机 Claude')
    expect(popover.textContent).not.toContain('Claude 订阅')

    act(() => {
      const subscription = makeRuntime('claude-local', '本机 Claude', [
        makeWindow(12),
        makeWindow(45, { label: '每周', periodType: 'weekly' }),
      ])
      useRuntimeQuotaStore.setState({
        board: makeBoard([makeNode('local', [subscription, paygClaude])]),
      })
    })
    const card = Array.from(popover.querySelectorAll('.rq-card')).find(
      (element) => element.querySelector('strong')?.textContent === '本机 Claude',
    )
    expect(
      Array.from(card!.querySelectorAll('.rq-window-row')).map((row) => [
        row.querySelector('.rq-window-label')?.textContent,
        row.querySelector('.rq-window-used')?.textContent,
      ]),
    ).toEqual([
      ['5h', '已用 12%'],
      ['一周', '已用 45%'],
    ])
    expect(card!.querySelectorAll('.rq-window')).toHaveLength(1)

    // 状态 4：已连接且有 5h/周 订阅窗口
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([
          makeNode('local', [agy, paygClaude]),
          makeNode(
            'codexhost:local',
            [
              makeRuntime('claude-code', 'Claude Code', [
                makeWindow(18, { periodType: 'five_hour', label: '5 小时' }),
                makeWindow(62, { periodType: 'weekly', label: '每周' }),
              ]),
            ],
            { thisMachine: true, name: '本机 CodexHost' },
          ),
        ]),
      })
    })
    const cardNamed = (name: string) =>
      Array.from(document.body.querySelectorAll('.rq-card')).filter(
        (element) => element.querySelector('strong')?.textContent === name,
      )
    // Studio 自己没有 Claude 订阅时，本机 CodexHost 的 Claude 用同一种卡片显示在它的分区里
    const [activeCard] = cardNamed('Claude Code')
    expect(activeCard?.closest('.rq-section')?.textContent).toContain('经本机 CodexHost')
    expect(activeCard?.textContent).toContain('已用 18%')
    expect(activeCard?.textContent).toContain('已用 62%')

    // 两边都有时只占一张主卡，CodexHost 那份折叠；满额窗口过了重置点不再标已耗尽
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([
          makeNode('local', [
            agy,
            paygClaude,
            makeRuntime(
              'claude-local',
              '本机 Claude',
              [makeWindow(100, { resetsAt: '2026-12-01T00:00:00Z' })],
              { status: 'exhausted' },
            ),
          ]),
          makeNode(
            'codexhost:local',
            [makeRuntime('claude-code', 'Claude Code', [makeWindow(18)])],
            { thisMachine: true, name: '本机 CodexHost' },
          ),
        ]),
      })
    })
    const [localCard] = cardNamed('本机 Claude')
    expect(localCard?.textContent).not.toContain('已耗尽')
    expect(localCard?.textContent).toContain('已过重置点 · 待刷新')
    expect(cardNamed('Claude Code')).toHaveLength(0)
    expect(document.body.textContent).toContain('另有 1 个同机运行时（Claude Code')

    // 点击页脚「按量 Token 统计 ↗」跳转到 model-usage
    const usageBtn = Array.from(document.body.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('按量 Token 统计'),
    )
    act(() => {
      usageBtn?.click()
    })
    expect(openSettings).toHaveBeenCalledWith('model-usage')
  })

  it('运行时额度只展示账号与额度，发现本机、认证失败或空列表都不提供主机操作', () => {
    const host = makeNode('codexhost:air', [makeRuntime('codex', 'Codex', [makeWindow(18)])], {
      online: false,
      status: 'auth-failed',
      detail: '请更新连接',
      name: '随身 Air',
    })
    useRuntimeQuotaStore.setState({
      board: makeBoard([makeNode('local', [makePaygClaude()]), host]),
      candidate: { origin: 'http://127.0.0.1:4400', version: '0.41.0', existingNodeId: null },
    })
    root = createRoot(container)
    act(() => root?.render(<ComputeSlotsSettings />))
    expect(container.textContent).toContain('Studio 直用 · 按量，见模型用量')
    expect(container.textContent).toContain('随身 Air')
    expect(container.textContent).toContain('18%')
    expect(container.textContent).toContain('上次记录')
    expect(container.textContent).not.toMatch(
      /接入|重命名|远程设备|管理远程|移除|更新连接|查看诊断|192\.168|127\.0|没有额度窗口数据|额度未知/,
    )
    act(() => {
      useRuntimeQuotaStore.setState({ board: makeBoard([]) })
    })
    expect(container.textContent).not.toMatch(/接入|远程设备|管理远程|添加主机/)
    expect(useRuntimeQuotaStore.getState().discoverLocal).not.toHaveBeenCalled()
  })

  it('主机管理按连接区分同名电脑，显示地址和本机标识，允许单机检查和重试改名', async () => {
    const local = makeNode('codexhost:local', [], {
      name: 'Mac',
      thisMachine: true,
      endpointSummary: '127.0.0.1:4400 · Mac.local',
    })
    const remote = makeNode('codexhost:air', [], {
      name: 'Mac',
      endpointSummary: '192.168.1.20:4400 · Mac.local',
    })
    const rename = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: { message: '保存失败' } })
      .mockResolvedValueOnce({
        success: true,
        value: makeBoard([local, { ...remote, name: '出差用 Air' }]),
      })
    window.cclinkStudio.computeSlots.renameNode = rename
    useRuntimeQuotaStore.setState({
      board: makeBoard([local, remote]),
      candidate: {
        origin: 'http://127.0.0.1:4400',
        version: '0.41.0',
        existingNodeId: local.nodeId,
      },
    })
    root = createRoot(container)
    act(() => root?.render(<CodexHostHostsPanel onOpenQuota={vi.fn()} />))
    const [first, second] = container.querySelectorAll('.cs-host')
    expect(first.textContent).toContain('本机')
    expect(first.textContent).toContain('127.0.0.1:4400')
    expect(second.textContent).toContain('远程')
    expect(second.textContent).toContain('192.168.1.20:4400')
    const button = (text: string) =>
      Array.from(second.querySelectorAll('button')).find((btn) => btn.textContent === text)!
    act(() => button('检查连接').click())
    expect(useRuntimeQuotaStore.getState().refreshNodes).toHaveBeenCalledWith([remote.nodeId])
    act(() => button('重命名').click())
    const input = second.querySelector('input')!
    const change = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    change('  ')
    expect(button('保存').disabled).toBe(true)
    change(' 出差用 Air ')
    await act(async () => button('保存').click())
    expect(container.textContent).toContain('保存失败')
    expect(input.value).toBe(' 出差用 Air ')
    await act(async () => button('保存').click())
    expect(rename).toHaveBeenCalledWith({ nodeId: remote.nodeId, name: '出差用 Air' })
    expect(second.querySelector('input')).toBeNull()
    expect(second.querySelector('strong')?.textContent).toBe('出差用 Air')
    expect(first.querySelector('strong')?.textContent).toBe('Mac')
  })
})
