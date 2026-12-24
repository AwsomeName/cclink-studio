import { z } from 'zod'

const productNodeSchema = z.object({
  key: z.string(),
  id: z.string().nullable(),
  kind: z.enum(['group', 'feature', 'screen', 'scene']),
  name: z.string(),
  path: z
    .string()
    .refine(
      (path) =>
        path.startsWith('product/') &&
        path.split('/').every((part) => part && part !== '.' && part !== '..'),
    ),
  parentKey: z.string().nullable(),
  featureId: z.string().nullable(),
  roundId: z.string().nullable(),
  issues: z.array(z.string()),
  bindable: z.boolean(),
  description: z.string(),
  references: z.array(z.string()),
})
export const productSnapshotSchema = z.object({
  productId: z.string().nullable(),
  status: z.enum(['ready', 'partial', 'empty', 'error']),
  complete: z.boolean(),
  nodes: z.array(productNodeSchema),
  issues: z.array(z.string()),
})
// Filled by the active workspace host only, never by project YAML.
export const productScanSchema = productSnapshotSchema.extend({
  workspacePath: z.string().min(1),
  activationGeneration: z.number().int().nonnegative(),
  productRoot: z.literal('product'),
  scanSequence: z.number().int().positive(),
})
export type ProductScan = z.infer<typeof productScanSchema>
export type ProductSnapshot = z.infer<typeof productSnapshotSchema>
export type ProductNode = z.infer<typeof productNodeSchema>
