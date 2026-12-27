import { z } from 'zod'

const productPathSchema = z
  .string()
  .refine(
    (path) =>
      path.startsWith('product/') &&
      path.split('/').every((part) => part && part !== '.' && part !== '..'),
  )

export const productScreenItemSchema = z.object({
  id: z.string().optional(),
  text: z.string(),
  isNew: z.boolean().optional(),
})

export const productScreenStateSchema = z.object({
  name: z.string(),
  desc: z.string().optional(),
})

export const productScreenRouteStepSchema = z.object({
  id: z.string(),
  state: z.string().optional(),
  target: z.string().optional(),
  action: z.string().optional(),
  caption: z.string().optional(),
  expect: z.string().optional(),
  happen: z.array(z.string()).optional(),
  look: z.array(z.string()).optional(),
  goto: z.string().optional(),
})

export const productScreenRouteSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string().optional(),
  preset: z.string().optional(),
  items: z.array(productScreenRouteStepSchema),
})

export const productScreenSpecSchema = z.object({
  by: z.string().optional(),
  happen: z.array(productScreenItemSchema),
  look: z.array(productScreenItemSchema),
  states: z.array(productScreenStateSchema),
  steps: z.array(productScreenRouteSchema).optional(),
})

export const productScreenRedrawSchema = z.object({
  turnId: z.string(),
  state: z.string(),
  engine: z.string().optional(),
  note: z.string().optional(),
  startedAt: z.string().optional(),
})

export const productScreenWorkflowSchema = z.object({
  design: z.enum(['已定', '未定', '挑 A/B', '需重定']),
  development: z.string(),
  badge: z.string(),
  confirmed: z.boolean(),
  hasAlternativeB: z.boolean(),
  digest: z.string().optional(),
  busy: z.boolean().optional(),
  confirmReason: z.string().optional(),
  startReason: z.string().optional(),
  jobId: z.string().optional(),
  detail: z.string().optional(),
  lastRedraw: productScreenRedrawSchema.optional(),
})

export const productDevelopJobSchema = z.object({
  jobId: z.string(),
  status: z.string(),
  label: z.string(),
  screens: z.array(z.string()),
  outcomes: z.record(z.string(), z.string()),
  detail: z.string().optional(),
  startedAt: z.string().optional(),
  attempt: z.number().int().positive().optional(),
  requestId: z.string().optional(),
  canCancel: z.boolean(),
  canRetry: z.boolean(),
})

export const productFeatureWorkflowSchema = z.object({
  total: z.number().int().nonnegative(),
  confirmed: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  pendingAsks: z.number().int().nonnegative(),
  designDone: z.boolean(),
  developmentDone: z.boolean(),
  casesCount: z.number().int().nonnegative(),
  gapsCount: z.number().int().nonnegative(),
  casesConfirmed: z.boolean(),
  casesStatus: z.string().optional(),
  iterateStatus: z.string().optional(),
  finalSigned: z.boolean(),
  badgeText: z.string(),
  badgeTone: z.enum(['done', 'warn', 'muted']),
  devJobs: z.array(productDevelopJobSchema).optional(),
})

export const productPrincipleSchema = z.object({
  name: z.string(),
  says: z.string(),
})

export const productNodeIssueItemSchema = z.object({
  text: z.string(),
  at: z.string().optional(),
})

const productNodeSchema = z.object({
  key: z.string(),
  id: z.string().nullable(),
  kind: z.enum(['group', 'feature', 'screen', 'scene']),
  name: z.string(),
  path: productPathSchema,
  parentKey: z.string().nullable(),
  featureId: z.string().nullable(),
  roundId: z.string().nullable(),
  issues: z.array(z.string()),
  bindable: z.boolean(),
  description: z.string(),
  references: z.array(z.string()),
  // 以下为可选扩展字段，仅在产品书/效果图资料存在对应信息时附带，兼容既有严格契约。
  number: z.string().optional(),
  screenIndex: z.number().int().positive().optional(),
  form: z.string().optional(),
  role: z.string().optional(),
  oneline: z.string().optional(),
  tags: z.array(z.string()).optional(),
  principles: z.array(productPrincipleSchema).optional(),
  asks: z.array(z.string()).optional(),
  nodeIssues: z.array(productNodeIssueItemSchema).optional(),
  mockupPath: productPathSchema.optional(),
  alternativeMockupPath: productPathSchema.optional(),
  screenSpec: productScreenSpecSchema.optional(),
  alternativeSpec: productScreenSpecSchema.optional(),
  screenWorkflow: productScreenWorkflowSchema.optional(),
  featureWorkflow: productFeatureWorkflowSchema.optional(),
})

export const productSnapshotSchema = z.object({
  productId: z.string().nullable(),
  status: z.enum(['ready', 'partial', 'empty', 'error']),
  complete: z.boolean(),
  nodes: z.array(productNodeSchema),
  issues: z.array(z.string()),
  format: z.enum(['studio', 'book']).optional(),
  productName: z.string().optional(),
})

// Filled by the active workspace host only, never by project YAML.
export const productScanSchema = productSnapshotSchema.extend({
  workspacePath: z.string().min(1),
  activationGeneration: z.number().int().nonnegative(),
  productRoot: z.literal('product'),
  scanSequence: z.number().int().positive(),
  mockupOrigin: z.string().optional(),
})

export const productDefineActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('confirm'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('withdraw'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().optional(),
  }),
  z.object({
    action: z.literal('pick'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    side: z.enum(['a', 'b']),
  }),
  z.object({
    action: z.literal('redraw'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    note: z.string().max(4000).optional(),
    engine: z.string().max(64).optional(),
  }),
])

export const productDefineResultSchema = z.object({
  ok: z.literal(true),
  action: z.enum(['confirm', 'withdraw', 'pick', 'redraw']),
  featurePath: productPathSchema,
  screenId: z.string(),
  digest: z.string().optional(),
  confirmation: z.string().optional(),
  turnId: z.string().optional(),
  archivedPaths: z.array(z.string()).optional(),
  prompt: z.string().optional(),
  message: z.string(),
})

export const productDevelopActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('enqueue'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screens: z.record(z.string().min(1).max(200), z.string().min(1)),
    requestId: z.string().min(1).max(128),
  }),
  z.object({
    action: z.literal('cancel'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    jobId: z.string().min(1).max(128),
    expectedStatus: z.string().min(1).max(64),
  }),
  z.object({
    action: z.literal('retry'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    jobId: z.string().min(1).max(128),
    expectedStatus: z.string().min(1).max(64),
    expectedAttempt: z.number().int().positive().optional(),
    decision: z.string().max(4000).optional(),
  }),
])

export const productDevelopResultSchema = z.object({
  ok: z.literal(true),
  action: z.enum(['enqueue', 'cancel', 'retry']),
  featurePath: productPathSchema,
  jobId: z.string(),
  status: z.string(),
  deduplicated: z.boolean().optional(),
  prompt: z.string().optional(),
  message: z.string(),
})

export type ProductScan = z.infer<typeof productScanSchema>
export type ProductSnapshot = z.infer<typeof productSnapshotSchema>
export type ProductNode = z.infer<typeof productNodeSchema>
export type ProductScreenSpec = z.infer<typeof productScreenSpecSchema>
export type ProductScreenState = z.infer<typeof productScreenStateSchema>
export type ProductScreenWorkflow = z.infer<typeof productScreenWorkflowSchema>
export type ProductDevelopJob = z.infer<typeof productDevelopJobSchema>
export type ProductFeatureWorkflow = z.infer<typeof productFeatureWorkflowSchema>
export type ProductDefineAction = z.infer<typeof productDefineActionSchema>
type OmitWorkspacePath<T> = T extends unknown ? Omit<T, 'workspacePath'> : never
export type ProductDefineActionInput = OmitWorkspacePath<ProductDefineAction>
export type ProductDefineResult = z.infer<typeof productDefineResultSchema>
export type ProductDevelopAction = z.infer<typeof productDevelopActionSchema>
export type ProductDevelopActionInput = OmitWorkspacePath<ProductDevelopAction>
export type ProductDevelopResult = z.infer<typeof productDevelopResultSchema>
