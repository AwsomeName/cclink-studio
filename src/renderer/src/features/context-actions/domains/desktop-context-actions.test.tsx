// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useTabStore } from '../../../stores/tab-store'
import { useContextMenuStore } from '../context-menu-store'
import { DesktopLaunchButton } from '../../remote-desktop/DesktopLaunchButton'
import { useDesktopKeepAliveStore } from '../../remote-desktop/desktop-keep-alive'
import {
  registerDesktopController,
  useDesktopSessionStore,
  type DesktopSessionView,
} from '../../remote-desktop/desktop-session-store'
import { createTabCommands } from '../../../bootstrap/commands/tab-commands'
import { desktopContributions, desktopCommands } from './desktop-context-actions'
import { resolveContextMenu } from '../resolve-context-menu'
import type { Tab } from '../../../types'
import { projectDesktopTarget } from '../../remote-desktop/open-host-desktop'
import { remoteWorkspaceRef } from '@shared/workspace-ref'

const ref = remoteWorkspaceRef({ endpointId: 'mac', workspaceId: 'repo', path: '/repo' })
const entry = { kind: 'host' as const, target: projectDesktopTarget(ref) }
const tab: Tab = {
  id: 'desk',
  title: 'Desk',
  type: 'remote-desktop',
  icon: '',
  workspaceRef: ref,
  desktopTarget: { hostKey: entry.target.hostKey },
}
const rootHost = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(rootHost)
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  useTabStore.setState({ tabs: [tab], tabScope: undefined, activeTabId: 'doc' })
})
afterEach(() => {
  act(() => root.unmount())
  useContextMenuStore.getState().hide()
  useDesktopSessionStore.setState({ sessions: {} })
  useDesktopKeepAliveStore.setState({ parked: {} })
  vi.unstubAllGlobals()
})
function menu(view: DesktopSessionView, elsewhere = false) {
  act(() =>
    root.render(<DesktopLaunchButton entry={entry} tab={tab} view={view} elsewhere={elsewhere} />),
  )
  const button = rootHost.querySelector('button')!
  act(() => {
    button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
  })
  const target = useContextMenuStore.getState().target!
  const context = { source: 'context-menu' as const, target }
  const { items, failures } = resolveContextMenu({
    commands: [...createTabCommands(), ...desktopCommands],
    context,
    contributions: desktopContributions,
  })
  expect(failures).toEqual([])
  expect(items[0].contribution.heading?.(context)).toContain('mac')
  return { context, labels: items.map((i) => i.label) }
}
it.each([
  ['idle', 'vnc', '连接当前桌面', undefined],
  ['connecting', 'vnc', '切回桌面标签', '取消连接'],
  ['credentials', 'vnc', '切回桌面标签', '取消连接'],
  ['connected', 'vnc', '切回桌面标签', '断开远程桌面'],
  ['connected', 'local-capture', '切回桌面标签', '停止预览'],
  ['ended', 'vnc', '重新连接', undefined],
] as const)('resolves %s %s commands', (phase, mode, primary, disconnect) => {
  const { labels } = menu({ phase, mode, interrupted: phase === 'ended' } as DesktopSessionView)
  expect(labels).toEqual([primary, '连接其他 VNC…', disconnect].filter(Boolean))
})
it.each([false, true])(
  'disconnects only the original live tab without leaving the document (parked=%s)',
  (elsewhere) => {
    const view = { phase: 'connected', mode: 'vnc' } as DesktopSessionView
    const disconnect = vi.fn(),
      wrong = vi.fn()
    let connection = 'first'
    const remove = registerDesktopController('desk', {
      disconnect,
      currentSessionId: () => connection,
    } as never)
    const removeOther = registerDesktopController('other', { disconnect: wrong } as never)
    try {
      if (elsewhere) {
        useTabStore.setState({ tabs: [] })
        useDesktopKeepAliveStore.setState({ parked: { desk: tab } })
      }
      useDesktopSessionStore.setState({ sessions: { desk: view, other: view } })
      const { context } = menu(view, elsewhere)
      desktopCommands[0].action(context)
      connection = 'replacement'
      expect(() => desktopCommands[0].action(context)).toThrow('已关闭')
      connection = 'first'
      expect(disconnect).toHaveBeenCalledOnce()
      expect(useTabStore.getState().activeTabId).toBe('doc')
      useTabStore.setState({ tabs: [{ ...tab, id: 'other' }] })
      useDesktopKeepAliveStore.setState({ parked: {} })
      expect(() => desktopCommands[0].action(context)).toThrow('已关闭')
      expect(wrong).not.toHaveBeenCalled()
    } finally {
      remove()
      removeOther()
    }
  },
)
