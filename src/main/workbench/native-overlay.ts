import type { BaseWindow, View } from 'electron'

const overlays = new WeakMap<BaseWindow, View>()

export function mountPageView(win: BaseWindow, page: View): void {
  win.contentView.addChildView(page)
  // Re-adding an existing child raises it without detaching or resizing the page.
  const overlay = overlays.get(win)
  if (overlay) win.contentView.addChildView(overlay)
}

export function setOverlay(win: BaseWindow, view: View | null): void {
  const previous = overlays.get(win)
  overlays.delete(win)
  if (win.isDestroyed()) return
  if (previous && previous !== view) win.contentView.removeChildView(previous)
  if (view) {
    win.contentView.addChildView(view)
    overlays.set(win, view)
  }
}

export function isNativeOverlay(win: BaseWindow, view: View): boolean {
  return overlays.get(win) === view
}
