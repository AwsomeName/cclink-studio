import type { WorkbenchCaptureRect } from './ipc/window'

/** Only the focused group owns the live Tab. The other group may show a browser snapshot. */
export function focusedWorkbenchViewport(tabId: string): HTMLElement | null {
  const element = document.querySelector<HTMLElement>(
    '.workbench .editor-group.focused > .workbench-content[data-workbench-content-tab]',
  )
  return element?.dataset.workbenchContentTab === tabId ? element : null
}

export function visibleWorkbenchRect(element: HTMLElement): WorkbenchCaptureRect | null {
  if (
    !element.isConnected ||
    element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false
  )
    return null
  const rect = element.getBoundingClientRect()
  const x = Math.max(0, Math.ceil(rect.left))
  const y = Math.max(0, Math.ceil(rect.top))
  const width = Math.min(window.innerWidth, Math.floor(rect.right)) - x
  const height = Math.min(window.innerHeight, Math.floor(rect.bottom)) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}
