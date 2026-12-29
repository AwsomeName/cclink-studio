// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, vi, it, expect } from 'vitest'
import type { Tab } from '../../../types'
import { useTabStore } from '../../../stores/tab-store'
import { DesktopTab } from '../DesktopTab'
import { RemoteDesktopPageBar } from '../desktop-controls'
import { getDesktopController, useDesktopSessionStore } from '../desktop-session-store'
import { previousSource, rememberSource, forgetSource } from './last-source'
import type { CaptureSource } from '@shared/ipc/local-capture'

vi.mock('@novnc/novnc', () => ({ default: class {} }))
vi.mock('../../../components/common/FloatingSurface', () => ({
  FloatingSurface: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? children : null,
}))
const source: CaptureSource = {
  id: 'window:5:0',
  kind: 'window',
  title: 'Test window',
  appName: 'Example',
  width: 400,
  height: 300,
  thumbnail: null,
  icon: null,
  primary: false,
  containsStudio: false,
}
const tab: Tab = {
  id: 'capture',
  title: '桌面',
  type: 'remote-desktop',
  icon: '🖥',
  workspaceRef: { kind: 'local', path: '/p' },
  desktopCapture: { kind: 'window', appName: 'Example', title: 'Test window' },
}
const api = {
  access: vi.fn(),
  listSources: vi.fn(),
  prepare: vi.fn(),
  cancel: vi.fn(),
  sourceVisible: vi.fn(),
  focusWindow: vi.fn(),
}
const track = {
  stop: vi.fn(),
  getSettings: () => ({ screenPixelRatio: 2 }),
  onended: null as null | (() => void),
}
const get = vi.fn(async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }))
const original = useTabStore.getState()
let host: HTMLElement
let root: ReturnType<typeof createRoot>
function Shell() {
  const current = useTabStore((s) => s.tabs[0])
  return (
    <>
      <RemoteDesktopPageBar tab={current} />
      <DesktopTab active tab={current} />
    </>
  )
}
async function show() {
  await act(async () =>
    root.render(
      <React.StrictMode>
        <Shell />
      </React.StrictMode>,
    ),
  )
}
async function click(text: string) {
  const button = Array.from(host.querySelectorAll('button')).find(
    (b) => b.textContent === text || b.getAttribute('aria-label') === text,
  )
  expect(button, text).toBeTruthy()
  await act(async () => button!.click())
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    localCapture: api,
    remoteDesktop: { listDevices: async () => [] },
    window: { onFullscreenExit: () => () => {} },
  })
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: get } })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) {
    if (!this.srcObject) return 0
    if (this.hidden) queueMicrotask(() => cb(0, {} as VideoFrameCallbackMetadata))
    return 1
  }
  HTMLVideoElement.prototype.cancelVideoFrameCallback = vi.fn()
  api.access.mockResolvedValue('granted')
  api.listSources.mockResolvedValue({ ok: true, sources: [source], canFocus: true })
  api.prepare.mockResolvedValue({ ok: true, containsStudio: false, ticket: 'once' })
  api.cancel.mockResolvedValue(undefined)
  api.focusWindow.mockResolvedValue({ ok: true, windowVisible: true })
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  useTabStore.setState(original, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  forgetSource(tab.id)
})
it('guides denied access, rechecks on focus and never opens a stream on restore', async () => {
  api.access.mockResolvedValue('denied')
  await show()
  expect(host.textContent).toContain('打开系统设置')
  expect(api.listSources).not.toHaveBeenCalled()
  await click('重新检测')
  expect(host.textContent).toContain('重新打开 Studio')
  api.access.mockResolvedValue('granted')
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(host.textContent).toContain('继续预览')
  expect(api.prepare).not.toHaveBeenCalled()
})
it('starts once under StrictMode, focuses and stops, reacts to a real track signal', async () => {
  await show()
  await click('继续预览')
  expect(api.prepare).toHaveBeenCalledOnce()
  expect(get).toHaveBeenCalledWith({ audio: false, video: { frameRate: { max: 30 } } })
  expect(host.textContent).toContain('预览中')
  await click('切到原窗口')
  expect(api.focusWindow).toHaveBeenCalledWith(source.id)
  await click('停止')
  expect(track.stop).toHaveBeenCalledOnce()
  await click('继续预览')
  await act(async () => track.onended?.())
  expect(host.textContent).toContain('预览已暂停')
  await click('重新选择')
  expect(host.textContent).toContain('继续预览')
})
it('switches modes from the overlay without leaving a capture controller or pre-filling the title', async () => {
  await show()
  await click('继续预览')
  await click('切换来源')
  expect(host.querySelector('.capture-source')?.getAttribute('aria-pressed')).toBe('true')
  await click('远程 VNC')
  expect(track.stop).toHaveBeenCalledOnce()
  expect(getDesktopController(tab.id)?.startCapture).toBeUndefined()
  expect(useDesktopSessionStore.getState().sessions[tab.id].mode).toBe('vnc')
  expect(host.textContent).toContain('连接 VNC 桌面')
  await click('本机屏幕 / 窗口')
  expect(getDesktopController(tab.id)?.setDisplay).toBeUndefined()
  expect(api.prepare).toHaveBeenCalledOnce()
})
it('uses the fresh recursive-display flag and hides focus for a display', async () => {
  api.prepare.mockResolvedValue({ ok: true, containsStudio: true, ticket: 'once' })
  api.listSources.mockResolvedValue({
    ok: true,
    canFocus: true,
    sources: [{ ...source, id: 'screen:1:0', kind: 'display' }],
  })
  await show()
  await act(async () => host.querySelector<HTMLButtonElement>('.capture-source')!.click())
  expect(host.textContent).not.toContain('切到原窗口')
  await click('改选单窗口')
  expect(track.stop).toHaveBeenCalledOnce()
})
it('never guesses ambiguous titles or reuses a handle from another application', () => {
  const other = { ...source, id: 'window:6:0' }
  expect(previousSource(tab, [source, other])).toBeUndefined()
  rememberSource(tab.id, source.id)
  expect(previousSource(tab, [{ ...source, title: 'Changed' }, other])?.id).toEqual(source.id)
  expect(previousSource(tab, [{ ...source, appName: 'Another' }])).toBeUndefined()
  forgetSource(tab.id)
  expect(previousSource(tab, [other])).toEqual(other)
})
