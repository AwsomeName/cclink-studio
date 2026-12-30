import type { BaseWindow, View } from 'electron'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { mountPageView, setOverlay } from './native-overlay'

function host() {
  const addChildView = vi.fn()
  const removeChildView = vi.fn()
  const win = {
    contentView: { addChildView, removeChildView },
    isDestroyed: () => false,
  } as unknown as BaseWindow
  return { win, addChildView, removeChildView }
}

it('mounts exactly once by default and only raises the overlay belonging to the target window', () => {
  const a = host(),
    b = host()
  const page = {} as View,
    overlay = {} as View,
    replacement = {} as View
  mountPageView(a.win, page)
  expect(a.addChildView.mock.calls).toEqual([[page]])
  setOverlay(a.win, overlay)
  mountPageView(b.win, page)
  expect(b.addChildView.mock.calls).toEqual([[page]])
  mountPageView(a.win, page)
  setOverlay(a.win, replacement)
  setOverlay(a.win, null)
  mountPageView(a.win, page)
  expect(a.addChildView.mock.calls).toEqual([
    [page],
    [overlay],
    [page],
    [overlay],
    [replacement],
    [page],
  ])
  expect(a.removeChildView.mock.calls).toEqual([[overlay], [replacement]])
})

it('keeps foreground page mounts centralized, including calls through parent aliases', () => {
  const root = 'src/main'
  const mounts = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
    .flatMap((file) => {
      const code = readFileSync(join(root, file), 'utf8')
      return [...code.matchAll(/[\w.]+\s*\.\s*addChildView\s*\([^)]*\)/g)].map(
        ([call]) => file.replaceAll('\\', '/') + ' ' + call.replace(/\s+/g, ''),
      )
    })
  expect(mounts.sort()).toEqual(
    [
      // Background initialization and the two internal clipping containers.
      'browser/browser-manager.ts parent.addChildView(entry.view,0)',
      'browser/browser-manager.ts parent.addChildView(clip,0)',
      'browser/browser-manager.ts parent.addChildView(clip,0)',
      'browser/browser-manager.ts clip.addChildView(view)',
      'browser/browser-manager.ts clip.addChildView(view)',
      // The only foreground entry and the overlay itself.
      'workbench/native-overlay.ts win.contentView.addChildView(page)',
      'workbench/native-overlay.ts win.contentView.addChildView(overlay)',
      'workbench/native-overlay.ts win.contentView.addChildView(view)',
    ].sort(),
  )
})
