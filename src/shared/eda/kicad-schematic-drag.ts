/**
 * KiCad's schematic "Drag" (G) as opposed to "Move" (M), ADR 0054 P1: when parts move, wires
 * connected to their pins, labels and junctions follow. A wire with both ends on moving points
 * moves as a whole; a wire with one end moving keeps its other end, and when it was horizontal or
 * vertical it keeps that direction and gets a new perpendicular segment to the moved point, so
 * wires stay orthogonal. Junctions sitting on moving points move with them.
 */
import { placedPins } from './kicad-connectivity'
import { pointKey } from './kicad-geometry'
import type { KicadSchematic, Point } from './kicad-schematic'

export interface DragPlan {
  /** Wires (and buses) that move as a whole. */
  moved: string[]
  /** Wires that keep one end: new end points, plus the bend segment when one is needed. */
  stretched: Array<{ uuid: string; points: [Point, Point]; added: [Point, Point] | null }>
  /** Junctions, labels and no-connect flags not selected but sitting on a moving point. */
  junctions: string[]
  /**
   * New wires keeping pin-to-pin connections: a moving pin that touched another part's pin
   * directly gets a wire (with a bend when needed) from where it was to where it goes.
   */
  added: Array<[Point, Point]>
}

const same = (a: Point, b: Point): boolean => pointKey(a) === pointKey(b)
const round = (value: number): number => Math.round(value * 10000) / 10000

/** The connection points of the selected items (pins, label anchors, junctions, flags). */
export function movingPoints(schematic: KicadSchematic, uuids: string[]): Set<string> {
  const selected = new Set(uuids)
  const keys = new Set<string>()
  for (const symbol of schematic.symbols) {
    if (!selected.has(symbol.uuid)) continue
    for (const pin of placedPins(schematic, symbol)) keys.add(pointKey(pin.at))
  }
  for (const item of [...schematic.labels, ...schematic.junctions, ...schematic.noConnects]) {
    if (selected.has(item.uuid)) keys.add(pointKey(item.at))
  }
  for (const entry of schematic.busEntries) {
    if (selected.has(entry.uuid)) {
      keys.add(pointKey(entry.at))
      keys.add(pointKey(entry.end))
    }
  }
  for (const sheet of schematic.sheets) {
    if (selected.has(sheet.uuid)) for (const pin of sheet.pins) keys.add(pointKey(pin.at))
  }
  return keys
}

export function planDrag(
  schematic: KicadSchematic,
  uuids: string[],
  dx: number,
  dy: number,
): DragPlan {
  const selected = new Set(uuids)
  const moving = movingPoints(schematic, uuids)
  const plan: DragPlan = { moved: [], stretched: [], junctions: [], added: [] }
  if (dx === 0 && dy === 0) return plan
  for (const wire of schematic.wires) {
    if (selected.has(wire.uuid) || wire.points.length < 2) continue
    const a = wire.points[0]
    const b = wire.points[wire.points.length - 1]
    const aMoves = moving.has(pointKey(a))
    const bMoves = moving.has(pointKey(b))
    if (aMoves && bMoves) {
      plan.moved.push(wire.uuid)
      continue
    }
    if (!aMoves && !bMoves) continue
    const fixed = aMoves ? b : a
    const from = aMoves ? a : b
    const to = { x: round(from.x + dx), y: round(from.y + dy) }
    const horizontal = a.y === b.y
    const vertical = a.x === b.x
    let corner: Point | null = null
    if (horizontal && to.y !== fixed.y) corner = { x: to.x, y: fixed.y }
    else if (vertical && to.x !== fixed.x) corner = { x: fixed.x, y: to.y }
    // The bend sits on the fixed end itself: the wire simply turns into the other direction.
    if (corner && same(corner, fixed)) corner = null
    const end = corner ?? to
    const points: [Point, Point] = aMoves ? [end, fixed] : [fixed, end]
    plan.stretched.push({
      uuid: wire.uuid,
      points,
      added: corner && !same(corner, to) ? [corner, to] : null,
    })
  }
  for (const item of [...schematic.junctions, ...schematic.labels, ...schematic.noConnects]) {
    if (!selected.has(item.uuid) && moving.has(pointKey(item.at))) plan.junctions.push(item.uuid)
  }
  // Pin-to-pin: another (unmoved) part's pin on a moving point.
  const linked = new Set<string>()
  for (const symbol of schematic.symbols) {
    if (selected.has(symbol.uuid)) continue
    for (const pin of placedPins(schematic, symbol)) {
      const key = pointKey(pin.at)
      if (!moving.has(key) || linked.has(key)) continue
      linked.add(key)
      const to = { x: round(pin.at.x + dx), y: round(pin.at.y + dy) }
      if (dx !== 0 && dy !== 0) {
        const corner = { x: to.x, y: pin.at.y }
        plan.added.push([pin.at, corner], [corner, to])
      } else plan.added.push([pin.at, to])
    }
  }
  return plan
}
