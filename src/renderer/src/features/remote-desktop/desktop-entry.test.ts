// @vitest-environment jsdom
import { it, expect, afterEach, beforeEach, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useHostsStore } from '../hosts/hosts-store'
import { setWorkspaceStateRef, setWorkspaceStateKey } from '../../utils/workspace-state'
import {
  registerDesktopController,
  useDesktopSessionStore,
  type DesktopSessionView,
} from './desktop-session-store'
import { openDesktopEntry, resolveDesktopEntry, openOtherVnc } from './desktop-entry'

const local = { kind: 'local' as const, path: '/repo' }
const remote = remoteWorkspaceRef(
  { endpointId: 'mac', workspaceId: 'repo', path: '/repo' },
  'codexhost',
)
const tabs = useTabStore.getState
beforeEach(() => {
  vi.stubGlobal('cclinkStudio', {
    remoteDesktop: { hostTarget: vi.fn().mockResolvedValue({ device: null }) },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: local })
  setWorkspaceStateRef(local)
  useTabStore.setState({ tabs: [], activeTabId: null, tabScope: undefined })
  useFixedSpacesStore.setState({
    spaces: {
      hosts: { workspacePath: '/hosts' },
      personal: { workspacePath: '/personal' },
    } as never,
  })
})
afterEach(() => {
  setWorkspaceStateKey(null)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useFixedSpacesStore.setState({ spaces: null })
  useHostsStore.setState(useHostsStore.getInitialState(), true)
  useDesktopSessionStore.setState({ sessions: {} })
  vi.unstubAllGlobals()
})
it('routes projects, fixed spaces, scoped pages and supported hosts', () => {
  expect(resolveDesktopEntry(remote)).toMatchObject({
    kind: 'host',
    target: { hostKey: 'codexhost:mac' },
  })
  expect(resolveDesktopEntry(local)).toMatchObject({ kind: 'workspace', capture: true })
  expect(resolveDesktopEntry({ ...local, path: '/personal' })).toMatchObject({
    kind: 'workspace',
    capture: false,
  })
  expect(resolveDesktopEntry(remote, 'hub:sales')).toMatchObject({
    kind: 'workspace',
    capture: false,
  })
  useHostsStore.setState({ snapshot: { hosts: [{ id: 'mac', name: 'Mac' }] } as never })
  const hosts = { ...local, path: '/hosts' }
  expect(resolveDesktopEntry(hosts, 'host:mac')).toMatchObject({
    kind: 'host',
    target: { hostKey: 'ssh:mac' },
  })
  for (const scope of [undefined, 'host:local', 'host:share:d', 'host:android:x'])
    expect(resolveDesktopEntry(hosts, scope)).toMatchObject({
      kind: 'unsupported',
      reason: expect.any(String),
    })
})
it.each([undefined, 'hub:sales', 'host:local'])('opens independent blank forms in %s', (scope) => {
  useTabStore.setState({ tabScope: scope })
  openOtherVnc()
  openOtherVnc()
  expect(tabs().tabs).toHaveLength(2)
  for (const tab of tabs().tabs) {
    expect(tab.tabScope).toBe(scope)
    expect(tab.desktopTarget).toBeUndefined()
    expect(tab.desktopMode).toBe('vnc')
  }
})
it('does not let a never connected VNC form take over the local capture shortcut', () => {
  openOtherVnc()
  openDesktopEntry()
  const id = tabs().activeTabId
  expect(tabs().getActiveTab()?.desktopMode).toBe('local-capture')
  openOtherVnc()
  openDesktopEntry()
  expect(tabs().activeTabId).toBe(id)
})
it.each(['vnc', 'local-capture'] as const)('only reconnects interrupted VNC (%s)', (mode) => {
  openDesktopEntry()
  const id = tabs().activeTabId!
  const reconnect = vi.fn()
  const remove = registerDesktopController(id, { reconnect } as never)
  try {
    useDesktopSessionStore
      .getState()
      .publish(id, { mode, phase: 'ended', interrupted: true } as DesktopSessionView)
    useTabStore.setState({ activeTabId: null })
    openDesktopEntry()
    expect(tabs().activeTabId).toBe(id)
    expect(reconnect).toHaveBeenCalledTimes(mode === 'vnc' ? 1 : 0)
  } finally {
    remove()
  }
})

it('retains standalone VNC isolation when the host is linked to SSH', () => {
  useTabStore.setState({ tabScope: 'host:codexhost:mac' })
  openOtherVnc()
  tabs().mergeHostScopes({ id: 'ssh', name: 'Mac', links: { codexhost: 'mac' } })
  expect(tabs().tabs[0].tabScope).toBe('host:ssh')
  expect(tabs().tabs[0].desktopTarget).toBeUndefined()
})
