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

  it('展示本地化 agy 桶名与重置行规则、页脚按量说明，以及 Claude 订阅卡四种状态与交互', () => {
    const openSettings = vi.spyOn(useAppPageStore.getState(), 'openSettings')
    const agy = makeRuntime('antigravity', 'Antigravity（agy）', [
      makeWindow(25, {
        scope: 'Claude and GPT models',
        label: 'Claude and GPT models · 5 小时',
        resetsAt: null,
      }),
      makeWindow(0, {
        scope: 'Gemini Models',
        label: 'Gemini Models · 5 小时',
        resetsAt: null,
      }),
    ])
    const paygClaude = makePaygClaude('deepseek')

    // 状态 1：未发现本机 CodexHost
    useRuntimeQuotaStore.setState({
      board: makeBoard([makeNode('local', [agy, paygClaude])]),
      candidate: null,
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
    expect(popover.textContent).toContain('Claude / GPT 共用池')
    expect(popover.textContent).toContain('Gemini 模型池')
    expect(popover.textContent).toContain('未使用（首次调用后开始计时）')
    // 已用 25% 且 resetsAt 为空的桶不渲染重置行
    const windowEls = popover.querySelectorAll('.rq-window')
    expect(windowEls[0]?.querySelector('.rq-window-bottom')).toBeNull()
    expect(windowEls[1]?.querySelector('.rq-window-bottom')?.textContent).toContain(
      '未使用（首次调用后开始计时）',
    )
    expect(popover.querySelector('.rq-foot')?.textContent).toContain(
      '内置 Claude 走按量 API（deepseek）· 按量 Token 统计 ↗',
    )

    // Claude 订阅卡：未发现 → 接入指引 ↗
    expect(
      popover.querySelector('[data-claude-subscription="unconnected"]')?.textContent,
    ).toContain('接入指引 ↗')

    // 状态 2：已发现但未连接 → 一键连接
    act(() => {
      useRuntimeQuotaStore.setState({
        candidate: { origin: 'http://127.0.0.1:4400', version: '0.35.1', existingNodeId: null },
      })
    })
    expect(
      document.body.querySelector('[data-claude-subscription="discovered"]')?.textContent,
    ).toContain('一键连接')

    // 状态 3：已连接但 claude 未登录
    act(() => {
      useRuntimeQuotaStore.setState({
        board: makeBoard([
          makeNode('local', [agy, paygClaude]),
          makeNode(
            'codexhost:local',
            [
              makeRuntime('claude-code', 'Claude Code', [], {
                status: 'not-logged-in',
                accounts: [],
              }),
            ],
            { thisMachine: true, name: '本机 CodexHost' },
          ),
        ]),
        candidate: {
          origin: 'http://127.0.0.1:4400',
          version: '0.35.1',
          existingNodeId: 'codexhost:local',
        },
      })
    })
    expect(
      document.body.querySelector('[data-claude-subscription="signed-out"]')?.textContent,
    ).toContain('未登录')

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
    const activeCard = document.body.querySelector('[data-claude-subscription="active"]')
    expect(activeCard?.textContent).toContain('已用 18%')
    expect(activeCard?.textContent).toContain('已用 62%')

    // 点击页脚「按量 Token 统计 ↗」跳转到 model-usage
    const usageBtn = Array.from(document.body.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('按量 Token 统计'),
    )
    act(() => {
      usageBtn?.click()
    })
    expect(openSettings).toHaveBeenCalledWith('model-usage')
  })

  it('设置页运行时额度看板将本机内置 Claude Code 标注为「Studio 直用 · 按量，见模型用量」并提供接入指引', () => {
    const onManageHosts = vi.fn()
    useRuntimeQuotaStore.setState({
      board: makeBoard([makeNode('local', [makePaygClaude('deepseek')])]),
      candidate: null,
    })
    root = createRoot(container)
    act(() => {
      root?.render(<ComputeSlotsSettings onManageHosts={onManageHosts} />)
    })

    expect(container.textContent).toContain('Studio 直用 · 按量，见模型用量')
    expect(container.textContent).toContain(
      'Studio 内置 Claude 只走按量 API、不读取本机订阅登录；接入本机或远端 CodexHost 后显示订阅余量',
    )
    expect(container.textContent).not.toContain('codexhost web')
    expect(container.textContent).not.toContain('没有额度窗口数据')
    expect(container.textContent).not.toContain('额度未知')

    const guideBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('接入指引 ↗'),
    )
    expect(guideBtn).toBeDefined()
    act(() => {
      guideBtn?.click()
    })
    expect(onManageHosts).toHaveBeenCalledOnce()
  })
})
