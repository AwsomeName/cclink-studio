import { archiveRetentionMs } from '../../shared/ipc/workspace-state'
import {
  ignoreCompanyData,
  type CompanyGitPolicy,
} from '../../shared/company-workspace/company-git'
import { inspectCompanyGit, saveCompanyGit } from '../company-workspace/company-git'
import { diaryYearFolder, diaryMonthFolder, diaryEntryName } from './diary-entry-path'
import { machineBrowseGuard } from '../fs/machine-browse'
import {
  hasDirtyLocalFile,
  mergeLocalSections,
  repartitionNested,
  splitLocalSection,
} from './local-external-tabs'
import { preserveWorkspaceRecoveryCopy } from './workspace-recovery-copy'
import { workspaceDirectoryIdentity } from './workspace-output'
import { fixedSpaceRefs, isFixedSpacePath, type FixedSpaceRole } from '../../shared/fixed-spaces'
import { bodyChars, ConversationText, decodePart } from './conversation-json-file'
import { AppChoice } from '../personal-app/personal-project'
import { studioHomeFile, studioHomeRules } from '../../shared/studio-home'
import { isMacPackagePath, packageOpenError } from '../../shared/local-open'
import type { JournalCommand, JournalResult } from '../../shared/hub-journal'
import { type HubOverview, type HubAction, type HubImageInput } from '../../shared/project-hub'
import { ProjectHubSession } from './project-hub-session'
import { readBrief, writeBrief } from './workspace-brief-files'
import { PROJECT_SYNC_SECTION } from '../../shared/git/project-sync'
import { isProjectSyncRepository } from '../git/project-sync-scope'
import {
  workspaceBriefPath,
  type WorkspaceBriefSnapshot,
  type SaveBrief,
} from '../../shared/workspace-brief'
import { isOwnerConversationId, parseOwnerConversation } from '../../shared/legacy-owner'
import {
  defaultDiaryDirectory,
  defaultDiaryTimezone,
  personalDiarySourceSchema,
  type DiaryDocumentInput,
  type DiaryDocument,
} from '../../shared/personal-diary-source'
import { readWorkspaceSettings, writeWorkspaceSettings } from './workspace-settings-files'
import {
  createWorkspaceSchema,
  type CreateWorkspace,
  type SaveWorkspaceSettings,
  type WorkspaceSettingsSnapshot,
  type WorkspaceType,
} from '../../shared/workspace-settings'
import { accessDiaryDocument } from './personal-diary-files'
import { app } from 'electron'
import { createHash, randomUUID } from 'crypto'
import { access, copyFile, lstat, mkdir, readdir, realpath, rm, stat } from 'fs/promises'
import { constants, watchFile, unwatchFile } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { isDeepStrictEqual } from 'node:util'
import { anyRemoteWorkspaceRefSchema } from '../../shared/ipc/remote-workspace-ref-schema'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '../../shared/workspace-ref'
import type {
  ArchivedConversationInfo,
  DiaryImportPreview,
  DiaryImportResult,
  FixedSpaceRef,
  FixedSpaces,
  CompanySpaceCandidate,
  PrepareCompanySpaceInput,
  PreparedCompanySpace,
  WorkspaceRecoveryTraceEntry,
  WorkspaceRecoveryTraceEvent,
  WorkspaceStateDiagnostics,
  ActiveLocalWorkspaceSnapshot,
  WorkspaceActivation,
  WorkspaceActivationRequest,
  WorkspaceStateLocalWorkspaceSummary,
  WorkspaceStateResolveResult,
  WorkspaceDestination,
  WorkspaceEntry,
  WorkspaceStateSnapshot,
} from '../../shared/ipc/workspace-state'
import { CompanyWorkspaceService } from '../company-workspace/company-workspace-service'
import type { WorkspaceStateSetSectionOptions } from '../../shared/ipc/workspace-state'
import { summarizeWorkspaceConversationSnapshot } from '../../shared/workspace-conversation-diagnostics'
import {
  AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
  deriveAgentMessageRawText,
  importedFromSchema,
} from '../../shared/agent-conversation-persistence'
import { getUserDataPathDiagnostics } from '../runtime/user-data-path'
import {
  createWorkspaceRecoveryRef,
  WorkspaceRecoveryDiagnostics,
  type WorkspaceRecoveryTraceInput,
} from './workspace-recovery-diagnostics'
import {
  assembledCharacterCount,
  deleteConversationBody,
  conversationFilePath,
  conversationBodyVersion,
  readAllConversations,
  readConversationBody,
  writeConversationBody,
  type ReadAllConversationsResult,
  type ReadConversationOptions,
} from './conversation-body-store'
import {
  type WorkspaceStateIndexEntry,
  type WorkspaceStateFile,
  type ProjectManifest,
  type ProjectWorkspaceStateFile,
  type FileReadResult,
  CURRENT_FILE_VERSION,
  PROJECT_FILE_VERSION,
  isPlainObject,
  MissingConversationBaseError,
  assertSupportedVersion,
  FutureWorkspaceStateError,
  removeLegacyGlobalBrowserRestores,
  getWorkspaceId,
  getCandidateCentralWorkspaceIds,
  getOwnerConversationsDirName,
  createEmptySnapshot,
  normalizeSnapshot,
} from './workspace-state-codec'
import { rebaseMovedProjectSections, rebaseProjectConversations } from './relocate-project-snapshot'
import {
  PROJECT_METADATA_DIR,
  PROJECT_MANIFEST_FILE,
  PROJECT_STATE_DIR,
  isMissingFileError,
  diagnosticFileStatus,
  readProjectManifest,
  readProjectManifestFile,
  readProjectStateFile,
  getProjectStateFilePath,
  writeProjectSnapshot,
  writeProjectManifest,
  ensureProjectStateGitExclude,
  readStateFile,
  readCentralWriteSource,
  writeStateFile,
} from './workspace-state-storage'

export { MissingConversationBaseError }

interface ProjectContext {
  workspacePath: string
  projectId: string | null
  writable: boolean
  centralOnly?: boolean
  ignoredProjectId?: string
}

const WORKSPACE_CONVERSATIONS_DIR = 'workspace-conversations'
const INDEX_TOUCH_INTERVAL_MS = 5_000

interface StoredConversationIndex {
  schemaVersion?: number
  storage: 'split'
  conversations: Record<string, never>
  conversationOrder: string[]
  activeConversationId: string | null
}

interface AssembledConversationSection {
  /** Read-only evidence, never part of the stored index. */
  unavailableConversationIds?: string[]
  schemaVersion?: number
  conversations: Record<string, Record<string, unknown>>
  conversationOrder: string[]
  activeConversationId: string | null
}

interface ConversationShape {
  input?: unknown
  affairDraftLoaded?: unknown
  id?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  messages?: unknown
  messageOrder?: unknown
}

interface MessageShape {
  id?: unknown
  timestamp?: unknown
  rawText?: unknown
  content?: unknown
  resources?: unknown
}

interface ProjectSnapshotRead {
  snapshot: WorkspaceStateSnapshot
  sourceFilePath: string
  source: 'project-primary' | 'project-backup'
  primaryStatus: FileReadResult<ProjectWorkspaceStateFile>['status']
  backupStatus: FileReadResult<ProjectWorkspaceStateFile>['status']
}

interface LocalIndexSnapshotRead {
  fallbackId?: string
  snapshot: WorkspaceStateSnapshot
  storage: 'project' | 'fallback'
  projectId: string | null
  source: 'project-primary' | 'project-backup' | 'fallback' | 'empty'
  primaryStatus?: FileReadResult<ProjectWorkspaceStateFile>['status']
  backupStatus?: FileReadResult<ProjectWorkspaceStateFile>['status']
  relocatedFromPaths?: string[]
}

function isSplitConversationIndex(value: unknown): value is StoredConversationIndex {
  if (!isPlainObject(value) || value.storage !== 'split') return false
  if (value.conversations === undefined) return true
  return isPlainObject(value.conversations) && Object.keys(value.conversations).length === 0
}

function hasEmbeddedConversations(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && !isSplitConversationIndex(value)
}

function normalizeStringOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const order: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      order.push(item)
    }
  }
  return order
}

function toStoredConversationIndex(value: unknown): StoredConversationIndex {
  if (!isPlainObject(value)) {
    return {
      storage: 'split',
      conversations: {},
      conversationOrder: [],
      activeConversationId: null,
    }
  }
  const order = normalizeStringOrder(value.conversationOrder)
  const active =
    typeof value.activeConversationId === 'string'
      ? value.activeConversationId
      : value.activeConversationId === null
        ? null
        : (order[0] ?? null)
  return {
    ...(typeof value.schemaVersion === 'number' ? { schemaVersion: value.schemaVersion } : {}),
    storage: 'split',
    conversations: {},
    conversationOrder: order,
    activeConversationId: active,
  }
}

function sortConversationIdsByCreatedAt(
  ids: string[],
  conversations: Record<string, Record<string, unknown>>,
): string[] {
  return [...ids].sort((left, right) => {
    const leftConv = conversations[left] as ConversationShape | undefined
    const rightConv = conversations[right] as ConversationShape | undefined
    const leftCreatedAt = numberOrInfinity(leftConv?.createdAt)
    const rightCreatedAt = numberOrInfinity(rightConv?.createdAt)
    return leftCreatedAt - rightCreatedAt || left.localeCompare(right)
  })
}

function buildSplitIndexFromEmbeddedAndDisk(
  embedded: Record<string, unknown>,
  diskConversations: Record<string, Record<string, unknown>>,
  options?: { preserveMissingRequestedOrder?: boolean },
): StoredConversationIndex {
  const embeddedConversations = isPlainObject(embedded.conversations) ? embedded.conversations : {}
  const requestedOrder = Array.isArray(embedded.conversationOrder)
    ? normalizeStringOrder(embedded.conversationOrder)
    : Object.keys(embeddedConversations)
  const seen = new Set<string>()
  const order: string[] = []
  for (const id of requestedOrder) {
    if (
      (!options?.preserveMissingRequestedOrder && !Object.hasOwn(diskConversations, id)) ||
      seen.has(id)
    ) {
      continue
    }
    seen.add(id)
    order.push(id)
  }
  if (options?.preserveMissingRequestedOrder) {
    for (const id of Object.keys(embeddedConversations)) {
      if (seen.has(id)) continue
      seen.add(id)
      order.push(id)
    }
  }
  const unlisted = Object.keys(diskConversations).filter((id) => !seen.has(id))
  order.push(...sortConversationIdsByCreatedAt(unlisted, diskConversations))
  const activeConversationId =
    typeof embedded.activeConversationId === 'string'
      ? embedded.activeConversationId
      : embedded.activeConversationId === null
        ? null
        : (order[0] ?? null)
  return {
    ...(typeof embedded.schemaVersion === 'number'
      ? { schemaVersion: embedded.schemaVersion }
      : {}),
    storage: 'split',
    conversations: {},
    conversationOrder: order,
    activeConversationId,
  }
}

function preserveIndexOrderOnIncompleteCopy(
  snapshot: WorkspaceStateSnapshot,
  previousOrder: string[] | undefined,
  deleteTargetId: string | null,
): WorkspaceStateSnapshot {
  if (!previousOrder || previousOrder.length === 0) return snapshot
  const section = snapshot.sections.agentConversations
  if (!isPlainObject(section)) return snapshot
  const index = toStoredConversationIndex(section)
  const seen = new Set<string>()
  const mergedOrder: string[] = []
  for (const id of previousOrder) {
    if (id === deleteTargetId || seen.has(id)) continue
    seen.add(id)
    mergedOrder.push(id)
  }
  for (const id of index.conversationOrder) {
    if (id === deleteTargetId || seen.has(id)) continue
    seen.add(id)
    mergedOrder.push(id)
  }
  if (isDeepStrictEqual(index.conversationOrder, mergedOrder)) return snapshot
  return {
    ...snapshot,
    sections: {
      ...snapshot.sections,
      agentConversations: {
        ...index,
        conversationOrder: mergedOrder,
      },
    },
  }
}

function sanitizeIncomingConversation(raw: Record<string, unknown>): {
  conversation: Record<string, unknown>
  messageOrder: string[] | undefined
} {
  const rawOrder = (raw as ConversationShape).messageOrder
  const messageOrder = Array.isArray(rawOrder) ? normalizeStringOrder(rawOrder) : undefined
  const { messageOrder: _omitted, messageDelta: _delta, ...rest } = raw
  if ('importedFrom' in rest) {
    const parsed = importedFromSchema.safeParse(rest.importedFrom)
    if (parsed.success) rest.importedFrom = parsed.data
    else delete rest.importedFrom
  }
  if (messageOrder && Array.isArray(rest.messages)) {
    return {
      conversation: {
        ...rest,
        messages: sortMessagesByOrder(rest.messages, messageOrder),
      },
      messageOrder,
    }
  }
  return { conversation: rest, messageOrder }
}

async function mergeSingleConversation(
  conversationId: string,
  currentRaw: Record<string, unknown>,
  incomingRaw: Record<string, unknown>,
  normalizeRedundantRawText: boolean,
): Promise<{ conversation: Record<string, unknown>; protected: boolean }> {
  const { conversation: nextConversation, messageOrder } = sanitizeIncomingConversation(incomingRaw)
  const currentConversation = currentRaw as ConversationShape
  const mergedMessages = await mergeConversationMessages(
    currentConversation.messages,
    nextConversation.messages,
    normalizeRedundantRawText,
    messageOrder,
  )
  // An external run can write an empty live composer before its global history is hydrated.
  const mode = parseOwnerConversation(conversationId)?.mode
  const keepDraft =
    (mode === 'main' || mode === 'chat') &&
    nextConversation.affairDraftLoaded !== true &&
    !nextConversation.input &&
    typeof currentConversation.input === 'string' &&
    Boolean(currentConversation.input)
  return {
    conversation: {
      ...nextConversation,
      ...(mergedMessages.changed ? { messages: mergedMessages.messages } : {}),
      ...(keepDraft ? { input: currentConversation.input } : {}),
    },
    protected: mergedMessages.protected || keepDraft,
  }
}

async function mergeConversationMessages(
  currentValue: unknown,
  nextValue: unknown,
  normalizeRedundantRawText: boolean,
  messageOrder?: string[],
): Promise<{ messages: unknown; protected: boolean; changed: boolean }> {
  if (!Array.isArray(currentValue) || !Array.isArray(nextValue)) {
    return Array.isArray(currentValue) && !Array.isArray(nextValue)
      ? { messages: currentValue, protected: true, changed: true }
      : { messages: nextValue, protected: false, changed: false }
  }

  let protectedHistory = false
  let keptFromCurrent = false
  const orderSet = messageOrder ? new Set(messageOrder) : null
  const currentById = new Map<string, unknown>()
  for (const message of currentValue) {
    const id = messageId(message)
    if (id) currentById.set(id, message)
  }

  const seen = new Set<string>()
  const messages: unknown[] = []
  for (const message of nextValue) {
    const id = messageId(message)
    if (id) seen.add(id)
    const currentMessage = id && currentById.get(id)
    if (
      currentMessage &&
      (await messagePayloadSize(currentMessage, normalizeRedundantRawText)) >
        (await messagePayloadSize(message, normalizeRedundantRawText))
    ) {
      protectedHistory = true
      keptFromCurrent = true
      messages.push(currentMessage)
    } else messages.push(message)
  }

  for (const message of currentValue) {
    const id = messageId(message)
    if (id ? seen.has(id) : messages.some((candidate) => isDeepStrictEqual(candidate, message))) {
      continue
    }
    messages.push(message)
    keptFromCurrent = true
    if (!orderSet || !id || !orderSet.has(id)) {
      protectedHistory = true
    }
  }

  if (messageOrder) {
    const sorted = sortMessagesByOrder(messages, messageOrder)
    return {
      messages: sorted,
      protected: protectedHistory,
      changed: keptFromCurrent || !isDeepStrictEqual(sorted, nextValue),
    }
  }

  if (keptFromCurrent) {
    messages.sort((left, right) => {
      const leftTimestamp = numberOrInfinity((left as MessageShape | null)?.timestamp)
      const rightTimestamp = numberOrInfinity((right as MessageShape | null)?.timestamp)
      return leftTimestamp - rightTimestamp
    })
  }
  return { messages, protected: protectedHistory, changed: keptFromCurrent }
}

function sortMessagesByOrder(messages: unknown[], messageOrder: string[]): unknown[] {
  const orderIndex = new Map<string, number>()
  for (const [index, id] of messageOrder.entries()) {
    if (!orderIndex.has(id)) orderIndex.set(id, index)
  }

  const listed: Array<{ message: unknown; rank: number }> = []
  const unlisted: Array<{ message: unknown; originalIndex: number }> = []

  for (const [index, message] of messages.entries()) {
    const id = messageId(message)
    const rank = id !== null ? orderIndex.get(id) : undefined
    if (rank !== undefined) {
      listed.push({ message, rank })
    } else {
      unlisted.push({ message, originalIndex: index })
    }
  }

  listed.sort((left, right) => left.rank - right.rank)
  const result = listed.map((entry) => entry.message)
  if (unlisted.length === 0) return result

  unlisted.sort((left, right) => {
    const leftTs = numberOrInfinity((left.message as MessageShape | null)?.timestamp)
    const rightTs = numberOrInfinity((right.message as MessageShape | null)?.timestamp)
    return leftTs - rightTs || left.originalIndex - right.originalIndex
  })

  for (const { message } of unlisted) {
    const ts = finiteNumberOrNull((message as MessageShape | null)?.timestamp)
    if (ts === null) {
      result.push(message)
      continue
    }
    const insertAt = result.findIndex((candidate) => {
      const candidateTs = finiteNumberOrNull((candidate as MessageShape | null)?.timestamp)
      return candidateTs !== null && candidateTs > ts
    })
    if (insertAt >= 0) {
      result.splice(insertAt, 0, message)
    } else {
      result.push(message)
    }
  }

  return result
}

function messageId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const id = (value as MessageShape).id
  return typeof id === 'string' && id ? id : null
}

// A v1 reply may repeat the visible text in rawText. Compare decoded UTF-16
// units so escaped and multi-block strings match without rebuilding a large reply.
async function hasDerivedRawText({ rawText, content }: MessageShape): Promise<boolean> {
  if (!Array.isArray(content)) return false
  if (typeof rawText === 'string') {
    const derived = deriveAgentMessageRawText(content)
    if (derived !== null) return rawText === derived
  } else if (!(rawText instanceof ConversationText)) return false

  async function add(hash: ReturnType<typeof createHash>, value: unknown) {
    if (typeof value === 'string') hash.update(value, 'utf16le')
    else if (value instanceof ConversationText) {
      for await (const part of value.parts()) hash.update(decodePart(part), 'utf16le')
    } else return false
    return true
  }
  const derived = createHash('sha256')
  for (const block of content) {
    if (!isPlainObject(block)) return false
    if (block.type === 'text' && !(await add(derived, block.text))) return false
    if (block.type === 'thinking' && !(await add(derived, block.thinking))) return false
  }
  const raw = createHash('sha256')
  return (await add(raw, rawText)) && raw.digest().equals(derived.digest())
}

async function messagePayloadSize(
  value: unknown,
  normalizeRedundantRawText: boolean,
): Promise<number> {
  if (!value || typeof value !== 'object') return 0
  const message = value as MessageShape
  return bodyChars({
    rawText:
      normalizeRedundantRawText && (await hasDerivedRawText(message)) ? undefined : message.rawText,
    content: message.content,
    resources: message.resources,
  })
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function numberOrInfinity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY
}

async function hasConversationBody(dir: string, id: string) {
  const file = conversationFilePath(dir, id)
  for (const target of [file, file + '.bak']) {
    try {
      await lstat(target)
      return true
    } catch (error) {
      if (!isMissingFileError(error)) throw error
    }
  }
  return false
}

interface ConversationDeleted {
  workspaceKey: string | null
  ownerKey: string | null
  conversationId: string
}
type DeletionListener = (event: ConversationDeleted) => void | Promise<void>

interface CentralEdit {
  state: WorkspaceStateFile
  prepare(): Promise<void>
  afterCommit: Array<() => Promise<unknown> | void>
}

/** One queue per project state file. Missing owners have distinct central ids for
 * undefined and null, but share the unowned file inside the project. */
const projectQueueKey = (path: string, ownerKey?: string | null) =>
  getWorkspaceId(path, ownerKey || null)

/** A project-only attempt found that it must also change the central file. */
class CentralEditRequiredError extends Error {}

/** 普通项目现场以项目目录为事实源。userData 还保存全局状态、项目索引、记忆空间现场和只读 fallback。 */
export class WorkspaceStateService {
  private activeLocalWorkspace: ActiveLocalWorkspaceSnapshot & WorkspaceActivation = {
    ref: { kind: 'global' },
    workspacePath: null,
    generation: 0,
  }
  private readonly stateFilePath: string
  private readonly backupFilePath: string
  private readonly recoveryDiagnostics: WorkspaceRecoveryDiagnostics
  private state: WorkspaceStateFile = {
    version: CURRENT_FILE_VERSION,
    workspaces: {},
    localWorkspaces: {},
  }
  private stateLoadError: Error | null = null
  private centralWriteError: Error | null = null
  private loadedCentralSourcePath: string | null = null
  private saveQueue: Promise<void> = Promise.resolve()
  private defaultWorkspaceQueue: Promise<unknown> = Promise.resolve()
  private fixedSpaceQueue: Promise<unknown> = Promise.resolve()
  // Only while an ordinary save is in flight. The index is read inside the
  // project queue, after earlier writes and before any conversation body I/O.
  private readonly savingIndexes = new Map<string, Promise<WorkspaceStateSnapshot | undefined>>()
  private readonly workspaceQueues = new Map<string, Promise<unknown>>()
  /** Project-only reads and writes running outside saveQueue. */
  private readonly projectEdits = new Set<Promise<unknown>>()
  private exclusiveChanges = 0
  private readonly pendingOperations = new Set<Promise<unknown>>()
  private readonly fixedSpacesListeners = new Set<() => void>()
  private readonly activeWorkspaceListeners = new Set<
    (previous: string | null, closed: boolean) => void
  >()
  private settingsWorkspaceReadyListener?: (workspacePath: string) => Promise<void> | void

  setSettingsWorkspaceReadyListener(
    listener?: (workspacePath: string) => Promise<void> | void,
  ): void {
    this.settingsWorkspaceReadyListener = listener
  }

  private projectConversationsListener?: (path: string, ids: string[]) => Promise<unknown>

  /** Awaited before the renderer receives conversations. Must not call back into this service. */
  setProjectConversationsListener(listener?: (path: string, ids: string[]) => Promise<unknown>) {
    this.projectConversationsListener = listener
  }

  private readonly checkLocalPath = machineBrowseGuard([app.getPath('userData')])

  /** The live renderer guards its own buffers. Check parked drafts without activating
   * a project, creating project state, or projecting another workspace's content. */
  async hasInactiveEditorDraft(path: string, ownerKey: string | null): Promise<boolean> {
    this.assertCentralStateAvailable()
    const active = workspaceRefKey(this.activeLocalWorkspace.ref)
    const privateDraft = (key: string | null) =>
      key !== active &&
      hasDirtyLocalFile(
        this.state.localExternalTabs?.[getWorkspaceId(key, ownerKey)]?.editorDrafts,
        path,
      )
    if (privateDraft(null)) return true
    for (const snapshot of Object.values(this.state.workspaces)) {
      if ((snapshot.ownerKey ?? null) !== ownerKey || snapshot.workspaceKey === active) continue
      if (
        privateDraft(snapshot.workspaceKey) ||
        hasDirtyLocalFile(snapshot.sections.editorDrafts, path)
      )
        return true
    }
    for (const row of Object.values(this.state.localWorkspaces)) {
      const root = row.workspacePath
      if ((row.ownerKey ?? null) !== ownerKey || root === active) continue
      if (privateDraft(root)) return true
      // Project sections can only own paths within their root. External drafts live above.
      if (
        row.storage !== 'project' ||
        !row.projectId ||
        !path.normalize('NFC').startsWith(root.normalize('NFC').replace(/\/+$/, '') + '/')
      )
        continue
      const stored = await this.readProjectSnapshotWithSource(
        root,
        ownerKey,
        { workspacePath: root, projectId: row.projectId, writable: false },
        false,
      )
      if (hasDirtyLocalFile(stored?.snapshot.sections.editorDrafts, path)) return true
    }
    return false
  }

  private restoreLocalTabs(snapshot: WorkspaceStateSnapshot) {
    return mergeLocalSections(
      snapshot,
      this.state.localExternalTabs?.[
        getWorkspaceId(snapshot.workspaceKey, snapshot.ownerKey ?? null)
      ],
      this.checkLocalPath,
      this.listRegisteredWorkspacePaths(),
    )
  }

  private async partitionSection(
    edit: CentralEdit,
    current: WorkspaceStateSnapshot,
    section: string,
    value: unknown,
  ) {
    const id = getWorkspaceId(current.workspaceKey, current.ownerKey ?? null)
    const previous = edit.state.localExternalTabs?.[id] ?? {}
    const roots = this.listRegisteredWorkspacePaths()
    const migrated = repartitionNested(current, previous, roots)
    const split = splitLocalSection(
      section,
      value,
      current.workspaceKey,
      migrated?.local ?? previous,
      roots,
    )
    const next = split?.local ?? migrated?.local
    if (next && !isDeepStrictEqual(previous, next)) {
      await edit.prepare()
      const partition = (edit.state.localExternalTabs ??= {})
      if (Object.keys(next).length) partition[id] = next
      else delete partition[id]
    }
    return { snapshot: migrated?.snapshot ?? current, value: split ? split.value : value }
  }

  private readonly hubSession: ProjectHubSession
  constructor(
    private readonly githubToken: () => string | null = () => null,
    private readonly archiveChecks?: {
      owner: () => string | null
      references: () => Promise<Set<string>>
      bot: (id: string) => boolean | undefined
      busy: (id: string) => boolean
    },
  ) {
    this.stateFilePath = join(app.getPath('userData'), 'workspace-state.json')
    this.backupFilePath = `${this.stateFilePath}.bak`
    this.recoveryDiagnostics = new WorkspaceRecoveryDiagnostics(
      join(app.getPath('userData'), 'workspace-recovery-diagnostics.json'),
      join(
        app.getPath('documents'),
        'CCLink Studio',
        'Diagnostics',
        'conversation-recovery-log.md',
      ),
      typeof app.getVersion === 'function' ? app.getVersion() : 'unknown',
    )
    this.hubSession = new ProjectHubSession({
      getStateRoot: () => dirname(this.stateFilePath),
      githubToken: () => this.githubToken(),
      getFixedSpaces: () => this.getFixedSpaces(),
      runFixedOperation: (task) =>
        this.fixedWriteOperation((edit) =>
          task({
            getFixedSpaces: () => this.getFixedSpaces(),
            commitFixedSpaces: (next, notifyWorkspaceChange) =>
              this.commitFixedSpaces(next, notifyWorkspaceChange, edit),
            assertSeparateRoots: (first, second) => this.assertSeparateRoots(first, second),
          }),
        ),
      trackOperation: (operation) => this.trackOperation(operation),
      getActivation: () => this.getActivation(),
      assertActivation: (expected) => this.assertActivation(expected),
      onActiveWorkspaceChanged: (listener) => this.onActiveWorkspaceChanged(() => listener()),
    })
  }

  async loadState(): Promise<void> {
    await this.recoveryDiagnostics.load()
    this.stateLoadError = null
    this.centralWriteError = null
    this.loadedCentralSourcePath = null
    let loadedSourcePath: string | null = null
    try {
      this.state = await readStateFile(this.stateFilePath)
      loadedSourcePath = this.stateFilePath
      this.recordRecoveryTrace({ event: 'state-index-loaded', outcome: 'primary' })
      console.log('[WorkspaceStateService] 工作台状态索引已加载')
    } catch (error: unknown) {
      if (
        isMissingFileError(error) &&
        !(await lstat(this.backupFilePath).catch(
          (failure: unknown) => !isMissingFileError(failure),
        ))
      ) {
        this.state = {
          version: CURRENT_FILE_VERSION,
          workspaces: {},
          localWorkspaces: {},
        }
        this.recordRecoveryTrace({
          event: 'state-index-reset',
          outcome: 'missing-primary',
          primaryStatus: 'missing',
        })
        await this.recoveryDiagnostics.flush()
        return
      }

      console.warn('[WorkspaceStateService] 工作台状态索引读取失败，尝试备份:', error)
      try {
        this.state = await readStateFile(this.backupFilePath)
        if (diagnosticFileStatus(error) === 'unavailable')
          this.centralWriteError = new Error('工作台状态索引暂不可读，已暂停写回', { cause: error })
        loadedSourcePath = this.backupFilePath
        this.recordRecoveryTrace({
          event: 'state-index-recovered',
          outcome: 'backup',
          primaryStatus: diagnosticFileStatus(error),
          backupStatus: 'ok',
        })
      } catch (backupError: unknown) {
        if (!isMissingFileError(backupError)) {
          console.warn('[WorkspaceStateService] 工作台状态备份读取失败:', backupError)
        }
        this.state = {
          version: CURRENT_FILE_VERSION,
          workspaces: {},
          localWorkspaces: {},
        }
        this.stateLoadError = new Error('工作台状态索引及备份均不可读取', {
          cause: backupError,
        })
        this.recordRecoveryTrace({
          event: 'state-index-reset',
          outcome: 'primary-and-backup-unreadable',
          primaryStatus: diagnosticFileStatus(error),
          backupStatus: diagnosticFileStatus(backupError),
        })
      }
    }
    if (this.centralReadOnly) {
      await this.recoveryDiagnostics.flush()
      return
    }
    if (loadedSourcePath) {
      this.loadedCentralSourcePath = loadedSourcePath
      try {
        await this.commitCentralChange(async (edit) => {
          if (removeLegacyGlobalBrowserRestores(edit.state)) await edit.prepare()
          await this.migrateCentralEmbeddedConversations(edit)
        })
      } catch (error: unknown) {
        console.warn('[WorkspaceStateService] 启动时迁移中央索引失败，保留原快照:', error)
        this.recordCentralEmbeddedMigrationFailures()
      }
    }
    await this.recoveryDiagnostics.flush()
  }

  async resolveLocalWorkspace(workspacePath: string): Promise<WorkspaceStateResolveResult> {
    try {
      const resolvedPath = await this.resolveLocalWorkspacePath(workspacePath)
      const fixed = this.state.fixedSpaces
      const bound = fixedSpaceRefs(fixed).find(
        (ref) => ref?.workspacePath === workspacePath || ref?.workspacePath === resolvedPath,
      )
      if (bound && bound.workspacePath !== resolvedPath)
        throw Error('工作空间目录指向已变化，请恢复原目录')
      if (bound) await this.inspectFixedIdentity(resolvedPath, bound.projectId)
      return { valid: true, workspacePath: resolvedPath }
    } catch (error: unknown) {
      return {
        valid: false,
        workspacePath: null,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  getDefaultWorkspacePath(configuredPath = ''): string {
    return configuredPath || join(app.getPath('home'), 'CCLink Studio', '默认工作空间')
  }

  /** Initialize only a new default root or one already registered by this owner. */
  async ensureDefaultWorkspace(
    configuredPath = '',
    newDirectoryName = '默认工作空间',
    options: { adoptExisting?: boolean; requireNew?: boolean } = {},
  ): Promise<string> {
    const operation = this.defaultWorkspaceQueue.then(() =>
      this.commitExclusiveChange((edit) =>
        this.initializeDefaultWorkspace(edit, configuredPath, newDirectoryName, options),
      ),
    )
    this.defaultWorkspaceQueue = operation.catch(() => {})
    return this.trackOperation(operation)
  }

  private async initializeDefaultWorkspace(
    edit: CentralEdit,
    configuredPath: string,
    newDirectoryName: string,
    options: { adoptExisting?: boolean; requireNew?: boolean; recoverIdentityOnly?: boolean } = {},
  ) {
    this.assertCentralStateWritable()
    const home = await realpath(app.getPath('home'))
    const target = configuredPath
      ? resolve(configuredPath)
      : join(home, 'CCLink Studio', newDirectoryName)
    const within = relative(home, target)
    if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) {
      throw new Error('默认工作空间必须位于受支持的本地主目录内')
    }
    let cursor = home
    const segments = within.split(sep)
    for (const [index, segment] of segments.entries()) {
      cursor = join(cursor, segment)
      let info = await lstat(cursor).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      const last = index === segments.length - 1
      if (info && (info.isSymbolicLink() || !info.isDirectory())) {
        throw new Error('默认工作空间路径存在文件或符号链接，请另选目录')
      }
      if (last && info) {
        if (options.recoverIdentityOnly) {
          const occupied = new Error(
            newDirectoryName +
              '目录已被占用，原文件已保留。请先将该目录改名或移走，再重新打开：' +
              target,
          )
          // Only a valid, otherwise empty identity shell can survive a profile reset.
          // Inspect before getLocalIndexSnapshot could create or repair a manifest.
          const ref = await this.inspectFixedIdentity(target).catch(() => null)
          if (
            !ref ||
            ref.workspacePath !== target ||
            (await readdir(target)).some((name) => name !== PROJECT_METADATA_DIR) ||
            (await readdir(join(target, PROJECT_METADATA_DIR))).some(
              (name) => name !== PROJECT_MANIFEST_FILE,
            )
          )
            throw occupied
        } else if (options.requireNew)
          throw Error(newDirectoryName + '目录已被占用，请先移走原目录：' + target)
        const known = Object.values(this.state.localWorkspaces).some(
          (entry) => entry.workspacePath === target && entry.projectId,
        )
        // My Space's own fixed folder is taken over in place (its type is checked by the caller).
        if (!known && !options.adoptExisting && !options.recoverIdentityOnly)
          throw new Error('默认目录已被占用，请选择已有工作空间后设置为默认')
      }
      if (!info) {
        if (
          configuredPath ||
          (last &&
            Object.values(this.state.localWorkspaces).some(
              (entry) => entry.workspacePath === target,
            ))
        ) {
          throw new Error('已登记的默认工作空间不可用，请定位原目录；不会新建空目录替代')
        }
        await edit.prepare()
        await mkdir(cursor, { mode: 0o700 })
        info = await lstat(cursor)
        if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('默认目录创建失败')
      }
    }
    const metadata = await lstat(join(target, PROJECT_METADATA_DIR)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      },
    )
    if (metadata?.isSymbolicLink()) throw new Error('工作空间资料目录不能是符号链接')
    const known = Object.values(this.state.localWorkspaces).find(
      (entry) => entry.workspacePath === target && entry.projectId,
    )
    if (known) {
      const manifest = await readProjectManifest(
        join(target, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
      )
      if (manifest.status !== 'ok' || manifest.value.projectId !== known.projectId) {
        throw new Error('默认工作空间身份与登记信息不一致，原文件已保留')
      }
      if (await this.findExistingProjectIdConflict(manifest.value.projectId, target)) {
        throw new Error('默认工作空间存在身份冲突，请先定位原空间')
      }
    }
    const local = await this.getLocalIndexSnapshot(edit, target)
    if (!local.projectId || local.storage !== 'project') throw new Error('默认工作空间身份无法保存')
    return target
  }

  // Network reads must never hold the fixed-spaces queue or delay opening personal/company data.
  requestHub(action: HubAction, chosen?: string): Promise<HubOverview | null> {
    return this.hubSession.requestHub(action, chosen)
  }

  requestJournal(
    input: JournalCommand,
    generate?: (prompt: string, signal: AbortSignal) => Promise<string>,
  ): Promise<JournalResult> {
    return this.hubSession.requestJournal(input, generate)
  }

  hubDocument(input: HubImageInput) {
    return this.hubSession.hubDocument(input)
  }

  hubImage(input: HubImageInput) {
    return this.hubSession.hubImage(input)
  }

  stopHubReads(): void {
    this.hubSession.stopHubReads()
  }

  hubOverview(selected?: string): Promise<HubOverview | null> {
    return this.hubSession.hubOverview(selected)
  }

  getFixedSpaces(): FixedSpaces {
    // Bootstrap reads bindings before creating a window. Failed loads have an empty
    // projection, while authority checks and writes still reject stateLoadError.
    return structuredClone(
      this.state.fixedSpaces ?? {
        version: 1,
        personal: null,
        company: null,
        legacyDefaultPath: '',
      },
    )
  }

  /** Called after a fixed workspace binding was committed. */
  onFixedSpacesChanged(listener: () => void): () => void {
    this.fixedSpacesListeners.add(listener)
    return () => this.fixedSpacesListeners.delete(listener)
  }

  private fixedWriteOperation<T>(task: (edit: CentralEdit) => Promise<T>): Promise<T> {
    return this.enqueueFixedOperation(() =>
      this.commitExclusiveChange((edit) => {
        this.assertCentralStateWritable()
        return task(edit)
      }),
    )
  }

  private enqueueFixedOperation<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.fixedSpaceQueue.then(task)
    this.fixedSpaceQueue = operation.catch(() => {})
    return this.trackOperation(operation)
  }

  private async commitFixedSpaces(
    next: FixedSpaces,
    notifyWorkspaceChange = true,
    edit?: CentralEdit,
  ): Promise<FixedSpaces> {
    if (!edit)
      return this.commitExclusiveChange((current) =>
        this.commitFixedSpaces(next, notifyWorkspaceChange, current),
      )
    await edit.prepare()
    edit.state.fixedSpaces = next
    if (notifyWorkspaceChange)
      edit.afterCommit.push(() => {
        for (const listener of this.fixedSpacesListeners) {
          try {
            listener()
          } catch (error) {
            console.warn('[WorkspaceState] 固定空间变更通知失败:', error)
          }
        }
      })
    return structuredClone(next)
  }

  private briefChanged?: (path: string) => void
  private unwatchBrief?: () => void
  private briefDiagnostic?: WorkspaceStateDiagnostics['brief']
  setBriefChangeListener(listener?: (path: string) => void) {
    this.briefChanged = listener
    this.bindBriefWatcher()
  }
  private bindBriefWatcher() {
    this.unwatchBrief?.()
    this.unwatchBrief = undefined
    this.briefDiagnostic = undefined
    const { workspacePath, generation } = this.activeLocalWorkspace
    if (!workspacePath || !this.briefChanged) return
    const file = join(workspacePath, workspaceBriefPath)
    const changed = () => {
      if (this.activeLocalWorkspace.generation === generation) this.briefChanged?.(workspacePath)
    }
    const files = [file, join(workspacePath, studioHomeFile), join(workspacePath, studioHomeRules)]
    for (const path of files) watchFile(path, { interval: 500, persistent: false }, changed)
    this.unwatchBrief = () => {
      for (const path of files) unwatchFile(path, changed)
    }
  }
  private async briefSyncEnabled(root: string) {
    if (!(await isProjectSyncRepository(root))) return false
    return this.hasProjectSyncTarget(root)
  }

  async inspectCompanyGit(root: string) {
    const status = await inspectCompanyGit(root)
    return status && { ...status, projectSyncEnabled: await this.hasProjectSyncTarget(root) }
  }

  private async hasProjectSyncTarget(root: string) {
    return !!(await this.projectSyncTarget(root))?.remoteUrl
  }

  private async projectSyncTarget(root: string) {
    // Snapshot recovery can migrate state and install Git excludes. Reading the
    // brief only needs the existing ownerless section under its mutation queue.
    const manifestPath = join(root, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE)
    const manifest = await readProjectManifest(manifestPath, false)
    if (manifest.status === 'unavailable') throw manifest.error
    const projectId =
      manifest.status === 'ok'
        ? manifest.value.projectId
        : await this.recoverProjectIdFromStateFiles(root)
    if (manifest.status === 'invalid' && !projectId) throw manifest.error
    if (projectId && (await this.findExistingProjectIdConflict(projectId, root))) return null
    const projectRead =
      projectId &&
      (await this.readProjectSnapshotWithSource(
        root,
        undefined,
        {
          workspacePath: root,
          projectId,
          writable: false,
          ignoredProjectId:
            manifest.status === 'ok' ? manifest.value.forkedFromProjectId : undefined,
        },
        false,
      ))
    const sections = projectRead
      ? projectRead.snapshot.sections
      : this.state.workspaces[getWorkspaceId(root)]?.sections
    return sections?.[PROJECT_SYNC_SECTION] as {
      remoteUrl?: string
      companyImportError?: string
    } | null
  }
  private recordBrief(snapshot: WorkspaceBriefSnapshot, generation: number) {
    if (
      this.activeLocalWorkspace.generation === generation &&
      this.activeLocalWorkspace.workspacePath === snapshot.workspaceKey
    )
      this.briefDiagnostic = {
        status: snapshot.status,
        gitMode: snapshot.gitMode,
        revision: snapshot.revision?.slice(0, 8) ?? null,
        watchGeneration: generation,
        errorCode: ['invalid', 'unavailable'].includes(snapshot.status) ? snapshot.status : null,
      }
    return { ...snapshot, displayPath: this.displayWorkspacePath(snapshot.workspaceKey) }
  }

  private displayWorkspacePath(root: string): string {
    const home = app.getPath('home')
    return root === home || root.startsWith(home + sep) ? '~' + root.slice(home.length) : root
  }
  async getBrief(path: string, authorize: (root: string) => void) {
    const generation = this.activeLocalWorkspace.generation
    const root = await this.resolveLocalWorkspacePath(path)
    authorize(root)
    await this.workspaceQueues.get(projectQueueKey(root))?.catch(() => {})
    return this.recordBrief(await readBrief(root, await this.briefSyncEnabled(root)), generation)
  }
  async saveBrief(input: SaveBrief, authorize: (root: string) => void) {
    const root = await this.resolveLocalWorkspacePath(input.workspacePath)
    return this.enqueueWorkspaceMutation(projectQueueKey(root), async () => {
      authorize(root)
      return this.recordBrief(
        await writeBrief(root, input, await this.briefSyncEnabled(root)),
        this.activeLocalWorkspace.generation,
      )
    })
  }
  // Local-only metadata. A downloaded workspace-settings.json cannot enable code.
  get customChoices() {
    return new AppChoice(join(app.getPath('userData'), 'custom-workspaces'))
  }
  async getWorkspaceSettings(path: string): Promise<WorkspaceSettingsSnapshot> {
    const snapshot = await this.readSettingsSnapshot(path)
    const saved = await this.customChoices.read(snapshot.workspacePath).catch(() => '')
    if (saved) {
      try {
        const choice = JSON.parse(saved)
        if (choice.project) {
          const fixed = this.getFixedSpaces()
          if (
            choice.enabled !== true ||
            !choice.id ||
            isFixedSpacePath(fixed, snapshot.workspacePath)
          )
            return snapshot
          await this.verifyLocalIdentity(snapshot.workspacePath, choice.id)
        }
        return { ...snapshot, customSpace: true }
      } catch {
        /* corrupt choices never authorize loading */
      }
    }
    return snapshot
  }

  private async readSettingsSnapshot(path: string): Promise<WorkspaceSettingsSnapshot> {
    const root = await this.resolveLocalWorkspacePath(path)
    return this.enqueueWorkspaceMutation(`settings:${root}`, async () => {
      let fallback: WorkspaceType = 'general'
      if (this.getFixedSpaces().personal?.workspacePath === root) fallback = 'diary'
      const company = fallback === 'general' ? await this.inspectCompanySpace(root) : null
      if (company?.state === 'company') fallback = 'company'
      const current = await readWorkspaceSettings(root, fallback)
      if (current.status !== 'missing') return current
      try {
        await ensureProjectStateGitExclude(root)
        const name = company?.name?.trim()
        const settings =
          name && name.length <= 80 ? { ...current.settings, name } : current.settings
        return await writeWorkspaceSettings(root, settings, null)
      } catch (error) {
        return { ...current, error: `项目设置尚未保存：${String(error)}` }
      }
    })
  }

  async saveWorkspaceSettings(input: SaveWorkspaceSettings): Promise<WorkspaceSettingsSnapshot> {
    const root = await this.resolveLocalWorkspacePath(input.workspacePath)
    return this.enqueueWorkspaceMutation(`settings:${root}`, () =>
      writeWorkspaceSettings(root, input.settings, input.revision),
    )
  }

  /** True only when `path` is recorded in the main process's persisted projectStrip. */
  isPersistedProjectStripPath(path: string): boolean {
    if (!path || !isAbsolute(path)) return false
    const strip = this.getCentralSnapshot(null, null).sections.projectStrip
    if (!isPlainObject(strip)) return false
    if (Array.isArray(strip.openProjectPaths) && strip.openProjectPaths.includes(path)) return true
    if (
      Array.isArray(strip.recentWorkspaceRefs) &&
      strip.recentWorkspaceRefs.some(
        (ref) => isPlainObject(ref) && ref.kind === 'local' && ref.path === path,
      )
    ) {
      return true
    }
    return false
  }

  private async filterMissingRelocatedPaths(
    paths: Iterable<string>,
    currentPath: string,
  ): Promise<string[]> {
    const unique = Array.from(new Set(paths)).filter((p) => p && p !== currentPath)
    const missing: string[] = []
    for (const candidate of unique) {
      try {
        await lstat(candidate)
        // Path now exists on disk (e.g. user created a new project at the old location):
        // never report it as a relocated/missing predecessor.
      } catch (error: unknown) {
        if (isMissingFileError(error)) missing.push(candidate)
      }
    }
    return missing
  }

  /** Read only. Opening the chooser must never initialize folders, repair identity or change Git excludes. */
  async inspectWorkspaceEntry(
    path: string,
    authorize: (root: string) => void,
  ): Promise<WorkspaceEntry | null> {
    let root: string
    try {
      root = await this.resolveLocalWorkspacePath(path)
    } catch (error) {
      if (isMissingFileError(error)) return null
      throw error
    }
    authorize(root)
    const { settings } = await readWorkspaceSettings(root)
    const identity = await this.inspectFixedIdentity(root).catch(() => null)
    return {
      name: settings.name,
      type: settings.type,
      displayPath: this.displayWorkspacePath(root),
      projectId: identity?.projectId ?? null,
    }
  }

  async previewWorkspaceDestination(
    parent: string,
    name: string,
    authorize: (root: string) => void,
  ): Promise<WorkspaceDestination> {
    const root = await this.resolveLocalWorkspacePath(parent)
    authorize(root)
    const leaf = createWorkspaceSchema.shape.directoryName.parse(name)
    const path = join(root, leaf)
    const probe = (candidate: string) =>
      lstat(candidate).catch((error: unknown) => {
        if (isMissingFileError(error)) return null
        throw error
      })
    const entry = await probe(path)
    const displayParent = this.displayWorkspacePath(root)
    if (!entry) return { path, displayParent, status: 'available' }
    const result: WorkspaceDestination = {
      path,
      displayParent,
      status: entry.isDirectory() ? 'directory' : 'occupied',
    }
    for (let index = 2; index <= 100; index++) {
      const suffix = ' ' + index
      const suggestion = leaf.slice(0, 80 - suffix.length).replace(/[\uD800-\uDBFF]$/u, '') + suffix
      if (!(await probe(join(root, suggestion)))) return { ...result, suggestion }
    }
    return result
  }

  async createWorkspace(
    input: CreateWorkspace,
    authorize?: (root: string) => void,
  ): Promise<WorkspaceSettingsSnapshot> {
    const value = createWorkspaceSchema.parse(input)
    this.assertCentralStateWritable()
    const parent = await this.resolveLocalWorkspacePath(value.parentPath)
    authorize?.(parent)
    const root = join(parent, value.directoryName)
    return this.commitExclusiveChange(async (edit) => {
      await edit.prepare()
      await mkdir(root) // exclusive: an existing destination is never merged or removed
      try {
        const settings = value.settings
        if (settings.type === 'diary' && !settings.diary) {
          await mkdir(join(root, defaultDiaryDirectory))
          settings.diary = {
            directory: defaultDiaryDirectory,
            timezone: defaultDiaryTimezone,
            taskIds: [],
          }
        }
        const saved = await this.saveWorkspaceSettings({
          workspacePath: root,
          settings,
          revision: null,
        })
        await this.getLocalIndexSnapshot(edit, root)
        return saved
      } catch (error) {
        throw Error(`创建未完成，已保留目录 ${root}：${String(error)}`)
      }
    })
  }

  private diaryTemplateReader: ((root: string) => Promise<string | null>) | null = null

  /** The diary template belongs to the 每日起草 task; without it blank days use the built-in one. */
  setDiaryTemplateReader(reader: (root: string) => Promise<string | null>): void {
    this.diaryTemplateReader = reader
  }

  async diaryDocument(input: DiaryDocumentInput): Promise<DiaryDocument> {
    // A diary project's files always live in its own folder, under its configured directory.
    if (!input.workspacePath) throw Error('请先打开日记项目')
    const config = await this.getWorkspaceSettings(input.workspacePath)
    if (!config.settings.diary) throw Error('此项目未配置日记目录')
    // The plan folder is a project setting too, but not part of the diary source.
    const { directory, timezone, taskIds } = config.settings.diary
    const source = personalDiarySourceSchema.parse({
      version: 1,
      workspacePath: input.workspacePath,
      projectId: await this.getLocalProjectId(input.workspacePath),
      directory,
      timezone,
      taskIds,
    })
    await this.verifyLocalIdentity(source.workspacePath, source.projectId)
    return accessDiaryDocument(source, input, undefined, async () =>
      this.diaryTemplateReader ? this.diaryTemplateReader(source.workspacePath) : null,
    )
  }

  async verifyLocalIdentity(path: string, projectId: string): Promise<void> {
    if (
      !this.listLocalWorkspaces().some(
        (item) => item.workspacePath === path && item.projectId === projectId,
      )
    )
      throw new Error('来源未登记或身份已变化')
    const verified = await this.inspectFixedIdentity(path, projectId)
    if (verified.workspacePath !== path) throw Error('来源目录指向已变化')
  }

  /** 只读校验宿主选定的工程。没有 Studio 清单时不初始化目录。 */
  async companyHostingIdentity(path: string, company: string) {
    const root = await this.resolveLocalWorkspacePath(path)
    const fixed = this.getFixedSpaces()
    if (root !== path || fixed.company?.workspacePath !== company)
      throw Error('公司或来源目录已变化')
    if (root === company) return this.hostingIdentity(root)
    for (const ref of fixedSpaceRefs(fixed)) {
      const other = ref.workspacePath
      if (root === other || root.startsWith(other + sep) || other.startsWith(root + sep))
        throw Error('来源工程不能与固定空间重叠')
    }
    await this.assertWorkspaceOrigin(root)
    const dir = workspaceDirectoryIdentity(root)
    if (!dir) throw Error('工程目录不可用')
    const metadata = join(root, PROJECT_METADATA_DIR)
    try {
      if ((await lstat(metadata)).isSymbolicLink()) throw Error('身份目录不能是符号链接')
      await lstat(join(metadata, PROJECT_MANIFEST_FILE))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'directory:' + dir
      throw e
    }
    return this.hostingIdentity(root)
  }

  async hostingIdentity(path: string) {
    await this.assertWorkspaceOrigin(path)
    return (await this.inspectFixedIdentity(path)).projectId
  }
  async registeredWorkIdentity(path: string, ownerKey: string | null) {
    const entry = this.listLocalWorkspaces(ownerKey).find((w) => w.workspacePath === path)
    if (!entry?.projectId) throw Error('项目未登记或身份已变化，请重新检查')
    const ref = await this.inspectFixedIdentity(path, entry.projectId)
    if (ref.workspacePath !== path) throw Error('目录别名不能用于清理')
    return ref
  }

  /** Serialize explicit cleanup with fixed-space rebinding. Never initialize, adopt or repair a root. */
  withBackgroundWorkScope<T>(
    path: string,
    workspaceId: string,
    closed: boolean,
    ownerKey: string | null,
    perform: (verify: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    return this.enqueueFixedOperation(async () => {
      const verify = async () => {
        const ref = await this.registeredWorkIdentity(path, ownerKey)
        if (ref.projectId !== workspaceId) throw Error('项目登记已变化，请重新检查')
        const fixed = this.getFixedSpaces()
        for (const bound of fixedSpaceRefs(fixed)) {
          try {
            this.assertIndependent(ref, bound)
          } catch {
            throw Error('目录或身份与固定空间重叠，不能批量清理。请在固定空间内逐项管理。')
          }
        }
        const strip = this.getCentralSnapshot(null, null).sections.projectStrip as
          | { openProjectPaths?: string[] }
          | undefined
        const active = this.getActiveLocalWorkspace().workspacePath === path
        if (
          (closed && active) ||
          (Array.isArray(strip?.openProjectPaths) &&
            (active || strip.openProjectPaths.includes(path)) === closed)
        )
          throw Error('项目打开状态已变化，请刷新后重试')
      }
      await verify()
      return perform(verify)
    })
  }

  private async inspectFixedIdentity(path: string, expectedId?: string): Promise<FixedSpaceRef> {
    this.assertCentralStateAvailable()
    const root = await this.resolveLocalWorkspacePath(path)
    for (const part of [
      join(root, PROJECT_METADATA_DIR),
      join(root, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
    ]) {
      if ((await lstat(part)).isSymbolicLink()) throw new Error('空间身份路径不能是符号链接')
    }
    const result = await readProjectManifestFile(
      join(root, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
    )
    if (result.status !== 'ok')
      throw new Error('原工作空间身份不可读取；请定位原目录，未创建空空间替代')
    const projectId = result.value.projectId
    const registered = Object.values(this.state.localWorkspaces).find(
      (entry) => entry.workspacePath === root && entry.projectId,
    )
    if (
      (expectedId && expectedId !== projectId) ||
      (registered?.projectId && registered.projectId !== projectId)
    )
      throw new Error('空间身份与登记信息不一致，原资料已保留')
    if (await this.findExistingProjectIdConflict(projectId, root))
      throw new Error('空间身份冲突，请定位原目录；不会改写身份')
    return { workspacePath: root, projectId }
  }

  // Only a never-registered directory with no Studio metadata is eligible for
  // first-time initialization. A missing identity is never repaired by binding.
  private async freshCompanyRoot(path: string): Promise<string | null> {
    const root = await this.resolveLocalWorkspacePath(path)
    if (
      this.roots.get(root)?.projectId ||
      Object.values(this.state.localWorkspaces).some((entry) => entry.workspacePath === root) ||
      fixedSpaceRefs(this.getFixedSpaces()).some((entry) => entry.workspacePath === root)
    )
      return null
    const metadata = await lstat(join(root, PROJECT_METADATA_DIR)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      },
    )
    if (metadata) return null
    for (const entry of fixedSpaceRefs(this.getFixedSpaces()))
      this.assertSeparateRoots(root, entry.workspacePath)
    return root
  }

  private checkCompanyLocation(root: string) {
    const fixed = this.getFixedSpaces()
    for (const other of fixedSpaceRefs(fixed)) {
      if (other.workspacePath === fixed.company?.workspacePath && root === other.workspacePath)
        continue
      try {
        this.assertSeparateRoots(root, other.workspacePath)
      } catch {
        throw Error('这个文件夹已被其他空间占用，或与其目录重叠。请选择独立目录。')
      }
    }
  }

  async inspectCompanySpace(
    path: string,
    authorize?: (root: string) => void,
  ): Promise<CompanySpaceCandidate> {
    let phase = '文件夹'
    try {
      const root = await this.resolveLocalWorkspacePath(path)
      authorize?.(root)
      this.checkCompanyLocation(root)
      await access(root, constants.R_OK | constants.W_OK | constants.X_OK)
      const hasFiles = (await readdir(root)).length > 0
      phase = '项目身份'
      const fresh = await this.freshCompanyRoot(root)
      const ref = fresh ? null : await this.inspectFixedIdentity(root)
      phase = '公司数据库'
      if (ref && (await this.projectSyncTarget(root))?.companyImportError)
        return {
          state: 'unavailable',
          workspacePath: root,
          projectId: ref.projectId,
          error: '公司资料导入失败，请先在项目设置里重试同步。',
        }
      const company =
        ref &&
        (await CompanyWorkspaceService.describeExisting({
          workspacePath: root,
          workspaceId: ref.projectId,
        }))
      if (ref) this.assertBoundCompanyDatabase(ref, company)
      if (company && ref) return { ...ref, state: 'company', ...company }
      const exists = async (suffix: string) => {
        let current = root
        for (const segment of suffix.split('/')) {
          current = join(current, segment)
          const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
          })
          if (!info) return false
          if (info.isSymbolicLink()) throw Error('资料路径不能是符号链接')
        }
        return true
      }
      const ledger = await exists('.cclink-studio/company-accounts/accounts.sqlite')
      const manuscripts = await exists('运营/原稿')
      return {
        workspacePath: root,
        projectId: ref?.projectId ?? null,
        state: 'empty',
        hasFiles,
        relatedData: ledger
          ? manuscripts
            ? 'both'
            : 'ledger'
          : manuscripts
            ? 'manuscripts'
            : undefined,
      }
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException
      const error =
        code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
          ? '没有权限读写这个文件夹，请检查访问权限。'
          : phase === '文件夹'
            ? code === 'ENOENT'
              ? '找不到文件夹，可能已移动或删除。'
              : message
            : phase + '损坏或不可用，未新建公司。' + message
      return { workspacePath: path, projectId: null, state: 'unavailable', error }
    }
  }

  async updateCompanyGit(path: string, policy: CompanyGitPolicy, authorize: () => void) {
    return this.enqueueFixedOperation(async () => {
      const ref = this.getFixedSpaces().company
      if (!ref || path !== ref.workspacePath || this.activeLocalWorkspace.workspacePath !== path)
        throw Error('请在当前公司项目设置中修改')
      await this.inspectFixedIdentity(path, ref.projectId)
      const status = await this.inspectCompanyGit(path)
      if (!status || status.projectSyncEnabled) throw Error('仅手动 Git 仓库可修改隔离规则')
      authorize()
      await saveCompanyGit(path, policy)
      const result = await this.inspectCompanyGit(path)
      if (!result) throw Error('无法核验 Git 隔离规则')
      return result
    })
  }

  private assertSeparateRoots(first: string, second: string): void {
    const contains = (parent: string, child: string): boolean => {
      const rel = relative(parent, child)
      return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
    }
    if (contains(first, second) || contains(second, first))
      throw Error('工作空间必须使用独立目录，不能是目录别名或相互包含的目录')
  }

  private assertIndependent(first: FixedSpaceRef, second: FixedSpaceRef): void {
    if (first.projectId === second.projectId) throw Error('工作空间必须使用独立目录和身份')
    this.assertSeparateRoots(first.workspacePath, second.workspacePath)
  }

  private assertBoundCompanyDatabase(ref: FixedSpaceRef, description: unknown): void {
    if (
      this.state.fixedSpaces?.company?.projectId === ref.projectId &&
      this.state.fixedSpaces.company.requireCompanyData !== false &&
      !description
    )
      throw new Error('原公司数据库不可用；请恢复原公司资料，不会创建空公司替代')
  }

  /** My Space always lives in its own fixed folder; it is never another project's folder. */
  async personalRootPath(): Promise<string> {
    return join(await realpath(app.getPath('home')), 'CCLink Studio', '我的空间')
  }

  private async isPersonalBindingValid(fixed: FixedSpaces, root: string): Promise<boolean> {
    const personal = fixed.personal
    if (!personal || personal.workspacePath !== root || personal.diaryRootConfirmed !== true)
      return false
    return this.inspectFixedIdentity(root, personal.projectId).then(
      () => true,
      () => false,
    )
  }

  /**
   * Returns the bound personal space. A binding to any other folder (older versions let My
   * Space adopt a project's directory) is dropped without touching that folder; the folder is
   * only offered as an import source on the next first use.
   */
  async ensurePersonalSpace(
    _legacyDefaultPath = '',
    options: { createDefault?: boolean } = {},
  ): Promise<FixedSpaces> {
    const createDefault = options.createDefault ?? true
    this.assertCentralStateWritable()
    // Opening an already bound space only reads. Waiting behind queued workspace saves
    // would leave the click without any response for seconds.
    const bound = this.getFixedSpaces()
    if (await this.isPersonalBindingValid(bound, await this.personalRootPath())) {
      const latest = this.getFixedSpaces()
      if (
        latest.personal?.workspacePath === bound.personal?.workspacePath &&
        latest.personal?.projectId === bound.personal?.projectId
      )
        return latest
    }
    return this.fixedWriteOperation(async (edit) => {
      const fixed = this.getFixedSpaces()
      const root = await this.personalRootPath()
      if (fixed.personal) {
        if (await this.isPersonalBindingValid(fixed, root)) return fixed
        return this.commitFixedSpaces(
          {
            ...fixed,
            personal: null,
            importSuggestion:
              fixed.personal.workspacePath !== root
                ? fixed.personal.workspacePath
                : fixed.importSuggestion,
          },
          true,
          edit,
        )
      }
      if (!createDefault) return fixed
      return this.commitPersonalRoot(fixed, edit)
    })
  }

  async resolveFixedSpace(role: FixedSpaceRole): Promise<string> {
    this.assertCentralStateWritable()
    // Only an explicit first open may initialize these spaces. Never adopt a source or
    // recreate a missing bound workspace, even when its directory no longer exists.
    if (role !== 'personal' && role !== 'company') {
      const label = { hub: '项目管理', hosts: '主机', settings: '设置', memory: '记忆' }[role]
      const root = join(await realpath(app.getPath('home')), 'CCLink Studio', label)
      // A matching binding needs no write, so it must not wait behind queued workspace saves.
      if (this.getFixedSpaces()[role]?.workspacePath !== root)
        await this.fixedWriteOperation(async (edit) => {
          const fixed = this.getFixedSpaces()
          const bound = fixed[role]
          if (bound) {
            if (bound.workspacePath !== root) throw Error(label + '固定目录已变化，请恢复原目录')
            return
          }
          for (const other of fixedSpaceRefs(fixed))
            this.assertSeparateRoots(root, other.workspacePath)
          if (fixed.hubDirectory) this.assertSeparateRoots(root, fixed.hubDirectory)
          const path = await this.initializeDefaultWorkspace(
            edit,
            '',
            label,
            role === 'memory' ? { recoverIdentityOnly: true } : { requireNew: true },
          )
          await this.commitFixedSpaces(
            { ...fixed, [role]: await this.inspectFixedIdentity(path) },
            true,
            edit,
          )
        })
    }
    const ref = this.getFixedSpaces()[role]
    if (!ref)
      throw new Error(role === 'company' ? '请先选择已有公司或启用新公司' : '我的空间尚未初始化')
    if (role === 'company') {
      const inspected = await this.inspectCompanySpace(ref.workspacePath)
      if (inspected.state === 'unavailable') throw Error(inspected.error)
      if (inspected.projectId !== ref.projectId || inspected.workspacePath !== ref.workspacePath)
        throw Error('原公司目录身份不一致，请检查原目录')
      if (inspected.state === 'company') return inspected.workspacePath
    }
    const verified = await this.inspectFixedIdentity(ref.workspacePath, ref.projectId)
    if (verified.workspacePath !== ref.workspacePath)
      throw Error('工作空间目录指向已变化，请恢复原目录')
    if (
      role === 'company' &&
      (ref.requireCompanyData !== false ||
        (await readWorkspaceSettings(verified.workspacePath)).settings.type === 'company') &&
      !(await CompanyWorkspaceService.describeExisting({
        workspacePath: verified.workspacePath,
        workspaceId: verified.projectId,
      }))
    )
      throw new Error('原公司数据库不可用；请定位原公司资料，不会创建空公司替代')
    if (role === 'settings') {
      await this.settingsWorkspaceReadyListener?.(verified.workspacePath)
    }
    return verified.workspacePath
  }

  /** The fixed personal folder shown on first use; nothing is created here. */
  async describeDefaultPersonalSpace(): Promise<{ path: string; exists: boolean }> {
    const path = await this.personalRootPath()
    const exists = Boolean((await lstat(path).catch(() => null))?.isDirectory())
    return { path, exists }
  }

  /** First-use confirmation: creates the fixed folder and its diary settings. */
  async initializePersonalSpace(): Promise<FixedSpaces> {
    return this.fixedWriteOperation(async (edit) => {
      const fixed = this.getFixedSpaces()
      if (fixed.personal?.diaryRootConfirmed) throw Error('我的空间已设置，请刷新后重试')
      return this.commitPersonalRoot(fixed, edit)
    })
  }

  private async commitPersonalRoot(fixed: FixedSpaces, edit: CentralEdit): Promise<FixedSpaces> {
    await edit.prepare()
    const root = await this.initializeDefaultWorkspace(edit, '', '我的空间', {
      adoptExisting: true,
    })
    const personal = await this.inspectFixedIdentity(root)
    for (const other of fixedSpaceRefs(fixed)) this.assertIndependent(personal, other)
    const current = await readWorkspaceSettings(root)
    if (current.error) throw Error(current.error)
    if (!['general', 'diary'].includes(current.settings.type))
      throw Error('我的空间目录里已有其他类型的项目资料，原文件已保留：' + root)
    const diary = current.settings.diary ?? {
      directory: defaultDiaryDirectory,
      timezone: defaultDiaryTimezone,
      taskIds: [],
    }
    await mkdir(join(root, diary.directory), { recursive: true })
    if (current.settings.type !== 'diary' || !current.settings.diary)
      await this.saveWorkspaceSettings({
        workspacePath: root,
        revision: current.revision,
        settings: { ...current.settings, name: '我的空间', type: 'diary', diary },
      })
    const next: FixedSpaces = { ...fixed, personal: { ...personal, diaryRootConfirmed: true } }
    delete next.importSuggestion
    return this.commitFixedSpaces(next, true, edit)
  }

  /** Read-only look at a history folder: which diary folder would be copied, and how much. */
  async inspectDiaryImport(path: string): Promise<DiaryImportPreview> {
    return (await this.reviewDiaryImport(path)).preview
  }

  private async reviewDiaryImport(path: string) {
    const picked = await realpath(path)
    if (!(await lstat(picked)).isDirectory()) throw Error('请选择一个文件夹')
    const root = await this.personalRootPath()
    if (picked === root || picked.startsWith(root + sep) || root.startsWith(picked + sep))
      throw Error('请选择我的空间以外的历史目录')
    const settings = await readWorkspaceSettings(picked).catch(() => null)
    let sourcePath = picked
    for (const name of [
      settings?.settings.diary?.directory,
      '000-个人计划',
      defaultDiaryDirectory,
    ]) {
      if (!name) continue
      const info = await lstat(join(picked, name)).catch(() => null)
      if (info?.isDirectory() && !info.isSymbolicLink()) {
        sourcePath = join(picked, name)
        break
      }
    }
    const scanned = await scanDiaryEntries(sourcePath)
    if (!scanned.diaryCount)
      throw Error('这个目录里没有找到日记（应为 年/月/MMDD_周X.md）：' + sourcePath)
    const files = await listImportFiles(sourcePath)
    const target = await this.personalDiaryTarget()
    const revision = createHash('sha256').update(JSON.stringify([sourcePath, target]))
    const skipped: string[] = []
    for (const rel of files) {
      const source = await lstat(join(sourcePath, rel))
      if (!source.isFile()) throw Error('历史目录内容已变化，请重新核对')
      const existing = await lstat(join(target, rel)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (existing) skipped.push(rel)
      revision.update(
        JSON.stringify([rel, source.size, source.mtimeMs, source.ctimeMs, !!existing]),
      )
    }
    const preview: DiaryImportPreview = {
      revision: revision.digest('hex'),
      sourcePath,
      diaryCount: scanned.diaryCount,
      latestFile: scanned.latestFile,
      fileCount: files.length,
      skipCount: skipped.length,
      skipped: skipped.slice(0, 20),
    }
    return { preview, files, target }
  }

  /** Copies a reviewed history folder into My Space. Never overwrites, never touches the source. */
  async importDiaryHistory(preview: DiaryImportPreview): Promise<DiaryImportResult> {
    const personal = this.getFixedSpaces().personal
    if (!personal?.diaryRootConfirmed) throw Error('请先完成我的空间设置')
    const { preview: checked, files, target } = await this.reviewDiaryImport(preview.sourcePath)
    if (checked.revision !== preview.revision || checked.fileCount !== preview.fileCount)
      throw Error('历史目录或同名文件已变化，请重新核对后再复制。')
    let copied = 0
    let skipped = 0
    for (const rel of files) {
      const destination = join(target, rel)
      await mkdir(dirname(destination), { recursive: true })
      try {
        await copyFile(join(checked.sourcePath, rel), destination, constants.COPYFILE_EXCL)
        copied++
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        skipped++
      }
    }
    return { copied, skipped }
  }

  private async personalDiaryTarget(): Promise<string> {
    const root = await this.personalRootPath()
    const current = await readWorkspaceSettings(root).catch(() => null)
    return join(root, current?.settings.diary?.directory ?? defaultDiaryDirectory)
  }

  async prepareCompanySpace(
    input: PrepareCompanySpaceInput,
    configure: (
      target: { workspacePath: string; workspaceId: string },
      name: string,
    ) => Promise<void>,
    authorize?: (root: string) => void,
  ): Promise<PreparedCompanySpace> {
    return this.fixedWriteOperation(async (edit) => {
      const fixed = this.getFixedSpaces()
      if ((fixed.company?.workspacePath ?? null) !== input.expectedCompany)
        throw Error('公司文件夹已更改，请重新选择')
      if (input.workspacePath && input.expectedProjectId !== undefined) {
        const candidate = await this.inspectCompanySpace(input.workspacePath, authorize)
        if (candidate.state === 'unavailable') throw Error(candidate.error)
        if (candidate.projectId !== input.expectedProjectId)
          throw Error('所选文件夹身份已变化，请重新选择')
      }
      if (!input.workspacePath && !input.initializeName) throw new Error('请填写公司名称')
      // A broken bound company must never be replaced by an automatically created empty root.
      if (!input.workspacePath && fixed.company) throw new Error('请重新选择原目录')
      let path =
        input.workspacePath ?? (await this.initializeDefaultWorkspace(edit, '', '我的公司'))
      if (input.workspacePath && input.initializeName) {
        const fresh = await this.freshCompanyRoot(path)
        if (fresh) {
          authorize?.(fresh)
          path = fresh
          await this.getLocalIndexSnapshot(edit, fresh)
        }
      }
      const company = await this.inspectFixedIdentity(path)
      if (input.workspacePath) authorize?.(company.workspacePath)
      if (fixed.hub) this.assertIndependent(company, fixed.hub)
      if (fixed.hosts) this.assertIndependent(company, fixed.hosts)
      if (fixed.settings) this.assertIndependent(company, fixed.settings)
      if (fixed.memory) this.assertIndependent(company, fixed.memory)
      const description = await CompanyWorkspaceService.describeExisting({
        workspacePath: company.workspacePath,
        workspaceId: company.projectId,
      })
      this.assertBoundCompanyDatabase(company, description)
      if (!description && !input.initializeName)
        throw new Error('此目录尚未启用公司，请填写名称并明确启用')
      const personal = fixed.personal
      if (
        personal?.projectId === company.projectId ||
        personal?.workspacePath === company.workspacePath
      )
        throw new Error('这是我的空间的目录，不能用作公司；请选择其他目录')
      if (personal) this.assertIndependent(personal, company)
      this.checkCompanyLocation(company.workspacePath)
      let gitIsolationWritten = false
      try {
        // Project sync owns its own exclusions. A broken manual block must not prevent import.
        const status = (await this.hasProjectSyncTarget(company.workspacePath))
          ? null
          : await inspectCompanyGit(company.workspacePath)
        if (status && !status.managed) {
          gitIsolationWritten = await saveCompanyGit(company.workspacePath, ignoreCompanyData, true)
          const verified = await inspectCompanyGit(company.workspacePath)
          if (!verified?.managed || !Object.values(verified.ignored).every(Boolean))
            throw Error('请检查 .gitignore')
        }
      } catch (error) {
        throw Error('Git 隔离未生效，已取消切换。' + String(error))
      }
      const enableImport =
        description &&
        !description.enabled &&
        input.initializeName &&
        (await this.hasProjectSyncTarget(company.workspacePath))
      if (!description || enableImport) {
        await edit.prepare()
        await configure(
          { workspacePath: company.workspacePath, workspaceId: company.projectId },
          enableImport
            ? (await readWorkspaceSettings(company.workspacePath)).settings.name
            : input.initializeName!,
        )
      }
      return { ...company, gitIsolationWritten }
    })
  }

  private companyActivation?: Promise<ActiveLocalWorkspaceSnapshot>
  async settleCompanyActivation() {
    await this.companyActivation?.catch(() => {})
  }

  getActiveLocalWorkspace(): ActiveLocalWorkspaceSnapshot {
    const { workspacePath, generation } = this.activeLocalWorkspace
    return { workspacePath, generation }
  }

  getActivation(): WorkspaceActivation {
    const { ref, generation, requestId } = this.activeLocalWorkspace
    return { ref: { ...ref }, generation, requestId }
  }

  assertActivation(expected: WorkspaceActivation): void {
    const { ref, generation } = this.activeLocalWorkspace
    if (generation !== expected.generation || !sameWorkspaceIdentity(ref, expected.ref))
      throw Error('工作空间已变化，请重新确认操作')
  }

  onActiveWorkspaceChanged(listener: (previous: string | null, closed: boolean) => void) {
    this.activeWorkspaceListeners.add(listener)
    return () => this.activeWorkspaceListeners.delete(listener)
  }

  /** A disconnected host can restore an existing tab group. This projection
   * grants no access to files, sessions or transport capabilities. */
  listOpenRemoteWorkspaces(): RemoteWorkspaceRef[] {
    const strip = this.getCentralSnapshot(null, null).sections.projectStrip as
      | { openRemoteWorkspaceRefs?: unknown }
      | undefined
    const refs = strip?.openRemoteWorkspaceRefs
    return Array.isArray(refs)
      ? refs.flatMap((value) => {
          const parsed = anyRemoteWorkspaceRefSchema.safeParse(value)
          return parsed.success ? [parsed.data] : []
        })
      : []
  }

  hasOfflineProjection(ref: RemoteWorkspaceRef): boolean {
    return this.listOpenRemoteWorkspaces().some((value) => sameWorkspaceIdentity(value, ref))
  }

  private readonly projectListeners = new Set<
    (change: { opened: string[]; closed: string[] }) => void
  >()
  private readonly pendingCloses = new Map<string, NodeJS.Timeout>()
  private openLocalProjects() {
    const strip = this.state.workspaces[getWorkspaceId(null, null)]?.sections.projectStrip as
      | { openProjectPaths?: unknown }
      | undefined
    const paths = new Set<string>()
    if (Array.isArray(strip?.openProjectPaths))
      for (const path of strip.openProjectPaths)
        if (typeof path === 'string' && path) paths.add(path)
    const active = this.activeLocalWorkspace.workspacePath
    if (active) paths.add(active)
    return paths
  }
  isLocalProjectOpen(path: string) {
    return this.openLocalProjects().has(path)
  }
  listOpenLocalProjects() {
    return [...this.openLocalProjects()]
  }
  onLocalProjectsChanged(listener: (change: { opened: string[]; closed: string[] }) => void) {
    this.projectListeners.add(listener)
    return () => {
      this.projectListeners.delete(listener)
      if (!this.projectListeners.size) {
        for (const timer of this.pendingCloses.values()) clearTimeout(timer)
        this.pendingCloses.clear()
      }
    }
  }
  private publishProjects(before: Set<string>) {
    if (!this.projectListeners.size || this.stateLoadError || this.centralReadOnly) return
    const after = this.openLocalProjects()
    const notify = (opened: string[], closed: string[]) => {
      for (const listener of this.projectListeners)
        void Promise.resolve()
          .then(() => {
            if (this.projectListeners.has(listener)) return listener({ opened, closed })
          })
          .catch(() => console.warn('[WorkspaceState] 项目条通知失败'))
    }
    const opened: string[] = []
    for (const path of after) {
      if (this.pendingCloses.has(path)) {
        clearTimeout(this.pendingCloses.get(path))
        this.pendingCloses.delete(path)
      } else if (!before.has(path)) opened.push(path)
    }
    if (opened.length) notify(opened, [])
    for (const path of before)
      if (!after.has(path) && !this.pendingCloses.has(path)) {
        this.pendingCloses.set(
          path,
          setTimeout(() => {
            this.pendingCloses.delete(path)
            if (!this.stateLoadError && !this.centralReadOnly && !this.isLocalProjectOpen(path))
              notify([], [path])
          }, 1000),
        )
      }
  }

  async setActiveLocalWorkspace(
    workspacePath: string | null,
    remote = false,
    request?: WorkspaceActivationRequest,
    authorizeCommit?: () => boolean,
  ): Promise<ActiveLocalWorkspaceSnapshot> {
    const target = workspacePath ? await this.resolveLocalWorkspace(workspacePath) : null
    if (target && !target.valid) throw Error(target.error || '工作空间不可用')
    const canonicalPath = target?.workspacePath ?? null
    if (canonicalPath && this.roots.has(canonicalPath))
      await this.assertWorkspaceOrigin(canonicalPath)
    // Last check and publication are synchronous. A timeout query fences an unresolved request.
    if (request) {
      this.assertActivation(request.expected)
      if (canonicalPath !== workspacePath || !authorizeCommit?.()) throw Error('项目切换请求已失效')
    }
    if (this.companyActivation) throw Error('公司文件夹正在切换')
    const change = request?.companySwitch
    if (change) {
      if (!canonicalPath || remote) throw Error('请选择本机公司目录')
      const commit = this.fixedWriteOperation(async (edit) => {
        const fixed = this.getFixedSpaces()
        if ((fixed.company?.workspacePath ?? null) !== change.previous)
          throw Error('公司文件夹已变化')
        const company = await this.inspectFixedIdentity(canonicalPath, change.projectId)
        this.checkCompanyLocation(canonicalPath)
        if (
          !(await CompanyWorkspaceService.describeExisting({
            workspacePath: canonicalPath,
            workspaceId: company.projectId,
          }))
        )
          throw Error('公司资料已变化')
        await this.commitFixedSpaces({ ...fixed, company }, true, edit)
        const key = getWorkspaceId(null, null)
        const global = edit.state.workspaces[key]
        const strip = global?.sections.projectStrip as Record<string, unknown> | undefined
        if (strip && change.previous && change.previous !== canonicalPath) {
          const next = { ...strip }
          for (const field of ['openProjectPaths', 'workspaceOrder', 'pinnedWorkspaceKeys']) {
            const list = strip[field]
            if (Array.isArray(list)) next[field] = list.filter((item) => item !== change.previous)
          }
          edit.state.workspaces[key] = {
            ...global,
            sections: { ...global.sections, projectStrip: next },
          }
        }
        edit.afterCommit.unshift(() => {
          this.publishActivation(canonicalPath, remote, request)
        })
      }).then(() => this.getActiveLocalWorkspace())
      this.companyActivation = commit
      try {
        return await commit
      } finally {
        this.companyActivation = undefined
      }
    }
    return this.publishActivation(canonicalPath, remote, request)
  }

  private publishActivation(
    canonicalPath: string | null,
    remote: boolean,
    request?: WorkspaceActivationRequest,
  ) {
    const before = this.openLocalProjects()
    const previous = this.activeLocalWorkspace.workspacePath
    this.activeLocalWorkspace = {
      ref: canonicalPath
        ? { kind: 'local', path: canonicalPath }
        : (request?.remote ?? { kind: 'global' }),
      requestId: request?.requestId,
      workspacePath: canonicalPath,
      generation: this.activeLocalWorkspace.generation + 1,
    }
    this.publishProjects(before)
    for (const listener of this.activeWorkspaceListeners) {
      try {
        listener(previous, !canonicalPath && !remote)
      } catch {
        console.warn('[WorkspaceState] 项目切换通知失败')
      }
    }
    try {
      this.bindBriefWatcher()
    } catch {
      console.warn('[WorkspaceState] 项目说明监听不可用')
    }
    return this.getActiveLocalWorkspace()
  }

  /** A local project folder's real path, checked like opening it (inside home, a directory). */
  resolveProjectFolder(workspacePath: string): Promise<string> {
    return this.resolveLocalWorkspacePath(workspacePath)
  }

  /**
   * Where a project is now (ADR 0042): at its stored path when the folder there still carries
   * the same project id, else at another known path carrying that id (moved or renamed), else
   * missing. A folder that lost its identity file still counts as here when nothing else claims
   * the id. Reads only; it never creates or repairs an identity.
   */
  async locateProject(
    path: string | null,
    projectId: string | null,
  ): Promise<{ status: 'here' | 'moved' | 'missing'; path?: string }> {
    const idAt = async (folder: string): Promise<string | null | undefined> => {
      const info = await stat(folder).catch(() => null)
      if (!info?.isDirectory()) return undefined
      const manifest = await readProjectManifestFile(
        join(folder, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
      )
      return manifest.status === 'ok' ? manifest.value.projectId : null
    }
    let unmarked = false
    if (path) {
      const id = await idAt(path)
      if (id !== undefined && (!projectId || id === projectId)) return { status: 'here', path }
      unmarked = id === null
    }
    if (!projectId) return { status: 'missing' }
    const fixed = this.state.fixedSpaces
    const candidates = new Set<string>()
    for (const entry of Object.values(this.state.localWorkspaces))
      if (entry.projectId === projectId) candidates.add(entry.workspacePath)
    for (const ref of fixedSpaceRefs(fixed))
      if (ref.projectId === projectId) candidates.add(ref.workspacePath)
    candidates.delete(path ?? '')
    for (const candidate of candidates)
      if ((await idAt(candidate)) === projectId)
        return { status: path ? 'moved' : 'here', path: candidate }
    return unmarked && path ? { status: 'here', path } : { status: 'missing' }
  }

  /** Resolve a local workspace and ensure its stable project identity exists. */
  async getLocalProjectId(workspacePath: string): Promise<string | null> {
    const resolvedPath = await this.resolveLocalWorkspacePath(workspacePath)
    const context = await this.ensureProjectContext(resolvedPath)
    return context.projectId
  }

  async getSnapshot(
    workspaceKey?: string | null,
    ownerKey?: string | null,
    known?: [string, string][],
    deferText = false,
    liveIds?: string[],
  ): Promise<WorkspaceStateSnapshot> {
    if (liveIds?.length) {
      const saving = this.savingIndexes.get(getWorkspaceId(workspaceKey, ownerKey))
      const current = saving
        ? await saving
        : await this.getWorkbenchSnapshot(workspaceKey ?? null, ownerKey)
      const section = current?.sections.agentConversations
      const live = new Set(liveIds)
      if (
        current &&
        !current.relocatedFromPaths?.length &&
        (section === undefined ||
          (isSplitConversationIndex(section) &&
            Array.isArray(section.conversationOrder) &&
            section.conversationOrder.every((id) => live.has(id))))
      ) {
        const projected = saving ? await this.restoreLocalTabs(current) : current
        // Reuse is not a durability acknowledgement. Do not issue file versions.
        return { ...projected, conversationFiles: { versions: [], reused: [], live: true } }
      }
    }
    return this.readAssembledSnapshot(workspaceKey, ownerKey, true, false, known, deferText)
  }

  /** Tab, browser and bookmark models never consume conversation bodies. */
  async getWorkbenchSnapshot(workspaceKey: string | null, ownerKey?: string | null) {
    return this.readAssembledSnapshot(workspaceKey, ownerKey, false, true)
  }

  private async readAssembledSnapshot(
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    diagnoseSelection: boolean,
    indexOnly = false,
    known?: [string, string][],
    deferText = false,
  ): Promise<WorkspaceStateSnapshot> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateAvailable()
      const workspaceId = getWorkspaceId(workspaceKey, ownerKey)
      return this.trackOperation(
        this.enqueueWorkspaceMutation(workspaceId, async () => {
          if (
            hasEmbeddedConversations(
              this.state.workspaces[workspaceId]?.sections.agentConversations,
            )
          ) {
            try {
              if (!this.centralReadOnly)
                await this.commitCentralChange((edit) =>
                  this.migrateCentralEmbeddedConversations(edit, undefined, [workspaceId]),
                )
            } catch (error: unknown) {
              console.warn(
                '[WorkspaceStateService] 读取时重试中央内嵌会话迁移失败，返回只读内嵌会话:',
                error,
              )
              this.recordCentralEmbeddedMigrationFailures([workspaceId])
            }
          }
          const indexSnapshot = await this.restoreLocalTabs(
            this.getCentralSnapshot(workspaceKey, ownerKey),
          )
          if (indexOnly) return indexSnapshot
          const assembled = await this.assembleConversationSection(
            indexSnapshot.sections.agentConversations,
            this.getCentralConversationsDirPath(workspaceId),
            null,
            { deferText },
            diagnoseSelection ? { workspaceKey, ownerKey, source: 'central' } : undefined,
          )
          const snapshot = withAssembledConversations(indexSnapshot, assembled)
          if (diagnoseSelection) {
            this.recordSnapshotSelection(snapshot, workspaceKey, ownerKey, 'central')
            await this.recoveryDiagnostics.flush()
          }
          return snapshot
        }),
      )
    }

    const inputQueueKey = `input:${getWorkspaceId(workspaceKey, ownerKey)}`
    return this.trackOperation(
      this.enqueueWorkspaceMutation(inputQueueKey, async () => {
        const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
        return this.enqueueWorkspaceMutation(projectQueueKey(workspacePath, ownerKey), async () => {
          try {
            const local = await this.editLocalWorkspace(
              workspacePath,
              ownerKey,
              workspaceKey,
              (edit) =>
                this.getLocalIndexSnapshot(
                  edit,
                  workspacePath,
                  ownerKey,
                  workspaceKey,
                  diagnoseSelection,
                  true,
                ),
            )
            const projected = await this.restoreLocalTabs(local.snapshot)
            if (indexOnly) {
              const missingRelocated = local.relocatedFromPaths?.length
                ? await this.filterMissingRelocatedPaths(local.relocatedFromPaths, workspacePath)
                : []
              return missingRelocated.length
                ? { ...projected, relocatedFromPaths: missingRelocated }
                : projected
            }
            const convDir =
              local.storage === 'project'
                ? this.getProjectConversationsDirPath(workspacePath, ownerKey)
                : this.getCentralConversationsDirPath(
                    local.fallbackId ?? getWorkspaceId(workspacePath, ownerKey),
                  )
            const section = local.snapshot.sections.agentConversations
            const reuse: ReadConversationOptions['reuse'] =
              known && isSplitConversationIndex(section) && Array.isArray(section.conversationOrder)
                ? {
                    known: new Map(
                      known.filter(
                        ([id]) =>
                          // The migrated original leaves the index but stays on disk.
                          id === 'agent-default' || section.conversationOrder.includes(id),
                      ),
                    ),
                    versions: [],
                    reused: [],
                  }
                : undefined
            const readOptions = {
              allowNullProjectId: local.storage !== 'project',
              reuse,
              deferText,
            }
            const traceSource: WorkspaceRecoveryTraceEntry['source'] =
              local.source === 'empty'
                ? local.storage === 'project'
                  ? 'project-primary'
                  : 'fallback'
                : local.source
            const readStartedAt = performance.now()
            const rawAssembled = await this.assembleConversationSection(
              local.snapshot.sections.agentConversations,
              convDir,
              local.projectId,
              readOptions,
              diagnoseSelection
                ? { workspaceKey: workspacePath, ownerKey, source: traceSource }
                : undefined,
            )
            const rebasedConversations =
              rawAssembled && local.storage === 'project' && local.projectId
                ? rebaseProjectConversations(rawAssembled, workspacePath)
                : null
            let assembled = rebasedConversations ? rebasedConversations.assembled : rawAssembled
            if (
              rebasedConversations &&
              rebasedConversations.rebasedIds.length > 0 &&
              local.storage === 'project' &&
              local.projectId &&
              !this.centralReadOnly
            ) {
              // Persist rebased workspaceRef back to split conversation files so subsequent opens
              // no longer see stale old paths (and cannot mis-identify a recreated project at the old path).
              let persistedAny = false
              for (const id of rebasedConversations.rebasedIds) {
                const body = rebasedConversations.assembled.conversations[id]
                if (!body) continue
                try {
                  await writeConversationBody(convDir, id, local.projectId, body)
                  persistedAny = true
                } catch {
                  // Keep in-memory rebased conversation when the directory is read-only.
                }
              }
              if (persistedAny) {
                // Re-read after atomic body replacement so deferred ConversationText handles
                // and reuse versions match the newly written files on disk.
                const freshReuse: ReadConversationOptions['reuse'] = reuse
                  ? { known: new Map(), versions: [], reused: [] }
                  : undefined
                const refreshed = await this.assembleConversationSection(
                  local.snapshot.sections.agentConversations,
                  convDir,
                  local.projectId,
                  { ...readOptions, reuse: freshReuse },
                  undefined,
                )
                if (refreshed) {
                  assembled = rebaseProjectConversations(refreshed, workspacePath).assembled
                  if (reuse && freshReuse) {
                    reuse.versions = freshReuse.versions
                    reuse.reused = freshReuse.reused
                  }
                }
              }
            }
            if (assembled && local.storage === 'project' && local.projectId) {
              await this.projectConversationsListener?.(
                workspacePath,
                Object.keys(assembled.conversations),
              ).catch((error: unknown) =>
                console.warn('[WorkspaceStateService] 会话归属更新失败，下次打开时重试:', error),
              )
            }
            const relocatedFromPaths = await this.filterMissingRelocatedPaths(
              [
                ...(local.relocatedFromPaths ?? []),
                ...(rebasedConversations?.relocatedFromPaths ?? []),
              ],
              workspacePath,
            )
            const snapshot = withAssembledConversations(projected, assembled)
            if (relocatedFromPaths.length > 0) {
              snapshot.relocatedFromPaths = relocatedFromPaths
            }
            if (reuse && assembled) {
              snapshot.conversationFiles = { versions: reuse.versions, reused: reuse.reused }
              reportSlowConversationReread(
                known!,
                reuse.reused,
                Object.keys(assembled.conversations),
                performance.now() - readStartedAt,
              )
            }
            if (diagnoseSelection) {
              if (local.source === 'project-primary' || local.source === 'project-backup') {
                this.recordRecoveryTrace({
                  event: 'snapshot-selected',
                  outcome: local.source,
                  workspaceKey: workspacePath,
                  ownerKey,
                  source: local.source,
                  summary: assembled
                    ? {
                        ...summarizeWorkspaceConversationSnapshot(assembled, false),
                        serializedCharacterCount: assembledCharacterCount(assembled),
                      }
                    : summarizeWorkspaceConversationSnapshot(undefined),
                  primaryStatus: local.primaryStatus,
                  backupStatus: local.backupStatus,
                })
              } else if (local.source === 'fallback') {
                this.recordSnapshotSelection(snapshot, workspacePath, ownerKey, 'fallback')
              } else if (snapshot.sections.agentConversations !== undefined) {
                this.recordSnapshotSelection(snapshot, workspacePath, ownerKey, traceSource)
              } else {
                this.recordRecoveryTrace({
                  event: 'snapshot-missing',
                  outcome: 'created-empty',
                  workspaceKey: workspacePath,
                  ownerKey,
                  source: 'empty',
                  summary: summarizeWorkspaceConversationSnapshot(
                    snapshot.sections.agentConversations,
                  ),
                })
              }
              await this.recoveryDiagnostics.flush()
            }
            return snapshot
          } catch (error) {
            if (diagnoseSelection) {
              this.recordRecoveryTrace({
                event: 'snapshot-missing',
                outcome: 'local-snapshot-read-failed',
                workspaceKey: workspacePath,
                ownerKey,
                source: 'empty',
              })
              await this.recoveryDiagnostics.flush()
            }
            throw error
          }
        })
      }),
    )
  }

  // Invalidates the active memory reader without retaining conversation bodies.
  private conversationRevision = 0
  private memoryWorkspaceId?: string

  /** Ownership evidence only. Never initialize a project, repair state or load conversation bodies. */
  async indexedConversationIds(
    root: string,
    ownerKey: string,
    ids: readonly string[],
  ): Promise<Set<string>> {
    const section = (await this.verifiedConversationIndex(root, ownerKey))?.section
    const order = new Set(
      isPlainObject(section) ? normalizeStringOrder(section.conversationOrder) : [],
    )
    return new Set(ids.filter((id) => order.has(id)))
  }

  private archiveBlock(id: string, references: Set<string>): ArchivedConversationInfo['blocked'] {
    const bot = this.archiveChecks?.bot(id)
    if (bot === undefined) throw Error('Bot 服务暂不可用')
    if (bot || id.startsWith('bot-worker-')) return 'bot'
    if (references.has(id)) return 'affair'
    if (this.archiveChecks?.busy(id)) return 'busy'
  }

  async inspectArchived(
    activation: WorkspaceActivation,
    ownerKey: string,
    ids: string[],
  ): Promise<ArchivedConversationInfo[]> {
    this.assertActivation(activation)
    if (activation.ref.kind !== 'local' || this.archiveChecks?.owner() !== ownerKey)
      throw Error('项目或用户已切换')
    const root = activation.ref.path
    const index = await this.verifiedConversationIndex(root, ownerKey)
    if (!index?.dir || !isSplitConversationIndex(index.section)) throw Error('项目会话索引不可用')
    const order = new Set(normalizeStringOrder(index.section.conversationOrder))
    const dir = index.dir
    const sizes = await Promise.all(
      ids.map(async (id) => {
        if (!order.has(id)) return null
        const path = conversationFilePath(dir, id)
        let bytes: number | null = null
        try {
          const primary = await lstat(path)
          const backup = await lstat(path + '.bak').catch((error: unknown) => {
            if (!isMissingFileError(error)) throw error
            return null
          })
          if (primary.isFile() && (!backup || backup.isFile()))
            bytes = primary.size + (backup?.size ?? 0)
        } catch {
          // A missing size is independent of ownership and reference checks.
        }
        return { id, bytes }
      }),
    )
    const references = await this.archiveChecks.references()
    this.assertActivation(activation)
    if (this.archiveChecks.owner() !== ownerKey) throw Error('用户已切换')
    return sizes.flatMap((row) =>
      row ? [{ ...row, blocked: this.archiveBlock(row.id, references) }] : [],
    )
  }

  // A missing or recovered index cannot prove absence. Check both body locations
  // too: a failed migration can leave an authoritative copy in either store.
  async conversationAbsent(root: string, ownerKey: string, id: string) {
    const index = await this.verifiedConversationIndex(root, ownerKey, id)
    return index?.absent === true
  }

  private async verifiedConversationIndex(root: string, ownerKey: string, absentId?: string) {
    const path = await this.resolveLocalWorkspacePath(root)
    return this.trackOperation(
      this.enqueueWorkspaceMutation(projectQueueKey(path, ownerKey), () =>
        this.readVerifiedConversationIndex(path, root, ownerKey, absentId),
      ),
    )
  }

  // Caller holds the workspace queue. A destructive edit must not migrate,
  // repair or normalize an unverified snapshot as part of its own commit.
  private async readVerifiedConversationIndex(
    path: string,
    root: string,
    ownerKey: string,
    absentId?: string,
  ) {
    const key = getWorkspaceId(path, ownerKey)
    await this.assertWorkspaceOrigin(path)
    const entry = this.state.localWorkspaces[key]
    const manifest = await readProjectManifestFile(
      join(path, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
    )
    let snapshot: WorkspaceStateSnapshot | undefined
    let backup = false
    if (entry?.storage === 'fallback') {
      const stored = this.state.workspaces[key]
      if (
        !stored ||
        entry.workspacePath !== path ||
        entry.ownerKey !== ownerKey ||
        stored.ownerKey !== ownerKey ||
        (stored.workspaceKey ?? stored.workspacePath) !== path ||
        (entry.directoryIdentity && entry.directoryIdentity !== workspaceDirectoryIdentity(path)) ||
        (entry.projectId
          ? manifest.status !== 'ok' || manifest.value.projectId !== entry.projectId
          : !entry.directoryIdentity ||
            (manifest.status !== 'missing' &&
              !(
                manifest.status === 'unavailable' &&
                (manifest.error as NodeJS.ErrnoException).code === 'ENOTDIR'
              )))
      )
        return undefined
      snapshot = stored
    } else if (manifest.status === 'ok') {
      const { projectId } = manifest.value
      if (await this.findExistingProjectIdConflict(projectId, path)) return undefined
      const project = await this.readProjectSnapshotWithSource(
        path,
        ownerKey,
        { workspacePath: path, projectId, writable: false },
        false,
        true,
      )
      snapshot = project?.snapshot
      backup = project?.source === 'project-backup'
    }
    const section = snapshot?.sections.agentConversations
    const dir =
      snapshot &&
      !backup &&
      path === root &&
      (snapshot.workspaceKey ?? snapshot.workspacePath) === path &&
      snapshot.ownerKey === ownerKey
        ? entry?.storage === 'fallback'
          ? this.getCentralConversationsDirPath(key)
          : this.getProjectConversationsDirPath(path, ownerKey)
        : undefined
    if (
      !absentId ||
      backup ||
      path !== root ||
      !isSplitConversationIndex(section) ||
      !Array.isArray(section.conversationOrder) ||
      !section.conversationOrder.every((id) => typeof id === 'string' && id && id !== absentId) ||
      section.activeConversationId === absentId
    )
      return {
        section,
        dir,
        snapshot,
        projectId:
          entry?.storage === 'fallback'
            ? entry.projectId
            : manifest.status === 'ok'
              ? manifest.value.projectId
              : null,
        fallback: entry?.storage === 'fallback',
      }
    for (const dir of [
      this.getCentralConversationsDirPath(key),
      this.getProjectConversationsDirPath(path, ownerKey),
    ]) {
      if (await hasConversationBody(dir, absentId)) return { section }
    }
    return { section, absent: true }
  }

  /** Resolve storage under the normal workspace queue, release it before reading any bodies. */
  async memoryConversationIndex(root: string, ownerKey: string) {
    const path = await this.resolveLocalWorkspacePath(root)
    const key = getWorkspaceId(path, ownerKey)
    return this.trackOperation(
      this.enqueueWorkspaceMutation(projectQueueKey(path, ownerKey), async () => {
        const local = await this.editLocalWorkspace(path, ownerKey, root, (edit) =>
          this.getLocalIndexSnapshot(edit, path, ownerKey, root, false, true),
        )
        const section = local.snapshot.sections.agentConversations
        const project = local.storage === 'project'
        return {
          ids: isPlainObject(section) ? toStoredConversationIndex(section).conversationOrder : [],
          dir: project
            ? this.getProjectConversationsDirPath(path, ownerKey)
            : this.getCentralConversationsDirPath(local.fallbackId ?? key),
          projectId: local.projectId,
          allowNullProjectId: !project,
        }
      }),
    )
  }

  // There is only one active memory reader. Changing project or local identity
  // invalidates its token without retaining revisions for every visited project.
  getConversationRevision(root: string, ownerKey: string): number {
    const id = getWorkspaceId(root, ownerKey)
    if (id !== this.memoryWorkspaceId) {
      this.memoryWorkspaceId = id
      this.conversationRevision++
    }
    return this.conversationRevision
  }

  private readonly deletionListeners = new Set<DeletionListener>()

  onConversationDeleted(listener: DeletionListener) {
    this.deletionListeners.add(listener)
    return () => this.deletionListeners.delete(listener)
  }

  async setSection(
    workspaceKey: string | null | undefined,
    section: string,
    value: unknown,
    ownerKey?: string | null,
    options?: WorkspaceStateSetSectionOptions,
  ): Promise<WorkspaceStateSnapshot> {
    const mutation = options?.conversationHistoryMutation
    if (
      mutation?.type === 'delete-conversation' &&
      mutation.expectedArchivedAt !== undefined &&
      (!workspaceKey ||
        !isAbsolute(workspaceKey) ||
        !ownerKey ||
        section !== 'agentConversations' ||
        options?.clearActiveConversationId !== undefined ||
        mutation.expectedGeneration !== this.getActivation().generation ||
        workspaceKey !== this.getActiveLocalWorkspace().workspacePath ||
        this.archiveChecks?.owner() !== ownerKey)
    )
      throw Error('项目或归档状态已变化')
    let deleted: ConversationDeleted | undefined
    const key = getWorkspaceId(workspaceKey, ownerKey)
    let publish: ((snapshot?: WorkspaceStateSnapshot) => void) | undefined
    const index =
      section === 'agentConversations' && !options
        ? new Promise<WorkspaceStateSnapshot | undefined>((resolve) => {
            publish = resolve
          })
        : undefined
    if (index) this.savingIndexes.set(key, index)
    else this.savingIndexes.delete(key)
    const saved = await this.commitSection(
      workspaceKey,
      section,
      value,
      ownerKey,
      options,
      (event) => {
        deleted = event
      },
      publish,
    ).finally(() => {
      publish?.()
      if (index && this.savingIndexes.get(key) === index) this.savingIndexes.delete(key)
    })
    // The workspace and central queues have both drained, including afterCommit
    // body deletes. A listener can re-enter the service without delaying the IPC.
    if (deleted) {
      const event = deleted
      for (const listener of this.deletionListeners)
        void Promise.resolve()
          .then(() => listener({ ...event }))
          .catch(() => console.warn('[WorkspaceStateService] 会话删除后的清理失败'))
    }
    return saved
  }

  private async commitSection(
    workspaceKey: string | null | undefined,
    section: string,
    value: unknown,
    ownerKey: string | null | undefined,
    options: WorkspaceStateSetSectionOptions | undefined,
    deleted: DeletionListener,
    publish?: (snapshot?: WorkspaceStateSnapshot) => void,
  ): Promise<WorkspaceStateSnapshot> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateWritable()
      try {
        const snapshot = await this.trackOperation(
          this.enqueueWorkspaceEdit(getWorkspaceId(workspaceKey, ownerKey), async (edit) => {
            if (section === 'agentConversations') {
              return this.setCentralAgentConversationsSection(
                edit,
                workspaceKey,
                ownerKey,
                value,
                options,
                deleted,
                publish,
              )
            }
            const current = this.getCentralSnapshot(workspaceKey, ownerKey)
            const protectedValue = this.protectSectionValue(
              current,
              section,
              (await this.partitionSection(edit, current, section, value)).value,
            )
            if (isDeepStrictEqual(current.sections[section], protectedValue)) {
              return current
            }
            const next = this.withSection(current, workspaceKey, ownerKey, section, protectedValue)
            await edit.prepare()
            edit.state.workspaces[next.workspaceId] = next
            return next
          }),
        )
        await this.recoveryDiagnostics.flush()
        return snapshot
      } catch (error) {
        this.recordConversationWriteFailure(workspaceKey, ownerKey, section, value)
        await this.recoveryDiagnostics.flush()
        throw error
      }
    }

    const inputQueueKey = `input:${getWorkspaceId(workspaceKey, ownerKey)}`
    const operation = this.enqueueWorkspaceMutation(inputQueueKey, async () => {
      const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
      const attempted: Record<string, Record<string, unknown>> = {}
      return this.enqueueLocalEdit(workspacePath, ownerKey, workspaceKey, async (edit) => {
        if (section === 'agentConversations') {
          return this.setLocalAgentConversationsSection(
            edit,
            attempted,
            workspacePath,
            ownerKey,
            workspaceKey,
            value,
            options,
            deleted,
            publish,
          )
        }
        const local = await this.getLocalIndexSnapshot(
          edit,
          workspacePath,
          ownerKey,
          workspaceKey,
          false,
        )
        const { snapshot: current, value: partitioned } = await this.partitionSection(
          edit,
          local.snapshot,
          section,
          value,
        )
        const protectedValue = this.protectSectionValue(current, section, partitioned)
        if (
          current === local.snapshot &&
          isDeepStrictEqual(current.sections[section], protectedValue)
        ) {
          return current
        }
        const next = this.withSection(current, workspacePath, ownerKey, section, protectedValue)
        await this.persistLocalSnapshot(edit, workspacePath, ownerKey, next, local.storage)
        return next
      })
    })
    try {
      const snapshot = await this.trackOperation(operation)
      if (section === 'agentConversations' && snapshot.workspaceId === this.memoryWorkspaceId)
        this.conversationRevision++
      await this.recoveryDiagnostics.flush()
      return snapshot
    } catch (error) {
      this.recordConversationWriteFailure(workspaceKey, ownerKey, section, value)
      await this.recoveryDiagnostics.flush()
      throw error
    }
  }

  /**
   * Remove the legacy browserTabs.bookmarks safety copy only after BrowserBookmarkModel has
   * durably written browserBookmarks. The mutation is computed inside the workspace queue so
   * a concurrent Browser Tab projection write cannot be overwritten by a stale snapshot.
   */
  async clearLegacyBrowserBookmarks(
    workspaceKey: string | null | undefined,
    ownerKey?: string | null,
  ): Promise<WorkspaceStateSnapshot> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateWritable()
      return this.trackOperation(
        this.enqueueWorkspaceEdit(getWorkspaceId(workspaceKey, ownerKey), async (edit) => {
          const current = this.getCentralSnapshot(workspaceKey, ownerKey)
          const browserTabs = removeLegacyBrowserBookmarks(current.sections.browserTabs)
          if (isDeepStrictEqual(current.sections.browserTabs, browserTabs)) return current
          const next = this.withSection(current, workspaceKey, ownerKey, 'browserTabs', browserTabs)
          await edit.prepare()
          edit.state.workspaces[next.workspaceId] = next
          return next
        }),
      )
    }

    const inputQueueKey = `input:${getWorkspaceId(workspaceKey, ownerKey)}`
    return this.trackOperation(
      this.enqueueWorkspaceMutation(inputQueueKey, async () => {
        const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
        return this.enqueueLocalEdit(workspacePath, ownerKey, workspaceKey, async (edit) => {
          const local = await this.getLocalIndexSnapshot(
            edit,
            workspacePath,
            ownerKey,
            workspaceKey,
            false,
          )
          const current = local.snapshot
          const browserTabs = removeLegacyBrowserBookmarks(current.sections.browserTabs)
          if (isDeepStrictEqual(current.sections.browserTabs, browserTabs)) return current
          const next = this.withSection(
            current,
            workspacePath,
            ownerKey,
            'browserTabs',
            browserTabs,
          )
          await this.persistLocalSnapshot(edit, workspacePath, ownerKey, next, local.storage)
          return next
        })
      }),
    )
  }

  async clear(workspaceKey?: string | null, ownerKey?: string | null): Promise<void> {
    this.assertCentralStateWritable()
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      const workspaceId = getWorkspaceId(workspaceKey, ownerKey)
      await this.trackOperation(
        this.enqueueWorkspaceEdit(workspaceId, async (edit) => {
          await edit.prepare()
          delete edit.state.workspaces[workspaceId]
          edit.afterCommit.push(() =>
            rm(this.getCentralConversationsDirPath(workspaceId), { recursive: true, force: true }),
          )
        }),
      )
      return
    }

    const inputQueueKey = `input:${getWorkspaceId(workspaceKey, ownerKey)}`
    const operation = this.enqueueWorkspaceMutation(inputQueueKey, async () => {
      const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
      const canonicalId = getWorkspaceId(workspacePath, ownerKey)
      const candidateIds = getCandidateCentralWorkspaceIds(workspacePath, ownerKey, workspaceKey)
      await this.enqueueWorkspaceEdit(projectQueueKey(workspacePath, ownerKey), async (edit) => {
        await edit.prepare()
        const context = await this.ensureProjectContext(workspacePath, edit)
        for (const id of candidateIds) {
          delete edit.state.workspaces[id]
        }
        await this.recordLocalWorkspace(
          edit,
          workspacePath,
          ownerKey,
          Date.now(),
          context.writable ? 'project' : 'fallback',
          context.projectId,
        )
        edit.afterCommit.push(async () => {
          if (context.projectId) {
            await rm(this.getProjectConversationsDirPath(workspacePath, ownerKey), {
              recursive: true,
              force: true,
            })
          }
          for (const id of candidateIds) {
            await rm(this.getCentralConversationsDirPath(id), {
              recursive: true,
              force: true,
            })
          }
          if (context.projectId) {
            const stateFilePath = getProjectStateFilePath(workspacePath, ownerKey)
            await Promise.all([
              rm(stateFilePath, { force: true }),
              rm(`${stateFilePath}.bak`, { force: true }),
            ])
          }
          if (canonicalId === this.memoryWorkspaceId) this.conversationRevision++
        })
      })
    })
    await this.trackOperation(operation)
  }

  async flush(): Promise<void> {
    while (this.pendingOperations.size > 0) {
      await Promise.all(
        Array.from(this.pendingOperations.values()).map((operation) => operation.catch(() => {})),
      )
    }
    await Promise.all(
      Array.from(this.workspaceQueues.values()).map((queue) => queue.catch(() => {})),
    )
    await this.saveQueue
    this.recordRecoveryTrace({
      event: 'shutdown-flush',
      outcome: 'main-queues-drained',
    })
    await this.recoveryDiagnostics.flush()
  }

  /** Every local project root the registry knows, for any owner, plus the fixed spaces (ADR 0052). */
  listRegisteredWorkspacePaths(): string[] {
    const paths = new Set<string>()
    for (const entry of Object.values(this.state.localWorkspaces)) paths.add(entry.workspacePath)
    for (const snapshot of Object.values(this.state.workspaces)) {
      const workspacePath = snapshot.workspacePath ?? snapshot.workspaceKey
      if (workspacePath && isAbsolute(workspacePath)) paths.add(workspacePath)
    }
    const fixed = this.state.fixedSpaces
    for (const ref of fixedSpaceRefs(fixed)) paths.add(ref.workspacePath)
    return [...paths]
  }

  listLocalWorkspaces(ownerKey?: string | null): WorkspaceStateLocalWorkspaceSummary[] {
    const normalizedOwnerKey = ownerKey || null
    const byPath = new Map<string, WorkspaceStateLocalWorkspaceSummary>()

    const add = (entry: WorkspaceStateLocalWorkspaceSummary): void => {
      if (entry.ownerKey !== normalizedOwnerKey && entry.ownerKey !== null) return
      const current = byPath.get(entry.workspacePath)
      if (
        !current ||
        (current.ownerKey !== normalizedOwnerKey && entry.ownerKey === normalizedOwnerKey) ||
        entry.updatedAt > current.updatedAt
      ) {
        byPath.set(entry.workspacePath, entry)
      }
    }

    Object.values(this.state.localWorkspaces).forEach(add)

    for (const snapshot of Object.values(this.state.workspaces)) {
      const workspacePath = snapshot.workspacePath ?? snapshot.workspaceKey
      if (!workspacePath || !isAbsolute(workspacePath)) continue
      add({
        workspaceKey: workspacePath,
        workspacePath,
        ownerKey: snapshot.ownerKey ?? null,
        updatedAt: snapshot.updatedAt,
        storage: 'fallback',
        projectId: null,
      })
    }

    return Array.from(byPath.values()).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getDiagnostics(): WorkspaceStateDiagnostics {
    const workspaceIds = new Set([
      ...Object.keys(this.state.workspaces),
      ...Object.keys(this.state.localWorkspaces),
    ])
    return {
      userDataPath: app.getPath('userData'),
      stateFilePath: this.stateFilePath,
      backupFilePath: this.backupFilePath,
      workspaceCount: workspaceIds.size,
      fileVersion: this.state.version,
      userData: getUserDataPathDiagnostics(),
      recoveryTrace: this.recoveryDiagnostics.getSnapshot(),
      brief: this.briefDiagnostic,
    }
  }

  private getCentralSnapshot(
    workspaceKey?: string | null,
    ownerKey?: string | null,
    state = this.state,
  ): WorkspaceStateSnapshot {
    const snapshot = state.workspaces[getWorkspaceId(workspaceKey, ownerKey)]
    if (snapshot) {
      if (
        (snapshot.ownerKey || null) !== (ownerKey || null) ||
        (snapshot.workspaceKey ?? snapshot.workspacePath ?? null) !== (workspaceKey || null)
      )
        throw Error('工作台快照来源不符，已保留原件')
      return normalizeSnapshot(snapshot, ownerKey, workspaceKey)
    }
    return createEmptySnapshot(workspaceKey, ownerKey)
  }

  private getCentralConversationsDirPath(workspaceId: string): string {
    return join(app.getPath('userData'), WORKSPACE_CONVERSATIONS_DIR, workspaceId)
  }

  private getProjectConversationsDirPath(workspacePath: string, ownerKey?: string | null): string {
    return join(
      workspacePath,
      PROJECT_METADATA_DIR,
      PROJECT_STATE_DIR,
      getOwnerConversationsDirName(ownerKey),
    )
  }

  private recordCentralEmbeddedMigrationFailures(onlyWorkspaceIds?: Iterable<string>): void {
    const allowed = onlyWorkspaceIds ? new Set(onlyWorkspaceIds) : null
    for (const [key, snapshot] of Object.entries(this.state.workspaces)) {
      if (allowed && !allowed.has(key)) continue
      const embedded = snapshot?.sections?.agentConversations
      if (!hasEmbeddedConversations(embedded)) continue
      this.recordRecoveryTrace({
        event: 'conversation-write-failed',
        outcome: 'central-embedded-migration-failed',
        workspaceKey: snapshot.workspaceKey ?? snapshot.workspacePath ?? null,
        ownerKey: snapshot.ownerKey ?? null,
        source: 'central',
        summary: summarizeWorkspaceConversationSnapshot(embedded),
      })
    }
  }

  private async migrateCentralEmbeddedConversations(
    edit: CentralEdit,
    sourceFilePath: string = this.loadedCentralSourcePath ?? this.stateFilePath,
    onlyWorkspaceIds?: Iterable<string>,
  ): Promise<boolean> {
    const allowed = onlyWorkspaceIds ? new Set(onlyWorkspaceIds) : null
    const targets = Object.entries(edit.state.workspaces).filter(
      ([key, snapshot]) =>
        (!allowed || allowed.has(key)) &&
        hasEmbeddedConversations(snapshot?.sections?.agentConversations),
    )
    if (targets.length === 0) return false
    await edit.prepare()

    const resolvedTargets: Array<{
      key: string
      snapshot: WorkspaceStateSnapshot
      convDir: string
      projectId: string | null
      embedded: Record<string, unknown>
    }> = []

    for (const [key, snapshot] of targets) {
      const workspaceKey = snapshot.workspaceKey ?? snapshot.workspacePath
      const canonicalId = workspaceKey ? getWorkspaceId(workspaceKey, snapshot.ownerKey) : key
      const convDir = this.getCentralConversationsDirPath(key)
      const projectId =
        this.state.localWorkspaces[key]?.projectId ??
        this.state.localWorkspaces[canonicalId]?.projectId ??
        null
      const embedded = snapshot.sections.agentConversations as Record<string, unknown>
      await this.writeEmbeddedConversationsToDir(convDir, projectId, embedded, {
        allowNullProjectId: true,
      })
      resolvedTargets.push({ key, snapshot, convDir, projectId, embedded })
    }

    if (sourceFilePath) {
      const preSplitPath = join(dirname(this.stateFilePath), 'workspace-state.pre-split.json')
      await copyFile(sourceFilePath, preSplitPath, constants.COPYFILE_EXCL).catch(
        (error: unknown) => {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EEXIST' && code !== 'ENOENT') throw error
        },
      )
    }

    for (const target of resolvedTargets) {
      const disk = await readAllConversations(target.convDir, target.projectId, {
        allowNullProjectId: true,
      })
      const splitIndex = buildSplitIndexFromEmbeddedAndDisk(target.embedded, disk.conversations)
      edit.state.workspaces[target.key] = {
        ...target.snapshot,
        sections: {
          ...target.snapshot.sections,
          agentConversations: splitIndex,
        },
      }
    }
    return true
  }

  private async writeEmbeddedConversationsToDir(
    dirPath: string,
    projectId: string | null,
    embedded: Record<string, unknown>,
    readOptions?: ReadConversationOptions,
  ): Promise<void> {
    const rawConversations = isPlainObject(embedded.conversations) ? embedded.conversations : {}
    const normalizeRedundantRawText =
      embedded.schemaVersion === AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION
    for (const [convId, rawConv] of Object.entries(rawConversations)) {
      if (!isPlainObject(rawConv)) continue
      const existing = await readConversationBody(dirPath, convId, projectId, readOptions)
      let mergedConv: Record<string, unknown>
      if (existing.status === 'ok') {
        const existingNewer =
          numberOrZero((existing.conversation as ConversationShape).updatedAt) >
          numberOrZero((rawConv as ConversationShape).updatedAt)
        const merged = existingNewer
          ? await mergeSingleConversation(
              convId,
              rawConv,
              existing.conversation,
              normalizeRedundantRawText,
            )
          : await mergeSingleConversation(
              convId,
              existing.conversation,
              rawConv,
              normalizeRedundantRawText,
            )
        mergedConv = merged.conversation
        if (isDeepStrictEqual(existing.conversation, mergedConv)) continue
      } else {
        mergedConv = sanitizeIncomingConversation(rawConv).conversation
      }
      await writeConversationBody(dirPath, convId, projectId, mergedConv)
    }
  }

  private async copyConversationsToDir(
    sourceDir: string,
    sourceProjectId: string | null,
    sourceReadOptions: ReadConversationOptions | undefined,
    targetDir: string,
    targetProjectId: string | null,
    targetReadOptions?: ReadConversationOptions,
    excludeIds?: Set<string>,
  ): Promise<{
    copied: Record<string, Record<string, unknown>>
    hasSourceFailures: boolean
  }> {
    const sourceRead = await readAllConversations(sourceDir, sourceProjectId, sourceReadOptions)
    const hasSourceFailures = sourceRead.failures.length > 0
    if (hasSourceFailures) {
      console.warn(
        `[WorkspaceStateService] 复制会话目录时有 ${sourceRead.failures.length} 个会话文件读取失败，将保留源目录`,
      )
    }
    const copied: Record<string, Record<string, unknown>> = {}
    for (const [convId, sourceConv] of Object.entries(sourceRead.conversations)) {
      if (excludeIds?.has(convId)) continue
      const existing = await readConversationBody(
        targetDir,
        convId,
        targetProjectId,
        targetReadOptions,
      )
      let nextConv = sourceConv
      if (existing.status === 'ok') {
        const existingNewer =
          numberOrZero((existing.conversation as ConversationShape).updatedAt) >
          numberOrZero((sourceConv as ConversationShape).updatedAt)
        nextConv = (
          existingNewer
            ? await mergeSingleConversation(convId, sourceConv, existing.conversation, true)
            : await mergeSingleConversation(convId, existing.conversation, sourceConv, true)
        ).conversation
        if (isDeepStrictEqual(existing.conversation, nextConv)) {
          copied[convId] = nextConv
          continue
        }
      }
      await writeConversationBody(targetDir, convId, targetProjectId, nextConv)
      copied[convId] = nextConv
    }
    return { copied, hasSourceFailures }
  }

  // A partial save must not read every omitted body. Retain evidence from the last
  // assembled read, scoped to the same storage directory (including its owner).
  private readonly unreadableByDirectory = new Map<string, Set<string>>()

  private async assembleConversationSection(
    rawSection: unknown,
    dirPath: string,
    expectedProjectId: string | null,
    readOptions?: ReadConversationOptions,
    traceContext?: {
      workspaceKey: string | null | undefined
      ownerKey: string | null | undefined
      source: WorkspaceRecoveryTraceEntry['source']
    },
  ): Promise<AssembledConversationSection | undefined> {
    const embeddedMode = hasEmbeddedConversations(rawSection)
    let readResult: ReadAllConversationsResult
    try {
      readResult = await readAllConversations(dirPath, expectedProjectId, readOptions)
    } catch (error: unknown) {
      if (!embeddedMode) throw error
      console.warn('[WorkspaceStateService] 读取拆分会话目录失败，降级返回内嵌会话:', error)
      readResult = { conversations: {}, recoveredFromBackup: [], failures: [], ignoredCount: 0 }
    }
    if (traceContext) {
      for (const recovered of readResult.recoveredFromBackup) {
        this.recordRecoveryTrace({
          event: 'snapshot-selected',
          outcome: 'conversation-body-backup-recovered',
          workspaceKey: traceContext.workspaceKey,
          ownerKey: traceContext.ownerKey,
          source: traceContext.source,
          primaryStatus: recovered.primaryStatus,
          backupStatus: 'ok',
        })
      }
      for (const failure of readResult.failures) {
        this.recordRecoveryTrace({
          event: 'snapshot-missing',
          outcome: 'conversation-body-unreadable',
          workspaceKey: traceContext.workspaceKey,
          ownerKey: traceContext.ownerKey,
          source: traceContext.source,
          primaryStatus: failure.primaryStatus,
          backupStatus: failure.backupStatus,
        })
      }
    }

    if (rawSection === undefined) {
      if (Object.keys(readResult.conversations).length === 0) return undefined
      const order = sortConversationIdsByCreatedAt(
        Object.keys(readResult.conversations),
        readResult.conversations,
      )
      return {
        conversations: readResult.conversations,
        conversationOrder: order,
        activeConversationId: order[0] ?? null,
      }
    }

    if (embeddedMode) {
      const mergedConversations: Record<string, Record<string, unknown>> = {
        ...readResult.conversations,
      }
      const rawConversations = isPlainObject(rawSection.conversations)
        ? rawSection.conversations
        : {}
      const normalizeRedundantRawText =
        rawSection.schemaVersion === AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION
      for (const [convId, rawConv] of Object.entries(rawConversations)) {
        if (!isPlainObject(rawConv)) continue
        const existingConv = mergedConversations[convId]
        if (existingConv) {
          const existingNewer =
            numberOrZero((existingConv as ConversationShape).updatedAt) >
            numberOrZero((rawConv as ConversationShape).updatedAt)
          const merged = existingNewer
            ? await mergeSingleConversation(
                convId,
                rawConv,
                existingConv,
                normalizeRedundantRawText,
              )
            : await mergeSingleConversation(
                convId,
                existingConv,
                rawConv,
                normalizeRedundantRawText,
              )
          mergedConversations[convId] = merged.conversation
        } else {
          mergedConversations[convId] = sanitizeIncomingConversation(rawConv).conversation
        }
      }
      const requestedOrder = Array.isArray(rawSection.conversationOrder)
        ? normalizeStringOrder(rawSection.conversationOrder)
        : Object.keys(rawConversations)
      const seen = new Set<string>()
      const conversationOrder: string[] = []
      for (const id of requestedOrder) {
        if (seen.has(id) || !Object.hasOwn(mergedConversations, id)) continue
        seen.add(id)
        conversationOrder.push(id)
      }
      const unlisted = Object.keys(mergedConversations).filter((id) => !seen.has(id))
      conversationOrder.push(...sortConversationIdsByCreatedAt(unlisted, mergedConversations))
      const activeConversationId =
        rawSection.activeConversationId === null
          ? null
          : typeof rawSection.activeConversationId === 'string' &&
              Object.hasOwn(mergedConversations, rawSection.activeConversationId)
            ? rawSection.activeConversationId
            : (conversationOrder[0] ?? null)
      return {
        ...(typeof rawSection.schemaVersion === 'number'
          ? { schemaVersion: rawSection.schemaVersion }
          : {}),
        conversations: mergedConversations,
        conversationOrder,
        activeConversationId,
      }
    }

    const index = toStoredConversationIndex(rawSection)
    const seen = new Set<string>()
    const indexedOrder: string[] = []
    for (const id of index.conversationOrder) {
      if (seen.has(id)) continue
      if (Object.hasOwn(readResult.conversations, id)) {
        seen.add(id)
        indexedOrder.push(id)
      } else if (traceContext) {
        this.recordRecoveryTrace({
          event: 'snapshot-missing',
          outcome: 'indexed-conversation-body-missing',
          workspaceKey: traceContext.workspaceKey,
          ownerKey: traceContext.ownerKey,
          source: traceContext.source,
          primaryStatus: 'missing',
          backupStatus: 'missing',
        })
      }
    }
    const unavailableConversationIds = index.conversationOrder.filter((id) => !seen.has(id))
    if (unavailableConversationIds.length)
      this.unreadableByDirectory.set(dirPath, new Set(unavailableConversationIds))
    else this.unreadableByDirectory.delete(dirPath)
    const unlisted = Object.keys(readResult.conversations).filter((id) => !seen.has(id))
    const conversationOrder = [
      ...indexedOrder,
      ...sortConversationIdsByCreatedAt(unlisted, readResult.conversations),
    ]
    const activeConversationId =
      index.activeConversationId === null
        ? null
        : typeof index.activeConversationId === 'string' &&
            Object.hasOwn(readResult.conversations, index.activeConversationId)
          ? index.activeConversationId
          : (conversationOrder[0] ?? null)

    return {
      ...(index.schemaVersion !== undefined ? { schemaVersion: index.schemaVersion } : {}),
      conversations: readResult.conversations,
      ...(unavailableConversationIds.length ? { unavailableConversationIds } : {}),
      conversationOrder,
      activeConversationId,
    }
  }

  private async setCentralAgentConversationsSection(
    edit: CentralEdit,
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    value: unknown,
    options: WorkspaceStateSetSectionOptions | undefined,
    deleted: DeletionListener,
    publish?: (snapshot?: WorkspaceStateSnapshot) => void,
  ): Promise<WorkspaceStateSnapshot> {
    const workspaceId = getWorkspaceId(workspaceKey, ownerKey)
    if (hasEmbeddedConversations(edit.state.workspaces[workspaceId]?.sections.agentConversations)) {
      await this.migrateCentralEmbeddedConversations(edit, undefined, [workspaceId])
    }
    const current = this.getCentralSnapshot(workspaceKey, ownerKey, edit.state)
    publish?.(current)
    const convDir = this.getCentralConversationsDirPath(workspaceId)
    return this.applyAgentConversationsMutation({
      deleted,
      current,
      workspaceKey,
      ownerKey,
      value,
      options,
      convDir,
      projectId: null,
      readOptions: undefined,
      source: 'central',
      persist: async (
        conversationsToWrite,
        deleteTargetId,
        nextIndexSnapshot,
        indexChanged,
        previous,
      ) => {
        if (!Object.keys(conversationsToWrite).length && !deleteTargetId && !indexChanged)
          return null
        await edit.prepare()
        for (const [convId, conv] of Object.entries(conversationsToWrite)) {
          await writeConversationBody(convDir, convId, null, conv, previous?.[convId])
        }
        edit.state.workspaces[nextIndexSnapshot.workspaceId] = nextIndexSnapshot
        if (deleteTargetId)
          edit.afterCommit.push(() => deleteConversationBody(convDir, deleteTargetId))
        return { source: 'central', deletedFromDisk: Boolean(deleteTargetId) }
      },
    })
  }

  private async setLocalAgentConversationsSection(
    edit: CentralEdit,
    /** Bodies an earlier attempt of this same save may already have written to the project.
     * They no longer differ from disk, but a fallback copy must still contain them. */
    attempted: Record<string, Record<string, unknown>>,
    workspacePath: string,
    ownerKey: string | null | undefined,
    legacyWorkspaceKey: string,
    value: unknown,
    options: WorkspaceStateSetSectionOptions | undefined,
    deleted: DeletionListener,
    publish?: (snapshot?: WorkspaceStateSnapshot) => void,
  ): Promise<WorkspaceStateSnapshot> {
    const mutation = options?.conversationHistoryMutation
    const guarded =
      mutation?.type === 'delete-conversation' && mutation.expectedArchivedAt !== undefined
    let local: LocalIndexSnapshotRead
    if (guarded) {
      const index =
        ownerKey &&
        (await this.readVerifiedConversationIndex(workspacePath, legacyWorkspaceKey, ownerKey))
      if (
        !index ||
        !index.dir ||
        !index.snapshot ||
        !isSplitConversationIndex(index.section) ||
        !index.section.conversationOrder.includes(mutation.conversationId)
      )
        throw Error('项目或归档状态已变化')
      local = {
        snapshot: index.snapshot,
        projectId: index.projectId ?? null,
        storage: index.fallback ? 'fallback' : 'project',
        source: index.fallback ? 'fallback' : 'project-primary',
      }
    } else {
      local = await this.getLocalIndexSnapshot(
        edit,
        workspacePath,
        ownerKey,
        legacyWorkspaceKey,
        false,
      )
    }
    const workspaceId = getWorkspaceId(workspacePath, ownerKey)
    publish?.(local.relocatedFromPaths?.length ? undefined : local.snapshot)
    const useProjectDir = local.storage === 'project' && Boolean(local.projectId)
    const convDir = useProjectDir
      ? this.getProjectConversationsDirPath(workspacePath, ownerKey)
      : this.getCentralConversationsDirPath(workspaceId)
    const readOptions = useProjectDir ? undefined : { allowNullProjectId: true }
    let verifiedVersion: string | undefined
    const verifyDeletion = async () => {
      if (!guarded) return
      const id = mutation.conversationId
      const expectedDir = useProjectDir
        ? convDir
        : join(await realpath(app.getPath('userData')), WORKSPACE_CONVERSATIONS_DIR, workspaceId)
      if (
        (await realpath(convDir)) !== expectedDir ||
        !(await lstat(conversationFilePath(convDir, id))).isFile()
      )
        throw Error('无法核验归档正文，已保留会话')
      // A partially migrated copy can otherwise revive on the next merge.
      const otherDir = useProjectDir
        ? this.getCentralConversationsDirPath(workspaceId)
        : this.getProjectConversationsDirPath(workspacePath, ownerKey)
      if ((useProjectDir || local.projectId) && (await hasConversationBody(otherDir, id)))
        throw Error('会话仍有迁移副本，请重新打开项目后重试')
      // Parse a potentially large body once. The workspace queue excludes other
      // Studio writes. Recheck its file version after each asynchronous check.
      if (!verifiedVersion) {
        verifiedVersion = await conversationBodyVersion(convDir, id, local.projectId)
        const body = await readConversationBody(convDir, id, local.projectId, { deferText: true })
        if (!verifiedVersion || body.status !== 'ok' || body.source !== 'primary')
          throw Error('无法核验归档正文，已保留会话')
        const chat = body.conversation
        const runtime = chat.runtime
        const ref = isPlainObject(runtime) ? runtime.workspaceRef : undefined
        if (
          (chat.id !== undefined && chat.id !== id) ||
          (runtime !== undefined && (!isPlainObject(runtime) || runtime.location !== 'local')) ||
          (ref !== undefined &&
            (!isPlainObject(ref) || ref.kind !== 'local' || ref.path !== workspacePath)) ||
          (chat.hubSource ?? null) !== (mutation.expectedHubSource ?? null) ||
          chat.managedBy === 'bot' ||
          chat.supervisorRef ||
          chat.archivedAt !== mutation.expectedArchivedAt
        )
          throw Error('项目或归档状态已变化')
      }
      const references = await this.archiveChecks?.references()
      if (
        verifiedVersion !== (await conversationBodyVersion(convDir, id, local.projectId)) ||
        !references ||
        !ownerKey ||
        this.archiveChecks?.owner() !== ownerKey ||
        this.archiveBlock(id, references) ||
        mutation.expectedGeneration !== this.getActivation().generation ||
        workspacePath !== this.getActiveLocalWorkspace().workspacePath ||
        Date.now() - mutation.expectedArchivedAt! <= archiveRetentionMs
      )
        throw Error('项目或归档状态已变化')
    }
    if (guarded) await verifyDeletion()
    const previousOrder = isPlainObject(local.snapshot.sections.agentConversations)
      ? toStoredConversationIndex(local.snapshot.sections.agentConversations).conversationOrder
      : undefined

    return this.applyAgentConversationsMutation({
      deleted,
      current: local.snapshot,
      workspaceKey: workspacePath,
      ownerKey,
      // Keep the committed order and unrelated bodies, even for a stale renderer.
      value: guarded ? {} : value,
      options,
      convDir,
      projectId: local.projectId,
      readOptions,
      source: useProjectDir ? 'project-primary' : 'fallback',
      persist: async (changed, deleteTargetId, nextIndexSnapshot, indexChanged, previous) => {
        const conversationsToWrite = Object.assign(attempted, changed)
        const hasBodyWrites = Object.keys(conversationsToWrite).length > 0
        let deletingBody = false
        if (useProjectDir && local.projectId) {
          try {
            if (hasBodyWrites || deleteTargetId || indexChanged) {
              await ensureProjectStateGitExclude(workspacePath)
            }
            for (const [convId, conv] of Object.entries(conversationsToWrite)) {
              await writeConversationBody(
                convDir,
                convId,
                local.projectId,
                conv,
                previous?.[convId],
              )
            }
            if (!hasBodyWrites && !deleteTargetId && !indexChanged) return null
            await writeProjectSnapshot(workspacePath, ownerKey, local.projectId, nextIndexSnapshot)
            deletingBody = !!deleteTargetId
            if (guarded) await verifyDeletion()
            const deletedFromDisk = deleteTargetId
              ? await deleteConversationBody(convDir, deleteTargetId)
              : false
            return { source: 'project-primary', deletedFromDisk }
          } catch (error: unknown) {
            if (deletingBody) {
              if (guarded)
                await writeProjectSnapshot(workspacePath, ownerKey, local.projectId, local.snapshot)
              throw error
            }
            if (guarded)
              throw Error('项目目录写入失败，原会话文件可能仍在，请检查权限后重试', {
                cause: error,
              })
            console.warn('[WorkspaceStateService] 项目目录不可写，切换到全局 fallback:', error)
          }
        }
        if (!hasBodyWrites && !deleteTargetId && !indexChanged) return null
        await edit.prepare()
        const fallbackDir = this.getCentralConversationsDirPath(workspaceId)
        let copyIncomplete = false
        if (useProjectDir) {
          const excluded = new Set(Object.keys(conversationsToWrite))
          if (deleteTargetId) excluded.add(deleteTargetId)
          try {
            const copyResult = await this.copyConversationsToDir(
              convDir,
              local.projectId,
              undefined,
              fallbackDir,
              local.projectId,
              { allowNullProjectId: true },
              excluded,
            )
            copyIncomplete = copyResult.hasSourceFailures
          } catch (copyError: unknown) {
            copyIncomplete = true
            console.warn(
              '[WorkspaceStateService] 切换到全局 fallback 时复制项目会话失败:',
              copyError,
            )
          }
        }
        for (const [convId, conv] of Object.entries(conversationsToWrite)) {
          await writeConversationBody(
            fallbackDir,
            convId,
            local.projectId,
            conv,
            useProjectDir ? undefined : previous?.[convId],
          )
        }
        if (deleteTargetId)
          edit.afterCommit.push(async () => {
            try {
              if (guarded) await verifyDeletion()
              await deleteConversationBody(fallbackDir, deleteTargetId)
            } catch (error) {
              // Still holding saveQueue. Restore only this owner’s index before
              // reporting failure so a restart and the retry see the same row.
              if (guarded) {
                const rollback = this.copyCentralState()
                rollback.workspaces[workspaceId] = local.snapshot
                await writeStateFile(
                  this.stateFilePath,
                  rollback,
                  await readCentralWriteSource(this.stateFilePath),
                )
                this.state = rollback
              }
              throw error
            }
          })
        const fallbackSnapshot = copyIncomplete
          ? preserveIndexOrderOnIncompleteCopy(nextIndexSnapshot, previousOrder, deleteTargetId)
          : nextIndexSnapshot
        edit.state.workspaces[workspaceId] = fallbackSnapshot
        if (!guarded)
          await this.recordLocalWorkspace(
            edit,
            workspacePath,
            ownerKey,
            fallbackSnapshot.updatedAt,
            'fallback',
            local.projectId,
          )
        return {
          source: 'fallback',
          deletedFromDisk: Boolean(deleteTargetId),
          persistedSnapshot: fallbackSnapshot,
          // A fallback written after a failed project write does not remove
          // the old project body. It may reappear when the stores merge.
          deletionIncomplete: copyIncomplete || useProjectDir,
        }
      },
    })
  }

  private async applyAgentConversationsMutation(input: {
    deleted: DeletionListener
    current: WorkspaceStateSnapshot
    workspaceKey: string | null | undefined
    ownerKey: string | null | undefined
    value: unknown
    options?: WorkspaceStateSetSectionOptions
    convDir: string
    projectId: string | null
    readOptions?: ReadConversationOptions
    source: 'central' | 'project-primary' | 'fallback'
    persist: (
      conversationsToWrite: Record<string, Record<string, unknown>>,
      deleteTargetId: string | null,
      nextIndexSnapshot: WorkspaceStateSnapshot,
      indexChanged: boolean,
      previous?: Record<string, Record<string, unknown>>,
    ) => Promise<{
      source: 'central' | 'project-primary' | 'fallback'
      deletedFromDisk: boolean
      persistedSnapshot?: WorkspaceStateSnapshot
      deletionIncomplete?: boolean
    } | null>
  }): Promise<WorkspaceStateSnapshot> {
    const { current, workspaceKey, ownerKey, value, options, convDir, projectId, readOptions } =
      input
    const rawCurrentSection = current.sections.agentConversations
    const currentIndex = isPlainObject(rawCurrentSection)
      ? toStoredConversationIndex(rawCurrentSection)
      : undefined

    if (options?.clearActiveConversationId) {
      if (!currentIndex || currentIndex.activeConversationId !== options.clearActiveConversationId)
        return current
      const nextIndex: StoredConversationIndex = {
        ...currentIndex,
        activeConversationId: null,
      }
      const nextIndexSnapshot = this.withSection(
        current,
        workspaceKey,
        ownerKey,
        'agentConversations',
        nextIndex,
      )
      const persisted = await input.persist({}, null, nextIndexSnapshot, true)
      if (!persisted) return current
      this.recordPartialConversationWrite(
        workspaceKey,
        ownerKey,
        currentIndex,
        {},
        nextIndex,
        {},
        persisted.source,
      )
      return nextIndexSnapshot
    }

    const mutation = options?.conversationHistoryMutation
    if (isOwnerConversationId(mutation?.conversationId)) throw Error('旧版 Bot 会话只读')

    if (!isPlainObject(value)) {
      if (currentIndex) {
        this.recordRecoveryTrace({
          event: 'conversation-write-regression',
          outcome: 'protected-smaller-snapshot',
          workspaceKey: current.workspaceKey,
          ownerKey: current.ownerKey,
          summary: summarizeWorkspaceConversationSnapshot(value),
          previousSummary: summarizeWorkspaceConversationSnapshot(currentIndex),
        })
      }
      return current
    }

    const incomingConversations = isPlainObject(value.conversations) ? value.conversations : {}
    const deleteTargetId = mutation?.type === 'delete-conversation' ? mutation.conversationId : null
    const clearTargetId = mutation?.type === 'clear-messages' ? mutation.conversationId : null
    const normalizeRedundantRawText =
      value.schemaVersion === AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION

    const previousInvolved: Record<string, Record<string, unknown>> = {}
    const nextInvolved: Record<string, Record<string, unknown>> = {}
    const conversationsToWrite: Record<string, Record<string, unknown>> = {}
    // Saved exactly as submitted: neither protected history nor a replaced session.
    const faithful: string[] = []
    let protectedAny = false

    for (const [convId, rawNext] of Object.entries(incomingConversations)) {
      if (convId === deleteTargetId || !isPlainObject(rawNext)) continue
      const existing = await readConversationBody(convDir, convId, projectId, {
        ...readOptions,
        deferText: true,
      })
      if (
        existing.status === 'ok' &&
        existing.source === 'backup' &&
        existing.primaryStatus !== 'ok'
      ) {
        this.recordRecoveryTrace({
          event: 'snapshot-selected',
          outcome: 'conversation-body-backup-recovered',
          workspaceKey,
          ownerKey,
          source: input.source,
          primaryStatus: existing.primaryStatus,
          backupStatus: 'ok',
        })
      } else if (existing.status === 'failed') {
        this.recordRecoveryTrace({
          event: 'snapshot-missing',
          outcome: 'conversation-body-unreadable',
          workspaceKey,
          ownerKey,
          source: input.source,
          primaryStatus: existing.primaryStatus,
          backupStatus: existing.backupStatus,
        })
      }
      const currentConv = existing.status === 'ok' ? existing.conversation : undefined
      if (rawNext.messageDelta === true) {
        // A backup can predate the acknowledged history. Never accept a delta
        // against it or a partial file. Request a full replay within the same queue.
        if (
          existing.status !== 'ok' ||
          existing.source !== 'primary' ||
          !Array.isArray(currentConv?.messages) ||
          !Array.isArray(rawNext.messages) ||
          !Array.isArray(rawNext.messageOrder) ||
          mutation
        )
          throw new MissingConversationBaseError()
        const available = new Set([...currentConv.messages, ...rawNext.messages].map(messageId))
        if (!rawNext.messageOrder.every((id) => typeof id === 'string' && available.has(id))) {
          throw new MissingConversationBaseError()
        }
      }
      if (currentConv) previousInvolved[convId] = currentConv

      let candidateConv: Record<string, unknown>
      let protectedHistory = false
      if (currentConv && convId !== clearTargetId) {
        const merged = await mergeSingleConversation(
          convId,
          currentConv,
          rawNext,
          normalizeRedundantRawText,
        )
        candidateConv = merged.conversation
        protectedHistory = merged.protected
        if (merged.protected) protectedAny = true
      } else {
        candidateConv = sanitizeIncomingConversation(rawNext).conversation
      }

      const finalConv = candidateConv
      nextInvolved[convId] = finalConv
      if (
        !protectedHistory &&
        finalConv.updatedAt === rawNext.updatedAt &&
        (finalConv.sessionId ?? null) === (rawNext.sessionId ?? null) &&
        (finalConv.archivedAt ?? null) === (rawNext.archivedAt ?? null)
      )
        faithful.push(convId)
      if (!currentConv || !isDeepStrictEqual(currentConv, finalConv)) {
        conversationsToWrite[convId] = finalConv
      }
    }

    if (protectedAny) {
      const previousView = currentIndex
        ? { ...currentIndex, conversations: previousInvolved }
        : { conversations: previousInvolved, conversationOrder: Object.keys(previousInvolved) }
      this.recordRecoveryTrace({
        event: 'conversation-write-regression',
        outcome: 'protected-smaller-snapshot',
        workspaceKey: current.workspaceKey,
        ownerKey: current.ownerKey,
        summary: summarizeWorkspaceConversationSnapshot(value),
        previousSummary: summarizeWorkspaceConversationSnapshot(previousView),
      })
    }

    const schemaVersion =
      typeof value.schemaVersion === 'number' ? value.schemaVersion : currentIndex?.schemaVersion
    const hasExplicitOrder = Array.isArray(value.conversationOrder)
    const baseOrder = hasExplicitOrder
      ? normalizeStringOrder(value.conversationOrder)
      : (currentIndex?.conversationOrder ?? [])
    const orderSet = new Set<string>()
    const nextOrder: string[] = []
    for (const id of baseOrder) {
      if (id === deleteTargetId || orderSet.has(id)) continue
      orderSet.add(id)
      nextOrder.push(id)
    }
    for (const id of Object.keys(nextInvolved)) {
      if (id === deleteTargetId || orderSet.has(id)) continue
      orderSet.add(id)
      nextOrder.push(id)
    }

    const unreadable = this.unreadableByDirectory.get(convDir)
    if (unreadable && hasExplicitOrder) {
      for (const id of currentIndex?.conversationOrder ?? []) {
        if (id !== deleteTargetId && !orderSet.has(id) && unreadable.has(id)) nextOrder.push(id)
      }
    }

    const nextActiveId =
      typeof value.activeConversationId === 'string'
        ? value.activeConversationId === deleteTargetId
          ? (nextOrder[0] ?? null)
          : value.activeConversationId
        : value.activeConversationId === null
          ? null
          : currentIndex?.activeConversationId === deleteTargetId
            ? (nextOrder[0] ?? null)
            : (currentIndex?.activeConversationId ?? nextOrder[0] ?? null)

    const nextIndex: StoredConversationIndex = {
      ...(schemaVersion !== undefined ? { schemaVersion } : {}),
      storage: 'split',
      conversations: {},
      conversationOrder: nextOrder,
      activeConversationId: nextActiveId,
    }

    const indexChanged = !isDeepStrictEqual(rawCurrentSection, nextIndex)
    const hasBodyWrites = Object.keys(conversationsToWrite).length > 0

    // Still inside the workspace queue, so no other Studio write can intervene.
    const withVersions = async (snapshot: WorkspaceStateSnapshot) => {
      const versions: [string, string][] = []
      for (const id of faithful) {
        const version = await conversationBodyVersion(convDir, id, projectId)
        if (!version) continue
        versions.push([id, version])
      }
      return { ...snapshot, conversationFiles: { versions, reused: [] } }
    }

    if (!hasBodyWrites && !deleteTargetId && !indexChanged) {
      return withVersions(snapshotWithPartialConversations(current, nextIndex, nextInvolved))
    }
    const nextIndexSnapshot = this.withSection(
      current,
      workspaceKey,
      ownerKey,
      'agentConversations',
      nextIndex,
    )
    // The previous attempt may have committed the index but failed to
    // unlink the body. A successful retry still removes a real conversation.
    const removedConversation =
      deleteTargetId &&
      (currentIndex?.conversationOrder.includes(deleteTargetId) ||
        (await hasConversationBody(convDir, deleteTargetId)))
    const persisted = await input.persist(
      conversationsToWrite,
      deleteTargetId,
      nextIndexSnapshot,
      indexChanged,
      previousInvolved,
    )
    if (!persisted) {
      return withVersions(snapshotWithPartialConversations(current, nextIndex, nextInvolved))
    }
    const finalIndexSnapshot = persisted.persistedSnapshot ?? nextIndexSnapshot
    const finalIndex = toStoredConversationIndex(finalIndexSnapshot.sections.agentConversations)
    this.recordPartialConversationWrite(
      workspaceKey,
      ownerKey,
      currentIndex,
      previousInvolved,
      finalIndex,
      nextInvolved,
      persisted.source,
      persisted.deletedFromDisk || !!removedConversation,
    )
    if (
      deleteTargetId &&
      removedConversation &&
      !persisted.deletionIncomplete &&
      !finalIndex.conversationOrder.includes(deleteTargetId) &&
      finalIndex.activeConversationId !== deleteTargetId
    ) {
      input.deleted({
        workspaceKey: workspaceKey ?? null,
        ownerKey: ownerKey ?? null,
        conversationId: deleteTargetId,
      })
    }
    const saved = snapshotWithPartialConversations(finalIndexSnapshot, finalIndex, nextInvolved)
    // A failed project write moves the bodies elsewhere; let the next read find them.
    return persisted.source === input.source ? withVersions(saved) : saved
  }

  /** Keep rollback material outside the rotating central .bak and project tree.
   * Only a completed copy is published; never replace the live source on failure. */
  private async preserveFallback(
    id: string,
    snapshot: WorkspaceStateSnapshot,
    entry: WorkspaceStateIndexEntry,
  ) {
    await preserveWorkspaceRecoveryCopy(
      join(dirname(this.stateFilePath), 'workspace-recovery'),
      id,
      JSON.stringify({ version: 1, entry, snapshot }),
      this.getCentralConversationsDirPath(id),
    )
  }

  private async getLocalIndexSnapshot(
    edit: CentralEdit,
    workspacePath: string,
    ownerKey?: string | null,
    legacyWorkspaceKey?: string,
    diagnoseSelection = true,
    allowReadOnlyEmbeddedFallback = false,
  ): Promise<LocalIndexSnapshotRead> {
    const context = await this.ensureProjectContext(workspacePath, edit)
    if (!allowReadOnlyEmbeddedFallback && this.centralReadOnly) this.assertCentralStateWritable()
    const canonicalId = getWorkspaceId(workspacePath, ownerKey)
    const candidateIds = getCandidateCentralWorkspaceIds(
      workspacePath,
      ownerKey,
      legacyWorkspaceKey,
    )

    const sources = this.stateLoadError
      ? []
      : candidateIds.filter((id) => edit.state.workspaces[id])
    if (sources.length > 1) throw Error('存在多个旧工作空间快照，已保留原件')
    const source = sources[0]
    // Old recovery scripts encoded the unowned bucket using an empty
    // prefix. Only accept an alias with one consistent registration.
    const entries = candidateIds.flatMap((id) => edit.state.localWorkspaces[id] ?? [])
    const fallbackEntry = source ? entries[0] : undefined
    if (source) {
      const snapshot = edit.state.workspaces[source]!
      const verified =
        fallbackEntry &&
        entries.every(
          (row) =>
            row.workspacePath === workspacePath &&
            (row.ownerKey || null) === (ownerKey || null) &&
            row.projectId === fallbackEntry.projectId &&
            row.directoryIdentity === fallbackEntry.directoryIdentity,
        ) &&
        fallbackEntry.workspacePath === workspacePath &&
        (fallbackEntry.ownerKey || null) === (ownerKey || null) &&
        (snapshot.ownerKey || null) === (ownerKey || null) &&
        (snapshot.workspaceKey ?? snapshot.workspacePath) === workspacePath &&
        (!fallbackEntry.directoryIdentity ||
          fallbackEntry.directoryIdentity === this.roots.get(workspacePath)?.disk) &&
        (fallbackEntry.projectId
          ? fallbackEntry.projectId === context.projectId
          : !!fallbackEntry.directoryIdentity)
      if (!verified) {
        this.recordRecoveryTrace({
          event: 'snapshot-missing',
          outcome: 'unverified-fallback',
          workspaceKey: workspacePath,
          ownerKey,
          source: 'fallback',
        })
        throw Error('旧工作空间快照缺少可靠绑定或项目已变化，已保留原件并暂停写回')
      }
      if (context.projectId && context.writable) {
        await edit.prepare()
        await this.preserveFallback(source, snapshot, fallbackEntry)
      }
    }

    // A management conversation (including drafts and tool output) can itself contain
    // private notes. Use WorkspaceState's protected central partition, never import
    // a project-side snapshot or migrate this partition back to the visible folder.
    const projectRead =
      context.projectId && !context.centralOnly
        ? await this.readProjectSnapshotWithSource(
            workspacePath,
            ownerKey,
            context,
            diagnoseSelection,
          )
        : null
    // Leave verified sources in place. Only writable state may update the registration.
    if (this.centralReadOnly || context.centralOnly) {
      const fallback = source && edit.state.workspaces[source]
      if (projectRead && (!fallback || projectRead.snapshot.updatedAt > fallback.updatedAt)) {
        const rawProjectPath =
          projectRead.snapshot.workspacePath ?? projectRead.snapshot.workspaceKey ?? null
        const normalized = normalizeSnapshot(projectRead.snapshot, ownerKey, workspacePath)
        const rebased =
          rawProjectPath && rawProjectPath !== workspacePath
            ? {
                ...normalized,
                sections: rebaseMovedProjectSections(
                  normalized.sections,
                  rawProjectPath,
                  workspacePath,
                ),
              }
            : normalized
        return {
          snapshot: rebased,
          source: projectRead.source,
          storage: 'project',
          projectId: context.projectId,
          ...(rawProjectPath && rawProjectPath !== workspacePath
            ? { relocatedFromPaths: [rawProjectPath] }
            : {}),
        }
      }
      const snapshot = fallback
        ? normalizeSnapshot(fallback, ownerKey, workspacePath)
        : createEmptySnapshot(workspacePath, ownerKey)
      if (!this.centralReadOnly) {
        this.assertCentralStateAvailable()
        await this.recordLocalWorkspace(
          edit,
          workspacePath,
          ownerKey,
          snapshot.updatedAt,
          'fallback',
          context.projectId,
          diagnoseSelection,
        )
      }
      return {
        snapshot,
        source: fallback ? 'fallback' : 'empty',
        storage: 'fallback',
        projectId: context.projectId,
        fallbackId: source,
      }
    }
    if (context.projectId) {
      if (projectRead) {
        const rawProjectPath =
          projectRead.snapshot.workspacePath ?? projectRead.snapshot.workspaceKey ?? null
        const normalizedOwnerKey = ownerKey || null
        const previousRegisteredEntries = Object.values(edit.state.localWorkspaces).filter(
          (entry) =>
            entry.projectId === context.projectId &&
            entry.ownerKey === normalizedOwnerKey &&
            entry.workspacePath !== workspacePath,
        )
        const previousRegisteredPaths = previousRegisteredEntries.map(
          (entry) => entry.workspacePath,
        )
        const relocatedFromPaths = Array.from(
          new Set([
            ...(rawProjectPath && rawProjectPath !== workspacePath ? [rawProjectPath] : []),
            ...previousRegisteredPaths,
          ]),
        )
        let currentSnapshot = normalizeSnapshot(projectRead.snapshot, ownerKey, workspacePath)
        if (rawProjectPath && rawProjectPath !== workspacePath) {
          currentSnapshot = {
            ...currentSnapshot,
            sections: rebaseMovedProjectSections(
              currentSnapshot.sections,
              rawProjectPath,
              workspacePath,
            ),
          }
        }
        // If this project previously fell back to central storage under its old path,
        // merge that verified same-projectId fallback before recordLocalWorkspace deletes the old index entry.
        let hasUnmergedMovedFallback = false
        if (!this.stateLoadError) {
          for (const prevEntry of previousRegisteredEntries) {
            const oldFallbackId = getWorkspaceId(prevEntry.workspacePath, ownerKey)
            const oldFallback = edit.state.workspaces[oldFallbackId]
            if (!oldFallback) continue
            if (!context.writable) {
              hasUnmergedMovedFallback = true
              continue
            }
            const oldFallbackSourcePath =
              oldFallback.workspacePath ?? oldFallback.workspaceKey ?? prevEntry.workspacePath
            const rebasedOldFallback =
              oldFallbackSourcePath && oldFallbackSourcePath !== workspacePath
                ? {
                    ...oldFallback,
                    sections: rebaseMovedProjectSections(
                      oldFallback.sections,
                      oldFallbackSourcePath,
                      workspacePath,
                    ),
                  }
                : oldFallback
            try {
              currentSnapshot = await this.mergeCentralFallbackIntoProject(
                edit,
                workspacePath,
                ownerKey,
                context.projectId,
                [oldFallbackId],
                currentSnapshot,
                rebasedOldFallback,
                prevEntry.projectId ?? context.projectId,
                projectRead.sourceFilePath,
              )
            } catch (error: unknown) {
              hasUnmergedMovedFallback = true
              console.warn(
                '[WorkspaceStateService] 合并改名前的中央 fallback 到项目目录失败:',
                error,
              )
            }
          }
        }

        if (!this.stateLoadError) {
          const matchedFallbackId = candidateIds.find((id) => Boolean(edit.state.workspaces[id]))
          const pendingFallback = matchedFallbackId
            ? edit.state.workspaces[matchedFallbackId]
            : undefined
          if (pendingFallback) {
            if (context.writable) {
              try {
                currentSnapshot = await this.mergeCentralFallbackIntoProject(
                  edit,
                  workspacePath,
                  ownerKey,
                  context.projectId,
                  candidateIds,
                  currentSnapshot,
                  pendingFallback,
                  fallbackEntry?.projectId ?? null,
                  projectRead.sourceFilePath,
                )
                return {
                  snapshot: currentSnapshot,
                  storage: 'project',
                  projectId: context.projectId,
                  source: projectRead.source,
                  primaryStatus: projectRead.primaryStatus,
                  backupStatus: projectRead.backupStatus,
                }
              } catch (error: unknown) {
                console.warn('[WorkspaceStateService] 合并中央 fallback 到项目目录失败:', error)
              }
            }
            if (
              pendingFallback.updatedAt >= currentSnapshot.updatedAt ||
              hasEmbeddedConversations(currentSnapshot.sections.agentConversations)
            ) {
              try {
                if (hasEmbeddedConversations(pendingFallback.sections.agentConversations)) {
                  await this.migrateCentralEmbeddedConversations(edit, undefined, candidateIds)
                }
                if (hasEmbeddedConversations(currentSnapshot.sections.agentConversations)) {
                  await this.writeEmbeddedConversationsToDir(
                    this.getCentralConversationsDirPath(canonicalId),
                    context.projectId,
                    currentSnapshot.sections.agentConversations,
                    { allowNullProjectId: true },
                  )
                }
                let preserveSourceDir = false
                if (matchedFallbackId && matchedFallbackId !== canonicalId) {
                  const copyResult = await this.copyConversationsToDir(
                    this.getCentralConversationsDirPath(matchedFallbackId),
                    fallbackEntry?.projectId ?? context.projectId,
                    { allowNullProjectId: true },
                    this.getCentralConversationsDirPath(canonicalId),
                    context.projectId,
                    { allowNullProjectId: true },
                  )
                  preserveSourceDir = copyResult.hasSourceFailures
                }
                const latestFallback =
                  (matchedFallbackId ? edit.state.workspaces[matchedFallbackId] : undefined) ??
                  edit.state.workspaces[canonicalId] ??
                  pendingFallback
                const normalizedFallback = normalizeSnapshot(
                  latestFallback,
                  ownerKey,
                  workspacePath,
                )
                if (matchedFallbackId && matchedFallbackId !== canonicalId) {
                  edit.state.workspaces[canonicalId] = normalizedFallback
                  delete edit.state.workspaces[matchedFallbackId]

                  if (!preserveSourceDir) {
                    edit.afterCommit.push(() =>
                      rm(this.getCentralConversationsDirPath(matchedFallbackId), {
                        recursive: true,
                        force: true,
                      }),
                    )
                  }
                }
                return {
                  snapshot: normalizedFallback,
                  storage: 'fallback',
                  projectId: context.projectId,
                  source: 'fallback',
                }
              } catch (fallbackError: unknown) {
                if (!allowReadOnlyEmbeddedFallback) throw fallbackError
                console.warn(
                  '[WorkspaceStateService] 读取项目 fallback 时迁移内嵌会话失败，返回只读会话:',
                  fallbackError,
                )
                this.recordCentralEmbeddedMigrationFailures(candidateIds)
                return {
                  snapshot: normalizeSnapshot(pendingFallback, ownerKey, workspacePath),
                  storage: 'fallback',
                  projectId: context.projectId,
                  source: 'fallback',
                }
              }
            }
          }
        }

        let unmigratedEmbedded = false
        if (hasEmbeddedConversations(currentSnapshot.sections.agentConversations)) {
          const migrated = await this.migrateProjectEmbeddedConversations(
            edit,
            workspacePath,
            ownerKey,
            context.projectId,
            currentSnapshot,
            projectRead.sourceFilePath,
            allowReadOnlyEmbeddedFallback,
          )
          if (migrated.storage === 'fallback') {
            return {
              snapshot: migrated.snapshot,
              storage: 'fallback',
              projectId: context.projectId,
              source: 'fallback',
            }
          }
          currentSnapshot = migrated.snapshot
          unmigratedEmbedded = Boolean(migrated.unmigratedEmbedded)
        }

        if (!unmigratedEmbedded && !hasUnmergedMovedFallback) {
          await this.recordLocalWorkspace(
            edit,
            workspacePath,
            ownerKey,
            currentSnapshot.updatedAt,
            'project',
            context.projectId,
            diagnoseSelection,
          )
        }
        return {
          snapshot: currentSnapshot,
          storage: 'project',
          projectId: context.projectId,
          source: projectRead.source,
          primaryStatus: projectRead.primaryStatus,
          backupStatus: projectRead.backupStatus,
          ...(relocatedFromPaths.length > 0 ? { relocatedFromPaths } : {}),
        }
      }
    }
    if (!context.projectId) this.assertCentralStateAvailable()

    const normalizedOwnerKey = ownerKey || null
    const movedFallbackEntry =
      !this.stateLoadError && context.projectId
        ? Object.values(edit.state.localWorkspaces).find(
            (entry) =>
              entry.projectId === context.projectId &&
              entry.ownerKey === normalizedOwnerKey &&
              entry.workspacePath !== workspacePath &&
              Boolean(edit.state.workspaces[getWorkspaceId(entry.workspacePath, ownerKey)]),
          )
        : undefined
    const movedFallbackId = movedFallbackEntry
      ? getWorkspaceId(movedFallbackEntry.workspacePath, ownerKey)
      : undefined
    const effectiveCandidateIds =
      movedFallbackId && !candidateIds.includes(movedFallbackId)
        ? [...candidateIds, movedFallbackId]
        : candidateIds
    const matchedLegacyId = !this.stateLoadError
      ? effectiveCandidateIds.find((id) => Boolean(edit.state.workspaces[id]))
      : undefined
    const legacy = matchedLegacyId ? edit.state.workspaces[matchedLegacyId] : undefined
    if (legacy) {
      let centralMigrationFailed = false
      if (hasEmbeddedConversations(legacy.sections.agentConversations)) {
        try {
          await this.migrateCentralEmbeddedConversations(edit, undefined, effectiveCandidateIds)
        } catch (error: unknown) {
          if (!allowReadOnlyEmbeddedFallback) throw error
          centralMigrationFailed = true
          console.warn(
            '[WorkspaceStateService] 读取旧本地 fallback 时迁移中央内嵌会话失败，返回只读内嵌会话:',
            error,
          )
          this.recordCentralEmbeddedMigrationFailures(effectiveCandidateIds)
        }
      }
      const refreshedLegacy =
        (matchedLegacyId ? edit.state.workspaces[matchedLegacyId] : undefined) ??
        edit.state.workspaces[canonicalId] ??
        legacy
      const legacySourcePath = refreshedLegacy.workspacePath ?? refreshedLegacy.workspaceKey ?? null
      const baseNormalized = normalizeSnapshot(refreshedLegacy, ownerKey, workspacePath)
      const normalized =
        legacySourcePath && legacySourcePath !== workspacePath
          ? {
              ...baseNormalized,
              sections: rebaseMovedProjectSections(
                baseNormalized.sections,
                legacySourcePath,
                workspacePath,
              ),
            }
          : baseNormalized

      if (!centralMigrationFailed && context.projectId && context.writable) {
        try {
          const projectConvDir = this.getProjectConversationsDirPath(workspacePath, ownerKey)
          const sourceProjectId =
            fallbackEntry?.projectId ?? movedFallbackEntry?.projectId ?? context.projectId
          const dirsWithSourceFailures = new Set<string>()
          for (const id of effectiveCandidateIds) {
            const copyResult = await this.copyConversationsToDir(
              this.getCentralConversationsDirPath(id),
              sourceProjectId,
              { allowNullProjectId: true },
              projectConvDir,
              context.projectId,
            )
            if (copyResult.hasSourceFailures) dirsWithSourceFailures.add(id)
          }
          const snapshotToWrite =
            normalized.sections.agentConversations !== undefined
              ? {
                  ...normalized,
                  sections: {
                    ...normalized.sections,
                    agentConversations: toStoredConversationIndex(
                      normalized.sections.agentConversations,
                    ),
                  },
                }
              : normalized
          await writeProjectSnapshot(workspacePath, ownerKey, context.projectId, snapshotToWrite)
          for (const id of effectiveCandidateIds) {
            delete edit.state.workspaces[id]
          }
          await this.recordLocalWorkspace(
            edit,
            workspacePath,
            ownerKey,
            snapshotToWrite.updatedAt,
            'project',
            context.projectId,
          )

          for (const id of effectiveCandidateIds) {
            if (dirsWithSourceFailures.has(id)) continue
            edit.afterCommit.push(() =>
              rm(this.getCentralConversationsDirPath(id), { recursive: true, force: true }),
            )
          }
          return {
            snapshot: snapshotToWrite,
            storage: 'project',
            projectId: context.projectId,
            source: 'fallback',
          }
        } catch (error: unknown) {
          console.warn('[WorkspaceStateService] 项目状态迁移失败，使用 fallback:', error)
        }
      }

      if (centralMigrationFailed) {
        return {
          snapshot: normalized,
          storage: 'fallback',
          projectId: context.projectId,
          source: 'fallback',
        }
      }

      await edit.prepare()
      const dirsWithSourceFailures = new Set<string>()
      const fallbackSourceProjectId =
        fallbackEntry?.projectId ?? movedFallbackEntry?.projectId ?? context.projectId
      for (const id of effectiveCandidateIds) {
        if (id === canonicalId) continue
        const copyResult = await this.copyConversationsToDir(
          this.getCentralConversationsDirPath(id),
          fallbackSourceProjectId,
          { allowNullProjectId: true },
          this.getCentralConversationsDirPath(canonicalId),
          context.projectId,
          { allowNullProjectId: true },
        )
        if (copyResult.hasSourceFailures) dirsWithSourceFailures.add(id)
      }
      edit.state.workspaces[canonicalId] = normalized
      for (const id of effectiveCandidateIds) {
        if (id !== canonicalId) delete edit.state.workspaces[id]
      }
      await this.recordLocalWorkspace(
        edit,
        workspacePath,
        ownerKey,
        normalized.updatedAt,
        'fallback',
        context.projectId,
      )

      for (const id of effectiveCandidateIds) {
        if (id === canonicalId || dirsWithSourceFailures.has(id)) continue
        edit.afterCommit.push(() =>
          rm(this.getCentralConversationsDirPath(id), { recursive: true, force: true }),
        )
      }
      return {
        snapshot: normalized,
        storage: 'fallback',
        projectId: context.projectId,
        source: 'fallback',
      }
    }

    const empty = createEmptySnapshot(workspacePath, ownerKey)
    const storage = context.writable && context.projectId ? 'project' : 'fallback'
    await this.recordLocalWorkspace(
      edit,
      workspacePath,
      ownerKey,
      empty.updatedAt,
      storage,
      context.projectId,
    )
    return {
      snapshot: empty,
      storage,
      projectId: context.projectId,
      source: 'empty',
    }
  }

  private async migrateProjectEmbeddedConversations(
    edit: CentralEdit,
    workspacePath: string,
    ownerKey: string | null | undefined,
    projectId: string,
    snapshot: WorkspaceStateSnapshot,
    sourceFilePath: string,
    allowReadOnlyEmbeddedFallback = false,
  ): Promise<{
    snapshot: WorkspaceStateSnapshot
    storage: 'project' | 'fallback'
    unmigratedEmbedded?: boolean
  }> {
    const embedded = snapshot.sections.agentConversations as Record<string, unknown>
    const projectConvDir = this.getProjectConversationsDirPath(workspacePath, ownerKey)
    const stateFilePath = getProjectStateFilePath(workspacePath, ownerKey)
    const preSplitPath = stateFilePath.replace(/\.json$/, '.pre-split.json')

    try {
      await ensureProjectStateGitExclude(workspacePath)
      await this.writeEmbeddedConversationsToDir(projectConvDir, projectId, embedded)
      await copyFile(sourceFilePath, preSplitPath, constants.COPYFILE_EXCL).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        },
      )
      const disk = await readAllConversations(projectConvDir, projectId)
      const splitIndex = buildSplitIndexFromEmbeddedAndDisk(embedded, disk.conversations)
      const migratedSnapshot: WorkspaceStateSnapshot = {
        ...snapshot,
        sections: {
          ...snapshot.sections,
          agentConversations: splitIndex,
        },
      }
      await writeProjectSnapshot(workspacePath, ownerKey, projectId, migratedSnapshot)
      return { snapshot: migratedSnapshot, storage: 'project' }
    } catch (error: unknown) {
      console.warn('[WorkspaceStateService] 项目会话拆分迁移不可写，切换到中央 fallback:', error)
      const workspaceId = getWorkspaceId(workspacePath, ownerKey)
      try {
        await edit.prepare()
        const centralConvDir = this.getCentralConversationsDirPath(workspaceId)
        let copyIncomplete = false
        try {
          const copyResult = await this.copyConversationsToDir(
            projectConvDir,
            projectId,
            undefined,
            centralConvDir,
            projectId,
            { allowNullProjectId: true },
          )
          if (copyResult.hasSourceFailures) copyIncomplete = true
        } catch (copyError: unknown) {
          copyIncomplete = true
          console.warn(
            '[WorkspaceStateService] 迁移项目会话至中央 fallback 时复制已有拆分文件失败:',
            copyError,
          )
        }
        await this.writeEmbeddedConversationsToDir(centralConvDir, projectId, embedded, {
          allowNullProjectId: true,
        })
        const disk = await readAllConversations(centralConvDir, projectId, {
          allowNullProjectId: true,
        })
        const splitIndex = buildSplitIndexFromEmbeddedAndDisk(embedded, disk.conversations, {
          preserveMissingRequestedOrder: copyIncomplete,
        })
        const migratedSnapshot: WorkspaceStateSnapshot = {
          ...snapshot,
          sections: {
            ...snapshot.sections,
            agentConversations: splitIndex,
          },
        }
        edit.state.workspaces[workspaceId] = migratedSnapshot
        await this.recordLocalWorkspace(
          edit,
          workspacePath,
          ownerKey,
          migratedSnapshot.updatedAt,
          'fallback',
          projectId,
        )

        return { snapshot: migratedSnapshot, storage: 'fallback' }
      } catch (fallbackError: unknown) {
        if (!allowReadOnlyEmbeddedFallback) throw fallbackError
        console.warn(
          '[WorkspaceStateService] 项目内嵌会话迁移至中央 fallback 也失败，返回只读内嵌会话:',
          fallbackError,
        )
        this.recordRecoveryTrace({
          event: 'conversation-write-failed',
          outcome: 'project-embedded-migration-failed',
          workspaceKey: workspacePath,
          ownerKey,
          source: 'project-primary',
          summary: summarizeWorkspaceConversationSnapshot(embedded),
        })
        return { snapshot, storage: 'project', unmigratedEmbedded: true }
      }
    }
  }

  private async mergeCentralFallbackIntoProject(
    edit: CentralEdit,
    workspacePath: string,
    ownerKey: string | null | undefined,
    projectId: string,
    candidateIds: string[],
    projectSnapshot: WorkspaceStateSnapshot,
    centralSnapshot: WorkspaceStateSnapshot,
    fallbackProjectId: string | null,
    projectSourceFilePath?: string,
  ): Promise<WorkspaceStateSnapshot> {
    await edit.prepare()
    const projectConvDir = this.getProjectConversationsDirPath(workspacePath, ownerKey)
    if (hasEmbeddedConversations(projectSnapshot.sections.agentConversations)) {
      const embedded = projectSnapshot.sections.agentConversations
      await ensureProjectStateGitExclude(workspacePath)
      await this.writeEmbeddedConversationsToDir(projectConvDir, projectId, embedded)
      if (projectSourceFilePath) {
        const preSplitPath = getProjectStateFilePath(workspacePath, ownerKey).replace(
          /\.json$/,
          '.pre-split.json',
        )
        await copyFile(projectSourceFilePath, preSplitPath, constants.COPYFILE_EXCL).catch(
          (error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          },
        )
      }
      const disk = await readAllConversations(projectConvDir, projectId)
      projectSnapshot = {
        ...projectSnapshot,
        sections: {
          ...projectSnapshot.sections,
          agentConversations: buildSplitIndexFromEmbeddedAndDisk(embedded, disk.conversations),
        },
      }
    }

    if (hasEmbeddedConversations(centralSnapshot.sections.agentConversations)) {
      await this.migrateCentralEmbeddedConversations(edit, undefined, candidateIds)
      const refreshed = candidateIds.map((id) => edit.state.workspaces[id]).find(Boolean)
      if (refreshed) centralSnapshot = refreshed
    }

    const sourceProjectId = fallbackProjectId ?? projectId
    const dirsWithSourceFailures = new Set<string>()
    for (const id of candidateIds) {
      const copyResult = await this.copyConversationsToDir(
        this.getCentralConversationsDirPath(id),
        sourceProjectId,
        { allowNullProjectId: true },
        projectConvDir,
        projectId,
      )
      if (copyResult.hasSourceFailures) dirsWithSourceFailures.add(id)
    }

    let nextSections = { ...projectSnapshot.sections }
    if (centralSnapshot.updatedAt > projectSnapshot.updatedAt) {
      for (const [secName, secVal] of Object.entries(centralSnapshot.sections)) {
        if (secName !== 'agentConversations') nextSections[secName] = secVal
      }
    }

    const projectConvSection = projectSnapshot.sections.agentConversations
    const centralConvSection = centralSnapshot.sections.agentConversations
    if (projectConvSection !== undefined || centralConvSection !== undefined) {
      const pIdx = isPlainObject(projectConvSection)
        ? toStoredConversationIndex(projectConvSection)
        : undefined
      const cIdx = isPlainObject(centralConvSection)
        ? toStoredConversationIndex(centralConvSection)
        : undefined
      const combinedOrder = normalizeStringOrder([
        ...(pIdx?.conversationOrder ?? []),
        ...(cIdx?.conversationOrder ?? []),
      ])
      const disk = await readAllConversations(projectConvDir, projectId)
      const seen = new Set(combinedOrder.filter((id) => Object.hasOwn(disk.conversations, id)))
      const finalOrder = [
        ...combinedOrder.filter((id) => seen.has(id)),
        ...sortConversationIdsByCreatedAt(
          Object.keys(disk.conversations).filter((id) => !seen.has(id)),
          disk.conversations,
        ),
      ]
      const schemaVersion = cIdx?.schemaVersion ?? pIdx?.schemaVersion
      const activeConversationId =
        centralSnapshot.updatedAt >= projectSnapshot.updatedAt
          ? (cIdx?.activeConversationId ?? pIdx?.activeConversationId ?? finalOrder[0] ?? null)
          : (pIdx?.activeConversationId ?? cIdx?.activeConversationId ?? finalOrder[0] ?? null)
      nextSections = {
        ...nextSections,
        agentConversations: {
          ...(schemaVersion !== undefined ? { schemaVersion } : {}),
          storage: 'split',
          conversations: {},
          conversationOrder: finalOrder,
          activeConversationId,
        } satisfies StoredConversationIndex,
      }
    }

    const mergedSnapshot: WorkspaceStateSnapshot = {
      ...projectSnapshot,
      updatedAt: Math.max(projectSnapshot.updatedAt, centralSnapshot.updatedAt),
      sections: nextSections,
    }
    await writeProjectSnapshot(workspacePath, ownerKey, projectId, mergedSnapshot)
    for (const id of candidateIds) {
      delete edit.state.workspaces[id]
    }
    await this.recordLocalWorkspace(
      edit,
      workspacePath,
      ownerKey,
      mergedSnapshot.updatedAt,
      'project',
      projectId,
    )

    for (const id of candidateIds) {
      if (dirsWithSourceFailures.has(id)) continue
      edit.afterCommit.push(() =>
        rm(this.getCentralConversationsDirPath(id), { recursive: true, force: true }),
      )
    }
    return mergedSnapshot
  }

  private async persistLocalSnapshot(
    edit: CentralEdit,
    workspacePath: string,
    ownerKey: string | null | undefined,
    snapshot: WorkspaceStateSnapshot,
    previousStorage?: 'project' | 'fallback',
  ): Promise<'project-primary' | 'fallback'> {
    const context = await this.ensureProjectContext(workspacePath, edit)
    const workspaceId = getWorkspaceId(workspacePath, ownerKey)

    if (context.projectId && context.writable) {
      try {
        await writeProjectSnapshot(workspacePath, ownerKey, context.projectId, snapshot)
        return 'project-primary'
      } catch (error: unknown) {
        console.warn('[WorkspaceStateService] 项目目录不可写，切换到全局 fallback:', error)
      }
    }

    await edit.prepare()
    if (previousStorage === 'project' && snapshot.sections.agentConversations !== undefined) {
      await this.copyConversationsToDir(
        this.getProjectConversationsDirPath(workspacePath, ownerKey),
        context.projectId,
        undefined,
        this.getCentralConversationsDirPath(workspaceId),
        context.projectId,
        { allowNullProjectId: true },
      ).catch((copyError: unknown) => {
        console.warn(
          '[WorkspaceStateService] 持久化项目状态切换到全局 fallback 时复制会话失败:',
          copyError,
        )
      })
    }
    edit.state.workspaces[workspaceId] = snapshot
    await this.recordLocalWorkspace(
      edit,
      workspacePath,
      ownerKey,
      snapshot.updatedAt,
      'fallback',
      context.projectId,
    )

    return 'fallback'
  }

  private recordSnapshotSelection(
    snapshot: WorkspaceStateSnapshot,
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    source: WorkspaceRecoveryTraceEntry['source'],
  ): void {
    this.recordRecoveryTrace({
      event: 'snapshot-selected',
      outcome: snapshot.sections.agentConversations
        ? 'with-conversations'
        : 'without-conversations',
      workspaceKey,
      ownerKey,
      source,
      summary: summarizeWorkspaceConversationSnapshot(snapshot.sections.agentConversations),
    })
  }

  private recordPartialConversationWrite(
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    previousIndex: StoredConversationIndex | undefined,
    previousConversations: Record<string, Record<string, unknown>>,
    nextIndex: StoredConversationIndex,
    nextConversations: Record<string, Record<string, unknown>>,
    source: WorkspaceRecoveryTraceEntry['source'],
    deletedConversation = false,
  ): void {
    const previousView = previousIndex
      ? {
          conversationOrder: previousIndex.conversationOrder,
          activeConversationId: previousIndex.activeConversationId,
          conversations: previousConversations,
        }
      : undefined
    const nextView = {
      conversationOrder: nextIndex.conversationOrder,
      activeConversationId: nextIndex.activeConversationId,
      conversations: nextConversations,
    }
    // Most streaming writes produce no trace. Measure serialized sizes only
    // for the checkpoints we actually emit.
    const previousSummary = summarizeWorkspaceConversationSnapshot(previousView, false)
    const summary = summarizeWorkspaceConversationSnapshot(nextView, false)
    const regressed =
      deletedConversation ||
      summary.storedConversationCount < previousSummary.storedConversationCount ||
      summary.messageCount < previousSummary.messageCount ||
      summary.textCharacterCount < previousSummary.textCharacterCount
    const structuralChange =
      summary.storedConversationCount !== previousSummary.storedConversationCount ||
      summary.orderedConversationCount !== previousSummary.orderedConversationCount ||
      summary.archivedConversationCount !== previousSummary.archivedConversationCount ||
      summary.sessionBackedConversationCount !== previousSummary.sessionBackedConversationCount ||
      summary.messageCount !== previousSummary.messageCount ||
      summary.streamingMessageCount !== previousSummary.streamingMessageCount ||
      summary.activeConversationPresent !== previousSummary.activeConversationPresent
    const crossedTextCheckpoint =
      Math.floor(summary.textCharacterCount / 4_096) !==
      Math.floor(previousSummary.textCharacterCount / 4_096)
    if (!regressed && !structuralChange && !crossedTextCheckpoint) return
    summary.serializedCharacterCount = bodyChars(nextView)
    previousSummary.serializedCharacterCount = bodyChars(previousView)
    this.recordRecoveryTrace({
      event: regressed ? 'conversation-write-regression' : 'conversation-write',
      outcome: regressed
        ? 'persisted-smaller-snapshot'
        : source === 'fallback'
          ? 'persisted-fallback'
          : 'persisted',
      workspaceKey,
      ownerKey,
      source,
      summary,
      previousSummary,
    })
  }

  private recordConversationWriteFailure(
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    section: string,
    value: unknown,
  ): void {
    if (section !== 'agentConversations') return
    this.recordRecoveryTrace({
      event: 'conversation-write-failed',
      outcome: 'persistence-error',
      workspaceKey,
      ownerKey,
      summary: summarizeWorkspaceConversationSnapshot(value),
    })
  }

  private recordRecoveryTrace(input: {
    event: WorkspaceRecoveryTraceEvent
    outcome: string
    workspaceKey?: string | null
    ownerKey?: string | null
    source?: WorkspaceRecoveryTraceEntry['source']
    summary?: WorkspaceRecoveryTraceEntry['summary']
    previousSummary?: WorkspaceRecoveryTraceEntry['previousSummary']
    primaryStatus?: WorkspaceRecoveryTraceEntry['primaryStatus']
    backupStatus?: WorkspaceRecoveryTraceEntry['backupStatus']
  }): void {
    // Recording schedules writes to both the recovery log and its document copy.
    if (this.centralReadOnly) return
    const trace: WorkspaceRecoveryTraceInput = {
      event: input.event,
      outcome: input.outcome,
      workspaceRef: createWorkspaceRecoveryRef(input.workspaceKey),
      ownerRef: createWorkspaceRecoveryRef(input.ownerKey),
      source: input.source ?? null,
      summary: input.summary ?? null,
      previousSummary: input.previousSummary ?? null,
      primaryStatus: input.primaryStatus ?? null,
      backupStatus: input.backupStatus ?? null,
    }
    this.recoveryDiagnostics.record(trace)
  }

  private withSection(
    current: WorkspaceStateSnapshot,
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    section: string,
    value: unknown,
  ): WorkspaceStateSnapshot {
    return {
      ...current,
      workspaceId: getWorkspaceId(workspaceKey, ownerKey),
      ownerKey: ownerKey || null,
      workspaceKey: workspaceKey || null,
      workspacePath: workspaceKey || null,
      updatedAt: Date.now(),
      sections: {
        ...current.sections,
        [section]: value,
      },
    }
  }

  private protectSectionValue(
    current: WorkspaceStateSnapshot,
    section: string,
    value: unknown,
  ): unknown {
    if (section === 'browserTabs') {
      return protectLegacyBrowserBookmarks(current.sections.browserTabs, value)
    }
    return value
  }

  private async resolveLocalWorkspacePath(workspacePath: string): Promise<string> {
    if (!isAbsolute(workspacePath)) throw new Error('工作区路径必须是绝对路径')
    const resolvedPath = await realpath(workspacePath)
    if (isMacPackagePath(workspacePath) || isMacPackagePath(resolvedPath))
      throw Error(packageOpenError)
    if (
      resolvedPath !== workspacePath &&
      (this.roots.has(workspacePath) ||
        Object.values(this.state.localWorkspaces).some(
          (row) => row.workspacePath === workspacePath,
        ))
    )
      throw Error('已登记的项目目录指向已变化，已保留原记录')
    const homePath = await realpath(app.getPath('home'))
    this.assertProjectPath(resolvedPath, homePath)
    if (resolvedPath !== homePath && !resolvedPath.startsWith(`${homePath}${sep}`)) {
      throw new Error('工作区路径不在用户主目录下')
    }
    const info = await stat(resolvedPath)
    if (!info.isDirectory()) throw new Error('工作区路径不是目录')
    return resolvedPath
  }

  // A path can outlive its directory. An already issued grant must never follow
  // a replacement directory or a changed manifest, even after a switch away.
  private readonly roots = new Map<string, { disk: string; projectId: string | null }>()

  async assertWorkspaceOrigin(root: string): Promise<void> {
    const bound = this.roots.get(root)
    const registered = bound
      ? []
      : Object.values(this.state.localWorkspaces).filter((row) => row.workspacePath === root)
    if (!bound && !registered.length) return
    const disk = workspaceDirectoryIdentity(root)
    if (
      !disk ||
      (bound
        ? bound.disk !== disk
        : registered.some((row) => row.directoryIdentity && row.directoryIdentity !== disk))
    )
      throw Error('项目目录已被替换或不可用，已拒绝原操作')
    const expected = bound?.projectId ?? registered.find((row) => row.projectId)?.projectId
    if (!expected) return
    const result = await readProjectManifestFile(
      join(root, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
    )
    if (result.status !== 'ok' || result.value.projectId !== expected)
      throw Error('项目身份已变化或暂不可读，已拒绝原操作')
  }

  private assertProjectPath(path: string, home: string) {
    const parent = join(home, '.cclink-worktrees')
    if (path === parent || path.startsWith(parent + sep))
      throw Error('会话独立目录不能初始化为项目')
  }

  private async ensureProjectContext(
    workspacePath: string,
    edit?: CentralEdit,
  ): Promise<ProjectContext> {
    const resolvedPath = await realpath(workspacePath)
    this.assertProjectPath(resolvedPath, await realpath(app.getPath('home')))
    const disk = workspaceDirectoryIdentity(workspacePath)
    const previous = this.roots.get(workspacePath)
    if (!disk || (previous && previous.disk !== disk))
      throw Error('项目目录已被替换或不可用，已保留原记录')
    // Startup lookups and owner-specific snapshots can both create the same manifest.
    // Keep the original directory binding while waiting, then recheck before any write.
    return this.enqueueWorkspaceMutation(`identity:${resolvedPath}`, async () => {
      if (workspaceDirectoryIdentity(workspacePath) !== disk)
        throw Error('项目目录已被替换或不可用，已保留原记录')
      const context = await this.resolveProjectContext(workspacePath, edit)
      const bound = this.roots.get(workspacePath)
      if (
        workspaceDirectoryIdentity(workspacePath) !== disk ||
        (bound &&
          (bound.disk !== disk || (bound.projectId && bound.projectId !== context.projectId)))
      )
        throw Error('项目身份已变化，已保留原记录')
      this.roots.set(workspacePath, { disk, projectId: context.projectId })
      const memory = this.state.fixedSpaces?.memory
      if (memory?.workspacePath === workspacePath) {
        if (context.projectId !== memory.projectId) throw Error('记忆空间身份已变化')
        return { ...context, writable: false, centralOnly: true }
      }
      return context
    })
  }

  private async resolveProjectContext(
    workspacePath: string,
    edit?: CentralEdit,
  ): Promise<ProjectContext> {
    const manifestPath = join(workspacePath, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE)
    const manifestResult = await readProjectManifest(manifestPath, !this.centralReadOnly)
    let manifest = manifestResult.status === 'ok' ? manifestResult.value : null

    if (!manifest) {
      if (manifestResult.status === 'unavailable') {
        if (
          this.roots.get(workspacePath)?.projectId ||
          Object.values(this.state.localWorkspaces).some(
            (entry) => entry.workspacePath === workspacePath && entry.projectId,
          )
        )
          throw Error('已登记的项目身份暂不可读，已保留原记录')
        return { workspacePath, projectId: null, writable: false }
      }

      const recoveredProjectId = await this.recoverProjectIdFromStateFiles(workspacePath)
      if (recoveredProjectId) {
        manifest = {
          version: PROJECT_FILE_VERSION,
          projectId: recoveredProjectId,
          createdAt: Date.now(),
        }
        // A recovered manifest can itself belong to a copy. Check the
        // original path before repairing or using any of its state.
        if (!(await this.findExistingProjectIdConflict(recoveredProjectId, workspacePath))) {
          if (this.centralReadOnly)
            return { workspacePath, projectId: manifest.projectId, writable: false }
          try {
            await writeProjectManifest(manifestPath, manifest, false)
            return { workspacePath, projectId: manifest.projectId, writable: true }
          } catch {
            return { workspacePath, projectId: manifest.projectId, writable: false }
          }
        }
      }

      if (!manifest && manifestResult.status === 'invalid') {
        throw new Error('项目身份文件损坏，且无法从项目状态中恢复')
      }

      if (!manifest) {
        if (this.roots.get(workspacePath)?.projectId)
          throw Error('原项目身份文件缺失，已保留原记录')
        if (this.centralReadOnly) return { workspacePath, projectId: null, writable: false }
        await edit?.prepare()
        manifest = {
          version: PROJECT_FILE_VERSION,
          projectId: randomUUID(),
          createdAt: Date.now(),
        }
        try {
          await writeProjectManifest(manifestPath, manifest)
          return { workspacePath, projectId: manifest.projectId, writable: true }
        } catch {
          return { workspacePath, projectId: null, writable: false }
        }
      }
    }

    const conflictingPath = await this.findExistingProjectIdConflict(
      manifest.projectId,
      workspacePath,
    )
    if (conflictingPath) {
      if (this.centralReadOnly) throw Error('空间身份冲突，已暂停写回')
      await edit?.prepare()
      const forkedManifest: ProjectManifest = {
        version: PROJECT_FILE_VERSION,
        projectId: randomUUID(),
        createdAt: Date.now(),
        forkedFromProjectId: manifest.projectId,
      }
      try {
        await writeProjectManifest(manifestPath, forkedManifest)
        return {
          workspacePath,
          projectId: forkedManifest.projectId,
          writable: true,
          ignoredProjectId: manifest.projectId,
        }
      } catch {
        return { workspacePath, projectId: null, writable: false }
      }
    }

    return {
      workspacePath,
      projectId: manifest.projectId,
      writable: !this.centralReadOnly,
      ignoredProjectId: manifest.forkedFromProjectId,
    }
  }

  private async recoverProjectIdFromStateFiles(workspacePath: string): Promise<string | null> {
    const stateDir = join(workspacePath, PROJECT_METADATA_DIR, PROJECT_STATE_DIR)
    let entries
    try {
      entries = await readdir(stateDir, { withFileTypes: true })
    } catch (error: unknown) {
      if (isMissingFileError(error)) return null
      throw error
    }

    const projectIds = new Set<string>()
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const fileName = entry.name
      if (fileName.endsWith('.pre-split.json')) continue
      if (!fileName.endsWith('.json') && !fileName.endsWith('.json.bak')) continue
      const result = await readProjectStateFile(join(stateDir, fileName))
      if (result.status === 'ok') projectIds.add(result.value.projectId)
      if (result.status === 'unavailable') throw Error('项目状态暂不可读，已暂停身份恢复')
    }
    if (projectIds.size > 1) throw Error('项目状态存在多个身份，已保留原件')
    return projectIds.size === 1 ? Array.from(projectIds)[0] : null
  }

  private async findExistingProjectIdConflict(
    projectId: string,
    workspacePath: string,
  ): Promise<string | null> {
    const candidates = Object.values(this.state.localWorkspaces).filter(
      (entry) => entry.projectId === projectId && entry.workspacePath !== workspacePath,
    )
    for (const candidate of candidates) {
      try {
        const candidatePath = await realpath(candidate.workspacePath)
        const info = await stat(candidatePath)
        if (!info.isDirectory() || candidatePath === workspacePath) continue
        // A folder recreated at the old path without this identity is not a copy.
        const manifest = await readProjectManifestFile(
          join(candidatePath, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
        )
        if (
          manifest.status === 'missing' ||
          (manifest.status === 'ok' && manifest.value.projectId !== projectId)
        )
          continue
        return candidatePath
      } catch (error) {
        if (!isMissingFileError(error)) throw Error('原项目暂不可读，无法确认目录是否已移动')
      }
    }
    return null
  }

  private async readProjectSnapshotWithSource(
    workspacePath: string,
    ownerKey: string | null | undefined,
    context: ProjectContext,
    diagnoseSelection: boolean,
    indexOnly = false,
  ): Promise<ProjectSnapshotRead | null> {
    const stateFilePath = getProjectStateFilePath(workspacePath, ownerKey)
    const primary = await readProjectStateFile(stateFilePath)
    const backup = await readProjectStateFile(`${stateFilePath}.bak`)
    if (primary.status === 'unavailable') throw Error('项目状态暂不可读，已保留原件')
    const candidates = [primary, backup]

    const matchingIndex = candidates.findIndex(
      (candidate) =>
        candidate.status === 'ok' &&
        candidate.value.projectId === context.projectId &&
        (candidate.value.snapshot.ownerKey || null) === (ownerKey || null),
    )
    const matching = matchingIndex >= 0 ? candidates[matchingIndex] : null
    if (matching?.status === 'ok') {
      return {
        snapshot: matching.value.snapshot,
        sourceFilePath: matchingIndex === 0 ? stateFilePath : `${stateFilePath}.bak`,
        source: matchingIndex === 0 ? 'project-primary' : 'project-backup',
        primaryStatus: primary.status,
        backupStatus: backup.status,
      }
    }
    // An unverified index proves no ownership. A lookup must not write recovery diagnostics.
    if (indexOnly) return null
    const inherited = candidates.some(
      (candidate) =>
        candidate.status === 'ok' && candidate.value.projectId === context.ignoredProjectId,
    )
    if (inherited) {
      if (!diagnoseSelection) return null
      this.recordRecoveryTrace({
        event: 'snapshot-missing',
        outcome: 'ignored-inherited-project-state',
        workspaceKey: workspacePath,
        ownerKey,
        source: 'empty',
        primaryStatus: primary.status,
        backupStatus: backup.status,
      })
      return null
    }
    if (candidates.some((candidate) => candidate.status === 'ok')) {
      this.recordRecoveryTrace({
        event: 'snapshot-missing',
        outcome: 'project-state-identity-mismatch',
        workspaceKey: workspacePath,
        ownerKey,
        source: 'empty',
        primaryStatus: primary.status,
        backupStatus: backup.status,
      })
      throw new Error('项目状态身份与项目清单不匹配')
    }

    if (candidates.every((candidate) => candidate.status === 'missing')) {
      if (!diagnoseSelection) return null
      this.recordRecoveryTrace({
        event: 'snapshot-missing',
        outcome: 'project-primary-and-backup-missing',
        workspaceKey: workspacePath,
        ownerKey,
        source: 'empty',
        primaryStatus: primary.status,
        backupStatus: backup.status,
      })
      return null
    }
    const error = candidates.find(
      (
        candidate,
      ): candidate is Extract<
        FileReadResult<ProjectWorkspaceStateFile>,
        { status: 'invalid' | 'unavailable' }
      > => candidate.status === 'invalid' || candidate.status === 'unavailable',
    )
    this.recordRecoveryTrace({
      event: 'snapshot-missing',
      outcome: 'project-primary-and-backup-unreadable',
      workspaceKey: workspacePath,
      ownerKey,
      source: 'empty',
      primaryStatus: primary.status,
      backupStatus: backup.status,
    })
    throw new Error('项目状态及备份均不可读取', { cause: error?.error })
  }

  private async recordLocalWorkspace(
    edit: CentralEdit,
    workspacePath: string,
    ownerKey: string | null | undefined,
    updatedAt: number,
    storage: 'project' | 'fallback',
    projectId: string | null,
    refreshTimestamp = true,
  ) {
    if (this.stateLoadError && storage === 'project') return
    const normalizedOwnerKey = ownerKey || null
    let changed = false

    if (projectId) {
      for (const [id, entry] of Object.entries(edit.state.localWorkspaces)) {
        if (
          entry.projectId === projectId &&
          entry.ownerKey === normalizedOwnerKey &&
          entry.workspacePath !== workspacePath
        ) {
          delete edit.state.localWorkspaces[id]
          changed = true
        }
      }
    }

    const id = getWorkspaceId(workspacePath, ownerKey)
    const previous = edit.state.localWorkspaces[id]
    const next: WorkspaceStateIndexEntry = {
      workspaceKey: workspacePath,
      workspacePath,
      ownerKey: normalizedOwnerKey,
      updatedAt,
      storage,
      projectId,
      directoryIdentity:
        this.roots.get(workspacePath)?.disk ?? workspaceDirectoryIdentity(workspacePath),
    }
    const structuralChange =
      !previous ||
      previous.workspaceKey !== next.workspaceKey ||
      previous.workspacePath !== next.workspacePath ||
      previous.ownerKey !== next.ownerKey ||
      previous.storage !== next.storage ||
      previous.directoryIdentity !== next.directoryIdentity ||
      previous.projectId !== next.projectId
    const shouldPersistTouch =
      !previous || Math.abs(next.updatedAt - previous.updatedAt) >= INDEX_TOUCH_INTERVAL_MS
    // Refresh recency on opening a project, never on every keystroke in a registered one.
    if (changed || structuralChange || (refreshTimestamp && shouldPersistTouch)) {
      await edit.prepare()
      edit.state.localWorkspaces[id] = next
    }
  }

  private enqueueWorkspaceEdit<T>(key: string, change: (edit: CentralEdit) => Promise<T>) {
    return this.enqueueWorkspaceMutation(key, () => this.commitCentralChange(change))
  }

  private enqueueLocalEdit<T>(
    path: string,
    ownerKey: string | null | undefined,
    legacyKey: string,
    change: (edit: CentralEdit) => Promise<T>,
  ) {
    return this.enqueueWorkspaceMutation(projectQueueKey(path, ownerKey), () =>
      this.editLocalWorkspace(path, ownerKey, legacyKey, change),
    )
  }

  /** The project folder is the only store: registered, no fallback waiting to merge. */
  private isProjectStored(path: string, ownerKey: string | null | undefined, legacyKey: string) {
    if (this.stateLoadError || this.centralReadOnly) return false
    const row = this.state.localWorkspaces[getWorkspaceId(path, ownerKey)]
    return (
      row?.storage === 'project' &&
      !!row.projectId &&
      row.workspacePath === path &&
      this.state.fixedSpaces?.memory?.workspacePath !== path &&
      !getCandidateCentralWorkspaceIds(path, ownerKey, legacyKey).some(
        (id) => this.state.workspaces[id],
      )
    )
  }

  /**
   * Call inside the workspace queue, which orders everything touching this project's files.
   * A slow project must not hold saveQueue, or every other project waits for its disk.
   * An attempt that turns out to need the central file is dropped at prepare(), before it
   * changes any central state, and runs again from the start under saveQueue. A project
   * write already made stays, so change must give the same result when it runs on top of it.
   */
  private async editLocalWorkspace<T>(
    path: string,
    ownerKey: string | null | undefined,
    legacyKey: string,
    change: (edit: CentralEdit) => Promise<T>,
  ): Promise<T> {
    if (!this.exclusiveChanges && this.isProjectStored(path, ownerKey, legacyKey)) {
      let needsCentral = false
      const attempt = change({
        state: this.copyCentralState(),
        afterCommit: [],
        prepare: async () => {
          needsCentral = true
          throw new CentralEditRequiredError('需要更新中央索引')
        },
      })
      this.projectEdits.add(attempt)
      try {
        const result = await attempt
        // A degraded read may have caught the signal. Never return its result.
        if (!needsCentral) return result
      } catch (error) {
        if (!needsCentral) throw error
      } finally {
        this.projectEdits.delete(attempt)
      }
    }
    return this.commitCentralChange(change)
  }

  /** Changes that can bind or initialize any folder. Running project work settles first and
   * later project work queues behind, so none of it sees the binding change halfway. */
  private commitExclusiveChange<T>(change: (edit: CentralEdit) => Promise<T>): Promise<T> {
    this.exclusiveChanges++
    return this.commitCentralChange(async (edit) => {
      await Promise.allSettled(this.projectEdits)
      return change(edit)
    }).finally(() => {
      this.exclusiveChanges--
    })
  }

  private copyCentralState(): WorkspaceStateFile {
    return {
      ...this.state,
      workspaces: { ...this.state.workspaces },
      localWorkspaces: { ...this.state.localWorkspaces },
      localExternalTabs: this.state.localExternalTabs && { ...this.state.localExternalTabs },
    }
  }

  private enqueueWorkspaceMutation<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.workspaceQueues.get(key)
    const next = (previous ? previous.catch(() => {}) : Promise.resolve()).then(task)
    this.workspaceQueues.set(key, next)
    const clearQueue = (): void => {
      if (this.workspaceQueues.get(key) === next) this.workspaceQueues.delete(key)
    }
    void next.then(clearQueue, clearQueue)
    return next
  }

  private trackOperation<T>(operation: Promise<T>): Promise<T> {
    this.pendingOperations.add(operation)
    const clearOperation = (): void => {
      this.pendingOperations.delete(operation)
    }
    void operation.then(clearOperation, clearOperation)
    return operation
  }

  private get centralReadOnly(): boolean {
    return this.state.version > CURRENT_FILE_VERSION || !!this.centralWriteError
  }

  // A delta runs once against the latest committed partitions. prepare is lazy:
  // unchanged projections never read the central file. The whole change holds saveQueue,
  // so project-only work goes through editLocalWorkspace instead.
  private commitCentralChange<T>(change: (edit: CentralEdit) => Promise<T>): Promise<T> {
    let writing = false
    const operation = this.saveQueue
      .catch(() => {})
      .then(async () => {
        const state = this.copyCentralState()
        let source: Buffer | null | undefined
        const edit: CentralEdit = {
          state,
          afterCommit: [],
          prepare: async () => {
            this.assertCentralStateWritable()
            if (source === undefined) {
              try {
                source = await readCentralWriteSource(this.stateFilePath)
              } catch (error) {
                if (error instanceof FutureWorkspaceStateError) this.centralWriteError = error
                throw error
              }
            }
          },
        }
        const result = await change(edit)
        if (source !== undefined) {
          writing = true
          await writeStateFile(this.stateFilePath, state, source)
          writing = false
          const before = this.openLocalProjects()
          this.state = state
          this.publishProjects(before)
          for (const finish of edit.afterCommit) await finish()
        }
        return result
      })
    // Only a failed disk commit belongs to flush. Validation errors go to their caller.
    this.saveQueue = operation.then(
      () => {},
      (error) => {
        if (writing) throw error
      },
    )
    void this.saveQueue.catch(() => {})
    return operation
  }

  private assertCentralStateAvailable(): void {
    if (this.stateLoadError) throw this.stateLoadError
  }

  private assertCentralStateWritable() {
    this.assertCentralStateAvailable()
    assertSupportedVersion(this.state.version)
    if (this.centralWriteError) throw this.centralWriteError
  }
}

function withAssembledConversations(
  snapshot: WorkspaceStateSnapshot,
  assembled: AssembledConversationSection | undefined,
): WorkspaceStateSnapshot {
  if (assembled !== undefined) {
    return {
      ...snapshot,
      sections: {
        ...snapshot.sections,
        agentConversations: assembled,
      },
    }
  }
  if (!Object.prototype.hasOwnProperty.call(snapshot.sections, 'agentConversations')) {
    return snapshot
  }
  const sections = { ...snapshot.sections }
  delete sections.agentConversations
  return { ...snapshot, sections }
}

/** Content-free evidence for a slow project return: which kinds of files were read again and why. */
function reportSlowConversationReread(
  known: [string, string][],
  reused: string[],
  ids: string[],
  elapsedMs: number,
) {
  if (elapsedMs < 200) return
  const hinted = new Set(known.map(([id]) => id))
  const kept = new Set(reused)
  const counts: Record<string, number> = {}
  for (const id of ids) {
    if (kept.has(id)) continue
    const kind = isOwnerConversationId(id)
      ? 'legacy'
      : id.startsWith('agent-default')
        ? 'default'
        : 'normal'
    const key = kind + (hinted.has(id) ? ':changed' : ':no-hint')
    counts[key] = (counts[key] ?? 0) + 1
  }
  console.info('[WorkspaceSnapshot] 历史读取较慢', {
    elapsedMs: Math.round(elapsedMs),
    reused: reused.length,
    reread: counts,
  })
}

function snapshotWithPartialConversations(
  indexSnapshot: WorkspaceStateSnapshot,
  index: StoredConversationIndex,
  conversations: Record<string, Record<string, unknown>>,
): WorkspaceStateSnapshot {
  return {
    ...indexSnapshot,
    sections: {
      ...indexSnapshot.sections,
      agentConversations: {
        ...index,
        conversations,
      },
    },
  }
}

function protectLegacyBrowserBookmarks(currentValue: unknown, nextValue: unknown): unknown {
  if (!currentValue || typeof currentValue !== 'object') return nextValue
  const legacyBookmarks = (currentValue as { bookmarks?: unknown }).bookmarks
  if (!Array.isArray(legacyBookmarks) || legacyBookmarks.length === 0) return nextValue
  if (!nextValue || typeof nextValue !== 'object' || Array.isArray(nextValue)) return currentValue
  const next = nextValue as Record<string, unknown>
  if (Array.isArray(next.bookmarks)) return nextValue
  return { ...next, bookmarks: structuredClone(legacyBookmarks) }
}

function removeLegacyBrowserBookmarks(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  if (!Object.prototype.hasOwnProperty.call(value, 'bookmarks')) return value
  const next = { ...(value as Record<string, unknown>) }
  delete next.bookmarks
  return next
}

/** Read-only count of dated diary Markdown under YYYY/MM (including merged MM-MM months). */
async function scanDiaryEntries(
  base: string,
): Promise<{ latestFile: string | null; diaryCount: number }> {
  const subdirs = async (parent: string, pattern: RegExp): Promise<string[]> =>
    (await readdir(parent, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && pattern.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse()
  let latestFile: string | null = null
  let diaryCount = 0
  for (const year of await subdirs(base, diaryYearFolder)) {
    for (const month of await subdirs(join(base, year), diaryMonthFolder)) {
      const names = (await readdir(join(base, year, month), { withFileTypes: true }))
        .filter((e) => e.isFile() && diaryEntryName.test(e.name))
        .map((e) => e.name)
        .sort()
      diaryCount += names.length
      if (names.length && !latestFile) latestFile = [year, month, names[names.length - 1]].join('/')
    }
  }
  return { latestFile, diaryCount }
}

/** Regular files under a history folder, relative paths; hidden entries and links are skipped. */
async function listImportFiles(base: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) await walk(join(dir, entry.name), rel)
      else if (entry.isFile()) out.push(rel)
      if (out.length > 20000) throw Error('历史目录文件超过 20000 个，请选择更具体的日记目录')
    }
  }
  await walk(base, '')
  return out.sort()
}
