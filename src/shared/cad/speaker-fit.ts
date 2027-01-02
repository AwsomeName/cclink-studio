import { speakerFit, fitAxis, offset, type SpeakerFit, type FitAxis } from './speaker-spec'
export { speakerFit, fitAxis, type SpeakerFit, type FitAxis }
import { outerForm, type FormCurves, type OuterForm, type FormPreview } from './outer-form'
import { benchScope, benchData, trialFile, type BenchScope } from './cable-bench'
import { hingeSpec, type Hinge, type MotionReport } from './hinge'
import { z } from 'zod'
import { stepAssembly, assemblyInstance, type AssemblyInstance } from './product-design/assembly'
const absolutePathSchema = z
  .string()
  .max(32768)
  .regex(/^(?:\/|[A-Za-z]:[\\/])[^\0\r\n]+$/)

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
const task = absolutePathSchema.refine((p) => p.endsWith('/design.json'))
const wall = z
  .strictObject({
    point: z.tuple([offset, offset, offset]),
    minimum: z.number().positive().max(1000),
  })
  .optional()
const replacement = z.string().min(1).max(1024).optional()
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
const formRequest = { ...request, form: outerForm, previewHash: digest, resume: z.boolean() }

export const lockedStep = z.strictObject({
  file: z.string().regex(/^V[1-9]\d{0,5}\.step$/),
  revision: z.uuid(),
  hash: digest,
})
export type BambuResult = {
  kind: 'openBambu'
  state: 'accepted' | 'unavailable' | 'invalid' | 'failed'
  message: string
}

export const designAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('openBambu'), path: task, version: lockedStep }),
  z.strictObject({ kind: z.literal('formDraft'), ...formRequest }),
  z.strictObject({ kind: z.literal('formCad'), ...formRequest, draft: digest }),
  z.strictObject({ kind: z.literal('formSave'), ...formRequest, draft: digest, proof: digest }),
  z.strictObject({
    kind: z.literal('inspectAssembly'),
    path: absolutePathSchema.refine((p) => /\.ste?p$/i.test(p)),
  }),
  z.strictObject({ kind: z.literal('listDesigns'), folder: z.string().max(4096).optional() }),
  z.strictObject({
    kind: z.literal('readDesign'),
    path: task,
    view: z
      .strictObject({
        version: z
          .string()
          .regex(/^V[1-9]\d{0,5}\.step$/)
          .optional(),
      })
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('migrate'),
    path: absolutePathSchema.refine((p) => /\.work\.md$/i.test(p)),
    expectedHash: digest,
    preview: z.boolean().optional(),
    replacement,
  }),
  z.strictObject({ kind: z.literal('relink'), ...request, replacement }),
  z.strictObject({ kind: z.literal('verifyVersion'), ...request, wall }),
  z.strictObject({
    kind: z.literal('saveVersion'),
    ...request,
    revision: z.uuid(),
    proof: digest,
    wall,
  }),
  z.strictObject({
    kind: z.literal('import'),
    setup: z
      .strictObject({
        assembly: stepAssembly,
        title: z.string().trim().min(1).max(100),
        goal: z.string().trim().min(1).max(2000),
      })
      .optional(),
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
    path: absolutePathSchema.refine((p) => p.endsWith('/design.json') || /\.ste?p$/i.test(p)),
    point: z.tuple([offset, offset, offset]),
    axis: fitAxis,
    placement: assemblyInstance.optional(),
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
  | { kind: 'formFrame'; form: OuterForm }
  | {
      kind: 'formBuild'
      form: OuterForm
      curves: FormCurves
      frame?: import('./outer-form').FormFrame
    }
  | { kind: 'inspectAssembly' }
  | { kind: 'verify'; wall?: z.infer<typeof wall>; references: string[] }
  | { kind: 'baseline'; placement?: AssemblyInstance }
  | { kind: 'motion'; hinge: Hinge; fit?: SpeakerFit }
  | { kind: 'surface'; point: Triple }
  | { kind: 'measure'; point: Triple; axis: FitAxis; placement?: AssemblyInstance }
  | { kind: 'check'; fit: SpeakerFit }
  | { kind: 'pocket'; fit: SpeakerFit }
export interface AssemblyPreview {
  hash: string
  parts: { stl: string; size: number[] }[]
}
export interface DesignListing {
  kind: 'listDesigns'
  canReadBinary: boolean
  items: { path: string; title: string }[]
  files: { path: string; type: 'directory' | 'step' | 'text' }[]
}
export interface DesignGeometry {
  path: string
  hash: string
  target: AssemblyPreview['parts'][number]
  instances: AssemblyPreview['parts']
}
export type DesignResult =
  | BambuResult
  | DesignListing
  | { kind: 'cancel' }
  | {
      kind: 'readDesign'
      hash: string
      geometry?: DesignGeometry
      modelError?: string
      canReadBinary?: boolean
      document: import('./product-design/design-document').DesignDocument
    }
  | {
      kind: 'migrate'
      path: string
      data: import('./product-design/design-data').DesignData
      existing: boolean
    }
  | { kind: 'relink' }
  | {
      kind: 'verifyVersion'
      proof: string
      revision: string
      file: string
      measurements: import('./cad-script').CadScriptMeasurements
    }
  | FormPreview
  | ({ kind: 'inspectAssembly' } & AssemblyPreview)
  | { kind: 'saveVersion'; file: string; hash: string }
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

// Saved STEP files are immutable task outputs. The task record is their only index.
export function savedSteps(records: { text: string }[]) {
  return records.flatMap(({ text }) => {
    const m = /采纳零件 (V[1-9]\d{0,5}\.step) · ([a-f0-9-]{36}) · ([a-f0-9]{64})$/.exec(text)
    return m ? [{ file: m[1], revision: m[2], hash: m[3] }] : []
  })
}
