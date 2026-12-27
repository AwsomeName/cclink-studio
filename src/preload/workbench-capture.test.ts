// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { windowApi } from './renderer-support-api'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ ipcRenderer: { invoke } }))

it('measures only the visible focused content in preload during a user gesture', async () => {
  const workbench = document.body.appendChild(document.createElement('div'))
  workbench.className = 'workbench'
  workbench.innerHTML = `
    <div class="editor-group"><div class="workbench-content" data-workbench-content-tab="a"></div></div>
    <div class="editor-group focused">
      <div class="tab-bar"></div>
      <div class="workbench-content" data-workbench-content-tab="b"></div>
    </div>`
  const viewport = workbench.querySelector<HTMLElement>('[data-workbench-content-tab=b]')!
  const activation = { isActive: false }
  vi.stubGlobal('navigator', { userActivation: activation })
  try {
    viewport.getBoundingClientRect = () => new DOMRect(304.3, 82.4, 320.5, 400.8)
    expect(await windowApi.captureWorkbenchTab('b')).toBeNull()
    activation.isActive = true
    expect(await windowApi.captureWorkbenchTab('a')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
    invoke.mockResolvedValue('png')
    expect(await windowApi.captureWorkbenchTab('b')).toBe('png')
    expect(invoke).toHaveBeenCalledExactlyOnceWith('window:captureWorkbenchTab', {
      x: 305,
      y: 83,
      width: 319,
      height: 400,
    })
    viewport.getBoundingClientRect = () => new DOMRect(-3, 80, 800, 1200)
    await windowApi.captureWorkbenchTab('b')
    expect(invoke).toHaveBeenLastCalledWith('window:captureWorkbenchTab', {
      x: 0,
      y: 80,
      width: 797,
      height: window.innerHeight - 80,
    })
    viewport.getBoundingClientRect = () => new DOMRect()
    expect(await windowApi.captureWorkbenchTab('b')).toBeNull()
    expect(invoke).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
    workbench.remove()
  }
})
