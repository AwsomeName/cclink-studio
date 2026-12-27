// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { WorkbenchWindowApiContract } from '@shared/ipc/workbench-window'
import { AuxiliaryBrowserLayout } from './AuxiliaryBrowserLayout'

it('keeps the live URL while night mode projections update the auxiliary button and surface', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  const tab = { tabId: 'web-1', generation: 2, initialUrl: 'https://example.test/' }
  const current = 'https://example.test/docs#night'
  const subscribe = () => vi.fn()
  const api = {
    getBootstrap: async () => ({ windowId: 'aux', generation: 1 }),
    getProjection: async () => ({ tabs: [tab], browserNightMode: false }),
    auxiliaryReady: vi.fn().mockResolvedValue({ success: true }),
    updateBounds: vi.fn().mockResolvedValue({ success: true }),
    onProjectionChanged: vi.fn(
      (_listener: (value: { tabs: (typeof tab)[]; browserNightMode: boolean }) => void) =>
        subscribe(),
    ),
    onUrlChanged: vi.fn((_listener: (value: { tabId: string; url: string }) => void) =>
      subscribe(),
    ),
    onPlacementChanged: subscribe,
    onPageMetaChanged: subscribe,
    onFindShortcutTriggered: subscribe,
    onFindResult: subscribe,
    onTaskChanged: subscribe,
    onDownloadChanged: subscribe,
    onNativeContextMenuOpened: subscribe,
  }
  try {
    await React.act(async () =>
      root.render(<AuxiliaryBrowserLayout api={api as unknown as WorkbenchWindowApiContract} />),
    )
    React.act(() => api.onUrlChanged.mock.calls.at(-1)![0]({ tabId: tab.tabId, url: current }))
    for (const enabled of [true, false]) {
      React.act(() =>
        api.onProjectionChanged.mock.calls.at(-1)![0]({ tabs: [tab], browserNightMode: enabled }),
      )
      expect(host.querySelector('input')?.value).toBe(current)
      const button = host.querySelector('.browser-night-mode-button')
      expect(button?.getAttribute('aria-pressed')).toBe(String(enabled))
      expect(button?.getAttribute('aria-label')).toBe(enabled ? '关闭网页夜览' : '开启网页夜览')
      expect(
        host.querySelector('.auxiliary-browser-surface')?.classList.contains('night-mode'),
      ).toBe(enabled)
    }
  } finally {
    React.act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
