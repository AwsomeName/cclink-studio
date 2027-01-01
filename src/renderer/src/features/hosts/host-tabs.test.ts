// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COLAB_HOST, COLAB_TITLE } from '@shared/colab-compute'
import { useColabView } from './colab-view'
import { useToastStore } from '../../components/common/Toast'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { hostScope } from '@shared/hosts'
import { belongsToWorkspace, useTabStore } from '../../stores/tab-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTerminalStore } from '../../stores/terminal-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { setWorkspaceStatePath } from '../../utils/workspace-state'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import {
  closeHostTerminals,
  countHostTerminals,
  openCurrentHostTerminal,
  openHostTerminal,
  restoreHostTerminals,
} from './host-terminals'
import { useHostsStore } from './hosts-store'
import { selectHost } from './navigation'

const root = '/CCLink Studio/主机'
const ref = { kind: 'local' as const, path: root }
const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const terminal = {
  terminatePty: vi.fn(async () => ({ success: true })),
  listSessions: vi.fn(async (): Promise<unknown[]> => []),
  recordLifecycleEvent: vi.fn(async () => ({ success: true })),
}
const state = () => useTabStore.getState()
const visible = () =>
  state()
    .tabs.filter((tab) => belongsToWorkspace(tab, root, state().tabScope))
    .map((tab) => tab.title)

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = { terminal }
  setWorkspaceStatePath(root)
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  useFixedSpacesStore.setState({
    spaces: { hosts: { workspacePath: root, projectId: 'p' } } as never,
  })
  useHostsStore.setState({
    selectedId: 'local',
    snapshot: {
      hosts: [
        { id: a, name: 'A' },
        { id: b, name: 'B' },
      ],
      sshpass: { available: true },
    } as never,
  })
  useTabStore.setState({ tabs: [], tabScope: undefined, activeTabId: null, selections: new Map() })
  useAppPageStore.setState({ page: 'workbench' })
})

describe('host Tabs', () => {
  it.each([0, 1, 2])(
    'keeps Colab under the same host scope and confirms close choice %s',
    async (response) => {
      const request = vi.fn(async () => ({
        ok: true,
        snapshot: { probe: 'ready', instances: [{ endpoint: 'ep1', name: 'test' }] },
      }))
      const showMessageBox = vi.fn(async () => ({ response }))
      Object.assign(window.cclinkStudio, { colab: { request }, dialog: { showMessageBox } })
      selectHost(COLAB_HOST, COLAB_TITLE)
      await openHostTerminal(COLAB_HOST, COLAB_TITLE, { name: 'test', endpoint: 'ep1' })
      const tab = state().getActiveTab()!
      expect(tab.terminal?.runtime.hostId).toBe('colab:ep1')
      selectHost(a, 'A')
      selectHost(COLAB_HOST, COLAB_TITLE)
      expect(state().activeTabId).toBe(tab.id)
      expect(await closeTabWithDraftPolicy(tab.id)).toBe(response !== 2)
      if (response === 2) {
        expect(state().getActiveTab()?.id).toBe(tab.id)
        expect(terminal.terminatePty).not.toHaveBeenCalled()
      }
      expect(showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          buttons: ['关闭并释放 GPU 实例（推荐）', '仅关闭终端（继续计费）', '取消'],
          defaultId: 0,
          cancelId: 2,
        }),
      )
      if (response === 0) expect(request).toHaveBeenCalledWith({ action: 'stop', endpoint: 'ep1' })
      else expect(request).toHaveBeenCalledTimes(1)
    },
  )
  it.each([0, 1, 2])(
    'allows a close decision %s even after an unsuccessful refresh',
    async (response) => {
      const snapshot = {
        probe: response === 1 ? 'PROBE_FAILED' : 'AUTH_REQUIRED',
        instances: [],
        diagnostic: 'offline',
      }
      const request = vi.fn(async () => ({ ok: false, error: 'release failed', snapshot }))
      const showMessageBox = vi.fn(async () => ({ response }))
      Object.assign(window.cclinkStudio, { colab: { request }, dialog: { showMessageBox } })
      selectHost(COLAB_HOST, COLAB_TITLE)
      await openHostTerminal(COLAB_HOST, COLAB_TITLE, { name: 'dev', endpoint: 'ep1' })
      const tab = state().getActiveTab()!
      useTabStore.setState({
        tabs: state().tabs.map((t) =>
          t.id === tab.id ? { ...t, terminal: { ...t.terminal!, status: 'running' } } : t,
        ),
      })
      expect(await closeTabWithDraftPolicy(tab.id)).toBe(response === 1)
      expect(useColabView.getState().snapshot).toBe(snapshot)
      expect(showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: expect.stringContaining('当前无法核实实例状态，可能仍在计费'),
        }),
      )
      expect(state().tabs.some((t) => t.id === tab.id)).toBe(response !== 1)
      expect(terminal.terminatePty).toHaveBeenCalledTimes(response === 1 ? 1 : 0)
      expect(request).toHaveBeenCalledTimes(response === 0 ? 2 : 1)
      if (response === 0)
        expect(useToastStore.getState()).toMatchObject({ type: 'error', message: 'release failed' })
    },
  )
  it.each(['rejected', 'stalled'])('offers close-only when the probe IPC is %s', async (mode) => {
    const request = vi.fn(() =>
      mode === 'rejected' ? Promise.reject(Error('offline')) : new Promise(() => {}),
    )
    const showMessageBox = vi.fn(async () => ({ response: 1 }))
    Object.assign(window.cclinkStudio, { colab: { request }, dialog: { showMessageBox } })
    selectHost(COLAB_HOST, COLAB_TITLE)
    await openHostTerminal(COLAB_HOST, COLAB_TITLE, { name: 'dev', endpoint: 'ep1' })
    vi.useFakeTimers()
    try {
      const close = closeTabWithDraftPolicy(state().getActiveTab()!.id)
      await vi.advanceTimersByTimeAsync(5000)
      expect(await close).toBe(true)
      expect(showMessageBox).toHaveBeenCalledOnce()
      expect(request).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
  it('shows only the selected host and keeps the other terminals and their selection', async () => {
    selectHost(a, 'A')
    await openCurrentHostTerminal()
    await openCurrentHostTerminal()
    expect(visible().sort()).toEqual(['A · SSH', 'A · SSH #2', 'A · 概览'].sort())
    const kept = state().getActiveTab()!
    expect(kept).toMatchObject({ title: 'A · SSH #2', tabScope: hostScope(a) })
    expect(kept.terminal?.runtime.hostId).toBe(a)

    selectHost(b, 'B')
    expect(visible()).toEqual(['B · 概览'])
    expect(countHostTerminals(state().tabs, {})).toEqual({ [a]: 2 })
    await openCurrentHostTerminal()
    expect(visible()).toContain('B · SSH')

    selectHost(a, 'A')
    expect(state().activeTabId).toBe(kept.id)
    expect(state().getActiveTab()?.terminal?.sessionId).toBe(kept.terminal?.sessionId)
    expect(terminal.terminatePty).not.toHaveBeenCalled()
    expect(useAppPageStore.getState().page).toBe('workbench')
  })

  it('survives switching to another project and back', async () => {
    selectHost(a, 'A')
    await openCurrentHostTerminal()
    const session = state().getActiveTab()!.terminal!.sessionId!
    useTerminalStore.getState().appendOutputLine({
      sessionId: session,
      kind: 'stdout',
      text: 'while away',
      timestamp: 1,
    })
    const other = { kind: 'local' as const, path: '/project' }
    setWorkspaceStatePath(other.path)
    useWorkspaceStore.setState({ activeWorkspaceRef: other })
    state().hydrateFromWorkspaceState(null, { workspaceRef: other })
    state().hydrateFromWorkspaceState({ tabs: [], activeTabId: null }, { workspaceRef: other })
    expect(state().tabScope).toBeUndefined()
    expect(state().tabs.filter((tab) => belongsToWorkspace(tab, other.path))).toHaveLength(1)

    setWorkspaceStatePath(root)
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    state().hydrateFromWorkspaceState({ tabs: [], activeTabId: null }, { workspaceRef: ref })
    selectHost(a, 'A')
    expect(state().getActiveTab()?.terminal?.sessionId).toBe(session)
    expect(visible()).toEqual(['A · 概览', 'A · SSH'])
    expect(useTerminalStore.getState().outputBySessionId[session]?.[0]?.text).toBe('while away')
  })

  it('refuses a host without SSH details and a request that arrives outside the hosts page', async () => {
    await expect(openHostTerminal('codexhost:x', 'X')).rejects.toThrow('没有 SSH 信息')
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/project' } })
    await expect(openHostTerminal(a, 'A')).rejects.toThrow('已离开主机页')
    expect(state().tabs).toEqual([])
  })

  it('counts running terminals only', async () => {
    selectHost(a, 'A')
    await openCurrentHostTerminal()
    const session = state().getActiveTab()!.terminal!.sessionId!
    expect(countHostTerminals(state().tabs, { [session]: 'exited' })).toEqual({})
  })

  it('ends one host only, and keeps the Tab when its process cannot be ended', async () => {
    selectHost(b, 'B')
    await openCurrentHostTerminal()
    selectHost(a, 'A')
    await openCurrentHostTerminal()
    const session = state().getActiveTab()!.terminal!.sessionId!
    terminal.terminatePty.mockResolvedValueOnce({ success: false, error: '拒绝' } as never)
    terminal.listSessions.mockResolvedValueOnce([{ sessionId: session, status: 'running' }])
    await expect(closeHostTerminals(a)).rejects.toThrow('拒绝')
    expect(visible()).toContain('A · SSH')
    await closeHostTerminals(a)
    expect(countHostTerminals(state().tabs, {})).toEqual({ [b]: 1 })
  })

  it('brings back Tabs of processes that outlived a window reload', async () => {
    const session = (sessionId: string, hostId: string | undefined, extra: object = {}) => ({
      sessionId,
      status: 'running',
      attachable: true,
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'local-shell',
        workspaceRef: ref,
        cwd: root,
        hostId,
      },
      ...extra,
    })
    terminal.listSessions.mockResolvedValue([
      session('one', a),
      session('ended', a, { status: 'exited' }),
      session('removed-host', '33333333-3333-4333-8333-333333333333'),
      session('mine', undefined),
    ])
    const names = { [a]: 'A', [b]: 'B', local: '本机' }
    await restoreHostTerminals(ref, names)
    await restoreHostTerminals(ref, names)
    expect(countHostTerminals(state().tabs, {})).toEqual({ [a]: 1, local: 1 })
    expect(state().tabScope).toBe(hostScope('local'))
    terminal.listSessions.mockResolvedValue([])
  })
})

it('asks once per instance on batch close and keeps a live PTY if GPU release fails', async () => {
  const request = vi.fn(async ({ action }: { action: string }) => ({
    ok: action !== 'stop',
    error: 'release failed',
    snapshot: { probe: 'ready', instances: [{ endpoint: 'ep1', name: 'dev' }] },
  }))
  const showMessageBox = vi.fn(async () => ({ response: 1 }))
  Object.assign(window.cclinkStudio, { colab: { request }, dialog: { showMessageBox } })
  selectHost(COLAB_HOST, COLAB_TITLE)
  const open = () => openHostTerminal(COLAB_HOST, COLAB_TITLE, { name: 'dev', endpoint: 'ep1' })
  await open()
  await open()
  await closeHostTerminals(COLAB_HOST)
  expect(showMessageBox).toHaveBeenCalledTimes(1)
  expect(state().tabs.filter((t) => t.type === 'terminal')).toHaveLength(0)
  await open()
  const tab = state().getActiveTab()!
  showMessageBox.mockResolvedValueOnce({ response: 0 })
  expect(await closeTabWithDraftPolicy(tab.id)).toBe(false)
  expect(state().getActiveTab()?.id).toBe(tab.id)
})
it('checks the current PTY after the close decision and avoids a second prompt on repeated close', async () => {
  const request = vi.fn(async () => ({
    ok: true,
    snapshot: { probe: 'ready', instances: [{ endpoint: 'ep1', name: 'dev' }] },
  }))
  selectHost(COLAB_HOST, COLAB_TITLE)
  await openHostTerminal(COLAB_HOST, COLAB_TITLE, { name: 'dev', endpoint: 'ep1' })
  const tab = state().getActiveTab()!
  function project(status: 'running' | 'exited') {
    useTabStore.setState({
      tabs: state().tabs.map((t) =>
        t.id === tab.id ? { ...t, terminal: { ...t.terminal!, status } } : t,
      ),
    })
  }
  project('running')
  const showMessageBox = vi.fn(async () => {
    project('exited')
    return { response: 0 }
  })
  Object.assign(window.cclinkStudio, { colab: { request }, dialog: { showMessageBox } })
  expect(
    await Promise.all([closeTabWithDraftPolicy(tab.id), closeTabWithDraftPolicy(tab.id)]),
  ).toEqual([true, false])
  expect(showMessageBox).toHaveBeenCalledTimes(1)
  expect(terminal.terminatePty).not.toHaveBeenCalled()
})
