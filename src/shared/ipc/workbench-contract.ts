import { designAction } from '../cad/speaker-fit'
import { bind, one } from './task-parsers'
import { companyGitPolicy } from '../company-workspace/company-git'
import { backgroundWorkRequest } from '../background-work'
import { fixedSpaceRoles } from '../fixed-spaces'
import { hubAction, hubImageInput, hubDocumentInput } from '../project-hub'
import { journalCommand } from '../hub-journal'
import { workspaceRefSchema } from './workspace-ref-schema'
import { anyRemoteWorkspaceRefSchema, projectRefSchema } from './remote-workspace-ref-schema'
import { homeFileRequest } from '../studio-home'
import { memoryRequest } from '../workspace-memory'
import { saveBriefSchema } from '../workspace-brief'
import { createWorkspaceSchema, saveWorkspaceSettingsSchema } from '../workspace-settings'
import { diaryDocumentInputSchema } from '../personal-diary-source'
import path from 'node:path'
import { z, ZodError } from 'zod'
import {
  bindIpcParser,
  bindNoArgsIpc,
  ipcArgs,
  type IpcInvokeContract,
  type IpcInvokeDefinition,
} from './contract'
import {
  absolutePathSchema,
  boundedIdentifierSchema,
  boundedJsonValueSchema,
  boundedTextSchema,
  httpUrlSchema,
  optionalOwnerKeySchema,
} from './input-schema'
import { cadIpc } from './cad'
import { partName } from '../cad/part'
import { editorIpc } from './editor'
import { relocationPrepareResultSchema, relocationCommitResultSchema } from './editor-schema'
import { gitBackupIpc } from './git-backup'
import { gitHubRepositoryNameSchema } from './git-backup-schema'
import { hardwareIpc } from './hardware'
import { projectOpsIpc } from './project-ops'
import { inboxRequest, type InboxResult } from '../wechat-inbox'
import { wechatIpc, type WechatConvertResult } from './wechat'
import {
  CONVERSATION_CHUNK_BYTES,
  MAX_CONVERSATION_FRAMES,
  MAX_CONVERSATION_TRANSFER_BYTES,
  MAX_CONVERSATION_TRANSFER_NODES,
  CONVERSATION_IPC_BYTES,
  workspaceStateIpc,
  type ActiveLocalWorkspaceResult,
  type WorkspaceStatePersistenceFailureCode,
  type WorkspaceStateSetSectionResult,
} from './workspace-state'

function bindLegacyNoArgs<Result>(
  definition: IpcInvokeDefinition<[], Result>,
): IpcInvokeContract<[], Result> {
  return bindIpcParser(definition, () => ipcArgs())
}

function rejectAsync<Result>(error: unknown): Promise<Result> {
  return Promise.reject(error)
}

export const projectOpsWorkspacePathSchema = absolutePathSchema
export const projectOpsDraftSchema = z
  .object({
    platformId: boundedIdentifierSchema(128).optional(),
    title: boundedTextSchema(500).trim().min(1).optional(),
    fileName: boundedTextSchema(255).trim().min(1).optional(),
  })
  .strict()
  .optional()
export const projectOpsPublicationSchema = z
  .object({
    platformId: boundedIdentifierSchema(128),
    platformName: boundedTextSchema(512).trim().min(1).optional(),
    account: boundedTextSchema(1_024).optional(),
    contentFile: boundedTextSchema(32_768).optional(),
    url: httpUrlSchema().optional(),
    status: z.enum(['published', 'pending-review', 'failed', 'cancelled', 'draft']),
    notes: boundedTextSchema(64 * 1_024).optional(),
  })
  .strict()

export const gitBackupWorkspacePathSchema = absolutePathSchema
export const gitBackupSaveAccountSchema = z
  .object({
    username: boundedTextSchema(256),
    token: boundedTextSchema(8_192).optional(),
  })
  .strict()
export const gitBackupTestAccountSchema = z
  .object({
    username: boundedTextSchema(256).optional(),
    token: boundedTextSchema(8_192).optional(),
  })
  .strict()
  .optional()
export { gitHubRepositoryNameSchema }

export const gitBackupRunSchema = z
  .object({
    workspacePath: absolutePathSchema,
    repositoryInput: boundedTextSchema(2_048).trim().min(1).optional(),
  })
  .strict()

export const cadPathSchema = absolutePathSchema
export const cadConvertRequestSchema = z
  .object({
    inputPath: absolutePathSchema,
    targetFormat: z.enum(['stl', 'obj', 'glb']).optional(),
    force: z.boolean().optional(),
  })
  .strict()
export const cadPreviewRefSchema = boundedIdentifierSchema(128)
const partVersionIdSchema = z.uuid()

export const hardwareWorkspacePathSchema = absolutePathSchema
export const hardwarePackagePathSchema = absolutePathSchema
export const hardwarePackageEntrySchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => !/[\0\r\n]/.test(value), '压缩包条目包含非法控制字符')
  .refine((value) => !path.isAbsolute(value), '压缩包条目必须是相对路径')
  .refine((value) => !value.split(/[\\/]+/).includes('..'), '压缩包条目不得包含路径穿越')

const remoteWorkspaceKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(1_024)
  .regex(/^(?:cclink|codexhost):\/\/[^/\s]+\/[^/\s]+$/u, '远程工作空间键无效')
export const workspaceStateWorkspaceKeySchema = z
  .union([absolutePathSchema, remoteWorkspaceKeySchema])
  .nullable()
  .optional()
export const workspaceStateOwnerKeySchema = optionalOwnerKeySchema
export const workspaceStateSectionSchema = z.enum([
  'layout',
  'tabs',
  'browserTabs',
  'browserBookmarks',
  'editorDrafts',
  'fileTree',
  'search',
  'commandPalette',
  'settingsPage',
  'agentConversations',
  'projectStrip',
  'personalDiarySource',
  'projectSyncChoice',
  'recentlyClosedTabs',
])
export const workspaceStateValueSchema = boundedJsonValueSchema(5 * 1024 * 1024, '工作空间状态')
const conversationSchema = (maxNodes?: number) =>
  boundedJsonValueSchema(CONVERSATION_IPC_BYTES, 'Agent 会话状态', maxNodes).superRefine(
    (value, context) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return
      const conversations = (value as { conversations?: unknown }).conversations
      if (conversations === undefined) return
      if (!conversations || typeof conversations !== 'object' || Array.isArray(conversations)) {
        context.addIssue({ code: 'custom', message: 'Agent 会话状态 conversations 必须是对象' })
        return
      }
      for (const entry of Object.values(conversations)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        const order = (entry as { messageOrder?: unknown }).messageOrder
        if (order === undefined) continue
        if (
          !Array.isArray(order) ||
          order.some((id) => typeof id !== 'string' || id.length > 1_024 || id.includes('\0'))
        ) {
          context.addIssue({
            code: 'custom',
            message: 'Agent 会话 messageOrder 必须是消息 ID 数组',
          })
          return
        }
      }
    },
  )

export const workspaceStateConversationValueSchema = conversationSchema()
// Only the bounded, file-backed transport can accept a larger JSON skeleton.
export const streamedConversationSchema = conversationSchema(MAX_CONVERSATION_TRANSFER_NODES)

const conversationChunkSchema = z
  .object({
    transferId: z.string().uuid(),
    offset: z.number().int().min(0).safe().multipleOf(CONVERSATION_CHUNK_BYTES),
    totalBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_CONVERSATION_FRAMES * MAX_CONVERSATION_TRANSFER_BYTES),
    frameBytes: z
      .array(z.number().int().positive().max(MAX_CONVERSATION_TRANSFER_BYTES))
      .min(2)
      .max(MAX_CONVERSATION_FRAMES)
      .optional(),
    data: z.instanceof(Uint8Array),
  })
  .strict()
  .refine(
    ({ offset, totalBytes, data, frameBytes }) =>
      (frameBytes
        ? offset === 0 && frameBytes.reduce((sum, n) => sum + n, 0) === totalBytes
        : offset !== 0 || totalBytes <= MAX_CONVERSATION_TRANSFER_BYTES) &&
      data.byteLength > 0 &&
      data.byteLength === Math.min(CONVERSATION_CHUNK_BYTES, totalBytes - offset) &&
      data.buffer.byteLength === data.byteLength,
  )

// The transport has already checked individual string fragments. Apply all
// normal limits to the remaining structure before binding file-backed strings.
export function parseAssembledConversation(value: unknown): unknown {
  const snapshot = streamedConversationSchema.parse(value) as {
    conversations?: Record<string, { id?: unknown; messages?: unknown[] }>
  } | null
  if (!snapshot?.conversations || typeof snapshot.conversations !== 'object')
    throw Error('会话分块结构无效')
  const entries = Object.entries(snapshot?.conversations ?? {})
  if (!snapshot || entries.length !== 1) throw Error('会话分块必须属于单个会话')
  const [id, conversation] = entries[0]!
  const messages = conversation?.messages
  if (!id || conversation?.id !== id || !Array.isArray(messages) || !messages.length)
    throw Error('会话分块缺少消息')
  for (const item of messages) {
    const message = item as { content?: unknown } | null
    if (!Array.isArray(message?.content)) throw Error('会话分块消息无效')
  }
  return snapshot
}

/** The one-time 同步 choice of an ordinary project on this computer: only 暂不同步 is recorded. */
const projectSyncChoiceValueSchema = z
  .object({ choice: z.literal('none'), decidedAt: z.string().datetime() })
  .strict()
  .nullable()

/** 按项目保存的“最近关闭 Tab”：最多 20 批、100 个 Tab，只含网址、文件路径和登录环境引用。 */
const closedTabEntrySchema = z
  .object({
    id: z.string().min(1).max(256),
    tabType: z.enum(['browser', 'editor', 'file-preview', 'model']),
    title: z.string().max(1_024),
    icon: z.string().max(64),
    url: z.string().max(8_192).optional(),
    filePath: z.string().max(4_096).optional(),
    browserProfile: z.string().max(256).nullable().optional(),
    webResourceRef: z
      .object({ accountId: z.string().min(1).max(256) })
      .strict()
      .optional(),
    webResourceDraftRef: z
      .object({ draftId: z.string().min(1).max(256) })
      .strict()
      .optional(),
    editorPresentation: z.enum(['markdown', 'source']).optional(),
    pinned: z.boolean().optional(),
    index: z.number().int().min(0).max(10_000),
  })
  .strict()
const recentlyClosedTabsValueSchema = z
  .object({
    version: z.literal(1),
    batches: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            reason: z.enum(['close', 'close-others', 'close-right']),
            closedAt: z.number().finite(),
            activeTabIdBefore: z.string().max(256).nullable(),
            entries: z.array(closedTabEntrySchema).max(100),
          })
          .strict(),
      )
      .max(20),
  })
  .strict()

export function parseWorkspaceStateSectionValue(
  section: z.infer<typeof workspaceStateSectionSchema>,
  value: unknown,
): unknown {
  if (section === 'projectSyncChoice') return projectSyncChoiceValueSchema.parse(value)
  if (section === 'recentlyClosedTabs') return recentlyClosedTabsValueSchema.parse(value)
  return section === 'agentConversations'
    ? workspaceStateConversationValueSchema.parse(value)
    : workspaceStateValueSchema.parse(value)
}

export const workspaceStateSetSectionOptionsSchema = z
  .object({
    clearActiveConversationId: boundedIdentifierSchema(256).optional(),
    conversationHistoryMutation: z
      .discriminatedUnion('type', [
        z.object({
          type: z.literal('clear-messages'),
          conversationId: boundedIdentifierSchema(256),
        }),
        z.object({
          type: z.literal('delete-conversation'),
          expectedArchivedAt: z.number().int().positive().optional(),
          expectedGeneration: z.number().int().nonnegative().optional(),
          expectedHubSource: z.string().max(512).nullable().optional(),
          conversationId: boundedIdentifierSchema(256),
        }),
      ])
      .optional(),
  })
  .strict()
  .optional()

export const editorOperationIdSchema = boundedIdentifierSchema()
export const editorContentSchema = boundedTextSchema(5 * 1024 * 1024)
export const editorErrorSchema = boundedTextSchema(8_192).optional()
export const wechatConvertSchema = z
  .object({
    markdown: boundedTextSchema(5 * 1024 * 1024),
    documentPath: absolutePathSchema.optional(),
  })
  .strict()

function formatWorkspaceStateWriteError(section: unknown, error: unknown): string {
  const sectionLabel = typeof section === 'string' && section ? section : 'unknown'
  if (error instanceof ZodError) {
    const details = [...new Set(error.issues.map((issue) => issue.message))].join('；')
    return `保存 ${sectionLabel} 失败：${details || '输入无效'}`
  }
  return `保存 ${sectionLabel} 失败：${error instanceof Error ? error.message : String(error)}`
}

class WorkspaceStateWriteContractError extends Error {
  constructor(
    message: string,
    readonly errorCode: WorkspaceStatePersistenceFailureCode,
    readonly rejectionReason?: WorkspaceStateSetSectionResult['rejectionReason'],
  ) {
    super(message)
    this.name = 'WorkspaceStateWriteContractError'
  }
}

const diaryImportPreviewSchema = z
  .object({
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    sourcePath: absolutePathSchema,
    diaryCount: z.number().int().min(0),
    latestFile: z.string().max(4096).nullable(),
    fileCount: z.number().int().min(0),
    skipCount: z.number().int().min(0),
    skipped: z.array(z.string().max(4096)).max(20),
  })
  .strict()

export const workspaceStateIpcContracts = {
  inspectArchived: bindIpcParser(workspaceStateIpc.inspectArchived, (args) =>
    z
      .tuple([
        z.number().int().nonnegative(),
        z.string().min(1).max(256),
        z.array(z.string().min(1).max(512)).min(1).max(100),
      ])
      .parse(args),
  ),
  draftRemoteHome: bindIpcParser(workspaceStateIpc.draftRemoteHome, (args) =>
    z.tuple([anyRemoteWorkspaceRefSchema, z.string().uuid()]).parse(args),
  ),
  homeFile: bindIpcParser(workspaceStateIpc.homeFile, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0]), homeFileRequest.parse(args[1])),
  ),
  memory: bindIpcParser(workspaceStateIpc.memory, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0]), memoryRequest.parse(args[1])),
  ),
  generateBrief: bindIpcParser(workspaceStateIpc.generateBrief, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0]), z.string().uuid().parse(args[1])),
  ),
  cancelBrief: bindIpcParser(workspaceStateIpc.cancelBrief, (args) =>
    ipcArgs(z.string().uuid().parse(args[0])),
  ),
  getBrief: bindIpcParser(workspaceStateIpc.getBrief, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  saveBrief: bindIpcParser(workspaceStateIpc.saveBrief, (args) =>
    ipcArgs(saveBriefSchema.extend({ workspacePath: absolutePathSchema }).parse(args[0])),
  ),
  getSettings: bindIpcParser(workspaceStateIpc.getSettings, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  saveSettings: bindIpcParser(workspaceStateIpc.saveSettings, (args) =>
    ipcArgs(
      saveWorkspaceSettingsSchema.extend({ workspacePath: absolutePathSchema }).parse(args[0]),
    ),
  ),
  inspectWorkspaceEntry: bindIpcParser(workspaceStateIpc.inspectWorkspaceEntry, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  previewWorkspaceDestination: bindIpcParser(
    workspaceStateIpc.previewWorkspaceDestination,
    (args) =>
      ipcArgs(
        absolutePathSchema.parse(args[0]),
        createWorkspaceSchema.shape.directoryName.parse(args[1]),
      ),
  ),
  createWorkspace: bindIpcParser(workspaceStateIpc.createWorkspace, (args) =>
    ipcArgs(createWorkspaceSchema.extend({ parentPath: absolutePathSchema }).parse(args[0])),
  ),
  diaryDocument: bindIpcParser(workspaceStateIpc.diaryDocument, (args) =>
    ipcArgs(diaryDocumentInputSchema.parse(args[0])),
  ),
  verifyLocalIdentity: bindIpcParser(workspaceStateIpc.verifyLocalIdentity, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0]), z.string().min(1).max(128).parse(args[1])),
  ),
  hubJournal: bindIpcParser(workspaceStateIpc.hubJournal, (args) =>
    ipcArgs(journalCommand.parse(args[0])),
  ),
  hubDocument: bindIpcParser(workspaceStateIpc.hubDocument, (args) =>
    ipcArgs(hubDocumentInput.parse(args[0])),
  ),
  hubImage: bindIpcParser(workspaceStateIpc.hubImage, (args) =>
    ipcArgs(hubImageInput.parse(args[0])),
  ),
  hubOverview: bindIpcParser(workspaceStateIpc.hubOverview, (args) =>
    ipcArgs(hubAction.parse(args[0])),
  ),
  getFixedSpaces: bindLegacyNoArgs(workspaceStateIpc.getFixedSpaces),
  inspectDiaryImport: bindIpcParser(workspaceStateIpc.inspectDiaryImport, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  importDiaryHistory: bindIpcParser(workspaceStateIpc.importDiaryHistory, (args) =>
    ipcArgs(diaryImportPreviewSchema.parse(args[0])),
  ),
  describeDefaultPersonalSpace: bindLegacyNoArgs(workspaceStateIpc.describeDefaultPersonalSpace),
  listDiaryChanges: bindIpcParser(workspaceStateIpc.listDiaryChanges, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  undoDiaryChange: bindIpcParser(workspaceStateIpc.undoDiaryChange, (args) =>
    ipcArgs(z.string().uuid().parse(args[0])),
  ),
  initializePersonalSpace: bindLegacyNoArgs(workspaceStateIpc.initializePersonalSpace),
  ensurePersonalSpace: bindLegacyNoArgs(workspaceStateIpc.ensurePersonalSpace),
  saveCompanyGit: bindIpcParser(workspaceStateIpc.saveCompanyGit, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0]), companyGitPolicy.parse(args[1])),
  ),
  inspectCompanyGit: bindIpcParser(workspaceStateIpc.inspectCompanyGit, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  inspectCompanySpace: bindIpcParser(workspaceStateIpc.inspectCompanySpace, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  prepareCompanySpace: bindIpcParser(workspaceStateIpc.prepareCompanySpace, (args) =>
    ipcArgs(
      z
        .object({
          workspacePath: absolutePathSchema.optional(),
          expectedCompany: absolutePathSchema.nullable(),
          expectedProjectId: z.string().min(1).max(128).nullable().optional(),
          initializeName: z.string().trim().min(1).max(128).optional(),
        })
        .strict()
        .parse(args[0]),
    ),
  ),
  resolveFixedSpace: bindIpcParser(workspaceStateIpc.resolveFixedSpace, (args) =>
    ipcArgs(z.enum(fixedSpaceRoles).parse(args[0])),
  ),
  getDefaultWorkspace: bindLegacyNoArgs(workspaceStateIpc.getDefaultWorkspace),
  ensureDefaultWorkspace: bindLegacyNoArgs(workspaceStateIpc.ensureDefaultWorkspace),
  resolveLocalWorkspace: bindIpcParser(workspaceStateIpc.resolveLocalWorkspace, (args) =>
    ipcArgs(absolutePathSchema.parse(args[0])),
  ),
  getActivation: bindIpcParser(workspaceStateIpc.getActivation, (args) =>
    ipcArgs(z.string().uuid().optional().parse(args[0])),
  ),
  setActiveLocalWorkspace: bindIpcParser(
    workspaceStateIpc.setActiveLocalWorkspace,
    (args) =>
      ipcArgs(
        args[0] === null ? null : absolutePathSchema.parse(args[0]),
        z.enum(['selection', 'restore', 'remote']).optional().parse(args[1]),
        z
          .object({
            requestId: z.string().uuid(),
            companySwitch: z
              .object({
                previous: absolutePathSchema.nullable(),
                projectId: z.string().min(1).max(128),
              })
              .strict()
              .optional(),
            expected: z
              .object({ ref: workspaceRefSchema, generation: z.number().int().nonnegative() })
              .strict(),
            remote: anyRemoteWorkspaceRefSchema.optional(),
          })
          .strict()
          .parse(args[2]),
      ),
    async (error): Promise<ActiveLocalWorkspaceResult> => ({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }),
  ),
  get: bindIpcParser(
    workspaceStateIpc.get,
    (args) =>
      ipcArgs(
        workspaceStateWorkspaceKeySchema.parse(args[0]),
        workspaceStateOwnerKeySchema.parse(args[1]),
        z
          .array(z.tuple([z.string().min(1).max(1024), z.string().regex(/^[a-f0-9]{64}$/)]))
          .max(1024)
          .optional()
          .parse(args[2]),
        z.array(boundedIdentifierSchema(1024)).min(1).max(1024).optional().parse(args[3]),
      ),
    rejectAsync,
  ),
  readConversationChunk: bindIpcParser(workspaceStateIpc.readConversationChunk, (args) =>
    ipcArgs(z.string().uuid().parse(args[0]), z.number().int().nonnegative().safe().parse(args[1])),
  ),
  setSection: bindIpcParser(
    workspaceStateIpc.setSection,
    (args) => {
      try {
        const section = workspaceStateSectionSchema.parse(args[1])
        return ipcArgs(
          workspaceStateWorkspaceKeySchema.parse(args[0]),
          section,
          parseWorkspaceStateSectionValue(section, args[2]),
          workspaceStateOwnerKeySchema.parse(args[3]),
          workspaceStateSetSectionOptionsSchema.parse(args[4]),
        )
      } catch (error) {
        const oversizedConversationSnapshot =
          args[1] === 'agentConversations' &&
          error instanceof ZodError &&
          error.issues.some((issue) => issue.message.includes('超过大小限制'))
        throw new WorkspaceStateWriteContractError(
          formatWorkspaceStateWriteError(args[1], error),
          oversizedConversationSnapshot
            ? 'agent_conversations_too_large'
            : 'workspace_flush_failed',
          args[1] !== 'agentConversations'
            ? undefined
            : oversizedConversationSnapshot
              ? 'size'
              : error instanceof ZodError &&
                  error.issues.some((issue) => issue.message.includes('结构过于复杂'))
                ? 'structure'
                : 'contract',
        )
      }
    },
    async (error): Promise<WorkspaceStateSetSectionResult> => ({
      success: false,
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof WorkspaceStateWriteContractError && error.rejectionReason
        ? { rejectionReason: error.rejectionReason }
        : {}),
      errorCode:
        error instanceof WorkspaceStateWriteContractError
          ? error.errorCode
          : 'workspace_flush_failed',
    }),
  ),
  saveConversationChunk: bindIpcParser(
    workspaceStateIpc.saveConversationChunk,
    (args) =>
      ipcArgs(
        workspaceStateWorkspaceKeySchema.parse(args[0]) ?? null,
        workspaceStateOwnerKeySchema.parse(args[1]) ?? null,
        conversationChunkSchema.parse(args[2]),
        workspaceStateSetSectionOptionsSchema.parse(args[3]),
      ),
    async (): Promise<WorkspaceStateSetSectionResult> => ({
      success: false,
      errorCode: 'workspace_flush_failed',
      error: '会话分块参数无效',
      rejectionReason: 'contract',
    }),
  ),
  clear: bindIpcParser(
    workspaceStateIpc.clear,
    (args) =>
      ipcArgs(
        workspaceStateWorkspaceKeySchema.parse(args[0]),
        workspaceStateOwnerKeySchema.parse(args[1]),
      ),
    async (error): Promise<{ success: boolean; error?: string }> => ({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }),
  ),
  backgroundWork: bindIpcParser(workspaceStateIpc.backgroundWork, (args) =>
    ipcArgs(backgroundWorkRequest.parse(args[0])),
  ),
  listLocalWorkspaces: bindIpcParser(workspaceStateIpc.listLocalWorkspaces, (args) =>
    ipcArgs(workspaceStateOwnerKeySchema.parse(args[0])),
  ),
  diagnostics: bindLegacyNoArgs(workspaceStateIpc.diagnostics),
} as const

export const gitBackupIpcContracts = {
  getAccountStatus: bindLegacyNoArgs(gitBackupIpc.getAccountStatus),
  saveAccount: bindIpcParser(gitBackupIpc.saveAccount, (args) =>
    ipcArgs(gitBackupSaveAccountSchema.parse(args[0])),
  ),
  clearAccount: bindLegacyNoArgs(gitBackupIpc.clearAccount),
  testAccount: bindIpcParser(gitBackupIpc.testAccount, (args) =>
    ipcArgs(gitBackupTestAccountSchema.parse(args[0])),
  ),
  getProjectStatus: bindIpcParser(gitBackupIpc.getProjectStatus, (args) =>
    ipcArgs(gitBackupWorkspacePathSchema.parse(args[0])),
  ),
  backup: bindIpcParser(gitBackupIpc.backup, (args) => ipcArgs(gitBackupRunSchema.parse(args[0]))),
  checkPrivateRepository: bindIpcParser(gitBackupIpc.checkPrivateRepository, (args) =>
    ipcArgs(z.string().max(512).parse(args[0])),
  ),
  createPrivateRepository: bindIpcParser(gitBackupIpc.createPrivateRepository, (args) =>
    ipcArgs(
      gitHubRepositoryNameSchema.parse(args[0]),
      z.boolean().optional().parse(args[1]),
      z.string().trim().min(1).max(100).optional().parse(args[2]),
    ),
  ),
  listPrivateRepositories: bindLegacyNoArgs(gitBackupIpc.listPrivateRepositories),
} as const

export const hardwareIpcContracts = {
  scanWorkspace: bindIpcParser(hardwareIpc.scanWorkspace, (args) =>
    ipcArgs(hardwareWorkspacePathSchema.parse(args[0])),
  ),
  inspectProductionPackage: bindIpcParser(hardwareIpc.inspectProductionPackage, (args) =>
    ipcArgs(hardwareWorkspacePathSchema.parse(args[0])),
  ),
  prepareFpcShapeContext: bindIpcParser(hardwareIpc.prepareFpcShapeContext, (args) =>
    ipcArgs(hardwareWorkspacePathSchema.parse(args[0])),
  ),
  readGerberLayerPreview: bindIpcParser(hardwareIpc.readGerberLayerPreview, (args) =>
    ipcArgs(
      hardwareWorkspacePathSchema.parse(args[0]),
      hardwarePackagePathSchema.parse(args[1]),
      hardwarePackageEntrySchema.parse(args[2]),
    ),
  ),
  readGerberLayerGeometry: bindIpcParser(hardwareIpc.readGerberLayerGeometry, (args) =>
    ipcArgs(
      hardwareWorkspacePathSchema.parse(args[0]),
      hardwarePackagePathSchema.parse(args[1]),
      hardwarePackageEntrySchema.parse(args[2]),
    ),
  ),
  writeProductionReportMarkdown: bindIpcParser(hardwareIpc.writeProductionReportMarkdown, (args) =>
    ipcArgs(hardwareWorkspacePathSchema.parse(args[0])),
  ),
} as const

export const cadIpcContracts = {
  designStep: bind(cadIpc.designStep, (args) =>
    one(
      args,
      designAction.or(
        z.strictObject({
          ref: projectRefSchema,
          generation: z.number().int().nonnegative(),
          id: z.uuid(),
          action: designAction.or(z.strictObject({ kind: z.literal('cancel') })),
        }),
      ),
    ),
  ),
  getBackendStatus: bindLegacyNoArgs(cadIpc.getBackendStatus),
  getModelSupport: bindIpcParser(cadIpc.getModelSupport, (args) =>
    ipcArgs(cadPathSchema.parse(args[0])),
  ),
  inspectModel: bindIpcParser(cadIpc.inspectModel, (args) => ipcArgs(cadPathSchema.parse(args[0]))),
  getCacheStatus: bindLegacyNoArgs(cadIpc.getCacheStatus),
  clearCache: bindNoArgsIpc(cadIpc.clearCache),
  convertModel: bindIpcParser(cadIpc.convertModel, (args) => one(args, cadConvertRequestSchema)),
  readPreview: bindIpcParser(cadIpc.readPreview, (args) =>
    ipcArgs(cadPreviewRefSchema.parse(args[0])),
  ),
  listParts: bindLegacyNoArgs(cadIpc.listParts),
  getPart: bindIpcParser(cadIpc.getPart, (args) => ipcArgs(cadPathSchema.parse(args[0]))),
  setPartCurrentVersion: bindIpcParser(cadIpc.setPartCurrentVersion, (args) =>
    z.tuple([cadPathSchema, partVersionIdSchema]).parse(args),
  ),
  createPart: bindIpcParser(cadIpc.createPart, (args) => one(args, partName)),
  listLegacyPartGroups: bindLegacyNoArgs(cadIpc.listLegacyPartGroups),
  adoptLegacyPartGroup: bindIpcParser(cadIpc.adoptLegacyPartGroup, (args) =>
    z.tuple([partVersionIdSchema, partName]).parse(args),
  ),
} as const

export const projectOpsIpcContracts = {
  getAccounts: bindIpcParser(projectOpsIpc.getAccounts, (args) =>
    ipcArgs(projectOpsWorkspacePathSchema.parse(args[0])),
  ),
  createAccountsTemplate: bindIpcParser(projectOpsIpc.createAccountsTemplate, (args) =>
    ipcArgs(projectOpsWorkspacePathSchema.parse(args[0])),
  ),
  createCopyDraft: bindIpcParser(projectOpsIpc.createCopyDraft, (args) =>
    ipcArgs(projectOpsWorkspacePathSchema.parse(args[0]), projectOpsDraftSchema.parse(args[1])),
  ),
  appendPublicationRecord: bindIpcParser(projectOpsIpc.appendPublicationRecord, (args) =>
    ipcArgs(
      projectOpsWorkspacePathSchema.parse(args[0]),
      projectOpsPublicationSchema.parse(args[1]),
    ),
  ),
} as const

export const editorIpcContracts = {
  relocationPrepareResult: bindIpcParser(editorIpc.relocationPrepareResult, (args) =>
    ipcArgs(relocationPrepareResultSchema.parse(args[0])),
  ),
  relocationCommitResult: bindIpcParser(editorIpc.relocationCommitResult, (args) =>
    ipcArgs(relocationCommitResultSchema.parse(args[0])),
  ),
  readResponse: bindIpcParser(editorIpc.readResponse, (args) =>
    ipcArgs(editorOperationIdSchema.parse(args[0]), editorContentSchema.parse(args[1])),
  ),
  saveResult: bindIpcParser(editorIpc.saveResult, (args) =>
    ipcArgs(
      editorOperationIdSchema.parse(args[0]),
      z.boolean().parse(args[1]),
      editorErrorSchema.parse(args[2]),
    ),
  ),
  sessionStateResult: bindIpcParser(editorIpc.sessionStateResult, (args) =>
    ipcArgs(
      editorOperationIdSchema.parse(args[0]),
      z
        .object({ open: z.boolean(), dirty: z.boolean(), conflict: z.boolean() })
        .strict()
        .parse(args[1]),
    ),
  ),
} as const

export const wechatIpcContracts = {
  inbox: bindIpcParser(
    wechatIpc.inbox,
    (args) => z.tuple([inboxRequest]).parse(args),
    (): InboxResult => ({ kind: 'error', message: '微信查询参数无效' }),
  ),
  convert: bindIpcParser(
    wechatIpc.convert,
    (args) => ipcArgs(wechatConvertSchema.parse(args[0])),
    async (error): Promise<WechatConvertResult> => ({ error: String(error) }),
  ),
} as const
