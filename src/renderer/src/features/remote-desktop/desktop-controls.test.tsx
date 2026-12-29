// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../types'
import { RemoteDesktopPageBar, RemoteDesktopTabControls } from './desktop-controls'
import { useDesktopSessionStore, type DesktopSessionView } from './desktop-session-store'

vi.mock('../../components/common/FloatingSurface', () => ({
  FloatingSurface: ({ children }: { children: React.ReactNode }) => children,
}))

/** 真实挂载再取 HTML：服务端渲染只读 store 的初始状态，看不到 publish 进去的会话。 */
function renderHtml(element: React.ReactElement): string {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(element))
  const html = host.innerHTML
  act(() => root.unmount())
  return html
}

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
    mode: 'vnc',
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

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterEach(() => {
  useDesktopSessionStore.setState({ sessions: {} })
  vi.unstubAllGlobals()
})

describe('RemoteDesktopTabControls', () => {
  it('renders nothing when session is missing or idle', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    expect(renderHtml(<RemoteDesktopTabControls tab={tab} />)).toBe('')

    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'idle' }))
    expect(renderHtml(<RemoteDesktopTabControls tab={tab} />)).toBe('')
  })

  it('renders only the status dot inside the tab without any display-mode button', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'connected' }))
    const html = renderHtml(<RemoteDesktopTabControls tab={tab} />)

    expect(html).toContain('remote-desktop-dot connected')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('remote-desktop-tab-mode')
  })
})

describe('RemoteDesktopPageBar', () => {
  it('hides when session is missing, idle, or fullscreen', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    expect(renderHtml(<RemoteDesktopPageBar tab={tab} />)).toBe('')

    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'idle' }))
    expect(renderHtml(<RemoteDesktopPageBar tab={tab} />)).toBe('')

    useDesktopSessionStore
      .getState()
      .publish(tab.id, createView({ phase: 'connected', fullscreen: true }))
    expect(renderHtml(<RemoteDesktopPageBar tab={tab} />)).toBe('')
  })

  it('shows device name, status, ViewItems menu, and 取消连接 while connecting', () => {
    vi.stubGlobal('React', React)
    const tab = createDesktopTab()
    useDesktopSessionStore.getState().publish(tab.id, createView({ phase: 'connecting' }))
    const html = renderHtml(<RemoteDesktopPageBar tab={tab} />)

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
    const html = renderHtml(<RemoteDesktopPageBar tab={tab} />)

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
    const html = renderHtml(<RemoteDesktopPageBar tab={tab} />)

    expect(html).toContain('已中断')
    expect(html).toContain('重新连接')
    expectEveryButtonLabelled(html)
  })
})

it('shows capture actions and hides remote input and display selection', () => {
  vi.stubGlobal('React', React)
  const tab = createDesktopTab()
  useDesktopSessionStore.getState().publish(
    tab.id,
    createView({
      mode: 'local-capture',
      capture: { kind: 'window', canFocus: true, focusing: false },
    }),
  )
  const html = renderHtml(<RemoteDesktopPageBar tab={tab} />)
  for (const text of ['预览中', '切到原窗口', '切换来源', '适应窗口', '停止'])
    expect(html).toContain(text)
  for (const text of ['鼠标大小', '断开远程桌面', '全部显示器']) expect(html).not.toContain(text)
})
