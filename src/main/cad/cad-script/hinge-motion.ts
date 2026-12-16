import { inspectCable } from './cable-motion'
import {
  hingeAxis,
  type Hinge,
  type MotionBand,
  type MotionSample,
  type MotionReport,
} from '../../../shared/cad/hinge'
import type { Triple } from '../../../shared/cad/speaker-fit'

type Kernel = Record<string, any>
const round = (v: number) => Math.round(v * 1e6) / 1e6
function radialBound(shape: Kernel, h: Hinge, axis: Triple) {
  const bounds = shape.boundingBox.bounds
  let max = 0
  for (let i = 0; i < 8; i++) {
    const [x, y, z] = h.from.map((v, j) => bounds[(i >> j) & 1][j] - v)
    const [a, b, c] = axis
    max = Math.max(max, Math.hypot(y * c - z * b, z * a - x * c, x * b - y * a))
  }
  if (!Number.isFinite(max)) throw Error('铰链回转半径无效')
  return max
}

// Every point moves at most the chord for the largest radius over half an interval.
// A cell is clear only when its entire swept range is separated, including numerical margin.
export function inspectMotion(
  r: Kernel,
  h: Hinge,
  frame: Kernel,
  parts: Record<string, Kernel | null>,
): MotionReport {
  const axis = hingeAxis(h)
  const fixedRadius = radialBound(frame, h, axis)
  const bands: MotionBand[] = []
  const checked: string[] = []
  let worst: MotionSample | undefined
  let samples = 0
  const limit = h.gap + 0.00001
  for (const [part, body] of Object.entries(parts)) {
    if (!body) continue
    checked.push(part)
    const radius = Math.min(fixedRadius, radialBound(body, h, axis)) + 0.0001
    const tool = new r.DistanceTool()
    const cache = new Map<number, MotionSample>()
    function sample(t: number): MotionSample {
      const hit = cache.get(t)
      if (hit) return hit
      const angle = t * h.angle
      const moving = body!.clone().rotate(angle, h.from, axis)
      try {
        const gap = tool.distanceBetween(moving, frame)
        if (
          !tool.wrapped.IsDone() ||
          !Number.isFinite(gap) ||
          gap < 0 ||
          !tool.wrapped.NbSolution()
        )
          throw Error(part + ' 间距计算失败，请复核装配位置')
        const p = tool.wrapped.PointOnShape2(1)
        const point: Triple = [round(p.X()), round(p.Y()), round(p.Z())]
        if (!point.every(Number.isFinite)) throw Error('最近点无效')
        const value = { angle: round(angle), gap: round(gap), part, point }
        samples++
        if (!worst || value.gap < worst.gap) worst = value
        cache.set(t, value)
        return value
      } finally {
        moving.delete()
      }
    }
    function visit(lo: number, hi: number) {
      const mid = (lo + hi) / 2
      const a = sample(lo),
        m = sample(mid),
        b = sample(hi)
      const sweep = Math.abs(h.angle) * (hi - lo)
      if (m.gap - 2 * radius * Math.sin((sweep * Math.PI) / 720) > limit) return
      const closest = [a, m, b].sort((x, y) => x.gap - y.gap)[0]
      if (sweep > 0.125 && cache.size < 385 && !(a.gap === 0 && m.gap === 0 && b.gap === 0)) {
        visit(lo, mid)
        visit(mid, hi)
        return
      }
      const status = closest.gap <= 0.000001 ? 'contact' : closest.gap < h.gap ? 'gap' : 'unknown'
      const last = bands.at(-1)
      if (last && last.part === part && last.status === status && last.to === a.angle) {
        last.to = b.angle
        if (closest.gap < last.sample.gap) last.sample = closest
      } else bands.push({ part, from: a.angle, to: b.angle, sample: closest, status })
    }
    try {
      // Seed the full range before refining so a long contact cannot starve the opposite end.
      for (let i = 0; i <= 32; i++) sample(i / 32)
      for (let i = 0; i < 16; i++) visit(i / 16, (i + 1) / 16)
    } finally {
      tool.delete()
    }
  }
  if (!worst) throw Error('没有可检查的活动件')
  bands.sort((a, b) => Math.abs(a.from) - Math.abs(b.from))
  return {
    bands,
    worst,
    parts: checked,
    samples,
    cable: h.cable ? inspectCable(r, h, h.cable, frame, parts) : undefined,
  }
}
