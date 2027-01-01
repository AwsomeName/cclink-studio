// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { projectDesktopTarget } from './open-host-desktop'
import { RemoteDesktopLaunchButton } from './RemoteDesktopLaunchButton'
import { useDesktopSessionStore, type DesktopSessionView } from './desktop-session-store'

const workspace = remoteWorkspaceRef({
  endpointId: 'a',
  endpointName: 'Mac',
  workspaceId: 'w',
  path: '/w',
})
const hostTarget = vi.fn()
const tabs = useTabStore.getState()
let host: HTMLElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { remoteDesktop: { hostTarget } })
  hostTarget.mockReset().mockResolvedValue({ device: null })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  useTabStore.setState(tabs, true)
  useDesktopSessionStore.setState({ sessions: {} })
  vi.unstubAllGlobals()
})
it('keeps an accessible icon and refreshes the binding on focus and hover', async () => {
  await act(async () =>
    root.render(<RemoteDesktopLaunchButton target={projectDesktopTarget(workspace)} compact />),
  )
  const button = host.querySelector('button')!
  expect(button.querySelector('svg')).toBeTruthy()
  expect(button.textContent).toBe('')
  expect(button.classList.contains('icon-only')).toBe(true)
  expect(button.dataset.state).toBe('idle')
  expect(button.title).toBe('连接「Mac」远程桌面 · 首次需确认地址')
  expect(button.getAttribute('aria-label')).toBe(button.title)
  hostTarget.mockResolvedValue({ device: { id: 'd', host: 'mini.local', port: 5900 } })
  await act(async () => {
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })
  expect(button.title).toBe('打开「Mac」远程桌面 · mini.local:5900')
  await act(async () => {
    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  expect(hostTarget).toHaveBeenCalledTimes(3)
})
it('projects live and interrupted states and refreshes after connection', async () => {
  useTabStore.setState({
    tabs: [
      {
        id: 't',
        type: 'remote-desktop',
        title: 'Mac',
        icon: '',
        workspaceRef: workspace,
        desktopTarget: { hostKey: 'cclink:a' },
      },
    ],
  })
  await act(async () =>
    root.render(
      <RemoteDesktopLaunchButton target={projectDesktopTarget(workspace)} compact={false} />,
    ),
  )
  const button = host.querySelector('button')!
  expect(button.textContent).toBe('远程桌面')
  expect(button.classList.contains('icon-only')).toBe(false)
  for (const [phase, dot, status] of [
    ['connecting', 'pending', '正在连接'],
    ['credentials', 'pending', '等待认证'],
    ['connected', 'connected', '已连接'],
    ['ended', 'interrupted', '重新连接'],
  ] as const) {
    await act(async () =>
      useDesktopSessionStore.getState().publish('t', {
        mode: 'vnc',
        phase,
        interrupted: phase === 'ended',
        endpoint: 'mini.local:5900',
      } as DesktopSessionView),
    )
    expect(button.title).toContain(status)
    expect(button.querySelector('.remote-desktop-dot.' + dot)).toBeTruthy()
  }
  expect(hostTarget.mock.calls.length).toBeGreaterThan(1)
})
