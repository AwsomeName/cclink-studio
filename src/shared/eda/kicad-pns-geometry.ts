/**
 * KiRouter — a push-and-(sometimes-)shove PCB router.
 * Copyright (C) 2013-2014 CERN. Copyright The KiCad Developers.
 * Original author: Tomasz Wlostowski. SPDX-License-Identifier: GPL-3.0-or-later
 * Adapted from KiCad 10.0.8 pcbnew/router/pns_line.cpp (LINE::Walkaround)
 * and pns_walkaround.cpp. Coordinates here are mm, rounded to KiCad nanometres.
 */
import type { ClearanceShape } from './kicad-clearance'
import type { Point } from './kicad-schematic'

const eps = 1e-7
const dirs = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
] as const
const round = (n: number) => Math.round(n * 1e6) / 1e6
const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
export const samePoint = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps
export const lineLength = (line: Point[]) =>
  line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - line[i].x, p.y - line[i].y), 0)

export function simplifyLine(points: Point[]): Point[] {
  const out: Point[] = []
  for (const p of points) {
    const q = { x: round(p.x), y: round(p.y) }
    if (out.length && samePoint(q, out[out.length - 1])) continue
    while (out.length >= 2) {
      const prev = out[out.length - 2],
        mid = out[out.length - 1]
      const a = sub(mid, prev),
        b = sub(q, mid)
      if (Math.abs(cross(a, b)) > 1e-6 || a.x * b.x + a.y * b.y < 0) break
      out.pop()
    }
    out.push(q)
  }
  return out
}

/** Eight support planes enclose the obstacle, conductor radius and rule clearance.
 * Their intersections give 45-degree mitres even on a rotated pad or a capsule. */
export function clearanceHull(shape: ClearanceShape, clearance: number): Point[] {
  const points =
    shape.kind === 'circle'
      ? [shape.center]
      : shape.kind === 'capsule'
        ? [shape.a, shape.b]
        : shape.kind === 'polygon' && shape.corners
          ? [...shape.points, ...shape.corners.flatMap((arc) => arc.points)]
          : shape.points
  if (!points.length) return []
  const radius = clearance + ('radius' in shape ? (shape.radius ?? 0) : 0) + 0.000003
  const support = dirs.map(([x, y]) => {
    let max = -Infinity
    for (const p of points) max = Math.max(max, p.x * x + p.y * y)
    return max + radius * Math.hypot(x, y)
  })
  const corners = dirs.map(([x, y], i) => {
    const j = (i + 1) % 8,
      [u, v] = dirs[j],
      det = x * v - y * u
    return {
      x: (support[i] * v - support[j] * y) / det,
      y: (x * support[j] - u * support[i]) / det,
    }
  })
  return simplifyLine(corners)
}

interface Crossing {
  at: Point
  path: number
  edge: number
}
/** For each span inside the convex hull, retain the outside path, follow the
 * ordered hull vertices from the entry to the exit, then resume the input path. */
export function walkHull(line: Point[], hull: Point[], clockwise: boolean): Point[] | null {
  if (line.length < 2 || hull.length < 3) return null
  const inside = (p: Point) =>
    hull.every((a, i) => cross(sub(hull[(i + 1) % hull.length], a), sub(p, a)) > eps)
  if (inside(line[0]) || inside(line[line.length - 1])) return null
  const hits: Crossing[] = []
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1],
      d = sub(line[i], a)
    for (let j = 0; j < hull.length; j++) {
      const b = hull[j],
        e = sub(hull[(j + 1) % hull.length], b),
        den = cross(d, e)
      if (Math.abs(den) < eps) continue
      const diff = sub(b, a),
        t = cross(diff, e) / den,
        u = cross(diff, d) / den
      if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) continue
      hits.push({
        at: { x: a.x + t * d.x, y: a.y + t * d.y },
        path: i - 1 + Math.max(0, Math.min(1, t)),
        edge: (j + Math.max(0, Math.min(1, u))) % hull.length,
      })
    }
  }
  hits.sort((a, b) => a.path - b.path)
  const cuts = hits.filter((p, i) => !i || Math.abs(p.path - hits[i - 1].path) > eps)
  const out: Point[] = [line[0]]
  let last = 0
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1],
      to = cuts[i]
    const mid = (from.path + to.path) / 2,
      k = Math.min(Math.floor(mid), line.length - 2),
      fraction = mid - k
    if (
      !inside({
        x: line[k].x + fraction * (line[k + 1].x - line[k].x),
        y: line[k].y + fraction * (line[k + 1].y - line[k].y),
      })
    )
      continue
    for (let k = Math.floor(last) + 1; k < from.path; k++) out.push(line[k])
    out.push(from.at)
    const n = hull.length
    if (clockwise) {
      const end = to.edge + (to.edge < from.edge ? n : 0)
      for (let j = Math.floor(from.edge) + 1; j < end - eps; j++) out.push(hull[j % n])
    } else {
      const end = to.edge - (to.edge > from.edge ? n : 0)
      for (let j = Math.ceil(from.edge) - 1; j > end + eps; j--) out.push(hull[(j + n) % n])
    }
    out.push(to.at)
    last = to.path
  }
  for (let k = Math.floor(last) + 1; k < line.length; k++) out.push(line[k])
  return simplifyLine(out)
}
