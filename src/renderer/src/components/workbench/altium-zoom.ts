/** Wheel/trackpad zoom for Altium drawings, with a remembered sensitivity per drawing kind. */

export type AltiumDrawingKind = 'schematic' | 'pcb'

export const ZOOM_SENSITIVITY_MIN = 0.1
export const ZOOM_SENSITIVITY_MAX = 2
export const ZOOM_SENSITIVITY_DEFAULT = 1

const STORAGE_PREFIX = 'cclink.altium.zoomSensitivity.'

function clamp(value: number): number {
  return Math.min(ZOOM_SENSITIVITY_MAX, Math.max(ZOOM_SENSITIVITY_MIN, value))
}

/**
 * Zoom by how far the wheel or trackpad actually moved, not one fixed step per event: a mouse
 * notch (~100px) at sensitivity 1 is about 1.22×, while a trackpad's many small deltas add up
 * smoothly instead of each jumping 15%.
 */
export function wheelZoomFactor(
  deltaY: number,
  deltaMode: number,
  sensitivity: number,
  pinch = false,
): number {
  const lines = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  // A trackpad pinch arrives as ctrl+wheel with much smaller deltas than scrolling.
  const pixels = pinch ? lines * 5 : lines
  // Cap one event so a burst can't fling the view.
  const step = Math.max(-240, Math.min(240, pixels))
  return Math.exp(-step * 0.002 * clamp(sensitivity))
}

export function loadZoomSensitivity(kind: AltiumDrawingKind): number {
  try {
    const raw = Number(window.localStorage.getItem(STORAGE_PREFIX + kind))
    return Number.isFinite(raw) && raw > 0 ? clamp(raw) : ZOOM_SENSITIVITY_DEFAULT
  } catch {
    return ZOOM_SENSITIVITY_DEFAULT
  }
}

export function saveZoomSensitivity(kind: AltiumDrawingKind, value: number): void {
  try {
    window.localStorage.setItem(STORAGE_PREFIX + kind, String(clamp(value)))
  } catch {
    // A preference that can't be stored just lasts for this tab.
  }
}
