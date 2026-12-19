import { z } from 'zod'
import { speakerFit } from './speaker-spec'
import type { Triple } from './speaker-fit'

const mm = z.number().min(-10000).max(10000)
export const outerForm = z
  .strictObject({
    point: z.tuple([mm, mm, mm]),
    length: z.number().min(2).max(60),
    width: z.number().min(1).max(25),
    rise: z
      .number()
      .min(-3)
      .max(3)
      .refine((v) => v === 0 || Math.abs(v) >= 0.1),
    minWall: z.number().min(0.01).max(500).optional(),
    fit: speakerFit.optional(),
    angle: z.number().min(-180).max(180),
  })
  .refine((f) => f.rise !== 0 || !!f.fit, '仅开槽需要已确认的喇叭参数')
  .refine((f) => f.rise >= 0 || !!f.minWall, '内收需要最小壁厚')
  .refine(
    (f) => !f.fit || f.minWall === undefined || f.minWall >= f.fit.minWall,
    '不能降低喇叭槽壁厚要求',
  )
export type OuterForm = z.infer<typeof outerForm>
export interface FormFrame {
  center: Triple
  normal: Triple
  along: Triple
  across: Triple
  skin: number[][]
}
// Each row is a pair of joined cubic Beziers in local mm. The control points
// come from evaluated Blender curves, never from the renderer or Agent.
export type FormCurves = Triple[][]
export interface FormReport {
  faces?: number
  added: number
  removed: number
  wall?: number
  relief: number
  pocket?: {
    depth: number
    wall: number
    removed: number
    overlapAfter: number
    lid: boolean
    motion: boolean
  }
  deviation: number
  samples: number
  rise: number
}
export interface FormPreview {
  kind: 'outerForm'
  backend: string
  input: string
  proof: string
  stl: string
  reference?: string
  report?: FormReport
}
