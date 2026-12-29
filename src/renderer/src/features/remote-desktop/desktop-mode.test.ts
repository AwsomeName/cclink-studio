import { expect, it } from 'vitest'
import type { Tab } from '../../types'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { desktopModeOf } from './desktop-mode'
import { findLocalDesktopTab } from './open-local-desktop'
import type { DesktopSessionView } from './desktop-session-store'
const ref = { kind: 'local' as const, path: '/repo' }
const tab: Tab = { id: 'a', title: '桌面', type: 'remote-desktop', icon: '🖥', workspaceRef: ref }
it('preserves old VNC targets and disallows capture outside unscoped local projects', () => {
  expect(desktopModeOf(tab)).toBe('local-capture')
  expect(desktopModeOf({ ...tab, desktopTarget: { deviceId: 'mac' } })).toBe('vnc')
  expect(desktopModeOf({ ...tab, tabScope: 'hub:id', desktopMode: 'local-capture' })).toBe('vnc')
  expect(desktopModeOf({ ...tab, workspaceRef: { kind: 'global' } })).toBe('vnc')
  expect(
    desktopModeOf({
      ...tab,
      workspaceRef: {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: 'mac',
        workspaceId: '1',
        path: '/repo',
      },
    }),
  ).toBe('vnc')
  for (const role of ['hosts', 'hub', 'memory', 'settings']) {
    useFixedSpacesStore.setState({ spaces: { [role]: { workspacePath: '/repo' } } as never })
    expect(desktopModeOf(tab)).toBe('vnc')
  }
  useFixedSpacesStore.setState({ spaces: null })
})
it('activates the current tab before live and last, never another scope or project', () => {
  const tabs = [
    tab,
    { ...tab, id: 'b' },
    { ...tab, id: 'c', tabScope: 'host:id' },
    { ...tab, id: 'd', workspaceRef: { ...ref, path: '/other' } },
  ]
  const sessions = { a: { phase: 'connected' } as DesktopSessionView }
  expect(findLocalDesktopTab(ref, tabs, 'b', sessions)?.id).toBe('b')
  expect(findLocalDesktopTab(ref, tabs, 'c', sessions)?.id).toBe('a')
  expect(findLocalDesktopTab(ref, tabs, null, {})?.id).toBe('b')
})
