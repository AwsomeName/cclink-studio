import type { CableReport } from './hinge-cable'
import { z } from 'zod'
import { workTaskResourcePath } from '../work-task/work-task-file'
const coord = z.number().min(-10000).max(10000)
const point = z.tuple([coord, coord, coord])
const size = z.number().min(0.01).max(500)
const exit = z.enum(['free', '+X', '-X', '+Y', '-Y', '+Z', '-Z'])
export const cableSpec = z.strictObject({
  fixed: point,
  moving: point,
  length: size,
  diameter: z.number().min(0.05).max(20),
  radius: size,
  margin: z.number().min(0).max(20),
  space: size,
  bow: z.enum(['left', 'right', 'up', 'down']),
  exitA: exit,
  exitB: exit,
})
export type Cable = z.infer<typeof cableSpec>
export const hingeSpec = z
  .strictObject({
    cable: cableSpec.optional(),
    path: workTaskResourcePath.refine((p) => /\.ste?p$/i.test(p)),
    from: point,
    to: point,
    angle: z
      .number()
      .min(-180)
      .max(180)
      .refine((a) => Math.abs(a) >= 0.1),
    gap: z.number().min(0).max(20),
  })
  .refine((h) => Math.hypot(...h.to.map((v, i) => v - h.from[i])) >= 0.01)
export type Hinge = z.infer<typeof hingeSpec>
export function hingeAxis(h: Hinge): [number, number, number] {
  const a = h.to.map((v, i) => v - h.from[i])
  const l = Math.hypot(...a)
  return [a[0] / l, a[1] / l, a[2] / l]
}
export type MotionSample = {
  angle: number
  part: string
  gap: number
  point: [number, number, number]
}
export type MotionBand = {
  from: number
  to: number
  part: string
  status: 'contact' | 'gap' | 'unknown'
  sample: MotionSample
}
export type MotionReport = {
  cable?: CableReport
  bands: MotionBand[]
  worst: MotionSample
  parts: string[]
  samples: number
}

export function motionBlocked(r?: MotionReport) {
  return !!(r?.bands.length || r?.cable?.bands.length)
}
