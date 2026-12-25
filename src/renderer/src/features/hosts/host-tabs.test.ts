// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
