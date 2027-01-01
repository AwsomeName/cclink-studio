import { z } from 'zod'
import { projectResourcePath } from '../../project-resource-path'
import { stepAssembly } from './assembly'
import { digest, fitRecord } from '../speaker-fit'

export const adoptedVersion = z.strictObject({
  file: z.string().regex(/^V[1-9]\d{0,5}\.step$/),
  revision: z.uuid(),
  hash: digest,
  detail: z.string().optional(),
})
export type AdoptedVersion = z.infer<typeof adoptedVersion>
const trial = z.strictObject({
  receipt: fitRecord,
  detail: z.string(),
  results: z.array(
    z.strictObject({ outcome: z.enum(['通过', '退回', '待补件']), detail: z.string() }),
  ),
})
export const designData = z.strictObject({
  format: z.literal('cclink-design/1'),
  title: z.string().min(1).max(120),
  source: z.strictObject({
    path: projectResourcePath.refine((p) => /\.ste?p$/i.test(p)),
    hash: digest,
  }),
  assembly: stepAssembly.optional(),
  initialCopy: z.strictObject({ step: digest, preview: digest }).optional(),
  versions: z.array(adoptedVersion),
  trials: z.array(trial),
  notes: z.array(z.string()),
  migratedFromLegacyPath: projectResourcePath.optional(),
  migratedFromLegacyHash: digest.optional(),
})
export type DesignData = z.infer<typeof designData>
export function nextVersion(data: Pick<DesignData, 'versions' | 'assembly'>) {
  const last = data.versions.at(-1)
  return last
    ? Number(last.file.slice(1, -5)) + 1
    : data.assembly
      ? Math.max(1, ...data.assembly.map((a) => a.adopted?.version ?? 1)) + 1
      : 1
}
