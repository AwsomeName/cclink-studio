/**
 * Footprint placement on the board, as KiCad does it: a child's local position is rotated by
 * the footprint orientation (counter-clockwise as seen, Y down) and offset by the footprint
 * position. Back-side footprints already store their children mirrored in the file.
 */
import type { PcbPad } from './kicad-pcb'
import type { Point } from './kicad-schematic'

export function rotatePoint(point: Point, degrees: number): Point {
  if (!degrees) return point
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return {
    x: round(point.x * cos + point.y * sin),
    y: round(-point.x * sin + point.y * cos),
  }
}

export function footprintToBoard(footprint: { at: Point; angle: number }, local: Point): Point {
  const rotated = rotatePoint(local, footprint.angle)
  return { x: round(footprint.at.x + rotated.x), y: round(footprint.at.y + rotated.y) }
}

export function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

// Conservative search bounds must include both protruding trapezoid corners.
export function padReach(pad: PcbPad) {
  return (
    Math.hypot(
      pad.size.x + Math.abs(pad.rectDelta?.y ?? 0),
      pad.size.y + Math.abs(pad.rectDelta?.x ?? 0),
    ) / 2
  )
}
