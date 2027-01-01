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
import type { RemoteHostView } from './remote-hosts'
import * as hostViews from './remote-hosts'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useAgentHostStatusStore } from '../cclink-remote/cclink-agent-host-status'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { useRuntimeQuotaStore } from './runtime-quota-store'

const remote = { hosts: [] as RemoteHostView[] }

const NOW = Date.now()

function makeHost(id: string, overrides: Partial<RemoteHostView> = {}): RemoteHostView {
  return {
    id,
    name: `${id} 主机`,
    short: id,
    source: 'CodexHost',
    status: 'online',
    label: '在线',
    detail: '',
    checked: '刚刚',
    high: false,
    quotaFailed: false,
    stale: false,
    busy: false,
    runtimes: [],
    action: '刷新',
    disabled: false,
    run: vi.fn(),
    canRefresh: true,
    ...overrides,
  }
}

const click = (selector: string) =>
  act(() => document.body.querySelector<HTMLButtonElement>(selector)!.click())

function renderItem(): void {
  root ??= createRoot(container)
  act(() => root?.render(<QuotaStatusItem />))
}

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
const initialWorkspace = useWorkspaceStore.getState().activeWorkspaceRef
const activate = (activeWorkspaceRef: typeof initialWorkspace) =>
  act(() => useWorkspaceStore.setState({ activeWorkspaceRef }))
const quotaTrigger = '[data-status-item="runtime-quota"]'
const quotaText = () => document.body.querySelector(quotaTrigger)?.textContent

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

  remote.hosts = []
  vi.spyOn(hostViews, 'useRemoteHosts').mockImplementation(() => remote.hosts)
  initialStoreState = useRuntimeQuotaStore.getState()
  useRuntimeQuotaStore.setState({
    board: null,
    error: null,
    localError: null,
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
  useWorkspaceStore.setState({ activeWorkspaceRef: initialWorkspace })
  useRuntimeQuotaStore.setState(initialStoreState)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('QuotaStatusItem & QuotaPopover interactions', () => {
  it('uses one bare UUID for settings, loading, missing, and online host colors', () => {
    const endpointId = '11111111-1111-4111-8111-111111111111'
    const nodeId = 'codexhost:' + endpointId
    const color = (selector: string) =>
      container.querySelector<SVGElement>(selector + ' .remote-host-icon')?.style.color
    const violet = 'var(--remote-host-violet)'
    useRuntimeQuotaStore.setState({ board: makeBoard([makeNode(nodeId, [])]) })
    root = createRoot(container)
    act(() => root!.render(<CodexHostHostsPanel onOpenQuota={vi.fn()} />))
    expect(color('.cs-host-name')).toBe(violet)
    activate({
      kind: 'remote',
      transport: 'codexhost',
      endpointId,
      workspaceId: 'r',
      path: '/repo',
    })
    act(() => useRuntimeQuotaStore.setState({ board: null }))
    renderItem()
    expect(color('[data-host-missing]')).toBe(violet)
    expect(color('.rq-machine')).toBe(violet)
    act(() => useRuntimeQuotaStore.setState({ board: makeBoard([]) }))
    expect(color('[data-host-missing]')).toBe(violet)
    remote.hosts = [makeHost(nodeId), makeHost('cclink:' + endpointId, { source: 'CCLink' })]
    renderItem()
    expect(color('[data-host-id="' + nodeId + '"]')).toBe(violet)
    expect(container.querySelector('.rq-host-primary .rq-dot-online')).not.toBeNull()
    expect(container.querySelector('.rq-machine .rq-glyph-online')).not.toBeNull()
    click('[data-other-hosts-toggle]')
    expect(color('.rq-other-chip[data-host-id^="cclink:"]')).toBe('var(--remote-host-cyan)')
    expect(container.querySelector('[data-host-local] .remote-host-icon')).toBeNull()
  })

  it('右侧跟随工作空间，刷新、取消和迟到的读数均按主机隔离', async () => {
    vi.mocked(hostViews.useRemoteHosts).mockRestore()
    Object.assign(window.cclinkStudio, {
      studioPairing: async () => ({ state: { devices: [] } }),
      onStudioPairingDevicesChanged: () => () => {},
    })
    const projects = useOpenProjectsStore.getState()
    const sessions = useCodexHostSessionStore.getState()
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'a',
      workspaceId: 'p',
      path: '/p',
    } as const
    const other = { ...ref, endpointId: 'b' }
    const runtime = (used: number) => makeRuntime('codex', 'Codex', [makeWindow(used)])
    const board = (a: number) =>
      makeBoard([
        makeNode('local', [runtime(12)]),
        makeNode('codexhost:loop', [], { thisMachine: true }),
        makeNode('codexhost:a', [runtime(a)], { name: '书房' }),
        makeNode('codexhost:b', [runtime(43)], { name: '客厅' }),
      ])
    const cancel = vi.fn()
    try {
      useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [ref, other] })
      useCodexHostSessionStore.setState({ links: { a: 'online', b: 'online' } })
      useRuntimeQuotaStore.setState({ board: board(78), cancel })
      await act(async () => {
        renderItem()
      })
      const store = useRuntimeQuotaStore.getState()
      expect(quotaText()).toContain('12%')
      activate(ref)
      expect(quotaText()).toContain('书房')
      expect(quotaText()).toContain('78%')
      expect(quotaText()).not.toContain('12%')
      expect(store.refreshIfStale).not.toHaveBeenCalled()
      expect(store.refreshNodes).not.toHaveBeenCalled()
      click('.rq-refresh-btn')
      expect(store.refreshNodes).toHaveBeenCalledExactlyOnceWith(['codexhost:a'])
      act(() => useRuntimeQuotaStore.setState({ busy: new Set(['codexhost:a', 'this-machine']) }))
      click('.rq-refresh-btn')
      expect(cancel).toHaveBeenCalledExactlyOnceWith('codexhost:a')
      click(quotaTrigger)
      expect(document.body.querySelector('.rq-remote-host')?.textContent).toContain('78%')
      activate(other)
      act(() => useRuntimeQuotaStore.setState({ board: board(99), busy: new Set() }))
      expect(quotaText()).toContain('客厅')
      expect(quotaText()).toContain('43%')
      expect(quotaText()).not.toContain('99%')
      expect(document.body.querySelector('.rq-popover-body')?.textContent ?? '').not.toContain(
        '99%',
      )
      click('.rq-refresh-btn')
      expect(store.refreshNodes).toHaveBeenLastCalledWith(['codexhost:b'])
      expect(store.refreshThisMachine).not.toHaveBeenCalled()
      act(() => useCodexHostSessionStore.setState({ links: { b: 'offline' } }))
      expect(quotaText()).toContain('离线')
      expect(quotaText()).not.toContain('%')
      expect(document.querySelector<HTMLButtonElement>('.rq-refresh-btn')?.disabled).toBe(true)
      click(quotaTrigger)
      expect(document.body.querySelector('.rq-remote-host')?.textContent).toContain('上次 43%')
      expect(store.refreshNodes).toHaveBeenCalledTimes(2)
      activate({ ...ref, endpointId: 'loop' })
      expect(quotaText()).toContain('12%')
      click('.rq-refresh-btn')
      expect(store.refreshThisMachine).toHaveBeenCalledTimes(1)
      activate({ kind: 'local', path: '/p' })
      expect(quotaText()).toContain('12%')
    } finally {
      act(() => {
        root?.unmount()
        root = null
      })
      useOpenProjectsStore.setState(projects)
      useCodexHostSessionStore.setState(sessions)
    }
  })

  it('切换详情不改变项目归属，主机缺失、无额度和旧读数都不回退到本机', () => {
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'a',
      endpointName: '书房',
      workspaceId: 'p',
      path: '/p',
    } as const
    const local = makeNode('local', [makeRuntime('codex', 'Codex', [makeWindow(12)])])
    const host = makeHost('codexhost:a', {
      name: '书房',
      short: '书房',
      runtimes: [makeRuntime('codex', 'Codex', [makeWindow(97)])],
    })
    useRuntimeQuotaStore.setState({ board: makeBoard([local]), localError: '本机检查超时' })
    activate(ref)
    renderItem()
    expect(quotaText()).toContain('未找到主机')
    expect(quotaText()).not.toContain('%')
    click(quotaTrigger)
    click('[data-switch-machine="local"]')
    expect(document.querySelector('.rq-popover-body')?.textContent).toContain('12%')
    expect(quotaText()).not.toContain('12%')
    remote.hosts = [
      host,
      makeHost('cclink:a', {
        short: '书房·2',
        source: 'CCLink',
        manage: true,
        canRefresh: false,
      }),
    ]
    renderItem()
    click('[data-switch-machine="project"]')
    expect(quotaText()).toContain('97%')
    expect(document.querySelector(quotaTrigger)?.getAttribute('title')).not.toContain(
      '本机检查超时',
    )
    click('[data-switch-machine="overview"]')
    click('[data-open-host="cclink:a"]')
    expect(document.querySelector('.rq-remote-host')).toBeNull()
    expect(quotaText()).toContain('97%')
    activate({ ...ref, transport: 'cclink' })
    expect(document.querySelector('.rq-popover-body')).toBeNull()
    expect(quotaText()).toContain('书房·2')
    expect(quotaText()).toContain('暂无额度')
    expect(document.querySelector(quotaTrigger)?.getAttribute('aria-label')).toContain('暂无额度')
    expect(quotaText()).not.toContain('%')
    expect(document.querySelector<HTMLButtonElement>('.rq-refresh-btn')?.disabled).toBe(true)
    remote.hosts = [{ ...host, stale: true }]
    activate(ref)
    expect(quotaText()).toContain('已过期')
    expect(quotaText()).not.toContain('%')
    remote.hosts = [{ ...host, stale: true, quotaFailed: true }]
    renderItem()
    expect(quotaText()).toContain('刷新失败')
    expect(quotaText()).not.toContain('%')
    expect(host.run).not.toHaveBeenCalled()
  })

  it('主机仅核验过连通、从未读过额度时显示未检查，并只自动读取一次', () => {
    const show = (node: ComputeSlotNode, link: 'online' | 'checked' = 'online') => {
      remote.hosts = [{ ...hostViews.quotaHost(node, undefined, NOW, 0, false), status: link }]
      act(() => useRuntimeQuotaStore.setState({ board: makeBoard([node]) }))
      renderItem()
    }
    const unread = makeNode('codexhost:a', [], { observedAt: null })
    activate({
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'a',
      workspaceId: 'p',
      path: '/p',
    })
    const { refreshIfStale } = useRuntimeQuotaStore.getState()
    show(unread, 'checked')
    expect(refreshIfStale).not.toHaveBeenCalled()
    show(unread)
    expect(quotaText()).toContain('未检查')
    expect(quotaText()).not.toContain('暂无额度')
    // Route verification keeps moving `probedAt`; that must not trigger more reads.
    show({ ...unread, probedAt: NOW + 30_000 })
    expect(refreshIfStale).toHaveBeenCalledExactlyOnceWith({ nodeId: 'codexhost:a' })
    show(makeNode('codexhost:a', [makeRuntime('codex', 'Codex', [makeWindow(47)])]))
    expect(quotaText()).toContain('47%')
    show(makeNode('codexhost:a', []))
    expect(quotaText()).toContain('暂无额度')
    expect(refreshIfStale).toHaveBeenCalledTimes(1)
  })

  it('在读取中打开详情，快照到达后原位显示该机且不自动探测', () => {
    activate({
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'a',
      workspaceId: 'p',
      path: '/p',
    })
    renderItem()
    click(quotaTrigger)
    expect(document.querySelector('.rq-popover-body')?.textContent).toContain('读取中')
    const runtimes = [makeRuntime('codex', 'Codex', [makeWindow(47)])]
    remote.hosts = [makeHost('codexhost:a', { runtimes })]
    act(() =>
      useRuntimeQuotaStore.setState({ board: makeBoard([makeNode('codexhost:a', runtimes)]) }),
    )
    expect(document.querySelector('.rq-remote-host')?.textContent).toContain('已用 47%')
    expect(useRuntimeQuotaStore.getState().refreshIfStale).not.toHaveBeenCalled()
    click(quotaTrigger)
    click(quotaTrigger)
    expect(useRuntimeQuotaStore.getState().refreshIfStale).toHaveBeenCalledExactlyOnceWith({
      nodeId: 'codexhost:a',
    })
  })

  it('部分运行时失败时保留其余有效读数，旧读数只在详情标注上次；全部失败才显示刷新失败', () => {
    const failed = makeRuntime('claude-code', 'Claude Code', [makeWindow(88, { retained: true })], {
      status: 'probe-failed',
    })
    const view = (runtimes: ComputeSlotRuntime[]) =>
      hostViews.quotaHost(makeNode('codexhost:a', runtimes), undefined, NOW, 0, false)
    remote.hosts = [view([makeRuntime('codex', 'Codex', [makeWindow(43)]), failed])]
    activate({
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'a',
      workspaceId: 'p',
      path: '/p',
    })
    renderItem()
    const trigger = () => document.querySelector(quotaTrigger)!
    expect(quotaText()).toContain('43%')
    expect(quotaText()).not.toContain('88%')
    expect(trigger().querySelector('.rq-warn-mark')).not.toBeNull()
    expect(trigger().getAttribute('aria-label')).toContain('部分额度刷新失败')
    click(quotaTrigger)
    const detail = document.querySelector('.rq-popover-body')?.textContent
    expect(detail).toContain('已用 43%')
    expect(detail).toContain('上次 88%')

    remote.hosts = [view([failed])]
    renderItem()
    expect(quotaText()).toContain('刷新失败')
    expect(quotaText()).not.toContain('%')
    remote.hosts = [
      makeHost('codexhost:a', {
        quotaFailed: true,
        runtimes: [makeRuntime('codex', 'Codex', [], { status: 'probe-failed' })],
      }),
    ]
    renderItem()
    expect(quotaText()).toContain('刷新失败')
  })

  it('取消全量刷新中的本机探测后重新刷新，不会被上一次取消中断', () => {
    const cancel = vi.fn()
    const nodes = (
      local: ComputeSlotNode['status'],
      loop: ComputeSlotNode['status'],
    ): ComputeSlotBoard =>
      makeBoard([
        makeNode('local', [], { status: local }),
        makeNode('codexhost:loop', [], { thisMachine: true, status: loop }),
      ])
    useRuntimeQuotaStore.setState({
      board: nodes('probing', 'online'),
      busy: new Set(['*']),
      cancel,
    })
    activate({ kind: 'local', path: '/p' })
    renderItem()
    click('.rq-refresh-btn')
    expect(cancel).toHaveBeenCalledExactlyOnceWith('local')
    act(() => useRuntimeQuotaStore.setState({ board: nodes('online', 'online') }))
    click('.rq-refresh-btn')
    expect(useRuntimeQuotaStore.getState().refreshThisMachine).toHaveBeenCalledTimes(1)
    act(() =>
      useRuntimeQuotaStore.setState({
        board: nodes('online', 'probing'),
        busy: new Set(['*', 'this-machine']),
      }),
    )
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('跟随真实状态仓库并隔离同名来源、回环、入站共享和退出账号', async () => {
    vi.mocked(hostViews.useRemoteHosts).mockRestore()
    const projects = useOpenProjectsStore.getState()
    const sessions = useCodexHostSessionStore.getState()
    const cloud = useCclinkStore.getState()
    const agent = useAgentHostStatusStore.getState()
    const refreshServers = vi.fn()
    let notify = () => {}
    const device = { name: 'Studio', root: '/', online: true, ai: 'off', remember: true }
    const studioPairing = vi.fn().mockResolvedValue({
      state: {
        devices: [
          { ...device, id: 'far', incoming: false },
          { ...device, id: 'guest', incoming: true },
        ],
      },
    })
    Object.assign(window.cclinkStudio, {
      studioPairing,
      onStudioPairingDevicesChanged: (cb: () => void) => {
        notify = cb
        return () => {}
      },
    })
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'far',
      workspaceId: 'p',
      path: '/work',
    } as const
    const runtime = makeRuntime('codex', 'Codex', [makeWindow(95)])
    try {
      useRuntimeQuotaStore.setState({
        board: makeBoard([
          makeNode('local', []),
          makeNode('codexhost:near', [], { thisMachine: true }),
          makeNode('codexhost:far', [runtime], { name: 'Studio' }),
        ]),
      })
      useOpenProjectsStore.setState({
        openRemoteWorkspaceRefs: [ref, { ...ref, workspaceId: 'b' }],
      })
      useCodexHostSessionStore.setState({ links: { far: 'online' } })
      useAgentHostStatusStore.setState({
        status: {
          agentId: 'self',
          enabled: false,
          supported: true,
          version: null,
          detail: null,
          pendingVersion: null,
          lastCheckedAt: null,
          updateError: null,
          pairing: false,
          phase: 'disabled',
        },
      })
      useCclinkStore.setState({
        session: { loggedIn: true, user: null },
        realtime: { ...cloud.realtime, state: 'online' },
        serversCheckedAt: Date.now(),
        serversStale: false,
        servers: ['self', 'far'].map((id) => ({
          id,
          name: 'Studio',
          hostname: 'Studio',
          os: 'darwin',
          status: 'online' as const,
          agentVersion: '1',
          lastSeen: NOW,
          workspaces: [],
        })),
        refreshServers,
      })
      await act(async () => {
        renderItem()
      })
      // 本机项目下默认只显本机主胶囊，其他主机缩略为状态点簇，点击后原地展开。
      expect(container.querySelector('[data-host-local]')?.textContent).toContain('本机')
      expect(container.querySelectorAll('[data-host-id]')).toHaveLength(0)
      click('[data-other-hosts-toggle]')
      const chips = () => Array.from(container.querySelectorAll<HTMLElement>('[data-host-id]'))
      expect(chips().map((c) => c.dataset.hostId)).toEqual([
        'codexhost:far',
        'cclink:far',
        'lan:far',
      ])
      expect(chips().map((c) => c.querySelector('.rq-chip-name')?.textContent)).toEqual([
        'Studio',
        'Studio·2',
        'Studio·3',
      ])
      expect(
        chips().every(
          (c) =>
            !c.textContent?.includes('在线') && c.querySelector('.rq-dot-online, .rq-dot-high'),
        ),
      ).toBe(true)
      click('[data-host-overview]')
      click('[data-refresh-remote]')
      expect(useRuntimeQuotaStore.getState().refreshNodes).toHaveBeenCalledExactlyOnceWith([
        'codexhost:far',
      ])
      click('[data-open-host="codexhost:far"]')
      act(() => useCodexHostSessionStore.setState({ links: { far: 'offline' } }))
      expect(chips()[0].classList.contains('rq-chip-offline')).toBe(true)
      expect(document.body.querySelector('.rq-card')?.textContent).toContain('上次 95%')
      expect(document.body.querySelector('.rq-card')?.textContent).not.toContain('可用')
      click('[data-host-id="lan:far"]')
      expect(document.body.querySelector('.rq-remote-host')).toBeNull()
      act(() =>
        useCodexHostSessionStore.setState({
          links: { far: 'online' },
          interruptedAt: { far: NOW + 1 },
        }),
      )
      expect(document.body.querySelector('.rq-notice')?.textContent).toContain('仅共享')
      act(() => useCclinkStore.setState({ serversCheckedAt: NOW - 90_000 }))
      const cclinkChip = () => container.querySelector<HTMLElement>('[data-host-id="cclink:far"]')!
      expect(cclinkChip().textContent).toContain('待核实')
      expect(cclinkChip().querySelector('.rq-dot-online')).toBeNull()
      act(() => useCclinkStore.setState({ serversCheckedAt: NOW, serversStale: true }))
      expect(cclinkChip().title).toContain('待核实')
      act(() => useCclinkStore.setState({ session: { loggedIn: false, user: null } }))
      studioPairing.mockResolvedValue({ state: { devices: [] } })
      await act(async () => notify())
      expect(chips().map((c) => c.dataset.hostId)).toEqual(['codexhost:far'])
      expect(document.body.querySelector('.rq-popover-body')).toBeNull()
      act(() => useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [] }))
      expect(chips()[0].textContent).toContain('待核实')
      const autoRefresh = vi.mocked(useRuntimeQuotaStore.getState().refreshIfStale)
      autoRefresh.mockClear()
      click('[data-host-id="codexhost:far"]')
      expect(autoRefresh).not.toHaveBeenCalled()
      expect(document.body.querySelector('.rq-card')?.textContent).toContain('上次 95%')
      click('[data-host-action]')
      expect(useRuntimeQuotaStore.getState().refreshNodes).toHaveBeenLastCalledWith([
        'codexhost:far',
      ])
      expect(refreshServers).not.toHaveBeenCalled()
      expect(studioPairing.mock.calls).toEqual([[{ action: 'status' }], [{ action: 'status' }]])
    } finally {
      act(() => {
        root?.unmount()
        root = null
      })
      useCodexHostSessionStore.setState(sessions)
      useOpenProjectsStore.setState(projects)
      useCclinkStore.setState(cloud)
      useAgentHostStatusStore.setState(agent)
    }
  })

  it('打开远端仅按需刷新该机，只显示该机窗口并区分上次记录', () => {
    const local = makeNode('local', [makeRuntime('claude-local', '本机 Claude', [makeWindow(15)])])
    useRuntimeQuotaStore.setState({ board: makeBoard([local]) })
    const runtimes = [makeRuntime('claude-code', 'Claude Code', [makeWindow(58)])]
    remote.hosts = [makeHost('codexhost:air', { runtimes })]
    renderItem()
    click('[data-other-hosts-toggle]')
    click('[data-host-id="codexhost:air"]')
    const store = useRuntimeQuotaStore.getState()
    expect(store.refreshIfStale).toHaveBeenCalledExactlyOnceWith({ nodeId: 'codexhost:air' })
    const card = () => document.body.querySelector('.rq-remote-host .rq-card')?.textContent
    expect(card()).toContain('已用 58%')
    expect(document.body.querySelector('.rq-popover-body')?.textContent).not.toContain('15%')

    remote.hosts = [makeHost('codexhost:air', { runtimes, status: 'offline', label: '已断联' })]
    renderItem()
    expect(card()).toContain('上次 58%')
    expect(store.refreshIfStale).toHaveBeenCalledTimes(1)
  })

  it('未检查或断联的主机打开时不自动检查或重连，动作只作用于该机', () => {
    const offline = makeHost('a', { status: 'offline', action: '重连', canRefresh: false })
    const unchecked = makeHost('b', { status: 'unchecked', action: '检查' })
    remote.hosts = [offline, unchecked]
    renderItem()
    click('[data-other-hosts-toggle]')
    click('[data-host-id="a"]')
    click('[data-host-id="b"]')
    expect(useRuntimeQuotaStore.getState().refreshIfStale).not.toHaveBeenCalled()
    expect(offline.run).not.toHaveBeenCalled()
    click('[data-host-action]')
    expect(unchecked.run).toHaveBeenCalledTimes(1)
    expect(offline.run).not.toHaveBeenCalled()

    // 状态变化不切换当前主机；主机移除后面板关闭。
    remote.hosts = [offline, { ...unchecked, status: 'online' }]
    renderItem()
    expect(document.body.querySelector('.rq-popover-body')?.getAttribute('aria-label')).toContain(
      'b 主机',
    )
    expect(useRuntimeQuotaStore.getState().refreshIfStale).not.toHaveBeenCalled()
    remote.hosts = [offline]
    renderItem()
    expect(document.body.querySelector('.rq-popover-body')).toBeNull()
  })

  it('批量刷新只调用可刷新且空闲的远程主机，本机刷新只作用于本机', () => {
    const ready = makeHost('a')
    const busy = makeHost('b', { busy: true })
    const unmanaged = makeHost('c', { canRefresh: false })
    remote.hosts = [ready, busy, unmanaged]
    renderItem()
    click('[aria-label="刷新本机运行时额度"]')
    expect(useRuntimeQuotaStore.getState().refreshThisMachine).toHaveBeenCalledTimes(1)
    expect(ready.run).not.toHaveBeenCalled()

    click('[data-other-hosts-toggle]')
    click('[data-host-overview]')
    click('[data-refresh-remote]')
    expect(ready.run).toHaveBeenCalledTimes(1)
    expect(busy.run).not.toHaveBeenCalled()
    expect(unmanaged.run).not.toHaveBeenCalled()
    expect(useRuntimeQuotaStore.getState().refreshAll).not.toHaveBeenCalled()

    click('[data-open-host="c"]')
    expect(document.body.querySelector('.rq-popover-body')?.getAttribute('aria-label')).toContain(
      'c 主机',
    )
  })

  it('主位只显示当前项目主机，其他主机缩略为状态点且可点击展开与收起；无配对时不显示', () => {
    renderItem()
    expect(container.querySelector('.rq-hosts')?.childElementCount).toBe(0)

    remote.hosts = [
      makeHost('codexhost:a', { short: '主机A' }),
      makeHost('codexhost:b', { short: '主机B', high: true }),
      makeHost('codexhost:c', { short: '主机C', status: 'offline', label: '已断联' }),
      makeHost('codexhost:d', { short: '主机D' }),
    ]
    renderItem()
    // 本机项目：主胶囊是本机，其他 4 台折叠为 3 个状态点 + "+1"，且断联点置前并触发红框告警。
    expect(container.querySelector('.rq-host-primary')?.textContent).toContain('本机')
    const toggle = container.querySelector<HTMLButtonElement>('[data-other-hosts-toggle]')!
    expect(toggle.classList.contains('rq-other-dots-alert')).toBe(true)
    expect(toggle.querySelectorAll('.rq-dot')).toHaveLength(3)
    expect(toggle.querySelector('.rq-dot')?.classList.contains('rq-dot-offline')).toBe(true)
    expect(toggle.querySelector('.rq-dot-extra')?.textContent).toBe('+1')

    // 点击点簇原地展开，点击收起按钮关闭。
    click('[data-other-hosts-toggle]')
    const expandedIds = Array.from(
      container.querySelectorAll<HTMLElement>('.rq-other-drawer [data-host-id]'),
    ).map((element) => element.dataset.hostId)
    expect(expandedIds).toEqual(['codexhost:c', 'codexhost:b', 'codexhost:a', 'codexhost:d'])
    click('[data-other-hosts-collapse]')
    expect(container.querySelector('.rq-other-drawer')).toBeNull()
    expect(container.querySelector('[data-other-hosts-toggle]')).not.toBeNull()

    // 切换到远程项目主机 B：主胶囊直接显示主机 B，其他主机抽屉含本机且不再重复主机 B。
    activate({
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'b',
      endpointName: '主机B',
      workspaceId: 'p',
      path: '/p',
    })
    expect(container.querySelector('.rq-host-primary')?.getAttribute('data-host-id')).toBe(
      'codexhost:b',
    )
    click('[data-other-hosts-toggle]')
    const remoteDrawerIds = Array.from(
      container.querySelectorAll<HTMLElement>('.rq-other-drawer [data-host-id]'),
    ).map((element) => element.dataset.hostId)
    expect(remoteDrawerIds).not.toContain('codexhost:b')
    expect(container.querySelector('.rq-other-drawer [data-host-local]')).not.toBeNull()
  })

  it('本机面板只含本机信息，并挂载到状态栏的本机插槽', () => {
    const slot = document.createElement('div')
    slot.id = 'status-local-quota'
    document.body.appendChild(slot)
    useRuntimeQuotaStore.setState({
      board: makeBoard([
        makeNode('local', [makeRuntime('codex', 'Codex', [makeWindow(10)])]),
        makeNode('codexhost:mac', [makeRuntime('codex', 'Codex', [makeWindow(97)])]),
      ]),
    })
    renderItem()
    const trigger = slot.querySelector<HTMLButtonElement>('[data-status-item="runtime-quota"]')!
    expect(trigger.title).not.toContain('远端')
    act(() => trigger.click())
    const body = document.body.querySelector('.rq-popover-body')!
    expect(body.querySelector('strong')?.textContent).toContain('本机')
    expect(body.textContent).not.toContain('97%')
    act(() => root?.unmount())
    root = null
    slot.remove()
  })

  it('远端 agy 多账号的同名池各自展示账号、用量及状态', () => {
    const agy = makeRuntime('antigravity', 'Antigravity', [])
    agy.accounts = [100, 12].map((used, index) => ({
      ...agy.accounts[0],
      accountId: String(index),
      displayLabel: '账号' + index,
      windows: [makeWindow(used, { scope: 'Claude and GPT models', windowId: 'shared:5h' })],
    }))
    const host = makeNode('codexhost:a', [agy])
    remote.hosts = [makeHost(host.nodeId, { runtimes: [agy] })]
    useRuntimeQuotaStore.setState({ board: makeBoard([host]) })
    activate({
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'a',
      workspaceId: 'p',
      path: '/p',
    })
    renderItem()
    click(quotaTrigger)
    const cards = Array.from(document.querySelectorAll('.rq-remote-host .rq-card'))
    expect(
      cards.map((card) => [
        card.querySelector('.rq-ellipsis')?.textContent,
        card.querySelector('.rq-pill')?.textContent,
        card.querySelector('.rq-window-used')?.textContent,
      ]),
    ).toEqual([
      ['账号0', '已耗尽', '已用 100%'],
      ['账号1', '可用', '已用 12%'],
    ])
  })

  it('agy 完整看板与浮窗共用模型池及周期顺序，未返回重置时间时不推断未使用', () => {
    const agy = makeRuntime('antigravity', 'Antigravity', [
      makeWindow(0, { scope: 'Claude and GPT models', periodType: 'weekly', resetsAt: null }),
      makeWindow(30, { scope: 'Gemini Models', periodType: 'weekly' }),
      makeWindow(1, { scope: 'Claude and GPT models', resetsAt: null }),
      makeWindow(4, { scope: 'Gemini Models' }),
    ])
    useRuntimeQuotaStore.setState({ board: makeBoard([makeNode('local', [agy])]) })
    root = createRoot(container)
    act(() => root?.render(<ComputeSlotsSettings />))
    const rows = Array.from(container.querySelectorAll('.cs-window'))
    expect(rows.map((row) => row.querySelector('.cs-window-label')?.textContent)).toEqual([
      'Gemini 模型池 · 5 小时',
      'Gemini 模型池 · 每周',
      'Claude / GPT 共用池 · 5 小时',
      'Claude / GPT 共用池 · 每周',
    ])
    for (const row of rows.slice(2)) {
      expect(row.textContent).toContain('未提供')
      expect(row.textContent).not.toContain('首次调用')
    }
  })

  it('agy 双池：Gemini 在前、共用池在后，局部用尽只标该池，说明可点击查看', () => {
    const agy = makeRuntime('antigravity', 'Antigravity（agy）', [
      makeWindow(36, {
        scope: 'Claude and GPT models',
        label: 'Claude and GPT models · 每周',
        periodType: 'weekly',
        resetsAt: null,
      }),
      makeWindow(100, {
        scope: 'Claude and GPT models',
        label: 'Claude and GPT models · 5 小时',
        periodType: 'five_hour',
        resetsAt: null,
      }),
      makeWindow(20, {
        scope: 'Gemini Models',
        label: 'Gemini Models · 每周',
        periodType: 'weekly',
      }),
    ])
    useRuntimeQuotaStore.setState({
      board: makeBoard([makeNode('local', [agy])]),
      candidate: { origin: 'http://127.0.0.1:4400', version: '0.35.1', existingNodeId: null },
    })
    root = createRoot(container)
    act(() => {
      root?.render(<QuotaStatusItem />)
    })
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-status-item="runtime-quota"]')?.click()
    })
    const popover = document.body.querySelector<HTMLDivElement>('.rq-popover-body')!
    const groups = Array.from(popover.querySelectorAll('.rq-window-group')).map(
      (el) => el.textContent,
    )
    expect(groups).toEqual(['Gemini 模型池', 'Claude / GPT 共用池已用尽'])
    const labels = Array.from(popover.querySelectorAll('.rq-window-label')).map(
      (el) => el.textContent,
    )
    expect(labels).toEqual(['一周', '5h', '一周'])
    expect(popover.querySelector('.rq-card-level-exhausted')).toBeNull()
    const missing = Array.from(popover.querySelectorAll('.rq-window-reset')).filter(
      (el) => el.textContent === '未提供',
    )
    expect(missing).toHaveLength(2)
    expect(missing[0].getAttribute('title')).toBe('agy 未提供这个周期的重置时间。')

    const info = popover.querySelector<HTMLButtonElement>('.rq-pool-info')!
    expect(document.body.textContent).not.toContain('与独立的 Claude Code、Codex 订阅分开计算')
    act(() => {
      info.click()
    })
    expect(document.body.textContent).toContain(
      'Claude 和 GPT 共用 agy 的这份额度，与独立的 Claude Code、Codex 订阅分开计算。',
    )
    act(() => {
      info.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(document.body.textContent).not.toContain('与独立的 Claude Code、Codex 订阅分开计算')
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
