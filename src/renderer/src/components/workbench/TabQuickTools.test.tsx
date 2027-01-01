// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, remoteHostKey } from '@shared/workspace-ref'
import { createTabCommands } from '../../bootstrap/commands/tab-commands'
import { useCommandStore } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { resolveDesktopEntry } from '../../features/remote-desktop/desktop-entry'
import {
  useDesktopSessionStore,
  type DesktopSessionView,
} from '../../features/remote-desktop/desktop-session-store'
import { useDesktopKeepAliveStore } from '../../features/remote-desktop/desktop-keep-alive'
import { TabQuickTools } from './TabQuickTools'
import { useHostsStore } from '../../features/hosts/hosts-store'
import { HostTabActions } from '../../features/hosts/HostTabActions'
import * as navigation from '../../features/hosts/navigation'
import * as desktop from '../../features/remote-desktop/open-host-desktop'
import type { Tab } from '../../types'
import { setWorkspaceStateRef, setWorkspaceStateKey } from '../../utils/workspace-state'
const ref = remoteWorkspaceRef(
  { endpointId: 'mac', workspaceId: 'repo', path: '/repo' },
  'codexhost',
)
const local = { kind: 'local' as const, path: '/hosts' }
const hostKey = remoteHostKey(ref)
const tab: Tab = {
  type: 'remote-desktop',
  id: 'desk',
  workspaceRef: ref,
  title: 'Mac',
  icon: '',
  desktopTarget: { hostKey },
}
const actions = {
  onNewBrowser: vi.fn(),
  onNewTerminal: vi.fn(),
  onNewDocument: vi.fn(),
  onOpenLocalFile: vi.fn(),
  onBrowseLocalFolder: vi.fn(),
}
const focus = vi.fn()
let host: HTMLElement
let root: ReturnType<typeof createRoot>
const button = (cls: string) => host.querySelector<HTMLButtonElement>(cls)!
const render = (type: Tab['type'] = 'editor') =>
  act(async () =>
    root.render(
      <TabQuickTools
        project={actions}
        entry={resolveDesktopEntry(ref)}
        onFocusGroup={focus}
        activeTabType={type}
      />,
    ),
  )
const status = (pty: boolean) =>
  ({
    state: 'online',
    capabilities: { shell: { pty, unavailableReason: 'Relay 不提供 PTY' } },
  }) as never
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    f()
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('cclinkStudio', {
    remoteDesktop: { hostTarget: vi.fn().mockResolvedValue({ device: null, hostKeys: [hostKey] }) },
  })
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, remoteStatus: status(true) })
  setWorkspaceStateRef(ref)
  useTabStore.setState({ tabs: [], activeTabId: null, tabScope: undefined })
  useCommandStore.setState({ commands: createTabCommands() })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setWorkspaceStateKey(null)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useDesktopSessionStore.setState({ sessions: {} })
  useDesktopKeepAliveStore.setState({ parked: {} })
  useHostsStore.setState(useHostsStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
it('orders four named icons, updates Relay availability and focuses the group before creation', async () => {
  useWorkspaceStore.setState({ remoteStatus: status(false) })
  await render()
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
    '新建网页',
    '新建远程终端',
    expect.stringContaining('mac'),
    '更多',
  ])
  const terminal = button('.tab-new-terminal')
  expect(terminal.disabled).toBe(true)
  expect(terminal.parentElement?.title).toBe('Relay 不提供 PTY')
  expect(terminal.getAttribute('aria-description')).toBe(terminal.parentElement?.title)
  act(() => useWorkspaceStore.setState({ remoteStatus: status(true) }))
  expect(button('.tab-new-terminal').disabled).toBe(false)
  act(() => {
    button('.tab-new-browser').click()
    button('.tab-new-terminal').click()
  })
  expect(focus.mock.invocationCallOrder[0]).toBeLessThan(
    actions.onNewBrowser.mock.invocationCallOrder[0],
  )
  expect(focus.mock.invocationCallOrder[1]).toBeLessThan(
    actions.onNewTerminal.mock.invocationCallOrder[0],
  )
})
it.each([
  ['browser', 'terminal', 0],
  ['editor', 'terminal', 1],
  ['editor', 'markdown', 2],
] as const)('routes command T for %s with %s preference', async (type, setting, index) => {
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, macNewTabTarget: setting } }))
  await render(type)
  await act(async () => button('.tab-more-button').click())
  const labels = [
    button('.tab-new-browser').title,
    button('.tab-new-terminal').title,
    document.querySelector('[role=menuitem]')!.textContent!,
  ]
  expect(labels.map((text) => text.includes('⌘T'))).toEqual(labels.map((_, i) => i === index))
})
it('projects idle, pending, connected, interrupted and parked sessions, then opens the same host as the command', async () => {
  await render()
  const launch = button('.remote-desktop-launch')
  expect(launch.querySelector('.remote-desktop-dot')).toBeNull()
  await act(async () => launch.click())
  expect(useTabStore.getState().getActiveTab()?.desktopTarget?.hostKey).toBe(hostKey)
  await act(async () => {
    await useCommandStore.getState().executeCommand('desktop.newTab', { source: 'palette' })
  })
  expect(useTabStore.getState().tabs).toHaveLength(1)
  for (const [phase, dot] of [
    ['connecting', 'pending'],
    ['connected', 'connected'],
    ['ended', 'interrupted'],
  ] as const) {
    await act(async () => {
      useTabStore.setState({ tabs: [tab] })
      useDesktopSessionStore
        .getState()
        .publish(tab.id, { phase, interrupted: phase === 'ended' } as DesktopSessionView)
    })
    expect(launch.querySelector('.remote-desktop-dot.' + dot)).toBeTruthy()
  }
  const other = {
    ...tab,
    id: 'other',
    workspaceRef: { ...ref, workspaceId: 'two', path: '/two', label: 'Two' },
  }
  await act(async () => {
    useDesktopKeepAliveStore.setState({ parked: { other } })
    useDesktopSessionStore
      .getState()
      .publish(other.id, { phase: 'connected' } as DesktopSessionView)
  })
  expect(launch.querySelector('.remote-desktop-dot.parked')).toBeTruthy()
  expect(launch.title).toContain('项目「Two」')
})
it('renders three host icons and switches to only running terminals and parked host desktops', async () => {
  useWorkspaceStore.setState({ activeWorkspaceRef: local })
  setWorkspaceStateRef(local)
  useHostsStore.setState({
    collab: {
      machines: [{ id: 'mac', name: 'Mac', originKind: 'lan' }],
      shares: [],
      probes: {},
      error: null,
    },
  })
  const desk = { ...tab, workspaceRef: local, tabScope: 'host:other' }
  const terminal = {
    ...desk,
    id: 'term',
    type: 'terminal' as const,
    title: 'SSH',
    terminal: { status: 'running', sessionId: 's' } as never,
  }
  useTabStore.setState({
    tabs: [desk, terminal, { ...terminal, id: 'ended', terminal: { status: 'exited' } as never }],
    tabScope: 'host:codexhost:mac',
  })
  useDesktopKeepAliveStore.setState({
    parked: { desk, hub: { ...desk, id: 'hub', tabScope: 'hub:sales' } },
  })
  const select = vi.spyOn(navigation, 'selectHost')
  const back = vi.spyOn(desktop, 'returnToSession').mockResolvedValue()
  await act(async () =>
    root.render(<HostTabActions hostId="codexhost:mac" onNewTerminal={vi.fn()} />),
  )
  expect(host.querySelectorAll('.tab-quick-tools button')).toHaveLength(3)
  expect(host.querySelector('.tab-background-dot')).toBeTruthy()
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')]
  await act(async () => button('.tab-more-button').click())
  expect(items()).toHaveLength(3)
  expect(items()[2].getAttribute('aria-label')).toBe('other · 远程桌面')
  await act(async () => items()[2].click())
  expect(back).toHaveBeenCalledWith(desk)
  act(() =>
    useDesktopKeepAliveStore.setState({
      parked: { desk, second: { ...desk, id: 'second', title: 'Laptop' } },
    }),
  )
  await act(async () => button('.tab-more-button').click())
  expect(items()[3].getAttribute('aria-label')).toBe('other · 远程桌面 · Laptop')
  await act(async () => items()[1].click())
  expect(select).toHaveBeenCalledWith('other', 'other')
  expect(useTabStore.getState().activeTabId).toBe('term')
})

it('moves both actions into the menu with the same shortcuts, availability and handler', async () => {
  useWorkspaceStore.setState({ remoteStatus: status(false) })
  await act(async () =>
    root.render(
      <TabQuickTools
        collapsed
        entry={resolveDesktopEntry(ref)}
        project={actions}
        activeTabType="browser"
        onFocusGroup={focus}
      />,
    ),
  )
  expect(host.querySelectorAll('button')).toHaveLength(2)
  await act(async () => button('.tab-more-button').click())
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')]
  expect(items[0].textContent).toContain('新建网页')
  expect(items[0].textContent).toContain('⌘T')
  expect(items[1].textContent).toContain('新建终端')
  expect(items[1].disabled).toBe(true)
  expect(items[1].title).toContain('Relay')
  act(() => useWorkspaceStore.setState({ remoteStatus: status(true) }))
  expect(items[1].disabled).toBe(false)
  act(() => items[1].click())
  expect(actions.onNewTerminal).toHaveBeenCalledOnce()
})
