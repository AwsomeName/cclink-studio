import type { Point, Size } from 'electron'
import type { VoiceBarLayoutReport, VoiceBarPosition, VoiceBarSize } from '../../shared/voice-bar'
import { intersectsSurface } from '../../shared/surface-rect'

export function voiceBarBounds(
  report: VoiceBarLayoutReport,
  area: Size,
  zoom: number,
  size: VoiceBarSize,
  position: VoiceBarPosition,
  drag?: Point,
) {
  const { center, composerTop, topbarBottom, occluders } = report
  const gap = Math.ceil(8 * zoom)
  const top = Math.ceil(topbarBottom * zoom) + gap
  const width = Math.max(
    0,
    Math.min(area.width - 2 * gap, Math.floor(Math.min(640, center.width - 24) * zoom)),
  )
  const height = Math.round((size === 'compact' ? 44 : 52) * zoom)
  const anchorBottom = composerTop === null ? center.y + center.height - 16 : composerTop - 12
  const origin =
    drag ??
    (position.mode === 'free'
      ? { x: position.xRatio * area.width, y: position.yRatio * area.height }
      : { x: (center.x + center.width / 2) * zoom - width / 2, y: anchorBottom * zoom - height })
  const bounds = {
    width,
    height,
    x: Math.max(gap, Math.min(area.width - width - gap, Math.round(origin.x))),
    y: Math.max(top, Math.min(area.height - height - gap, Math.round(origin.y))),
  }
  const css = { x: bounds.x / zoom, y: bounds.y / zoom, width: width / zoom, height: height / zoom }
  return {
    bounds,
    suppressed:
      width === 0 ||
      area.height < top + height + gap ||
      occluders.some((box) => intersectsSurface(css, box)),
  }
}
