/**
 * Placement geometry for KiCad schematic symbols, following KiCad's TRANSFORM (sch_symbol.cpp):
 * library coordinates are Y-up in the file and flipped to Y-down on load; a placed symbol then
 * applies its rotation and mirror as a 2×2 integer matrix. File angles are counter-clockwise as
 * seen on screen.
 */
import type { LibPin, Point, SchSymbol } from './kicad-schematic'

/** KiCad TRANSFORM: x' = x1·x + y1·y, y' = x2·x + y2·y (Y-down space). */
export interface Transform {
  x1: number
  y1: number
  x2: number
  y2: number
}

const IDENTITY: Transform = { x1: 1, y1: 0, x2: 0, y2: 1 }

/** Matrix product a·b (b acts first); `+ 0` keeps -0 out of the integer entries. */
export function multiply(a: Transform, b: Transform): Transform {
  return {
    x1: a.x1 * b.x1 + a.y1 * b.x2 + 0,
    y1: a.x1 * b.y1 + a.y1 * b.y2 + 0,
    x2: a.x2 * b.x1 + a.y2 * b.x2 + 0,
    y2: a.x2 * b.y1 + a.y2 * b.y2 + 0,
  }
}

const ROTATE_CCW: Transform = { x1: 0, y1: 1, x2: -1, y2: 0 }
const MIRROR_X: Transform = { x1: 1, y1: 0, x2: 0, y2: -1 }
const MIRROR_Y: Transform = { x1: -1, y1: 0, x2: 0, y2: 1 }

/**
 * The symbol's transform: rotate, then mirror the rotated drawing. Verified against
 * `kicad-cli sch export netlist` on KiCad's demo projects, which include every rotation with
 * `(mirror x)` and `(mirror y)`.
 */
export function symbolTransform(angle: number, mirror: 'x' | 'y' | null): Transform {
  let transform = IDENTITY
  const quarterTurns = ((Math.round(angle / 90) % 4) + 4) % 4
  for (let index = 0; index < quarterTurns; index += 1) {
    transform = multiply(transform, ROTATE_CCW)
  }
  const mirrorMatrix = mirror === 'x' ? MIRROR_X : mirror === 'y' ? MIRROR_Y : IDENTITY
  return multiply(mirrorMatrix, transform)
}

export function applyTransform(transform: Transform, point: Point): Point {
  return {
    x: transform.x1 * point.x + transform.y1 * point.y,
    y: transform.x2 * point.x + transform.y2 * point.y,
  }
}

/** Library point (Y-up, as in the file) → absolute schematic point. */
export function libToSchematic(
  symbol: Pick<SchSymbol, 'at' | 'angle' | 'mirror'>,
  point: Point,
): Point {
  const transform = symbolTransform(symbol.angle, symbol.mirror)
  const local = applyTransform(transform, { x: point.x, y: -point.y })
  return { x: round(symbol.at.x + local.x), y: round(symbol.at.y + local.y) }
}

/** Unit vector a library pin points along (from its connection point towards the body), on screen. */
export function pinDirection(symbol: Pick<SchSymbol, 'angle' | 'mirror'>, pin: LibPin): Point {
  const radians = (pin.angle * Math.PI) / 180
  // Library angles are Y-up; flip to Y-down before the symbol transform.
  const local = { x: Math.round(Math.cos(radians)), y: -Math.round(Math.sin(radians)) }
  return applyTransform(symbolTransform(symbol.angle, symbol.mirror), local)
}

/** Coordinates are compared at 0.1 µm, well below KiCad's 1 µm schematic resolution. */
export function round(value: number): number {
  return Math.round(value * 10000) / 10000
}

export function pointKey(point: Point): string {
  return `${round(point.x)},${round(point.y)}`
}

/** True when `point` lies on segment a–b (inclusive), for axis-aligned and diagonal wires. */
export function onSegment(point: Point, a: Point, b: Point): boolean {
  const tolerance = 1e-4
  const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
  if (Math.abs(cross) > tolerance * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))) return false
  return (
    point.x >= Math.min(a.x, b.x) - tolerance &&
    point.x <= Math.max(a.x, b.x) + tolerance &&
    point.y >= Math.min(a.y, b.y) - tolerance &&
    point.y <= Math.max(a.y, b.y) + tolerance
  )
}
