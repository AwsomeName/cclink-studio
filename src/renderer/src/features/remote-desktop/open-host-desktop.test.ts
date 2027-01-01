// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteHostKey, remoteWorkspaceRef } from '@shared/workspace-ref'
import type { DesktopHostTarget } from '@shared/ipc/remote-desktop'
import * as navigation from '../hosts/navigation'
import * as projects from '../workspace-open/workspace-open-controller'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useDesktopKeepAliveStore, unparkDesktopTabs } from './desktop-keep-alive'
import { useToastStore } from '../../components/common/Toast'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { setWorkspaceStateRef, setWorkspaceStateKey } from '../../utils/workspace-state'
import type { Tab } from '../../types'
import {
  registerDesktopController,
  useDesktopSessionStore,
  type DesktopSessionView,
} from './desktop-session-store'
import { findHostDesktopTab, openHostDesktop, projectDesktopTarget } from './open-host-desktop'

const ref = remoteWorkspaceRef(
  { endpointId: 'remote', workspaceId: 'repo', path: '/repo' },
  'codexhost',
)
const target = projectDesktopTarget(ref)
const hostKey = remoteHostKey(ref)
const device = {
  id: 'device',
  host: 'mini.local',
  name: 'Mac',
  port: 5901,
  updatedAt: 0,
  savedCredential: true,
}
const empty: DesktopHostTarget = {
  hostKeys: [hostKey],
  device: null,
  candidates: [],
  reason: 'unknown',
}
const hostTarget = vi.fn<() => Promise<DesktopHostTarget>>()
const focus = vi.fn()
const desk: Tab = {
  id: 'old',
  title: 'Mac',
  type: 'remote-desktop',
  icon: '',
  workspaceRef: ref,
  desktopTarget: { hostKey },
}
const manual = { ...desk, id: 'manual', desktopTarget: { deviceId: device.id } }
const tabs = useTabStore.getState
const session = useDesktopSessionStore.getState
const initial = tabs()
const workspace = useWorkspaceStore.getState()
beforeEach(() => {
  hostTarget.mockReset().mockResolvedValue(empty)
  focus.mockClear()
  vi.stubGlobal('cclinkStudio', { remoteDesktop: { hostTarget } })
  setWorkspaceStateRef(ref)
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  useTabStore.setState({ tabs: [], activeTabId: null, tabScope: undefined })
})
afterEach(() => {
  useTabStore.setState(initial, true)
  useWorkspaceStore.setState(workspace, true)
  useDesktopSessionStore.setState({ sessions: {}, connectRequests: {} })
  setWorkspaceStateKey(null)
  vi.restoreAllMocks()
  unparkDesktopTabs(Object.keys(useDesktopKeepAliveStore.getState().parked))
  useFixedSpacesStore.setState({ spaces: null })
  vi.unstubAllGlobals()
})
it('ranks host before device, then live, active and strip order; excludes other scopes and projects', () => {
  const other = { ...desk, id: 'other', workspaceRef: { ...ref, workspaceId: 'other' } }
  const scoped = { ...desk, id: 'hub', tabScope: 'hub:x' }
  const second = { ...desk, id: 'second' }
  const all = [other, scoped, manual, desk, second]
  const live = { phase: 'connected' } as DesktopSessionView
  expect(findHostDesktopTab(target, all, manual.id, { manual: live }, device.id)).toBe(desk)
  expect(findHostDesktopTab(target, all, second.id, {})).toBe(second)
  expect(findHostDesktopTab(target, all, desk.id, { second: live })).toBe(second)
  expect(findHostDesktopTab(target, [other, scoped], null, {})).toBeUndefined()
})
it.each(['connecting', 'credentials', 'connected'] as const)(
  'only activates a %s tab without lookup or focus change',
  async (phase) => {
    useTabStore.setState({ tabs: [desk] })
    session().publish(desk.id, { phase } as DesktopSessionView)
    await openHostDesktop(target, focus)
    expect(tabs().activeTabId).toBe(desk.id)
    expect(hostTarget).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
    expect(session().connectRequests).toEqual({})
  },
)
it('recognizes a live manual tab from the projected binding', async () => {
  useTabStore.setState({ tabs: [manual] })
  session().publish(manual.id, { phase: 'connected' } as DesktopSessionView)
  await openHostDesktop(target, focus, device.id)
  expect(tabs().activeTabId).toBe(manual.id)
  expect(hostTarget).not.toHaveBeenCalled()
})
it('opens one unbound form on double click and preserves the old form', async () => {
  await Promise.all([openHostDesktop(target, focus), openHostDesktop(target, focus)])
  expect(hostTarget).toHaveBeenCalledTimes(1)
  expect(tabs().tabs).toHaveLength(1)
  const tab = tabs().tabs[0]
  expect(tab.desktopTarget).toEqual({ hostKey })
  await openHostDesktop(target, focus)
  expect(tabs().tabs[0]).toBe(tab)
  expect(focus).toHaveBeenCalledTimes(1)
  expect(session().connectRequests).toEqual({})
})
it('opens a bound device once, even on relay, and cleans an unconsumed request on close', async () => {
  hostTarget.mockResolvedValue({ ...empty, device, reason: 'relay' })
  await Promise.all([openHostDesktop(target, focus), openHostDesktop(target, focus)])
  expect(tabs().tabs).toHaveLength(1)
  const tab = tabs().tabs[0]
  expect(tab.desktopTarget).toEqual({ hostKey, deviceId: device.id })
  expect(session().connectRequests[tab.id]).toBe(device)
  session().publish(tab.id, null)
  expect(session().takeRequest(tab.id)).toBeUndefined()
})
it.each([desk, manual])(
  'activates and reconnects $id with the latest binding in place',
  async (tab) => {
    useTabStore.setState({ tabs: [tab] })
    hostTarget.mockResolvedValue({ ...empty, device })
    await openHostDesktop(target, focus)
    expect(tabs().activeTabId).toBe(tab.id)
    expect(focus).not.toHaveBeenCalled()
    expect(session().takeRequest(tab.id)).toBe(device)
    expect(session().takeRequest(tab.id)).toBeUndefined()
  },
)
it('falls back to a manual form on lookup failure', async () => {
  hostTarget.mockRejectedValue(new Error('offline'))
  await openHostDesktop(target, focus)
  const tab = tabs().tabs[0]
  expect(tab.desktopTarget).toEqual({ hostKey })
  const hostLookupFailed = vi.fn()
  const remove = registerDesktopController(tab.id, { hostLookupFailed } as unknown as Parameters<
    typeof registerDesktopController
  >[1])
  try {
    await openHostDesktop(target, focus)
    expect(hostLookupFailed).toHaveBeenCalledOnce()
    expect(session().connectRequests).toEqual({})
  } finally {
    remove()
  }
})
it.each(['project', 'scope'])('abandons lookup after a %s switch', async (change) => {
  const click = openHostDesktop(target, focus)
  if (change === 'project')
    useWorkspaceStore.setState({ activeWorkspaceRef: { ...ref, workspaceId: 'other' } })
  else useTabStore.setState({ tabScope: 'host:abc' })
  await click
  expect(tabs().tabs).toEqual([])
  expect(focus).not.toHaveBeenCalled()
})

const hostsRef = { kind: 'local' as const, path: '/hosts' }
const hostTab = {
  ...desk,
  workspaceRef: hostsRef,
  tabScope: 'host:s',
  desktopTarget: { hostKey: 'ssh:s', hostName: 'Linked' },
}
const hostLaunch = { ...hostTab.desktopTarget, workspaceRef: hostsRef, tabScope: hostTab.tabScope }
const second = { ...desk, workspaceRef: { ...ref, workspaceId: 'two', path: '/two' } }
function activateWorkspace(tab: Tab) {
  const activeWorkspaceRef = tab.workspaceRef!
  setWorkspaceStateRef(activeWorkspaceRef)
  useWorkspaceStore.setState({ activeWorkspaceRef })
  useTabStore.setState({ tabs: [tab], tabScope: tab.tabScope, activeTabId: null })
}
it('returns from a project to the linked host scope with no new request', async () => {
  useFixedSpacesStore.setState({ spaces: { hosts: { workspacePath: hostsRef.path } } as never })
  useTabStore.setState({ tabs: [hostTab] })
  session().publish(hostTab.id, { phase: 'connected' } as DesktopSessionView)
  hostTarget.mockResolvedValue({ ...empty, hostKeys: [hostKey, 'ssh:s'] })
  const open = vi.spyOn(navigation, 'openHostsWorkbench').mockImplementation(async () => {
    activateWorkspace({ ...hostTab, tabScope: undefined })
    useTabStore.setState({ tabs: [hostTab] })
    return true
  })
  await openHostDesktop(target)
  expect(open).toHaveBeenCalledOnce()
  expect(tabs().tabScope).toBe(hostTab.tabScope)
  expect(tabs().activeTabId).toBe(hostTab.id)
  expect(session().connectRequests).toEqual({})
  expect(useToastStore.getState().message).toContain('Linked')
})
it.each(['host', 'project'])(
  'reuses the parked project from another %s by device',
  async (source) => {
    if (source === 'host') activateWorkspace({ ...hostTab, id: 'home', type: 'workspace-home' })
    const other = { ...second, desktopTarget: { deviceId: device.id } }
    useDesktopKeepAliveStore.setState({ parked: { [other.id]: other } })
    session().publish(other.id, { phase: 'connected' } as DesktopSessionView)
    hostTarget.mockResolvedValue({ ...empty, device })
    const open = vi.spyOn(projects, 'openWorkspaceRef').mockImplementation(async () => {
      activateWorkspace(other)
      return other.workspaceRef
    })
    await openHostDesktop(source === 'host' ? hostLaunch : target)
    expect(open).toHaveBeenCalledWith(other.workspaceRef)
    expect(tabs().activeTabId).toBe(other.id)
    expect(session().connectRequests).toEqual({})
  },
)
it.each(['error', 'closed', 'expired', 'idle'])(
  'handles a %s cross-entry session without activating another Tab',
  async (mode) => {
    useDesktopKeepAliveStore.setState({ parked: { [second.id]: second } })
    session().publish(second.id, {
      phase: mode === 'idle' ? 'ended' : 'connected',
    } as DesktopSessionView)
    const open = vi.spyOn(projects, 'openWorkspaceRef').mockImplementation(async () => {
      if (mode === 'error') throw Error('offline')
      activateWorkspace(second)
      if (mode === 'closed') useTabStore.setState({ tabs: [] })
      else session().publish(second.id, null)
      return second.workspaceRef
    })
    await openHostDesktop(target)
    if (mode === 'idle') {
      expect(open).not.toHaveBeenCalled()
      expect(tabs().tabs[0].workspaceRef).toEqual(ref)
    } else {
      expect(tabs().activeTabId).toBeNull()
      expect(useToastStore.getState().message).toContain(mode === 'error' ? 'offline' : '已断开')
    }
    expect(session().connectRequests).toEqual({})
  },
)
it('prefers a live session elsewhere over reconnecting an ended Tab here', async () => {
  const ended = { ...desk, desktopTarget: { hostKey, deviceId: device.id } }
  const other = { ...second, id: 'live', desktopTarget: { hostKey, deviceId: device.id } }
  useTabStore.setState({ tabs: [ended], activeTabId: ended.id })
  useDesktopKeepAliveStore.setState({ parked: { [other.id]: other } })
  session().publish(ended.id, { phase: 'ended' } as DesktopSessionView)
  session().publish(other.id, { phase: 'connected' } as DesktopSessionView)
  hostTarget.mockResolvedValue({ ...empty, device })
  const open = vi.spyOn(projects, 'openWorkspaceRef').mockImplementation(async () => {
    activateWorkspace(other)
    return other.workspaceRef
  })
  await openHostDesktop(target)
  expect(open).toHaveBeenCalledWith(other.workspaceRef)
  expect(tabs().activeTabId).toBe(other.id)
  expect(session().connectRequests).toEqual({})
})

it('never adopts an independent VNC form even if it connects to the bound device', async () => {
  const standalone = { ...manual, desktopMode: 'vnc' as const }
  useTabStore.setState({ tabs: [standalone], activeTabId: standalone.id })
  session().publish(standalone.id, { phase: 'connected' } as DesktopSessionView)
  hostTarget.mockResolvedValue({ ...empty, device })
  await openHostDesktop(target, focus, device.id)
  expect(tabs().tabs).toHaveLength(2)
  expect(tabs().getActiveTab()?.desktopTarget).toEqual({ hostKey, deviceId: device.id })
  expect(tabs().tabs.find((tab) => tab.id === standalone.id)?.desktopTarget).toEqual({
    deviceId: device.id,
  })
})
