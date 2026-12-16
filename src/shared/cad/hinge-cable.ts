import { hingeAxis, type Cable, type Hinge } from './hinge'
import type { Triple } from './speaker-fit'
export type CableIssue =
  | 'short'
  | 'bend'
  | 'space'
  | 'exit'
  | 'invalid'
  | 'pinch'
  | 'rub'
  | 'clearance'
  | 'unknown'
export const cableLabels: Record<CableIssue, string> = {
  short: '线长不足',
  bend: '弯曲半径不足',
  space: '超出活动区',
  exit: '出线方向不符',
  invalid: '无法确定弧线',
  pinch: '夹线风险',
  rub: '单侧擦碰',
  clearance: '净余量不足',
  unknown: '待复核',
}
export type CableReading = {
  angle: number
  point: Triple
  part: string
  // Surface to surface opening at the same cable station, only for opposing sides.
  opening?: number
  sides?: [Triple, Triple]
  clearance: number
}
export type CableBand = { from: number; to: number; issue: CableIssue; sample: CableReading }
export type CableReport = {
  bands: CableBand[]
  farthest: CableReading
  narrowest?: CableReading
  closest: CableReading
  samples: number
}
export const delta = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const plus = (a: Triple, b: Triple, k = 1): Triple => [
  a[0] + k * b[0],
  a[1] + k * b[1],
  a[2] + k * b[2],
]
export const dot = (a: Triple, b: Triple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = ([x, y, z]: Triple, [a, b, c]: Triple): Triple => [
  y * c - z * b,
  z * a - x * c,
  x * b - y * a,
]
export const norm = (a: Triple) => Math.hypot(...a)
const unit = (a: Triple): Triple => {
  const l = norm(a)
  return l < 1e-10 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l]
}
const rad = Math.PI / 180
export function rotatePoint(h: Hinge, point: Triple, angle: number): Triple {
  const n = hingeAxis(h),
    p = delta(point, h.from),
    c = Math.cos(angle * rad)
  return plus(plus(plus(h.from, p, c), cross(n, p), Math.sin(angle * rad)), n, dot(n, p) * (1 - c))
}
// The endpoints swivel at the two guide mouths. A single minor arc is uniquely
// determined by its length, chord, and the selected side of the hinge.
export function cablePath(h: Hinge, c: Cable, angle: number) {
  const n = hingeAxis(h),
    a = c.fixed,
    b = rotatePoint(h, c.moving, angle)
  const chord = delta(b, a),
    d = norm(chord),
    dir = unit(chord)
  const lateral = cross(n, chord),
    side = unit(lateral)
  const axial = c.bow === 'up' || c.bow === 'down'
  const bow = (axial ? cross(dir, side) : side).map((v) =>
    c.bow === 'down' || c.bow === 'right' ? -v : v,
  ) as Triple
  const valid = d >= 0.001 && norm(lateral) > 1e-5 && d >= (2 * c.length) / Math.PI
  let lo = 0,
    hi = Math.PI / 2
  if (valid && d < c.length) {
    for (let i = 0; i < 48; i++) {
      const t = (lo + hi) / 2
      if (Math.sin(t) / t > d / c.length) lo = t
      else hi = t
    }
  }
  const half = lo,
    radius = half > 1e-7 ? c.length / (2 * half) : Infinity
  const middle = plus(a, chord, 0.5)
  const sag = Number.isFinite(radius) ? 2 * radius * Math.sin(half / 2) ** 2 : 0
  function at(u: number): Triple {
    if (!Number.isFinite(radius) || u === 0 || u === 1) return plus(a, chord, u)
    const x = half * (2 * u - 1)
    return plus(
      plus(middle, dir, radius * Math.sin(x)),
      bow,
      2 * radius * Math.sin((half + x) / 2) * Math.sin((half - x) / 2),
    )
  }
  function exitDot(exit: Cable['exitA'], sign: number) {
    if (exit === 'free') return 1
    const tangent = plus(plus([0, 0, 0], dir, sign * Math.cos(half)), bow, Math.sin(half))
    const normal: Triple = [0, 0, 0]
    normal['XYZ'.indexOf(exit[1])] = exit[0] === '+' ? 1 : -1
    return dot(
      tangent,
      sign > 0 ? normal : delta(rotatePoint(h, plus(h.from, normal), angle), h.from),
    )
  }
  const exit = Math.min(exitDot(c.exitA, 1), exitDot(c.exitB, -1))
  return { a, b, at, d, half, radius, sag, valid, exit, lateral: norm(lateral) }
}

// Squared chord length is a sinusoid. Include its interior extrema even when
// both end stops are clear or the sweep is signed in the other direction.
export function criticalAngles(h: Hinge, c: Cable) {
  const n = hingeAxis(h),
    a = delta(c.fixed, h.from),
    b = delta(c.moving, h.from)
  const base = Math.atan2(dot(a, cross(n, b)), dot(a, b) - dot(a, n) * dot(b, n)) / rad
  return [base - 180, base, base + 180].filter((v) => v / h.angle > 0 && v / h.angle < 1)
}
