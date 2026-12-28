// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteHostKey, remoteWorkspaceRef } from '@shared/workspace-ref'
import type { DesktopHostTarget } from '@shared/ipc/remote-desktop'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { setWorkspaceStateRef, setWorkspaceStateKey } from '../../utils/workspace-state'
import type { Tab } from '../../types'
import {
  registerDesktopController,
  useDesktopSessionStore,
  type DesktopSessionView,
} from './desktop-session-store'
import { findHostDesktopTab, openHostDesktop } from './open-host-desktop'

const ref = remoteWorkspaceRef(
  { endpointId: 'remote', workspaceId: 'repo', path: '/repo' },
  'codexhost',
)
const hostKey = remoteHostKey(ref)
const device = {
  id: 'device',
  host: 'mini.local',
  name: 'Mac',
  port: 5901,
  updatedAt: 0,
  savedCredential: true,
}
const empty: DesktopHostTarget = { device: null, candidates: [], reason: 'unknown' }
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
  vi.unstubAllGlobals()
})
it('ranks host before device, then live, active and strip order; excludes other scopes and projects', () => {
  const other = { ...desk, id: 'other', workspaceRef: { ...ref, workspaceId: 'other' } }
  const scoped = { ...desk, id: 'hub', tabScope: 'hub:x' }
  const second = { ...desk, id: 'second' }
  const all = [other, scoped, manual, desk, second]
  const live = { phase: 'connected' } as DesktopSessionView
  expect(findHostDesktopTab(ref, all, manual.id, { manual: live }, device.id)).toBe(desk)
  expect(findHostDesktopTab(ref, all, second.id, {})).toBe(second)
  expect(findHostDesktopTab(ref, all, desk.id, { second: live })).toBe(second)
  expect(findHostDesktopTab(ref, [other, scoped], null, {})).toBeUndefined()
})
it.each(['connecting', 'credentials', 'connected'] as const)(
  'only activates a %s tab without lookup or focus change',
  async (phase) => {
    useTabStore.setState({ tabs: [desk] })
    session().publish(desk.id, { phase } as DesktopSessionView)
    await openHostDesktop(ref, focus)
    expect(tabs().activeTabId).toBe(desk.id)
    expect(hostTarget).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
    expect(session().connectRequests).toEqual({})
  },
)
it('recognizes a live manual tab from the projected binding', async () => {
  useTabStore.setState({ tabs: [manual] })
  session().publish(manual.id, { phase: 'connected' } as DesktopSessionView)
  await openHostDesktop(ref, focus, device.id)
  expect(tabs().activeTabId).toBe(manual.id)
  expect(hostTarget).not.toHaveBeenCalled()
})
it('opens one unbound form on double click and preserves the old form', async () => {
  await Promise.all([openHostDesktop(ref, focus), openHostDesktop(ref, focus)])
  expect(hostTarget).toHaveBeenCalledTimes(1)
  expect(tabs().tabs).toHaveLength(1)
  const tab = tabs().tabs[0]
  expect(tab.desktopTarget).toEqual({ hostKey })
  await openHostDesktop(ref, focus)
  expect(tabs().tabs[0]).toBe(tab)
  expect(focus).toHaveBeenCalledTimes(1)
  expect(session().connectRequests).toEqual({})
})
it('opens a bound device once, even on relay, and cleans an unconsumed request on close', async () => {
  hostTarget.mockResolvedValue({ ...empty, device, reason: 'relay' })
  await Promise.all([openHostDesktop(ref, focus), openHostDesktop(ref, focus)])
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
    await openHostDesktop(ref, focus)
    expect(tabs().activeTabId).toBe(tab.id)
    expect(focus).not.toHaveBeenCalled()
    expect(session().takeRequest(tab.id)).toBe(device)
    expect(session().takeRequest(tab.id)).toBeUndefined()
  },
)
it('falls back to a manual form on lookup failure', async () => {
  hostTarget.mockRejectedValue(new Error('offline'))
  await openHostDesktop(ref, focus)
  const tab = tabs().tabs[0]
  expect(tab.desktopTarget).toEqual({ hostKey })
  const hostLookupFailed = vi.fn()
  const remove = registerDesktopController(tab.id, { hostLookupFailed } as unknown as Parameters<
    typeof registerDesktopController
  >[1])
  try {
    await openHostDesktop(ref, focus)
    expect(hostLookupFailed).toHaveBeenCalledOnce()
    expect(session().connectRequests).toEqual({})
  } finally {
    remove()
  }
})
it.each(['project', 'scope'])('abandons lookup after a %s switch', async (change) => {
  const click = openHostDesktop(ref, focus)
  if (change === 'project')
    useWorkspaceStore.setState({ activeWorkspaceRef: { ...ref, workspaceId: 'other' } })
  else useTabStore.setState({ tabScope: 'host:abc' })
  await click
  expect(tabs().tabs).toEqual([])
  expect(focus).not.toHaveBeenCalled()
})
