import type { CompanyGitPolicy, CompanyGitStatus } from '../company-workspace/company-git'
import type { WorkspaceRef, RemoteWorkspaceRef } from '../workspace-ref'
import type { FixedSpaceRole } from '../fixed-spaces'
import type { BackgroundWorkRequest, BackgroundWorkResult } from '../background-work'
import type { HomeFileRequest, HomeFileResult } from '../studio-home'
import type { MemoryRequest, MemoryView } from '../workspace-memory'
import type { WorkspaceBriefSnapshot, WorkspaceBrief, SaveBrief } from '../workspace-brief'
import type {
  CreateWorkspace,
  SaveWorkspaceSettings,
  WorkspaceSettingsSnapshot,
} from '../workspace-settings'
import type { DiaryDocument, DiaryDocumentInput } from '../personal-diary-source'
import type { DiaryChangeReport, DiaryUndoResult } from '../diary-change-report'
import type { WorkspaceConversationSnapshotSummary } from '../workspace-conversation-diagnostics'
import { defineIpcCall } from './contract'
import { installImpactSchema, type UpdateInstallImpact } from '../update/update-contract'

/** 工作台状态分区名称。先允许扩展字符串，便于逐步迁移各 renderer store。 */
export type WorkspaceStateSection =
  | 'layout'
  | 'tabs'
  | 'browserTabs'
  | 'browserBookmarks'
  | 'editorDrafts'
  | 'fileTree'
  | 'search'
  | 'commandPalette'
  | 'settingsPage'
  | 'agentConversations'
  | string

export interface WorkspaceStateSnapshot {
  version: 1
  workspaceId: string
  /** 状态所有者：本地身份或官方账号。为空表示全局状态。 */
  ownerKey: string | null
  /** 统一状态键：本地为路径，未归档为 null。 */
  workspaceKey: string | null
  /** 本地工作空间路径；当前等同 workspaceKey。 */
  workspacePath: string | null
  updatedAt: number
  sections: Record<string, unknown>
  /** IPC-only fingerprints of split files, never persisted in the workspace index. */
  conversationFiles?: { versions: [string, string][]; reused: string[]; live?: true }
  /** IPC-only previous paths observed for a moved/renamed local project, never persisted. */
  relocatedFromPaths?: string[]
}

export interface ConversationReadBatch {
  parts: { index: number; text: string }[]
  last: boolean
}
export type WorkspaceReadResult = WorkspaceStateSnapshot & {
  conversationRead?: { token: string; count: number }
}

/** File fingerprint of a saved conversation whose content matches the submitted one. */
export type SavedConversationVersion = [id: string, version: string, updatedAt: unknown]

export interface WorkspaceStateSetSectionResult {
  success: boolean
  conversationVersions?: SavedConversationVersion[]
  snapshot?: WorkspaceStateSnapshot
  retryFullConversationSnapshot?: boolean
  rejectedFrameIndex?: number
  rejectionReason?: 'structure' | 'size' | 'contract' | 'transfer' | 'storage'
  error?: string
  errorCode?: WorkspaceStatePersistenceFailureCode
}

export const CONVERSATION_IPC_BYTES = 32 * 1024 * 1024
export const CONVERSATION_CHUNK_BYTES = 4 * 1024 * 1024

// These limits apply to an independently validated JSON frame, including
// a single very large message. A split history can contain one frame per ID
// in the legacy 100,000-node messageOrder.
export const MAX_CONVERSATION_FRAMES = 100_000
export const MAX_CONVERSATION_TRANSFER_BYTES = 1024 * 1024 * 1024
export const MAX_CONVERSATION_TRANSFER_NODES = 1_000_000

/** A single conversation, possibly including several logical message batches. */
export interface ConversationChunk {
  transferId: string
  /** Exact UTF-8 lengths, only on the first chunk of a multi-frame upload. */
  frameBytes?: number[]
  offset: number
  totalBytes: number
  data: Uint8Array
}

export type ConversationChunkReply = { receivedBytes: number } | WorkspaceStateSetSectionResult

export type WorkspaceStatePersistenceFailureCode =
  | 'agent_conversations_too_large'
  | 'workspace_flush_failed'

export type WorkspaceConversationHistoryMutation =
  | { type: 'clear-messages'; conversationId: string }
  | {
      type: 'delete-conversation'
      conversationId: string
      expectedArchivedAt?: number
      expectedGeneration?: number
      expectedHubSource?: string | null
    }

export const archiveRetentionMs = 30 * 86_400_000

export interface WorkspaceStateSetSectionOptions {
  /** Clear only this saved selection while preserving concurrent history writes. */
  clearActiveConversationId?: string
  /** 会缩短会话历史的用户显式操作；普通快照写入不得携带。 */
  conversationHistoryMutation?: WorkspaceConversationHistoryMutation
}

export const workspaceStateIpcEvents = {
  briefChanged: 'workspaceState:briefChanged',
  flushRequest: 'workspaceState:flushRequest',
  flushAcknowledged: 'workspaceState:flushAcknowledged',
} as const

export interface WorkspaceStateFlushAcknowledgement {
  requestId: string
  success: boolean
  failureCode?: WorkspaceStatePersistenceFailureCode
  /** What was not saved and why, shown to the user. */
  failureDetail?: string
  updateInstallImpacts?: UpdateInstallImpact[]
  /** Close flush: an unsaved tab holds a file My Space would sync, so quitting skips the upload. */
  personalSpaceDirty?: boolean
  closeDecision?: 'asking' | 'cancelled' | 'continue'
}

export function parseWorkspaceStateFlushRequest(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes('\0')
    ? value
    : null
}

/** One bounded line, so it also satisfies the update error contract. */
export function flushFailureText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, 600)
}

export function parseWorkspaceStateFlushAcknowledgement(
  value: unknown,
): WorkspaceStateFlushAcknowledgement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const acknowledgement = value as Partial<WorkspaceStateFlushAcknowledgement>
  const requestId = parseWorkspaceStateFlushRequest(acknowledgement.requestId)
  if (!requestId || typeof acknowledgement.success !== 'boolean') return null
  if (
    acknowledgement.failureCode !== undefined &&
    !['agent_conversations_too_large', 'workspace_flush_failed'].includes(
      acknowledgement.failureCode,
    )
  )
    return null
  if (acknowledgement.success && acknowledgement.failureCode !== undefined) return null
  if (
    acknowledgement.personalSpaceDirty !== undefined &&
    typeof acknowledgement.personalSpaceDirty !== 'boolean'
  )
    return null
  const decision = acknowledgement.closeDecision
  if (
    decision !== undefined &&
    (!requestId.startsWith('quit:') ||
      !['asking', 'cancelled', 'continue'].includes(decision) ||
      acknowledgement.success)
  )
    return null
  if (decision) return { requestId, success: false, closeDecision: decision }
  const dirty =
    acknowledgement.personalSpaceDirty !== undefined
      ? { personalSpaceDirty: acknowledgement.personalSpaceDirty }
      : {}
  if (acknowledgement.updateInstallImpacts !== undefined) {
    const parsed = installImpactSchema
      .array()
      .max(128)
      .safeParse(acknowledgement.updateInstallImpacts)
    if (!parsed.success) return null
    return {
      requestId,
      success: acknowledgement.success,
      ...(acknowledgement.failureCode ? { failureCode: acknowledgement.failureCode } : {}),
      updateInstallImpacts: parsed.data,
      ...dirty,
    }
  }
  const failureDetail = acknowledgement.success
    ? ''
    : flushFailureText(acknowledgement.failureDetail)
  return {
    requestId,
    success: acknowledgement.success,
    ...(acknowledgement.failureCode ? { failureCode: acknowledgement.failureCode } : {}),
    ...(failureDetail ? { failureDetail } : {}),
    ...dirty,
  }
}

export interface WorkspaceStateDiagnostics {
  brief?: Pick<WorkspaceBriefSnapshot, 'status' | 'gitMode' | 'revision'> & {
    watchGeneration: number
    errorCode: string | null
  }
  userDataPath: string
  stateFilePath: string
  backupFilePath: string
  workspaceCount: number
  fileVersion: number
  userData: {
    fixedUserDataPath: string
  } | null
  /** 旧版 main process 不提供；新版诊断会跨重启保留会话恢复轨迹。 */
  recoveryTrace?: WorkspaceRecoveryTraceSnapshot
}

export type WorkspaceRecoveryTraceEvent =
  | 'state-index-loaded'
  | 'state-index-recovered'
  | 'state-index-reset'
  | 'snapshot-selected'
  | 'snapshot-missing'
  | 'conversation-write'
  | 'conversation-write-regression'
  | 'conversation-write-failed'
  | 'shutdown-flush'

export interface WorkspaceRecoveryTraceEntry {
  timestamp: string
  appVersion: string
  event: WorkspaceRecoveryTraceEvent
  outcome: string
  workspaceRef: string | null
  ownerRef: string | null
  source: 'central' | 'project-primary' | 'project-backup' | 'fallback' | 'empty' | null
  summary: WorkspaceConversationSnapshotSummary | null
  previousSummary: WorkspaceConversationSnapshotSummary | null
  primaryStatus: 'ok' | 'missing' | 'invalid' | 'unavailable' | null
  backupStatus: 'ok' | 'missing' | 'invalid' | 'unavailable' | null
}

export interface WorkspaceRecoveryTraceSnapshot {
  filePath: string
  /** 用户可直接打开的固定 Markdown 镜像；旧版运行时可能不提供。 */
  documentFilePath?: string
  documentStatus?: 'pending' | 'ok' | 'unavailable'
  retainedEntries: number
  droppedCount: number
  entries: WorkspaceRecoveryTraceEntry[]
}

export interface WorkspaceStateLocalWorkspaceSummary {
  workspaceKey: string
  workspacePath: string
  ownerKey: string | null
  updatedAt: number
  storage?: 'project' | 'fallback'
  projectId?: string | null
}

export interface WorkspaceEntry {
  displayPath: string
  name: string
  type: WorkspaceSettingsSnapshot['settings']['type']
  projectId: string | null
}

export interface WorkspaceDestination {
  displayParent: string
  path: string
  status: 'available' | 'directory' | 'occupied'
  suggestion?: string
}

export interface WorkspaceStateResolveResult {
  valid: boolean
  workspacePath: string | null
  error?: string
}

export interface ActiveLocalWorkspaceSnapshot {
  workspacePath: string | null
  generation: number
}

export interface WorkspaceActivation {
  ref: WorkspaceRef
  generation: number
  requestId?: string
}

export interface WorkspaceActivationRequest {
  requestId: string
  companySwitch?: { previous: string | null; projectId: string }
  expected: Pick<WorkspaceActivation, 'ref' | 'generation'>
  remote?: RemoteWorkspaceRef
}

export interface ActiveLocalWorkspaceResult {
  preferencePending?: boolean
  success: boolean
  activeWorkspace?: ActiveLocalWorkspaceSnapshot
  error?: string
}

export type WorkspaceActivationIntent = 'selection' | 'restore' | 'remote'

export interface DefaultWorkspaceResult {
  success: boolean
  workspacePath: string | null
  error?: string
  errorCode?: 'DEFAULT_WORKSPACE_UNAVAILABLE'
}

export interface FixedSpaceRef {
  diaryRootConfirmed?: boolean
  /** Legacy company bindings require their original database; explicit project shortcuts may not. */
  requireCompanyData?: boolean
  workspacePath: string
  projectId: string
}
/** Read-only review of a history folder before its files are copied into My Space. */
export interface DiaryImportPreview {
  /** Revision of the source file list and destination collisions reviewed by the user. */
  revision: string
  sourcePath: string
  diaryCount: number
  latestFile: string | null
  fileCount: number
  /** Files My Space already has under the same name; they are kept, not overwritten. */
  skipCount: number
  skipped: string[]
}
export interface DiaryImportResult {
  copied: number
  skipped: number
}

export interface FixedSpaces {
  /** Local session workspace, independent of the read-only Hub source. */
  hub?: FixedSpaceRef
  /** Local session workspace of the hosts workbench. Host facts live in HostService. */
  hosts?: FixedSpaceRef
  /** Local session and declarative configuration workspace of Studio Settings (ADR 0094). */
  settings?: FixedSpaceRef
  /** Personal memory management sessions only. Library stays in userData (ADR 0088). */
  memory?: FixedSpaceRef
  /** Read-only data source, never a workspace permission or activation target. */
  hubDirectory?: string
  hubRepository?: string
  version: 1
  personal: FixedSpaceRef | null
  company: FixedSpaceRef | null
  legacyDefaultPath: string
  /** Folder an older version had bound as My Space: offered as an import source only. */
  importSuggestion?: string
}
export interface CompanySpaceCandidate {
  workspacePath: string
  projectId: string | null
  state: 'company' | 'empty' | 'unavailable'
  name?: string
  enabled?: boolean
  hasFiles?: boolean
  relatedData?: 'ledger' | 'manuscripts' | 'both'
  error?: string
}
export type PreparedCompanySpace = FixedSpaceRef & { gitIsolationWritten: boolean }

export interface PrepareCompanySpaceInput {
  /** Omitted only when explicitly creating a new company in the managed root. */
  workspacePath?: string
  initializeName?: string
  expectedCompany: string | null
  expectedProjectId?: string | null
}

export interface ArchivedConversationInfo {
  id: string
  bytes: number | null
  blocked?: 'affair' | 'bot' | 'busy'
}

export interface WorkspaceStateApiContract {
  inspectArchived: (
    generation: number,
    owner: string,
    ids: string[],
  ) => Promise<ArchivedConversationInfo[]>
  draftRemoteHome: (
    ref: import('../workspace-ref').RemoteWorkspaceRef,
    id: string,
  ) => Promise<string>
  homeFile: (path: string, request: HomeFileRequest) => Promise<HomeFileResult>
  memory: (path: string, request: MemoryRequest) => Promise<MemoryView>
  generateBrief: (path: string, requestId: string) => Promise<WorkspaceBrief>
  cancelBrief: (requestId: string) => Promise<void>
  onBriefChanged: (callback: (path: string) => void) => () => void
  getBrief: (workspacePath: string) => Promise<WorkspaceBriefSnapshot>
  saveBrief: (input: SaveBrief) => Promise<WorkspaceBriefSnapshot>
  getSettings: (workspacePath: string) => Promise<WorkspaceSettingsSnapshot>
  saveSettings: (input: SaveWorkspaceSettings) => Promise<WorkspaceSettingsSnapshot>
  inspectWorkspaceEntry: (path: string) => Promise<WorkspaceEntry | null>
  previewWorkspaceDestination: (parent: string, name: string) => Promise<WorkspaceDestination>
  createWorkspace: (input: CreateWorkspace) => Promise<WorkspaceSettingsSnapshot>
  diaryDocument: (input: DiaryDocumentInput) => Promise<DiaryDocument>
  verifyLocalIdentity: (path: string, projectId: string) => Promise<void>
  hubJournal: (
    input: import('../hub-journal').JournalCommand,
  ) => Promise<import('../hub-journal').JournalResult>
  hubDocument: (input: import('../project-hub').HubImageInput) => Promise<string | null>
  hubImage: (input: import('../project-hub').HubImageInput) => Promise<string | null>
  hubOverview: (
    action: import('../project-hub').HubAction,
  ) => Promise<import('../project-hub').HubOverview | null>
  getFixedSpaces: () => Promise<FixedSpaces>
  inspectDiaryImport: (path: string) => Promise<DiaryImportPreview>
  importDiaryHistory: (preview: DiaryImportPreview) => Promise<DiaryImportResult>
  describeDefaultPersonalSpace: () => Promise<{ path: string; exists: boolean }>
  listDiaryChanges: (workspacePath: string) => Promise<DiaryChangeReport[]>
  undoDiaryChange: (reportId: string) => Promise<DiaryUndoResult>
  initializePersonalSpace: () => Promise<FixedSpaces>
  ensurePersonalSpace: () => Promise<FixedSpaces>
  saveCompanyGit: (path: string, policy: CompanyGitPolicy) => Promise<CompanyGitStatus>
  inspectCompanyGit: (workspacePath: string) => Promise<CompanyGitStatus | null>
  inspectCompanySpace: (workspacePath: string) => Promise<CompanySpaceCandidate>
  prepareCompanySpace: (input: PrepareCompanySpaceInput) => Promise<PreparedCompanySpace>
  resolveFixedSpace: (role: FixedSpaceRole) => Promise<DefaultWorkspaceResult>
  getDefaultWorkspace: () => Promise<DefaultWorkspaceResult>
  ensureDefaultWorkspace: () => Promise<DefaultWorkspaceResult>
  resolveLocalWorkspace: (workspacePath: string) => Promise<WorkspaceStateResolveResult>
  getActivation: (settleRequestId?: string) => Promise<WorkspaceActivation>
  setActiveLocalWorkspace: (
    workspacePath: string | null,
    intent?: WorkspaceActivationIntent,
    request?: WorkspaceActivationRequest,
  ) => Promise<ActiveLocalWorkspaceResult>
  get: (
    workspaceKey?: string | null,
    ownerKey?: string | null,
    known?: [string, string][],
    liveIds?: string[],
  ) => Promise<WorkspaceStateSnapshot>
  setSection: (
    workspaceKey: string | null | undefined,
    section: WorkspaceStateSection,
    value: unknown,
    ownerKey?: string | null,
    options?: WorkspaceStateSetSectionOptions,
  ) => Promise<WorkspaceStateSetSectionResult>
  saveConversationChunk: (
    workspaceKey: string | null,
    ownerKey: string | null,
    chunk: ConversationChunk,
    options?: WorkspaceStateSetSectionOptions,
  ) => Promise<ConversationChunkReply>
  clear: (
    workspaceKey?: string | null,
    ownerKey?: string | null,
  ) => Promise<{ success: boolean; error?: string }>
  backgroundWork: (input: BackgroundWorkRequest) => Promise<BackgroundWorkResult>
  listLocalWorkspaces: (ownerKey?: string | null) => Promise<WorkspaceStateLocalWorkspaceSummary[]>
  diagnostics: () => Promise<WorkspaceStateDiagnostics>
  onFlushRequest: (callback: (requestId: string) => void) => () => void
  acknowledgeFlush: (acknowledgement: WorkspaceStateFlushAcknowledgement) => void
}

export const workspaceStateIpc = {
  inspectArchived: defineIpcCall<[number, string, string[]], ArchivedConversationInfo[]>(
    'workspaceState:inspectArchived',
  ),
  draftRemoteHome: defineIpcCall<[import('../workspace-ref').RemoteWorkspaceRef, string], string>(
    'workspaceState:draftRemoteHome',
  ),
  homeFile: defineIpcCall<[string, HomeFileRequest], HomeFileResult>('workspaceState:homeFile'),
  memory: defineIpcCall<[string, MemoryRequest], MemoryView>('workspaceState:memory'),
  generateBrief: defineIpcCall<[string, string], WorkspaceBrief>('workspaceState:generateBrief'),
  cancelBrief: defineIpcCall<[string], void>('workspaceState:cancelBrief'),
  getBrief: defineIpcCall<[string], WorkspaceBriefSnapshot>('workspaceState:getBrief'),
  saveBrief: defineIpcCall<[SaveBrief], WorkspaceBriefSnapshot>('workspaceState:saveBrief'),
  getSettings: defineIpcCall<[string], WorkspaceSettingsSnapshot>('workspaceState:getSettings'),
  saveSettings: defineIpcCall<[SaveWorkspaceSettings], WorkspaceSettingsSnapshot>(
    'workspaceState:saveSettings',
  ),
  inspectWorkspaceEntry: defineIpcCall<[string], WorkspaceEntry | null>(
    'workspaceState:inspectWorkspaceEntry',
  ),
  previewWorkspaceDestination: defineIpcCall<[string, string], WorkspaceDestination>(
    'workspaceState:previewWorkspaceDestination',
  ),
  createWorkspace: defineIpcCall<[CreateWorkspace], WorkspaceSettingsSnapshot>(
    'workspaceState:createWorkspace',
  ),
  diaryDocument: defineIpcCall<[DiaryDocumentInput], DiaryDocument>('workspaceState:diaryDocument'),
  verifyLocalIdentity: defineIpcCall<[string, string], void>('workspaceState:verifyLocalIdentity'),
  hubJournal: defineIpcCall<
    [import('../hub-journal').JournalCommand],
    import('../hub-journal').JournalResult
  >('workspaceState:hubJournal'),
  hubDocument: defineIpcCall<[import('../project-hub').HubImageInput], string | null>(
    'workspaceState:hubDocument',
  ),
  hubImage: defineIpcCall<[import('../project-hub').HubImageInput], string | null>(
    'workspaceState:hubImage',
  ),
  hubOverview: defineIpcCall<
    [action: import('../project-hub').HubAction],
    import('../project-hub').HubOverview | null
  >('workspaceState:hubOverview'),
  getFixedSpaces: defineIpcCall<[], FixedSpaces>('workspaceState:getFixedSpaces'),
  inspectDiaryImport: defineIpcCall<[string], DiaryImportPreview>(
    'workspaceState:inspectDiaryImport',
  ),
  importDiaryHistory: defineIpcCall<[DiaryImportPreview], DiaryImportResult>(
    'workspaceState:importDiaryHistory',
  ),
  describeDefaultPersonalSpace: defineIpcCall<[], { path: string; exists: boolean }>(
    'workspaceState:describeDefaultPersonalSpace',
  ),
  listDiaryChanges: defineIpcCall<[string], DiaryChangeReport[]>('workspaceState:listDiaryChanges'),
  undoDiaryChange: defineIpcCall<[string], DiaryUndoResult>('workspaceState:undoDiaryChange'),
  initializePersonalSpace: defineIpcCall<[], FixedSpaces>('workspaceState:initializePersonalSpace'),
  ensurePersonalSpace: defineIpcCall<[], FixedSpaces>('workspaceState:ensurePersonalSpace'),
  saveCompanyGit: defineIpcCall<[path: string, policy: CompanyGitPolicy], CompanyGitStatus>(
    'workspaceState:saveCompanyGit',
  ),
  inspectCompanyGit: defineIpcCall<[workspacePath: string], CompanyGitStatus | null>(
    'workspaceState:inspectCompanyGit',
  ),
  inspectCompanySpace: defineIpcCall<[workspacePath: string], CompanySpaceCandidate>(
    'workspaceState:inspectCompanySpace',
  ),
  prepareCompanySpace: defineIpcCall<[input: PrepareCompanySpaceInput], PreparedCompanySpace>(
    'workspaceState:prepareCompanySpace',
  ),
  resolveFixedSpace: defineIpcCall<[role: FixedSpaceRole], DefaultWorkspaceResult>(
    'workspaceState:resolveFixedSpace',
  ),
  getDefaultWorkspace: defineIpcCall<[], DefaultWorkspaceResult>(
    'workspaceState:getDefaultWorkspace',
  ),
  ensureDefaultWorkspace: defineIpcCall<[], DefaultWorkspaceResult>(
    'workspaceState:ensureDefaultWorkspace',
  ),
  resolveLocalWorkspace: defineIpcCall<[workspacePath: string], WorkspaceStateResolveResult>(
    'workspaceState:resolveLocalWorkspace',
  ),
  getActivation: defineIpcCall<[string | undefined], WorkspaceActivation>(
    'workspaceState:getActivation',
  ),
  setActiveLocalWorkspace: defineIpcCall<
    [
      workspacePath: string | null,
      intent: WorkspaceActivationIntent | undefined,
      request: WorkspaceActivationRequest,
    ],
    ActiveLocalWorkspaceResult
  >('workspaceState:setActiveLocalWorkspace'),
  get: defineIpcCall<
    [
      workspaceKey: string | null | undefined,
      ownerKey: string | null | undefined,
      known: [string, string][] | undefined,
      liveIds: string[] | undefined,
    ],
    WorkspaceReadResult
  >('workspaceState:get'),
  readConversationChunk: defineIpcCall<[string, number], ConversationReadBatch>(
    'workspaceState:readConversationChunk',
  ),
  setSection: defineIpcCall<
    [
      workspaceKey: string | null | undefined,
      section: WorkspaceStateSection,
      value: unknown,
      ownerKey: string | null | undefined,
      options: WorkspaceStateSetSectionOptions | undefined,
    ],
    WorkspaceStateSetSectionResult
  >('workspaceState:setSection'),
  saveConversationChunk: defineIpcCall<
    [string | null, string | null, ConversationChunk, WorkspaceStateSetSectionOptions | undefined],
    ConversationChunkReply
  >('workspaceState:saveConversationChunk'),
  clear: defineIpcCall<
    [workspaceKey: string | null | undefined, ownerKey: string | null | undefined],
    { success: boolean; error?: string }
  >('workspaceState:clear'),
  backgroundWork: defineIpcCall<[BackgroundWorkRequest], BackgroundWorkResult>(
    'workspaceState:backgroundWork',
  ),
  listLocalWorkspaces: defineIpcCall<
    [ownerKey: string | null | undefined],
    WorkspaceStateLocalWorkspaceSummary[]
  >('workspaceState:listLocalWorkspaces'),
  diagnostics: defineIpcCall<[], WorkspaceStateDiagnostics>('workspaceState:diagnostics'),
} as const
