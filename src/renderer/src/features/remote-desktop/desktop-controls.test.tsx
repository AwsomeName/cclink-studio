import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../types'
import { RemoteDesktopPageBar, RemoteDesktopTabControls } from './desktop-controls'
import { useDesktopSessionStore, type DesktopSessionView } from './desktop-session-store'

vi.mock('../../components/common/FloatingSurface', () => ({
  FloatingSurface: ({ children }: { children: React.ReactNode }) => children,
}))

function createDesktopTab(patch: Partial<Tab> = {}): Tab {
  return {
    id: 'desk-1',
    type: 'remote-desktop',
    title: '美国 Mac',
    icon: '',
    desktopView: 'fit',
    ...patch,
  }
}

function createView(patch: Partial<DesktopSessionView> = {}): DesktopSessionView {
  return {
    phase: 'connected',
    deviceName: '美国 Mac',
    endpoint: '10.0.0.8:5900',
    interrupted: false,
    fullscreen: false,
    pointerSize: 'remote',
    displays: [],
    shownDisplay: null,
    ...patch,
  }
}

function expectEveryButtonLabelled(html: string): void {
  const buttons = html.match(/<button\b[^>]*>/g) ?? []
  expect(buttons.length).toBeGreaterThan(0)
  for (const tag of buttons) {
    expect(tag).toMatch(/\btitle="[^"]+"/)
    expect(tag).toMatch(/\baria-label="[^"]+"/)
  }
}

afterEach(() => {
  useDesktopSessionStore.setState({ sessions: {} })
  vi.unstubAllGlobals()
})

describe('RemoteDesktopTabControls', () => {
  it('renders nothing when session is missing or idle', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    expect(renderToStaticMarkup(<RemoteDesktopTabControls tab={tab} />)).toBe('')

    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'idle' }))
    expect(renderToStaticMarkup(<RemoteDesktopTabControls tab={tab} />)).toBe('')
  })

  it('renders only the status dot inside the tab without any display-mode button', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'connected' }))
    const html = renderToStaticMarkup(<RemoteDesktopTabControls tab={tab} />)

    expect(html).toContain('remote-desktop-dot connected')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('remote-desktop-tab-mode')
  })
})

describe('RemoteDesktopPageBar', () => {
  it('hides when session is missing, idle, or fullscreen', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    expect(renderToStaticMarkup(<RemoteDesktopPageBar tab={tab} />)).toBe('')

    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'idle' }))
    expect(renderToStaticMarkup(<RemoteDesktopPageBar tab={tab} />)).toBe('')

    useDesktopSessionStore
      .getState()
      .publish(tab.id, createView({ phase: 'connected', fullscreen: true }))
    expect(renderToStaticMarkup(<RemoteDesktopPageBar tab={tab} />)).toBe('')
  })

  it('shows device name, status, ViewItems menu, and 取消连接 while connecting', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'connecting' }))
    const html = renderToStaticMarkup(<RemoteDesktopPageBar tab={tab} />)

    expect(html).toContain('role="toolbar" aria-label="本页栏"')
    expect(html).toContain('美国 Mac')
    expect(html).toContain('正在连接')
    expect(html).toContain('取消连接')
    expectEveryButtonLabelled(html)
  })

  it('shows device name, 已连接, ViewItems menu, and 断开 when connected', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab({ desktopView: 'original' })
    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'connected' }))
    const html = renderToStaticMarkup(<RemoteDesktopPageBar tab={tab} />)

    expect(html).toContain('role="toolbar" aria-label="本页栏"')
    expect(html).toContain('美国 Mac')
    expect(html).toContain('已连接')
    expect(html).toContain('显示方式：原始大小')
    expect(html).toContain('适应窗口')
    expect(html).toContain('全屏')
    expect(html).toContain('断开')
    expectEveryButtonLabelled(html)
  })

  it('shows 已中断 and 重新连接 after an unexpected disconnect', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    useDesktopSessionStore
      .getState()
      .publish(tab.id, createView({ phase: 'ended', interrupted: true }))
    const html = renderToStaticMarkup(<RemoteDesktopPageBar tab={tab} />)

    expect(html).toContain('已中断')
    expect(html).toContain('重新连接')
    expectEveryButtonLabelled(html)
  })
})
