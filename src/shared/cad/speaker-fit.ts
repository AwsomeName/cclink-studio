import { benchScope, benchData, trialFile, type BenchScope } from './cable-bench'
import { hingeSpec, type Hinge, type MotionReport } from './hinge'
import { z } from 'zod'
import { workTaskResourcePath } from '../work-task/work-task-file'
const absolutePathSchema = z
  .string()
  .max(32768)
  .regex(/^(?:\/|[A-Za-z]:[\\/])[^\0\r\n]+$/)

const dimension = z.number().min(0.01).max(500)
const offset = z.number().min(-10000).max(10000)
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
export type Triple = [number, number, number]
/** Local +Z points out of the pocket; local +X marks the lead side. */
export const fitRotation: Record<FitAxis, { degrees: number; direction: Triple }> = {
  '+X': { degrees: 90, direction: [0, 1, 0] },
  '-X': { degrees: -90, direction: [0, 1, 0] },
  '+Y': { degrees: -90, direction: [1, 0, 0] },
  '-Y': { degrees: 90, direction: [1, 0, 0] },
  '+Z': { degrees: 0, direction: [1, 0, 0] },
  '-Z': { degrees: 180, direction: [1, 0, 0] },
}
export function fitOrientation(fit: SpeakerFit) {
  if (!fit.curve) return fitRotation[fit.axis]
  const [x, y, z] = fit.curve.normal
  const d = Math.hypot(x, y)
  if (d < 1e-10) return fitRotation[z < 0 ? '-Z' : '+Z']
  return { degrees: (Math.atan2(d, z) * 180) / Math.PI, direction: [-y / d, x / d, 0] as Triple }
}
export interface SurfacePoint {
  point: Triple
  normal: Triple
}
export interface Contact {
  overlap: number
  distance: number
}
export interface Closure {
  shell: Contact
  speaker: Contact
  wire: Contact | null
  issues: string[]
}
export interface FitReport {
  motion?: MotionReport
  closure: Closure | null
  wireBefore: number | null
  wireAfter: number | null
  wireGap: number | null
  overlapBefore: number
  overlapAfter: number
  removed: number
  wall: number
  coverGap: number | null
  sections: [number, number][]
  afterSections: [number, number][]
  protectedDelta: number
}
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const exportLabel = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[\p{L}\p{N} _().（）-]+$/u)
const task = absolutePathSchema.refine((p) => /\.work\.md$/i.test(p))
const request = { path: task, expectedHash: digest }
export const fitRecord = z.strictObject({
  input: digest,
  lidHash: digest.optional(),
  frameHash: digest.optional(),
  output: digest,
  fit: speakerFit,
  file: trialFile,
})
export type FitRecord = z.infer<typeof fitRecord>
/** Only extract a single complete measurement proposal. No inferred dimensions or file actions. */
export function readSpeakerSuggestion(text: string) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^SPEAKER\b/.test(line))
  const obj = lines.length === 1 && lines[0].match(/^SPEAKER\s*(\{[^{}]{1,500}\})$/)
  if (!obj) throw Error('最近回复没有唯一的完整喇叭尺寸。请补充读数，或手动填写。')
  try {
    const parsed = speakerFit
      .pick({ shape: true, width: true, height: true, length: true })
      .partial({ length: true })
      .parse(JSON.parse(obj[1]))
    if ((parsed.shape === 'box') !== (parsed.length !== undefined)) throw Error()
    return parsed
  } catch {
    throw Error('请核对直径或长宽以及总厚，单位为 mm。')
  }
}
export const designAction = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('import'),
    path: absolutePathSchema.refine((p) => /\.ste?p$/i.test(p)),
  }),
  z.strictObject({
    kind: z.literal('surface'),
    ...request,
    point: z.tuple([offset, offset, offset]),
  }),
  z.strictObject({
    kind: z.literal('measure'),
    ...request,
    point: z.tuple([offset, offset, offset]),
    axis: fitAxis,
  }),
  z.strictObject({
    kind: z.literal('motion'),
    ...request,
    hinge: hingeSpec,
    trial: trialFile.optional(),
  }),
  z.strictObject({ kind: z.literal('bench'), ...request, scope: benchScope, data: benchData }),
  z.strictObject({ kind: z.literal('check'), ...request, fit: speakerFit }),
  z.strictObject({ kind: z.literal('preview'), ...request, fit: speakerFit }),
  z.strictObject({
    kind: z.literal('export'),
    ...request,
    fit: speakerFit,
    input: digest,
    proof: digest,
    label: exportLabel.optional(),
  }),
  z.strictObject({
    kind: z.literal('trial'),
    ...request,
    file: fitRecord.shape.file,
    output: digest,
    outcome: z.enum(['通过', '退回', '待补件']),
    batch: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\r\n]+$/),
    note: z
      .string()
      .trim()
      .min(1)
      .max(800)
      .regex(/^[^\r\n]+$/),
  }),
])
export type DesignAction = z.infer<typeof designAction>
export type DesignJob =
  | { kind: 'baseline' }
  | { kind: 'motion'; hinge: Hinge; fit?: SpeakerFit }
  | { kind: 'surface'; point: Triple }
  | { kind: 'measure'; point: Triple; axis: FitAxis }
  | { kind: 'check'; fit: SpeakerFit }
  | { kind: 'pocket'; fit: SpeakerFit }
export type DesignResult =
  | { kind: 'import'; path: string; title: string }
  | {
      kind: 'motion'
      motion: MotionReport
      frameStl: string
      scope?: BenchScope
      trialStl?: string
      lidStl?: string
    }
  | { kind: 'bench'; hash: string; created: string }
  | ({ kind: 'surface' } & SurfacePoint)
  | { kind: 'measure'; sections: [number, number][]; input: string }
  | ({
      kind: 'check'
      motion?: MotionReport
      wire: Contact | null
      wireGap: number | null
      closure: Closure | null
      frameStl?: string
      lidStl?: string
      coverGap: number | null
    } & Contact)
  | {
      kind: 'preview'
      stl: string
      frameStl?: string
      lidStl?: string
      report: FitReport
      input: string
      proof: string
    }
  | { kind: 'export'; record: FitRecord; path: string; warning?: string }
  | { kind: 'trial' }
export function trialFits(records: { text: string }[]): FitRecord[] {
  const found: FitRecord[] = []
  for (const { text } of [...records].reverse()) {
    const tag = '试装件凭据 '
    const data = text.includes(tag) ? text.slice(text.indexOf(tag) + tag.length) : ''
    if (!data) continue
    try {
      found.push(fitRecord.parse(JSON.parse(data)))
    } catch {
      break
    }
  }
  return found
}
export function lastFit(records: { text: string }[]): FitRecord | null {
  return trialFits(records)[0] ?? null
}
