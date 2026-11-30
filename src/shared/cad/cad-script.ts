import { z } from 'zod'

/** Versions written by `cad_run_script` live in `<workspace>/产品造型/<id>/`. */
export const CAD_SCRIPT_FOLDER = '产品造型'
export const CAD_SCRIPT_REVISION_KIND = 'cad-script-revision' as const
export const CAD_SCRIPT_MAX_CODE_LENGTH = 60_000

const revisionId = z.uuid()

export const cadScriptRequest = z.strictObject({
  brief: z
    .string()
    .trim()
    .min(1)
    .max(3000)
    .describe('用户这一轮的原话或修改要求，会写进版本记录。'),
  partName: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe('零件名，例如「底座」。新零件必填；基于已有版本修改时省略即可沿用。'),
  code: z
    .string()
    .min(1)
    .max(CAD_SCRIPT_MAX_CODE_LENGTH)
    .describe('完整的 replicad 建模函数体（JavaScript，必须 return 一个实体）。每版都写完整脚本。'),
  sourceId: revisionId
    .optional()
    .describe('基于哪个已有版本修改。会记录父子关系，并沿用父版的零件名和基体 STEP。'),
  baseStepPath: z
    .string()
    .min(1)
    .optional()
    .describe('当前工作空间内的 STEP/STP，例如供应商给的零件；脚本中以 `base` 变量读取该实体。'),
})
export type CadScriptRequest = z.infer<typeof cadScriptRequest>

const vector = z.strictObject({ x: z.number(), y: z.number(), z: z.number() })

export const cadScriptMeasurements = z.strictObject({
  bounds: z.strictObject({ min: vector, max: vector, size: vector }),
  volumeMm3: z.number(),
  surfaceAreaMm2: z.number(),
  solidCount: z.number().int().nonnegative(),
  faceCount: z.number().int().nonnegative(),
  valid: z.boolean(),
})
export type CadScriptMeasurements = z.infer<typeof cadScriptMeasurements>

export const cadScriptRevision = z.strictObject({
  kind: z.literal(CAD_SCRIPT_REVISION_KIND),
  id: revisionId,
  parentId: revisionId.nullable(),
  partName: z.string().min(1).max(60),
  generation: z.number().int().min(1),
  brief: z.string(),
  codeHash: z.string().regex(/^[a-f0-9]{64}$/),
  base: z
    .strictObject({
      sourcePath: z.string(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .nullable(),
  engine: z.string(),
  createdAt: z.string(),
  measurements: cadScriptMeasurements,
})
export type CadScriptRevision = z.infer<typeof cadScriptRevision>

/** Everything the worker sends back on success; files are already in the job directory. */
export interface CadScriptWorkerSuccess {
  ok: true
  measurements: CadScriptMeasurements
  engine: string
  logs: string[]
}

export interface CadScriptWorkerFailure {
  ok: false
  message: string
  logs: string[]
}

export type CadScriptWorkerResult = CadScriptWorkerSuccess | CadScriptWorkerFailure

export function cadScriptVersionLabel(
  revision: Pick<CadScriptRevision, 'partName' | 'generation'>,
) {
  return `${revision.partName}·第${revision.generation}版`
}
