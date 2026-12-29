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
  casesPreConfirmed: z.boolean().optional(),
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

export const productAskItemSchema = z.object({
  index: z.number().int().nonnegative(),
  text: z.string(),
  suggest: z.string().optional(),
  options: z.array(z.string()),
  chosen: z.string().optional(),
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
  /** 仅合法嵌套画面携带。parentKey 指向父画面，featureId 仍为业务归属。 */
  parentScreenId: z.string().optional(),
  sceneSpec: z
    .object({
      trigger: z.string(),
      response: z.string(),
      result: z.string(),
    })
    .optional(),
  form: z.string().optional(),
  role: z.string().optional(),
  oneline: z.string().optional(),
  tags: z.array(z.string()).optional(),
  principles: z.array(productPrincipleSchema).optional(),
  asks: z.array(z.string()).optional(),
  askItems: z.array(productAskItemSchema).optional(),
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

const treePath = productPathSchema.refine(
  (value) => !/[\\\p{Cc}]/u.test(value) && value.length <= 4096,
)
const treeName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}]+$/u)
const workspace = { workspacePath: z.string().min(1) }
const treeTarget = { path: treePath, id: z.string().min(1).max(200) }
const treeParent = z.object(treeTarget).strict().nullable()
const suggestion = z.object({ source: z.string().min(1).max(4096), name: treeName })
const remapping = z.object({ ...treeTarget, newId: z.string().uuid() }).strict()

export const productTreeActionSchema = z.discriminatedUnion('action', [
  z.object({ ...workspace, action: z.literal('previewSource') }).strict(),
  z
    .object({
      ...workspace,
      action: z.literal('importSource'),
      sources: z.array(suggestion.shape.source).min(1).max(100),
    })
    .strict(),
  z
    .object({
      ...workspace,
      action: z.literal('create'),
      parent: treeParent,
      kind: productNodeSchema.shape.kind,
      name: treeName,
    })
    .strict(),
  z.object({ ...workspace, action: z.literal('rename'), ...treeTarget, name: treeName }).strict(),
  z.object({ ...workspace, action: z.literal('move'), ...treeTarget, parent: treeParent }).strict(),
  z.object({ ...workspace, action: z.literal('delete'), ...treeTarget }).strict(),
  z.object({ ...workspace, action: z.literal('previewCopy'), ...treeTarget }).strict(),
  z
    .object({
      ...workspace,
      action: z.literal('resolveCopy'),
      ...treeTarget,
      mapping: z.array(remapping).min(1).max(3000),
    })
    .strict(),
  z.object({ ...workspace, action: z.literal('recover') }).strict(),
])
export const productTreeResultSchema = z.object({
  message: z.string(),
  path: treePath.optional(),
  suggestions: z.array(suggestion).optional(),
  mapping: z.array(remapping).optional(),
})
export type ProductTreeAction = z.infer<typeof productTreeActionSchema>
export type ProductTreeActionInput = OmitWorkspacePath<ProductTreeAction>
export type ProductTreeResult = z.infer<typeof productTreeResultSchema>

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
  z.object({
    action: z.literal('answerAsk'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    askIndex: z.number().int().nonnegative(),
    choice: z.string().max(500),
  }),
])

export const productDefineResultSchema = z.object({
  ok: z.literal(true),
  action: z.enum(['confirm', 'withdraw', 'pick', 'redraw', 'answerAsk']),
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
  z.object({
    action: z.literal('completeJob'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    jobId: z.string().min(1).max(128),
    expectedStatus: z.string().min(1).max(64),
    outcome: z.enum(['已完成', '已完成（原有实现）']),
    note: z.string().max(2000).optional(),
  }),
  z.object({
    action: z.literal('verifyFeature'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
  }),
])

export const productDevelopResultSchema = z.object({
  ok: z.literal(true),
  action: z.enum(['enqueue', 'cancel', 'retry', 'completeJob', 'verifyFeature']),
  featurePath: productPathSchema,
  jobId: z.string(),
  status: z.string(),
  deduplicated: z.boolean().optional(),
  prompt: z.string().optional(),
  message: z.string(),
})

export const PRODUCT_CASE_SITUATIONS = [
  '正常进入',
  '另一种走法',
  '输错或拒绝',
  '中途打断',
  '打断后恢复',
  '和别的功能撞上',
] as const

export const PRODUCT_CASE_VERIFY_TYPES = ['机器', '素材', '人工'] as const

export const PRODUCT_CASE_UNASSIGNED = 'unassigned'

export const productCaseSituationSchema = z.enum(PRODUCT_CASE_SITUATIONS)
export const productCaseVerifySchema = z.enum(PRODUCT_CASE_VERIFY_TYPES)

export const productCasesReadInputSchema = z.object({
  workspacePath: z.string().min(1),
  featurePath: productPathSchema,
})

export const productCaseItemSchema = z.object({
  id: z.string().min(1),
  screen: z.string().min(1),
  type: productCaseSituationSchema,
  round: z.number().int().min(1).max(2),
  verify: productCaseVerifySchema,
  name: z.string(),
  given: z.string(),
  when: z.string(),
  then: z.string(),
  materials: z.array(z.string()).optional(),
  seen: z.boolean(),
  opinion: z.string().optional(),
  authorReason: z.string().optional(),
  reviewNote: z.string().optional(),
  sourceQuote: z.string().optional(),
  sourceScreen: z.string().optional(),
  blockingNote: z.string().optional(),
  status: z.enum(['通过', '待检查', '待修改', '需你定', '必须改', '待同步']),
})

export const productCaseCellSchema = z.object({
  situation: productCaseSituationSchema,
  count: z.number().int().nonnegative(),
  gap: z.string(),
  gapAuthorReason: z.string().optional(),
  gapReviewNote: z.string().optional(),
  hasQuestion: z.boolean(),
  state: z.enum(['covered', 'na', 'missing', 'question']),
})

export const productCaseBlockSchema = z.object({
  screenId: z.string().min(1),
  title: z.string(),
  isUnassigned: z.boolean(),
  digest: z.string(),
  designDigest: z.string(),
  designConfirmed: z.boolean(),
  cells: z.array(productCaseCellSchema),
  caseIds: z.array(z.string()),
  missing: z.number().int().nonnegative(),
  naCount: z.number().int().nonnegative(),
  confirmed: z.boolean(),
  changed: z.boolean(),
  reviewStatus: z.enum(['checked', 'stale', 'unreviewed']),
  confirmReason: z.string(),
  confirmationId: z.string().optional(),
})

export const productCaseQuestionSchema = z.object({
  id: z.string(),
  screen: z.string(),
  targetScreen: z.string().optional(),
  type: z.string(),
  text: z.string(),
  options: z.array(z.string()),
})

export const productCaseHistoryItemSchema = z.object({
  run: z.number().int().nonnegative().optional(),
  round: z.number().int().nonnegative().optional(),
  passed: z.boolean().optional(),
  summary: z.string(),
  detail: z.string().optional(),
})

export const productCasesSnapshotSchema = z.object({
  featurePath: productPathSchema,
  featureId: z.string(),
  featureName: z.string(),
  situations: z.array(productCaseSituationSchema),
  blocks: z.array(productCaseBlockSchema),
  cases: z.array(productCaseItemSchema),
  totalCases: z.number().int().nonnegative(),
  totalCells: z.number().int().nonnegative(),
  coveredCells: z.number().int().nonnegative(),
  naCells: z.number().int().nonnegative(),
  missingCells: z.number().int().nonnegative(),
  confirmedBlocks: z.number().int().nonnegative(),
  totalBlocks: z.number().int().nonnegative(),
  designDone: z.boolean(),
  developmentDone: z.boolean(),
  allCasesConfirmed: z.boolean(),
  stationPassed: z.boolean(),
  canConfirmAll: z.boolean(),
  confirmAllReason: z.string(),
  authoringStatus: z.string().optional(),
  authoringMessage: z.string().optional(),
  authoringRuns: z.number().int().nonnegative(),
  authoringRound: z.number().int().nonnegative(),
  questions: z.array(productCaseQuestionSchema),
  history: z.array(productCaseHistoryItemSchema),
  issues: z.array(z.string()),
})

export const productCasesActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('setGap'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    situation: productCaseSituationSchema,
    reason: z.string().min(1).max(500),
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('clearGap'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    situation: productCaseSituationSchema,
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('saveCase'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    caseId: z.string().min(1).max(120).optional(),
    screenId: z.string().min(1).max(200),
    situation: productCaseSituationSchema,
    round: z.number().int().min(1).max(2),
    verify: productCaseVerifySchema,
    name: z.string().min(1).max(200),
    given: z.string().min(1).max(4000),
    when: z.string().min(1).max(4000),
    then: z.string().min(1).max(4000),
    materials: z.array(z.string().min(1).max(200)).max(20).optional(),
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('deleteCase'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    caseId: z.string().min(1).max(120),
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().min(1),
    emptyMode: z.enum(['keep', 'later', 'gap']),
    gapReason: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal('toggleSeen'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    caseId: z.string().min(1).max(120),
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('author'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    mode: z.enum(['missing', 'write', 'screen', 'cell', 'opinion', 'sync']),
    screenId: z.string().min(1).max(200).optional(),
    situation: productCaseSituationSchema.optional(),
    caseId: z.string().min(1).max(120).optional(),
    note: z.string().max(2000).optional(),
    expectedDigest: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal('confirmBlock'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('confirmAll'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screens: z.record(z.string().min(1).max(200), z.string().min(1)),
  }),
  z.object({
    action: z.literal('withdrawConfirm'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().min(1),
  }),
  z.object({
    action: z.literal('syncDesign'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    expectedDigest: z.string().min(1),
  }),
])

export const productCasesResultSchema = z.object({
  ok: z.literal(true),
  action: z.enum([
    'setGap',
    'clearGap',
    'saveCase',
    'deleteCase',
    'toggleSeen',
    'author',
    'confirmBlock',
    'confirmAll',
    'withdrawConfirm',
    'syncDesign',
  ]),
  featurePath: productPathSchema,
  caseId: z.string().optional(),
  screenId: z.string().optional(),
  archivedPath: z.string().optional(),
  prompt: z.string().optional(),
  message: z.string(),
})

export const PRODUCT_ITERATE_RESULT_STATES = [
  'NOT_RUN',
  'PASSED',
  'FAILED',
  'SKIPPED',
  'BLOCKED',
] as const

export const PRODUCT_ISSUE_STATES = [
  'PENDING_CONFIRM',
  'CONFIRMED',
  'LOCATING',
  'PLAN_REVIEW',
  'FIXING',
  'RETEST',
  'ACCEPTANCE',
  'BLOCKED',
  'CLOSED',
  'MISJUDGED',
  'WONTFIX',
] as const

export const productIterateReadInputSchema = z.object({
  workspacePath: z.string().min(1),
  featurePath: productPathSchema,
})

export const productCaseResultSummarySchema = z.object({
  state: z.enum(PRODUCT_ITERATE_RESULT_STATES),
  note: z.string().optional(),
  at: z.string().optional(),
  appVersion: z.string().optional(),
  apkSha256: z.string().optional(),
  device: z.string().optional(),
  tester: z.string().optional(),
  testRunId: z.string().optional(),
  screenshots: z.array(z.string()).optional(),
  issueId: z.string().optional(),
})

export const productWalkSignSchema = z.object({
  verdict: z.enum(['PASSED', 'FAILED']),
  note: z.string(),
  at: z.string(),
  binding: z.string(),
  signer: z.string().optional(),
})

export const productIterateCaseSchema = z.object({
  id: z.string(),
  screen: z.string(),
  screenTitle: z.string(),
  type: productCaseSituationSchema,
  round: z.number().int().min(1).max(2),
  verify: productCaseVerifySchema,
  name: z.string(),
  given: z.string(),
  when: z.string(),
  then: z.string(),
  latestResult: productCaseResultSummarySchema,
  isWalkthrough: z.boolean(),
  walkBinding: z.string().optional(),
  walkSign: productWalkSignSchema.optional(),
  walkPassed: z.boolean(),
})

export const productComparisonItemSchema = z.object({
  item: z.string(),
  target: z.string(),
  actual: z.string(),
  verdict: z.enum(['一致', '不一致', '拿不准']),
  severity: z.enum(['无', '轻微', '一般', '严重']),
})

export const productScreenComparisonSchema = z.object({
  screenId: z.string(),
  valid: z.boolean(),
  checked: z.boolean(),
  conclusion: z.string(),
  note: z.string().optional(),
  at: z.string().optional(),
  designDigest: z.string().optional(),
  build: z.string().optional(),
  differencesCount: z.number().int().nonnegative(),
  items: z.array(productComparisonItemSchema),
})

export const productIterateIssueSchema = z.object({
  id: z.string(),
  state: z.enum(PRODUCT_ISSUE_STATES),
  open: z.boolean(),
  caseId: z.string(),
  caseName: z.string(),
  screenId: z.string().optional(),
  summary: z.string(),
  expected: z.string().optional(),
  diagnosis: z.string().optional(),
  plan: z.string().optional(),
  note: z.string().optional(),
  fixVersion: z.string().optional(),
  reproductions: z.number().int().nonnegative(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  filePath: z.string(),
})

export const productIterateJobSchema = z.object({
  jobId: z.string(),
  kind: z.enum(['retest', 'repair', 'compare', 'install']),
  status: z.string(),
  label: z.string(),
  screens: z.array(z.string()),
  cases: z.array(z.string()),
  detail: z.string().optional(),
  startedAt: z.string().optional(),
})

export const productIterateBlockSchema = z.object({
  screenId: z.string(),
  title: z.string(),
  isUnassigned: z.boolean(),
  designDigest: z.string(),
  casesDigest: z.string(),
  casesConfirmed: z.boolean(),
  machineTotal: z.number().int().nonnegative(),
  machinePassed: z.number().int().nonnegative(),
  machineFailed: z.number().int().nonnegative(),
  walkTotal: z.number().int().nonnegative(),
  walkPassed: z.number().int().nonnegative(),
  needsComparison: z.boolean(),
  comparison: productScreenComparisonSchema,
  openIssues: z.number().int().nonnegative(),
  testLabel: z.string(),
  checkLabel: z.string(),
})

export const productIterateGateCheckSchema = z.object({
  key: z.string(),
  label: z.string(),
  ok: z.boolean(),
  detail: z.string(),
})

export const productIterateSnapshotSchema = z.object({
  featurePath: productPathSchema,
  featureId: z.string(),
  featureName: z.string(),
  testedBuild: z.string(),
  developmentDone: z.boolean(),
  allCasesConfirmed: z.boolean(),
  blocks: z.array(productIterateBlockSchema),
  cases: z.array(productIterateCaseSchema),
  issuesList: z.array(productIterateIssueSchema),
  jobs: z.array(productIterateJobSchema),
  machineTotal: z.number().int().nonnegative(),
  machinePassed: z.number().int().nonnegative(),
  machineFailed: z.number().int().nonnegative(),
  openIssuesCount: z.number().int().nonnegative(),
  comparedScreens: z.number().int().nonnegative(),
  totalCompareScreens: z.number().int().nonnegative(),
  walkTotal: z.number().int().nonnegative(),
  walkPassed: z.number().int().nonnegative(),
  gateChecks: z.array(productIterateGateCheckSchema),
  reasons: z.array(z.string()),
  revision: z.string(),
  ready: z.boolean(),
  accepted: z.boolean(),
  finalSignedAt: z.string().optional(),
  finalNote: z.string().optional(),
  badge: z.string(),
  issues: z.array(z.string()),
})

export const productIterateActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('recordResult'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    caseId: z.string().min(1).max(120),
    state: z.enum(['PASSED', 'FAILED', 'SKIPPED', 'BLOCKED']),
    note: z.string().max(4000),
    appVersion: z.string().max(64).optional(),
    device: z.string().max(128).optional(),
    openIssue: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('updateIssue'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    issueId: z.string().regex(/^ISSUE-\d{4,}$/),
    caseId: z.string().min(1).max(120),
    nextState: z.enum(PRODUCT_ISSUE_STATES),
    note: z.string().max(2000).optional(),
    diagnosis: z.string().max(2000).optional(),
    plan: z.string().max(2000).optional(),
    fixVersion: z.string().max(128).optional(),
  }),
  z.object({
    action: z.literal('recordComparison'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    screenId: z.string().min(1).max(200),
    expectedDesignDigest: z.string(),
    conclusion: z.enum(['可交用户验收', '有差异', '需你定']),
    note: z.string().max(2000).optional(),
    items: z.array(productComparisonItemSchema).max(100).optional(),
  }),
  z.object({
    action: z.literal('walkSign'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    caseId: z.string().min(1).max(120),
    binding: z.string().min(1),
    verdict: z.enum(['PASSED', 'FAILED']),
    note: z.string().max(2000),
  }),
  z.object({
    action: z.literal('dispatch'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    kind: z.enum(['retest', 'repair', 'compare', 'install']),
    screenId: z.string().min(1).max(200).optional(),
    issueId: z
      .string()
      .regex(/^ISSUE-\d{4,}$/)
      .optional(),
    note: z.string().max(2000).optional(),
  }),
  z.object({
    action: z.literal('cancelJob'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    jobId: z.string().min(1).max(128),
  }),
  z.object({
    action: z.literal('finish'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
    expectedRevision: z.string().min(1),
    note: z.string().max(2000).optional(),
  }),
  z.object({
    action: z.literal('withdrawFinal'),
    workspacePath: z.string().min(1),
    featurePath: productPathSchema,
  }),
])

export const productIterateResultSchema = z.object({
  ok: z.literal(true),
  action: z.enum([
    'recordResult',
    'updateIssue',
    'recordComparison',
    'walkSign',
    'dispatch',
    'cancelJob',
    'finish',
    'withdrawFinal',
  ]),
  featurePath: productPathSchema,
  caseId: z.string().optional(),
  issueId: z.string().optional(),
  jobId: z.string().optional(),
  revision: z.string().optional(),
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
export type ProductCaseSituation = z.infer<typeof productCaseSituationSchema>
export type ProductCaseVerify = z.infer<typeof productCaseVerifySchema>
export type ProductCasesReadInput = z.infer<typeof productCasesReadInputSchema>
export type ProductCaseItem = z.infer<typeof productCaseItemSchema>
export type ProductCaseCell = z.infer<typeof productCaseCellSchema>
export type ProductCaseBlock = z.infer<typeof productCaseBlockSchema>
export type ProductCasesSnapshot = z.infer<typeof productCasesSnapshotSchema>
export type ProductCasesAction = z.infer<typeof productCasesActionSchema>
export type ProductCasesActionInput = OmitWorkspacePath<ProductCasesAction>
export type ProductCasesResult = z.infer<typeof productCasesResultSchema>
export type ProductIterateReadInput = z.infer<typeof productIterateReadInputSchema>
export type ProductIterateCase = z.infer<typeof productIterateCaseSchema>
export type ProductIterateIssue = z.infer<typeof productIterateIssueSchema>
export type ProductIterateBlock = z.infer<typeof productIterateBlockSchema>
export type ProductIterateJob = z.infer<typeof productIterateJobSchema>
export type ProductIterateSnapshot = z.infer<typeof productIterateSnapshotSchema>
export type ProductIterateAction = z.infer<typeof productIterateActionSchema>
export type ProductIterateActionInput = OmitWorkspacePath<ProductIterateAction>
export type ProductIterateResult = z.infer<typeof productIterateResultSchema>

// The persisted Tab key and composer target share this tuple. No renderer path is authority.
const productIdentity = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}]+$/u)
const caseIdentity = productIdentity.max(120).regex(/^(?!\.{1,2}$)[^/\\]+$/)
export const productNodeRefSchema = z
  .object({
    productId: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\p{Cc}]+$/u),
    featureId: productIdentity.nullable(),
    nodeId: productIdentity,
    kind: productNodeSchema.shape.kind,
    item: z
      .discriminatedUnion('type', [
        z
          .object({
            type: z.literal('mockup'),
            variant: z.enum(['a', 'b']),
            state: z
              .string()
              .max(120)
              .regex(/^[^\p{Cc}]*$/u),
          })
          .strict(),
        z.object({ type: z.literal('case'), caseId: caseIdentity }).strict(),
        z
          .object({
            type: z.literal('issue'),
            caseId: caseIdentity,
            issueId: z
              .string()
              .max(120)
              .regex(/^ISSUE-\d{4,}$/),
          })
          .strict(),
      ])
      .optional(),
  })
  .strict()
  .refine(
    ({ kind, item }) => !item || (item.type === 'mockup' ? kind === 'screen' : kind === 'feature'),
  )
export type ProductNodeRef = z.infer<typeof productNodeRefSchema>

export function productObjectKey(
  productId: string | null,
  node: Pick<ProductNode, 'kind' | 'featureId' | 'id'>,
) {
  return JSON.stringify([productId, node.kind, node.featureId, node.id])
}

export function productRefFromKey(key?: string): ProductNodeRef | undefined {
  if (!key) return
  try {
    const tuple: unknown = JSON.parse(key)
    if (!Array.isArray(tuple) || tuple.length !== 4) return
    const [productId, kind, featureId, nodeId] = tuple
    return productNodeRefSchema.safeParse({ productId, kind, featureId, nodeId }).data
  } catch {
    return
  }
}
