import type { AltiumBoardComponent, AltiumSheetNet, AltiumSheetText } from '@shared/altium-preview'
import type { TextBox } from './altium-text-overlaps'

/**
 * Read-only "整理文字": moves overlapping designators, parameters and net labels to the nearest
 * free spot without ever changing what a text says or whom it belongs to. The limits come from
 * docs/design/schematic-viewer-2026-12-07/product-logic.md §6.2 (sheet units, 1 = 10 mil).
 */
export const TIDY_LIMITS = {
  /** A part's designator or parameter moves at most this far. */
  partRadius: 45,
  /** A net label only slides along its own wire, at most this far. */
  labelSlide: 40,
  step: 2.5,
  /** Both overlap sides must exceed this to count, as in overlap detection. */
  minOverlap: 2,
  /** Stop and show the original sheet if a pass takes longer. */
  timeoutMs: 3000,
} as const

export interface TidyMove {
  index: number
  dx: number
  dy: number
  /** Dashed line from the moved text to its part, in SVG units. */
  leader?: [number, number, number, number]
}

export interface TidyResult {
  moves: TidyMove[]
  /** Overlapping text pairs before and after. */
  pairsBefore: number
  pairsAfter: number
  /** Texts still overlapping that had no safe place to go (kept where they were). */
  stuck: number[]
  degraded: boolean
}

type Box = TextBox
const overlapArea = (a: Box, b: Box): boolean =>
  Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > TIDY_LIMITS.minOverlap &&
  Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > TIDY_LIMITS.minOverlap
const touches = (a: Box, b: Box): boolean =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2
const shift = (box: Box, dx: number, dy: number): Box => ({
  x1: box.x1 + dx,
  y1: box.y1 + dy,
  x2: box.x2 + dx,
  y2: box.y2 + dy,
})
const rect = (part: AltiumBoardComponent): Box | null =>
  part.box
    ? {
        x1: part.box.x,
        y1: part.box.y,
        x2: part.box.x + part.box.width,
        y2: part.box.y + part.box.height,
      }
    : null
/** Gap between two boxes (0 when they touch). */
function gap(a: Box, b: Box): number {
  const dx = Math.max(0, a.x1 - b.x2, b.x1 - a.x2)
  const dy = Math.max(0, a.y1 - b.y2, b.y1 - a.y2)
  return Math.hypot(dx, dy)
}
/** Closest points of two boxes, for drawing a leader between them. */
function closest(a: Box, b: Box): [number, number, number, number] {
  const ax = Math.min(Math.max((b.x1 + b.x2) / 2, a.x1), a.x2)
  const ay = Math.min(Math.max((b.y1 + b.y2) / 2, a.y1), a.y2)
  return [ax, ay, Math.min(Math.max(ax, b.x1), b.x2), Math.min(Math.max(ay, b.y1), b.y2)]
}

type Segment = [number, number, number, number]
function segmentHitsBox([x1, y1, x2, y2]: Segment, box: Box): boolean {
  // Liang–Barsky clip: does any part of the segment lie strictly inside the box?
  let t0 = 0
  let t1 = 1
  const dx = x2 - x1
  const dy = y2 - y1
  const edges: Array<[number, number]> = [
    [-dx, x1 - box.x1],
    [dx, box.x2 - x1],
    [-dy, y1 - box.y1],
    [dy, box.y2 - y1],
  ]
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q <= 0) return false
    } else {
      const t = q / p
      if (p < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
      if (t0 >= t1) return false
    }
  }
  return true
}
function onSegment(x: number, y: number, [x1, y1, x2, y2]: Segment): boolean {
  if (x < Math.min(x1, x2) - 0.5 || x > Math.max(x1, x2) + 0.5) return false
  if (y < Math.min(y1, y2) - 0.5 || y > Math.max(y1, y2) + 0.5) return false
  const length = Math.hypot(x2 - x1, y2 - y1)
  return length > 0 && Math.abs((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) / length <= 0.5
}

function countPairs(boxes: Box[]): number {
  let pairs = 0
  const order = boxes.map((_, index) => index).sort((a, b) => boxes[a].x1 - boxes[b].x1)
  for (let i = 0; i < order.length; i++)
    for (let j = i + 1; j < order.length; j++) {
      if (boxes[order[j]].x1 > boxes[order[i]].x2 - TIDY_LIMITS.minOverlap) break
      if (overlapArea(boxes[order[i]], boxes[order[j]])) pairs++
    }
  return pairs
}

export function tidySheetText(input: {
  texts: AltiumSheetText[]
  boxes: Box[]
  components: AltiumBoardComponent[]
  nets: AltiumSheetNet[]
  drawnSegments?: Segment[]
  bounds: Box
  now?: () => number
}): TidyResult {
  const now = input.now ?? (() => performance.now())
  const started = now()
  const { texts, components, bounds } = input
  const boxes = input.boxes.map((box) => ({ ...box }))
  const pairsBefore = countPairs(boxes)
  const parts = new Map<string, Box>()
  const partBoxes: Array<{ designator: string; box: Box }> = []
  for (const part of components) {
    const box = rect(part)
    if (!box) continue
    parts.set(part.designator, box)
    partBoxes.push({ designator: part.designator, box })
  }
  const wires: Array<{ net: number; segment: Segment }> = []
  input.nets.forEach((net, index) => {
    for (let at = 0; at + 3 < net.segments.length; at += 4)
      wires.push({
        net: index,
        segment: net.segments.slice(at, at + 4) as Segment,
      })
  })

  // The drawing also includes unconnected wires and pin stubs missing from the netlist.
  const obstacles = input.drawnSegments ?? wires.map((wire) => wire.segment)
  const ambiguous = new Set<number>()
  const anchors = new Map<string, number>()
  texts.forEach((text, index) => {
    const key = JSON.stringify([text.text, text.x, text.y])
    const first = anchors.get(key)
    if (first === undefined) anchors.set(key, index)
    else {
      ambiguous.add(first)
      ambiguous.add(index)
    }
  })
  const clearance = (box: Box, margin: number): Box => ({
    x1: box.x1 - margin,
    y1: box.y1 - margin,
    x2: box.x2 + margin,
    y2: box.y2 + margin,
  })

  const moves: TidyMove[] = []
  const stuck = new Set<number>()
  const tried = new Set<number>()

  const fits = (
    index: number,
    box: Box,
    support: Segment | null,
    owner: string | null,
  ): boolean => {
    // The overlap detector trims line gaps. Allow ink, stroke width and a visible gap here.
    const safe = clearance(box, support ? 0.5 : 1.5)
    if (safe.x1 < bounds.x1 || safe.y1 < bounds.y1 || safe.x2 > bounds.x2 || safe.y2 > bounds.y2)
      return false
    for (let other = 0; other < boxes.length; other++)
      if (other !== index && touches(safe, boxes[other])) return false
    for (const part of partBoxes) if (touches(safe, part.box)) return false
    if (moves.some((move) => move.leader && segmentHitsBox(move.leader, safe))) return false
    for (const line of obstacles) {
      if (!segmentHitsBox(line, safe)) continue
      if (
        !support ||
        !(onSegment(line[0], line[1], support) && onSegment(line[2], line[3], support))
      )
        return false
    }
    if (owner) {
      // Must stay nearer its own part than any other part, or it would read as theirs.
      const own = parts.get(owner)
      if (!own) return false
      const mine = gap(box, own)
      for (const part of partBoxes) if (part.box !== own && gap(box, part.box) <= mine) return false
    }
    return true
  }

  /** Nearest safe offset for one text, or null. */
  const place = (index: number): Omit<TidyMove, 'index'> | null => {
    const text = texts[index]
    const owner = text.owner
    const box = boxes[index]
    if (owner?.kind === 'component' && owner.role !== 'pin') {
      const offsets: Array<[number, number]> = []
      const r = TIDY_LIMITS.partRadius
      for (let dx = -r; dx <= r; dx += TIDY_LIMITS.step)
        for (let dy = -r; dy <= r; dy += TIDY_LIMITS.step)
          if ((dx || dy) && Math.hypot(dx, dy) <= r) offsets.push([dx, dy])
      offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
      const own = parts.get(owner.designator)
      if (!own || partBoxes.filter((part) => part.designator === owner.designator).length !== 1)
        return null
      let alternate: Omit<TidyMove, 'index'> | null = null
      for (const [dx, dy] of offsets) {
        const moved = shift(box, dx, dy)
        if (!fits(index, moved, null, owner.designator)) continue
        // Give every moved part label a readable link, including short moves amongst neighbours.
        const [ax, ay, bx, by] = closest(moved, own)
        const cx = (own.x1 + own.x2) / 2,
          cy = (own.y1 + own.y2) / 2
        // Aim at the body centre and stop at its outline. Prefer a clear sightline over
        // a shorter move that visually points towards a neighbouring part's designator.
        const factor =
          1 /
          Math.max(
            Math.abs(ax - cx) / ((own.x2 - own.x1) / 2),
            Math.abs(ay - cy) / ((own.y2 - own.y1) / 2),
          )
        const direct: [number, number] = [cx + (ax - cx) * factor, cy + (ay - cy) * factor]
        const targets: Array<[number, number]> = [direct, [bx, by]]
        if (!alternate) {
          for (const fraction of [0.5, 0.15, 0.85]) {
            if (ay < own.y1 || ay > own.y2)
              targets.push([own.x1 + fraction * (own.x2 - own.x1), by])
            if (ax < own.x1 || ax > own.x2)
              targets.push([bx, own.y1 + fraction * (own.y2 - own.y1)])
          }
        }
        for (const [tx, ty] of targets) {
          const leader: Segment = [ax, ay, tx, ty]
          if (Math.hypot(tx - ax, ty - ay) < 4) continue
          if (boxes.some((other, i) => i !== index && segmentHitsBox(leader, other))) continue
          if (partBoxes.some((p) => p.box !== own && segmentHitsBox(leader, p.box))) continue
          if (obstacles.some((wire) => onSegment((ax + tx) / 2, (ay + ty) / 2, wire))) continue
          if (tx === direct[0] && ty === direct[1]) return { dx, dy, leader }
          alternate ??= { dx, dy, leader }
        }
      }
      return alternate
    }
    if (owner?.kind === 'net' && owner.role === 'net-label') {
      // Slide along the wire the label sits on, keeping its anchor on that wire.
      for (const wire of wires) {
        const net = input.nets[wire.net]
        if (text.text !== net.name && !net.aliases?.includes(text.text)) continue
        if (!onSegment(text.x, text.y, wire.segment)) continue
        const [x1, y1, x2, y2] = wire.segment
        const length = Math.hypot(x2 - x1, y2 - y1)
        if (!length) continue
        const ux = (x2 - x1) / length
        const uy = (y2 - y1) / length
        const steps: number[] = []
        for (let t = TIDY_LIMITS.step; t <= TIDY_LIMITS.labelSlide; t += TIDY_LIMITS.step)
          steps.push(t, -t)
        for (const t of steps) {
          const ax = text.x + ux * t
          const ay = text.y + uy * t
          if (!onSegment(ax, ay, wire.segment)) continue
          if (fits(index, shift(box, ux * t, uy * t), wire.segment, null))
            return { dx: ux * t, dy: uy * t }
        }
      }
    }
    return null
  }
  const movable = (index: number): boolean => {
    const owner = texts[index].owner
    return (
      (owner?.kind === 'component' && owner.role !== 'pin') ||
      (owner?.kind === 'net' && owner.role === 'net-label')
    )
  }
  // Parameters give way first, then designators, then net labels.
  const rank = (index: number): number => {
    const owner = texts[index].owner
    if (owner?.kind === 'component') return owner.role === 'parameter' ? 0 : 1
    return 2
  }

  // Every accepted move clears its overlap without creating another. A single pass over
  // pairs is enough. Unresolved pairs stay visible and can still be expanded individually.
  let pairsAfter = 0
  for (let a = 0; a < boxes.length; a++) {
    if (now() - started >= TIDY_LIMITS.timeoutMs)
      return { moves: [], stuck: [], pairsBefore, pairsAfter: pairsBefore, degraded: true }
    for (let b = a + 1; b < boxes.length; b++) {
      if (!overlapArea(boxes[a], boxes[b])) continue
      const candidates = [a, b].filter(
        (index) => movable(index) && !ambiguous.has(index) && !tried.has(index),
      )
      for (const index of candidates.sort((x, y) => rank(x) - rank(y))) {
        tried.add(index)
        const offset = place(index)
        if (!offset) continue
        boxes[index] = shift(boxes[index], offset.dx, offset.dy)
        moves.push({ index, ...offset })
        break
      }
      // Both sides have now either moved or exhausted their safe candidates.
      if (overlapArea(boxes[a], boxes[b])) {
        pairsAfter++
        stuck.add(a)
        stuck.add(b)
      }
    }
  }
  return {
    moves,
    pairsBefore,
    pairsAfter,
    stuck: [...stuck].sort((a, b) => a - b),
    degraded: false,
  }
}

/** Moves the listed texts inside the worker's SVG; every other byte stays the same. */
export function applyTidyToSvg(svg: string, texts: AltiumSheetText[], moves: TidyMove[]): string {
  if (!moves.length) return svg
  const byIndex = new Map(moves.map((move) => [move.index, move]))
  const round = (value: number): string => String(+value.toFixed(4))
  return svg.replace(/<text\b([^>]*)\sdata-text="(\d+)"([^>]*)>/g, (whole, before, raw, after) => {
    const move = byIndex.get(Number(raw))
    const text = texts[Number(raw)]
    if (!move || !text) return whole
    const attributes = `${before} data-text="${raw}"${after}`
    if (/\stransform="translate\(/.test(attributes))
      return `<text${attributes.replace(
        /\stransform="translate\(\s*-?[\d.]+[\s,]+-?[\d.]+\s*\)/,
        ` transform="translate(${round(text.x + move.dx)} ${round(text.y + move.dy)})`,
      )}>`
    return `<text${attributes
      .replace(/\sx="-?[\d.]+"/, ` x="${round(text.x + move.dx)}"`)
      .replace(/\sy="-?[\d.]+"/, ` y="${round(text.y + move.dy)}"`)}>`
  })
}

/** Geometry from the existing serializer, including wires omitted by the electrical netlist. */
export function tidySheetGeometry(svg: string): { bounds: Box; drawnSegments: Segment[] } | null {
  const paper = svg.match(
    /<clipPath id="altium-sheet-paper"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/,
  )
  if (!paper) return null
  const [x, y, w, h] = paper.slice(1).map(Number)
  const drawnSegments: Segment[] = []
  for (const match of svg.matchAll(/<polyline data-record="27" points="([^"]+)"/g)) {
    const coords = match[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    for (let i = 2; i + 1 < coords.length; i += 2)
      drawnSegments.push([coords[i - 2], coords[i - 1], coords[i], coords[i + 1]])
  }
  for (const match of svg.matchAll(
    /<g data-record="2"><line x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g,
  ))
    drawnSegments.push(match.slice(1).map(Number) as Segment)
  return { bounds: { x1: x, y1: y, x2: x + w, y2: y + h }, drawnSegments }
}
