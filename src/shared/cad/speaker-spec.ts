import { z } from 'zod'
import { hingeSpec } from './hinge'
import { workTaskResourcePath } from '../work-task/work-task-file'

const dimension = z.number().min(0.01).max(500)
export const offset = z.number().min(-10000).max(10000)
export const fitAxis = z.enum(['+X', '-X', '+Y', '-Y', '+Z', '-Z'])
const normal = z
  .tuple([z.number(), z.number(), z.number()])
  .refine((n) => Math.abs(Math.hypot(...n) - 1) < 1e-7)
export const speakerFit = z.strictObject({
  shape: z.enum(['round', 'box']),
  width: dimension,
  length: dimension,
  height: dimension,
  clearance: z.number().min(0).max(20),
  depth: dimension,
  minWall: dimension,
  cover: z.number().min(0).max(500).nullable(),
  x: offset,
  y: offset,
  z: offset,
  axis: fitAxis,
  turn: z.number().min(-360).max(360),
  curve: z.strictObject({ normal, relief: dimension }).optional(),
  hinge: hingeSpec.optional(),
  wire: z
    .strictObject({
      width: dimension,
      bend: z
        .strictObject({
          offset: offset.refine((v) => Math.abs(v) >= 0.01),
          span: dimension,
          radius: dimension,
          available: z.number().positive().max(2000).optional(),
        })
        .optional(),
      thickness: dimension,
      length: dimension,
      depth: dimension,
      gap: z.number().min(0).max(20),
    })
    .optional(),
  lid: z
    .strictObject({
      path: workTaskResourcePath.refine((p) => /\.ste?p$/i.test(p)),
      gap: z.number().min(0).max(20),
    })
    .optional(),
  guard: z.strictObject({ x: offset, y: offset, z: offset, radius: dimension }).optional(),
  source: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n]+$/),
})
export type SpeakerFit = z.infer<typeof speakerFit>
export type FitAxis = SpeakerFit['axis']
