import { diaryYearFolder, diaryMonthFolder, diaryEntryName } from './diary-entry-path'
import { machineBrowseGuard } from '../fs/machine-browse'
import {
  hasDirtyLocalFile,
  mergeLocalSections,
  repartitionNested,
  splitLocalSection,
  type LocalExternalTabs,
} from './local-external-tabs'
import { preserveWorkspaceRecoveryCopy } from './workspace-recovery-copy'
import { workspaceDirectoryIdentity } from './workspace-output'
import { fixedSpaceRefs, isFixedSpacePath, type FixedSpaceRole } from '../../shared/fixed-spaces'
import { bodyChars, ConversationText, decodePart } from './conversation-json-file'
import { AppChoice } from '../personal-app/personal-project'
import { studioHomeFile, studioHomeRules } from '../../shared/studio-home'
import { isMacPackagePath, packageOpenError } from '../../shared/local-open'
import { imageInventory, readHubImage } from './project-hub-image'
import { readHubOverview, readHubBinding } from './project-hub'
import { hubCliTransport, readGithubCliBoard } from './project-hub-cli'
import { HubJournal, journalMessage } from './hub-journal'
import {
  standaloneJournal,
  type JournalCommand,
  type JournalResult,
} from '../../shared/hub-journal'
import { githubTransport, HubReadError, readGithubBoard } from './project-hub-github'
import { readHubCache, writeHubCache } from './project-hub-cache'
import {
  hubRepo,
  offlineHubSnapshot,
  type HubOverview,
  type HubAction,
  type HubImageInput,
} from '../../shared/project-hub'
import { readBrief, writeBrief } from './workspace-brief-files'
import { PROJECT_SYNC_SECTION } from '../../shared/git/project-sync'
import { updateCclinkStudioExcludeBlock } from '../git/cclink-studio-path-policy'
import { isProjectSyncRepository } from '../git/project-sync-scope'
import {
  workspaceBriefPath,
  type WorkspaceBriefSnapshot,
  type SaveBrief,
} from '../../shared/workspace-brief'
import { isOwnerConversationId, parseOwnerConversation } from '../../shared/owner/profile'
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
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'fs/promises'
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
  DiaryImportPreview,
  DiaryImportResult,
  FixedSpaceRef,
  FixedSpaces,
  CompanySpaceCandidate,
  ConnectCompanySpaceInput,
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
  readAllConversations,
  readConversationBody,
  writeConversationBody,
  type ReadAllConversationsResult,
  type ReadConversationOptions,
} from './conversation-body-store'

interface WorkspaceStateIndexEntry extends WorkspaceStateLocalWorkspaceSummary {
  directoryIdentity?: string
  storage: 'project' | 'fallback'
  projectId: string | null
}

interface WorkspaceStateFile {
  /** Keyed by the same owner + workspace ID as the central index. */
  localExternalTabs?: Record<string, LocalExternalTabs>
  version: number
  fixedSpaces?: FixedSpaces
  /** 全局/非本地状态，以及只读项目的 fallback。 */
  workspaces: Record<string, WorkspaceStateSnapshot>
  /** 本地项目只保留定位索引，不保存项目现场。 */
  localWorkspaces: Record<string, WorkspaceStateIndexEntry>
}

interface ProjectManifest {
  version: 1
  projectId: string
  createdAt: number
  forkedFromProjectId?: string
}

interface ProjectWorkspaceStateFile {
  version: 1
  projectId: string
  snapshot: WorkspaceStateSnapshot
}

interface ProjectContext {
  workspacePath: string
  projectId: string | null
  writable: boolean
  ignoredProjectId?: string
}

type FileReadResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'missing' }
  | { status: 'invalid'; error: unknown }
  | { status: 'unavailable'; error: unknown }

const CURRENT_FILE_VERSION = 2
const PROJECT_FILE_VERSION = 1
const GLOBAL_WORKSPACE_ID = 'global'
const PROJECT_METADATA_DIR = '.cclink-studio'
const PROJECT_MANIFEST_FILE = 'project.json'
const PROJECT_STATE_DIR = 'state'
const WORKSPACE_CONVERSATIONS_DIR = 'workspace-conversations'
const INDEX_TOUCH_INTERVAL_MS = 5_000

// Main-only mutation. IPC values cannot select this operation.
const reconcileOwnerSessions = Symbol('reconcileOwnerSessions')

interface ConversationSnapshotShape {
  schemaVersion?: unknown
  storage?: unknown
  conversations?: Record<string, unknown>
  conversationOrder?: unknown
  activeConversationId?: unknown
}

interface StoredConversationIndex {
  schemaVersion?: number
  storage: 'split'
  conversations: Record<string, never>
  conversationOrder: string[]
  activeConversationId: string | null
}

interface AssembledConversationSection {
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
  snapshot: WorkspaceStateSnapshot
  storage: 'project' | 'fallback'
  projectId: string | null
  source: 'project-primary' | 'project-backup' | 'fallback' | 'empty'
  primaryStatus?: FileReadResult<ProjectWorkspaceStateFile>['status']
  backupStatus?: FileReadResult<ProjectWorkspaceStateFile>['status']
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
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

export class MissingConversationBaseError extends Error {
  constructor() {
    super('会话历史已变化，需要重新提交完整会话')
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

type FileMigrator = (input: unknown) => WorkspaceStateFile
const FILE_MIGRATIONS: Partial<Record<number, FileMigrator>> = {
  1: (raw) => {
    const input = (raw ?? {}) as Partial<WorkspaceStateFile>
    return {
      version: 2,
      workspaces: typeof input.workspaces === 'object' && input.workspaces ? input.workspaces : {},
      localWorkspaces: {},
    }
  },
}

function migrateWorkspaceStateFile(raw: unknown): WorkspaceStateFile {
  const input = (raw ?? {}) as Partial<WorkspaceStateFile>
  if (
    !input.workspaces ||
    typeof input.workspaces !== 'object' ||
    Array.isArray(input.workspaces) ||
    (input.version !== undefined && (!Number.isInteger(input.version) || input.version < 1))
  )
    throw Error('工作台状态版本或结构无效')
  let version = typeof input.version === 'number' ? input.version : 1
  let current: unknown = input

  while (version < CURRENT_FILE_VERSION) {
    const migrator = FILE_MIGRATIONS[version]
    if (!migrator) break
    current = migrator(current)
    version = (current as WorkspaceStateFile).version
  }

  const file = current as Partial<WorkspaceStateFile>
  if (file.fixedSpaces !== undefined) {
    const fixed = file.fixedSpaces
    if (fixed.hubRepository !== undefined && !hubRepo.safeParse(fixed.hubRepository).success)
      delete fixed.hubRepository
    if (
      fixed.hubDirectory !== undefined &&
      (typeof fixed.hubDirectory !== 'string' || !isAbsolute(fixed.hubDirectory))
    )
      delete fixed.hubDirectory
    const validRef = (ref: FixedSpaceRef | null): boolean =>
      ref === null ||
      Boolean(
        ref &&
        typeof ref.projectId === 'string' &&
        ref.projectId.length > 0 &&
        typeof ref.workspacePath === 'string' &&
        isAbsolute(ref.workspacePath) &&
        (ref.requireCompanyData === undefined || typeof ref.requireCompanyData === 'boolean'),
      )
    if (
      fixed.version !== 1 ||
      !validRef(fixed.personal) ||
      !validRef(fixed.company) ||
      (fixed.hub !== undefined && !validRef(fixed.hub)) ||
      (fixed.hosts !== undefined && !validRef(fixed.hosts)) ||
      (fixed.settings !== undefined && !validRef(fixed.settings)) ||
      typeof fixed.legacyDefaultPath !== 'string'
    )
      throw new Error('固定空间关联损坏，保留原关联与资料')
    const bindings = fixedSpaceRefs(fixed)
    if (
      new Set(bindings.map((ref) => ref.projectId)).size !== bindings.length ||
      new Set(bindings.map((ref) => resolve(ref.workspacePath))).size !== bindings.length
    )
      throw new Error('固定空间身份重复，保留原关联与资料')
  }
  return {
    version,
    ...(isPlainObject(file.localExternalTabs) ? { localExternalTabs: file.localExternalTabs } : {}),
    ...(file.fixedSpaces ? { fixedSpaces: file.fixedSpaces } : {}),
    workspaces: typeof file.workspaces === 'object' && file.workspaces ? file.workspaces : {},
    localWorkspaces:
      typeof file.localWorkspaces === 'object' && file.localWorkspaces ? file.localWorkspaces : {},
  }
}

function removeLegacyGlobalBrowserRestores(file: WorkspaceStateFile): boolean {
  let changed = false

  for (const snapshot of Object.values(file.workspaces)) {
    const tabsSection = snapshot.sections.tabs
    if (!tabsSection || typeof tabsSection !== 'object') continue
    const parsedTabs = tabsSection as { tabs?: unknown[]; activeTabId?: unknown }
    if (!Array.isArray(parsedTabs.tabs)) continue

    const legacyIds = new Set(
      parsedTabs.tabs.flatMap((value) => {
        if (!value || typeof value !== 'object') return []
        const tab = value as {
          id?: unknown
          type?: unknown
          title?: unknown
          initialUrl?: unknown
          restore?: unknown
        }
        return tab.type === 'browser' &&
          tab.title === '恢复的页面' &&
          typeof tab.id === 'string' &&
          typeof tab.initialUrl === 'string' &&
          tab.restore &&
          typeof tab.restore === 'object'
          ? [tab.id]
          : []
      }),
    )
    if (legacyIds.size === 0) continue

    const tabs = parsedTabs.tabs.filter((value) => {
      if (!value || typeof value !== 'object') return true
      return !legacyIds.has(String((value as { id?: unknown }).id ?? ''))
    })
    snapshot.sections.tabs = {
      ...parsedTabs,
      tabs,
      activeTabId:
        typeof parsedTabs.activeTabId === 'string' && legacyIds.has(parsedTabs.activeTabId)
          ? ((tabs[0] as { id?: string } | undefined)?.id ?? null)
          : (parsedTabs.activeTabId ?? null),
    }

    const browserTabsSection = snapshot.sections.browserTabs
    if (browserTabsSection && typeof browserTabsSection === 'object') {
      const parsedBrowserTabs = browserTabsSection as { tabs?: Record<string, unknown> }
      if (parsedBrowserTabs.tabs && typeof parsedBrowserTabs.tabs === 'object') {
        const browserTabs = { ...parsedBrowserTabs.tabs }
        for (const id of legacyIds) delete browserTabs[id]
        snapshot.sections.browserTabs = { ...parsedBrowserTabs, tabs: browserTabs }
      }
    }
    changed = true
  }

  return changed
}

function getWorkspaceId(workspaceKey?: string | null, ownerKey?: string | null): string {
  if (!workspaceKey && !ownerKey) return GLOBAL_WORKSPACE_ID
  return createHash('sha256')
    .update(`${ownerKey}\0${workspaceKey || GLOBAL_WORKSPACE_ID}`)
    .digest('hex')
    .slice(0, 16)
}

function getEmptyOwnerWorkspaceId(workspaceKey: string): string {
  return createHash('sha256').update(`\0${workspaceKey}`).digest('hex').slice(0, 16)
}

function getCandidateCentralWorkspaceIds(
  workspacePath: string,
  ownerKey?: string | null,
  legacyWorkspaceKey?: string,
): string[] {
  const ids = [getWorkspaceId(workspacePath, ownerKey)]
  const legacyId = getWorkspaceId(legacyWorkspaceKey ?? workspacePath, ownerKey)
  if (!ids.includes(legacyId)) ids.push(legacyId)
  if (!ownerKey) {
    for (const candidatePath of [workspacePath, legacyWorkspaceKey]) {
      if (!candidatePath) continue
      const emptyOwnerId = getEmptyOwnerWorkspaceId(candidatePath)
      if (!ids.includes(emptyOwnerId)) ids.push(emptyOwnerId)
    }
  }
  return ids
}

function getOwnerStateStem(ownerKey?: string | null): string {
  if (!ownerKey) return 'unowned'
  return createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
}

function getOwnerStateFileName(ownerKey?: string | null): string {
  return `${getOwnerStateStem(ownerKey)}.json`
}

function getOwnerConversationsDirName(ownerKey?: string | null): string {
  return `${getOwnerStateStem(ownerKey)}.conversations`
}

function createEmptySnapshot(
  workspaceKey?: string | null,
  ownerKey?: string | null,
): WorkspaceStateSnapshot {
  return {
    version: 1,
    workspaceId: getWorkspaceId(workspaceKey, ownerKey),
    ownerKey: ownerKey || null,
    workspaceKey: workspaceKey || null,
    workspacePath: workspaceKey || null,
    updatedAt: Date.now(),
    sections: {},
  }
}

function normalizeSnapshot(
  snapshot: WorkspaceStateSnapshot,
  ownerKey?: string | null,
  workspaceKeyOverride?: string | null,
): WorkspaceStateSnapshot {
  const workspaceKey = snapshot.workspaceKey ?? snapshot.workspacePath ?? null
  return {
    ...snapshot,
    workspaceId: getWorkspaceId(
      workspaceKeyOverride ?? workspaceKey,
      ownerKey ?? snapshot.ownerKey,
    ),
    ownerKey: ownerKey ?? snapshot.ownerKey ?? null,
    workspaceKey: workspaceKeyOverride ?? workspaceKey,
    workspacePath: workspaceKeyOverride ?? snapshot.workspacePath ?? workspaceKey,
    sections: { ...snapshot.sections },
  }
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

function diagnosticFileStatus(error: unknown): WorkspaceRecoveryTraceEntry['primaryStatus'] {
  if (isMissingFileError(error)) return 'missing'
  return error instanceof SyntaxError ? 'invalid' : 'unavailable'
}

/** 项目现场以项目目录为事实源；userData 只保留全局状态、项目索引和只读 fallback。 */
export class WorkspaceStateService {
  private activeLocalWorkspace: ActiveLocalWorkspaceSnapshot & WorkspaceActivation = {
    ref: { kind: 'global' },
    workspacePath: null,
    generation: 0,
  }
  private readonly stateFilePath: string
  private readonly backupFilePath: string
  private readonly tempFilePath: string
  private readonly recoveryDiagnostics: WorkspaceRecoveryDiagnostics
  private state: WorkspaceStateFile = {
    version: CURRENT_FILE_VERSION,
    workspaces: {},
    localWorkspaces: {},
  }
  private stateLoadError: Error | null = null
  private loadedCentralSourcePath: string | null = null
  private saveQueue: Promise<void> = Promise.resolve()
  private defaultWorkspaceQueue: Promise<unknown> = Promise.resolve()
  private fixedSpaceQueue: Promise<unknown> = Promise.resolve()
  private readonly workspaceQueues = new Map<string, Promise<unknown>>()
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

  private async partitionSection(current: WorkspaceStateSnapshot, section: string, value: unknown) {
    const id = getWorkspaceId(current.workspaceKey, current.ownerKey ?? null)
    const previous = this.state.localExternalTabs?.[id] ?? {}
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
      this.assertCentralStateAvailable()
      const partition = (this.state.localExternalTabs ??= {})
      if (Object.keys(next).length) partition[id] = next
      else delete partition[id]
      await this.saveState()
    } else if (next && Object.keys(previous).length) {
      await this.saveQueue.catch(() => this.saveState())
    }
    return { snapshot: migrated?.snapshot ?? current, value: split ? split.value : value }
  }

  private activeHub?: ReturnType<typeof imageInventory> & Pick<HubOverview, 'issues'>
  private activeImage?: AbortController
  private hubQueue: Promise<unknown> = Promise.resolve()
  private readonly hubStop = new AbortController()
  private journal?: HubJournal
  private journalBoard?: HubOverview
  constructor(
    private readonly isOwnerSessionCurrent?: (id: string, sessionId: string) => boolean,
    private readonly githubToken: () => string | null = () => null,
  ) {
    this.stateFilePath = join(app.getPath('userData'), 'workspace-state.json')
    this.backupFilePath = `${this.stateFilePath}.bak`
    this.tempFilePath = `${this.stateFilePath}.${process.pid}.tmp`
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
  }

  async loadState(): Promise<void> {
    await this.recoveryDiagnostics.load()
    this.stateLoadError = null
    this.loadedCentralSourcePath = null
    let loadedSourcePath: string | null = null
    try {
      this.state = await this.readStateFile(this.stateFilePath)
      loadedSourcePath = this.stateFilePath
      this.recordRecoveryTrace({
        event: 'state-index-loaded',
        outcome: 'primary',
      })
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
        this.state = await this.readStateFile(this.backupFilePath)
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
    if (this.state.version > CURRENT_FILE_VERSION) return
    if (loadedSourcePath) {
      this.loadedCentralSourcePath = loadedSourcePath
      const removedLegacyTabs = removeLegacyGlobalBrowserRestores(this.state)
      let migratedConversations = false
      try {
        migratedConversations =
          await this.migrateAndSaveCentralEmbeddedConversations(loadedSourcePath)
      } catch (error: unknown) {
        console.warn('[WorkspaceStateService] 启动时迁移中央内嵌会话失败，保留内存内嵌会话:', error)
        this.recordCentralEmbeddedMigrationFailures()
      }
      if (removedLegacyTabs && !migratedConversations) {
        await this.saveState().catch((error: unknown) => {
          console.warn('[WorkspaceStateService] 启动时保存工作台状态索引失败:', error)
        })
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
        throw Error('固定空间目录指向已变化，请恢复原目录')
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
    const operation = this.defaultWorkspaceQueue.then(async () => {
      this.assertCentralStateAvailable()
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
          if (options.requireNew)
            throw Error(newDirectoryName + '目录已被占用，请先移走原目录：' + target)
          const known = Object.values(this.state.localWorkspaces).some(
            (entry) => entry.workspacePath === target && entry.projectId,
          )
          // My Space's own fixed folder is taken over in place (its type is checked by the caller).
          if (!known && !options.adoptExisting)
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
        const manifest = await this.readProjectManifest(
          join(target, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
        )
        if (manifest.status !== 'ok' || manifest.value.projectId !== known.projectId) {
          throw new Error('默认工作空间身份与登记信息不一致，原文件已保留')
        }
        if (await this.findExistingProjectIdConflict(manifest.value.projectId, target)) {
          throw new Error('默认工作空间存在身份冲突，请先定位原空间')
        }
      }
      const context = await this.ensureProjectContext(target)
      if (!context.projectId || !context.writable) throw new Error('默认工作空间身份无法保存')
      await this.getSnapshot(target)
      return target
    })
    this.defaultWorkspaceQueue = operation.catch(() => {})
    return this.trackOperation(operation)
  }

  // Network reads must never hold the fixed-spaces queue or delay opening personal/company data.
  requestHub(action: HubAction, chosen?: string): Promise<HubOverview | null> {
    const operation = this.hubQueue.then(async () => {
      if (this.hubStop.signal.aborted) throw Error('项目管理已关闭')
      if (action === 'choose') return chosen ? this.hubOverview(chosen) : null
      const root = dirname(this.stateFilePath)
      const { hubRepository, hubDirectory } = this.getFixedSpaces()
      if (typeof action === 'string' && !hubRepository && hubDirectory) {
        if (action === 'sync') throw Error('当前为本机目录，请使用刷新。')
        return this.hubOverview()
      }
      const repo =
        typeof action === 'object'
          ? action.connect
          : (hubRepository ?? (await readHubBinding(root)))
      if (!repo) {
        if (action === 'read') return null
        throw Error('请先在「数据来源」连接汇总仓库。')
      }
      const previous = await readHubCache(root, repo)
      const active = this.activeHub
      const sameSnapshot =
        active?.repository === repo &&
        previous?.readAt === active.readAt &&
        previous.revision === active.revision
      if (action === 'refresh') {
        // Cache reads never fall through to a transport, even on a cache miss.
        if (!previous) throw Error('本机快照缺失或损坏，请点击「同步」。')
        if (active?.repository !== repo) return { ...previous, offline: true }
        if (!sameSnapshot) throw Error('本机快照与当前版本不一致，请点击「同步」。')
        // The cache does not own the live CLI identity or the last sync failure.
        return {
          ...previous,
          cliLogin: active.cliLogin,
          offline: active.offline,
          issues: active.offline ? active.issues : previous.issues,
        }
      }
      if (action === 'read' && previous) return { ...previous, offline: true }
      const signal = AbortSignal.any([this.hubStop.signal, AbortSignal.timeout(60000)])
      let overview: HubOverview
      try {
        const token = this.githubToken()
        overview = token
          ? await readGithubBoard(githubTransport(token, signal), repo, previous)
          : await readGithubCliBoard(signal, repo, previous)
        if (signal.aborted || this.githubToken() !== token)
          throw new HubReadError('连接已改变，请重新同步。')
      } catch (e) {
        const message =
          e instanceof HubReadError ? e.message : 'GitHub 返回数据异常或读取中断，请重试。'
        if (
          previous &&
          typeof action === 'string' &&
          (action === 'read' || !active || sameSnapshot)
        )
          return offlineHubSnapshot(previous, message)
        // No usable disk copy. Keep the displayed version, but stop its online image reads.
        if (typeof action === 'string' && active?.repository === repo) {
          this.activeImage?.abort()
          this.activeHub = offlineHubSnapshot(active, message)
        }
        throw Error(message)
      }
      if (typeof action === 'object' && repo !== hubRepository) {
        await this.fixedOperation(() =>
          this.commitFixedSpaces({ ...this.getFixedSpaces(), hubRepository: repo }, false),
        )
      }
      await writeHubCache(root, overview).catch(() => overview.issues.push('无法保存离线缓存'))
      return overview
    })
    const result = operation.then((board) => {
      if (board) this.journalBoard = board
      // The current GitHub preview stays mounted and any explicit image read can finish.
      if (
        board &&
        (action !== 'refresh' ||
          !board.repository ||
          this.activeHub?.repository !== board.repository)
      ) {
        this.activeImage?.abort()
        this.activeHub = { ...imageInventory(board), issues: board.issues }
      }
      return board
    })
    this.hubQueue = result.catch(() => {})
    return this.trackOperation(result)
  }

  async requestJournal(
    input: JournalCommand,
    confirm: (detail: string) => Promise<boolean>,
    generate?: (prompt: string, signal: AbortSignal) => Promise<string>,
  ): Promise<JournalResult> {
    const selectedBoard = this.journalBoard
    // A failed first read must not silently redirect a bound workspace to unrelated local notes.
    if (!selectedBoard && input.source === standaloneJournal) {
      const { hubDirectory, hubRepository } = this.getFixedSpaces()
      if (hubDirectory || hubRepository || (await readHubBinding(dirname(this.stateFilePath))))
        return {
          ok: false,
          message: '已绑定的汇总来源暂时无法读取。请检查数据来源后重试，未切换到其他项目文档。',
        }
    }
    const board =
      selectedBoard ??
      (input.source === standaloneJournal && input.action.kind === 'open'
        ? {
            directory: standaloneJournal,
            projects: [],
            readAt: 1,
            repository: undefined,
            cliLogin: undefined,
          }
        : undefined)
    const workspace = this.getFixedSpaces().hub?.workspacePath
    const activation = this.getActivation()
    if (
      !workspace ||
      activation.ref.kind !== 'local' ||
      activation.ref.path !== workspace ||
      !board
    )
      return { ok: false, message: '请在当前项目管理工作空间打开项目文档' }
    const controller = new AbortController()
    const unsubscribe = this.onActiveWorkspaceChanged(() => controller.abort())
    const signal = AbortSignal.any([
      controller.signal,
      this.hubStop.signal,
      AbortSignal.timeout(180000),
    ])
    const check = () => {
      signal.throwIfAborted()
      this.assertActivation(activation)
      if (
        this.journalBoard !== selectedBoard ||
        workspace !== this.getFixedSpaces().hub?.workspacePath
      )
        throw Error('来源已变化')
    }
    try {
      this.journal ??= new HubJournal(dirname(this.stateFilePath))
      // Share the workday boundary with My Space, without opening a diary document.
      const personal = this.getFixedSpaces().personal
      const timezone = personal
        ? ((await readWorkspaceSettings(personal.workspacePath, 'diary')).settings.diary
            ?.timezone ?? defaultDiaryTimezone)
        : defaultDiaryTimezone
      check()
      const view = await this.journal.run(input, {
        timezone,
        workspace,
        board,
        check,
        signal,
        confirm,
        connect: async () => {
          check()
          const token = this.githubToken()
          const cli = token ? undefined : await hubCliTransport(signal)
          if (board.repository && board.cliLogin !== cli?.login) throw Error('请重新同步')
          const api = cli?.api ?? githubTransport(token!, signal)
          return async (path, query) => {
            check()
            if (this.githubToken() !== token) throw Error('连接已变化')
            const result = await api(path, query)
            check()
            if (this.githubToken() !== token) throw Error('连接已变化')
            return result
          }
        },
        generate: async (prompt) => {
          check()
          if (!generate) throw Error('AI 暂不可用')
          return generate(prompt, signal)
        },
      })
      return { ok: true, view }
    } catch (error) {
      return { ok: false, message: journalMessage(error) }
    } finally {
      unsubscribe()
    }
  }

  async hubImage({ readAt, path }: HubImageInput) {
    const source = this.activeHub
    if (
      !source ||
      source.offline ||
      source.readAt !== readAt ||
      !source.paths.has(path) ||
      this.hubStop.signal.aborted
    )
      return null
    this.activeImage?.abort()
    const request = new AbortController()
    this.activeImage = request
    const signal = AbortSignal.any([
      this.hubStop.signal,
      request.signal,
      AbortSignal.timeout(20000),
    ])
    const token = source.repository ? this.githubToken() : null
    try {
      const image = await readHubImage(source, path, token, signal)
      return !signal.aborted &&
        this.activeHub === source &&
        (!source.repository || token === this.githubToken())
        ? image
        : null
    } catch {
      return null
    } finally {
      if (this.activeImage === request) this.activeImage = undefined
    }
  }

  stopHubReads(): void {
    this.hubStop.abort()
  }

  async hubOverview(selected?: string): Promise<HubOverview | null> {
    return this.fixedOperation(async () => {
      const fixed = this.getFixedSpaces()
      const directory = selected ? await realpath(selected) : fixed.hubDirectory
      if (!directory) return null
      if (fixed.hub) this.assertSeparateRoots(fixed.hub.workspacePath, directory)
      if (fixed.hosts) this.assertSeparateRoots(fixed.hosts.workspacePath, directory)
      const overview = await readHubOverview(directory).catch(() => {
        throw Error('无法读取项目登记，请选择含有效 projects/registry.json 的汇总仓库根目录。')
      })
      if (selected && (directory !== fixed.hubDirectory || fixed.hubRepository))
        await this.commitFixedSpaces(
          { ...fixed, hubDirectory: directory, hubRepository: undefined },
          false,
        )
      return overview
    })
  }

  getFixedSpaces(): FixedSpaces {
    this.assertCentralStateAvailable()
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

  private fixedOperation<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.fixedSpaceQueue.then(task)
    this.fixedSpaceQueue = operation.catch(() => {})
    return this.trackOperation(operation)
  }

  private async commitFixedSpaces(
    next: FixedSpaces,
    notifyWorkspaceChange = true,
  ): Promise<FixedSpaces> {
    this.assertCentralStateAvailable()
    this.saveQueue = this.saveQueue
      .catch(() => {})
      .then(async () => {
        await this.writeStateFile({ ...this.state, fixedSpaces: next })
        this.state.fixedSpaces = next
      })
    await this.saveQueue
    if (!notifyWorkspaceChange) return this.getFixedSpaces()
    for (const listener of this.fixedSpacesListeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[WorkspaceState] 固定空间变更通知失败:', error)
      }
    }
    return this.getFixedSpaces()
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
    // Snapshot recovery can migrate state and install Git excludes. Reading the
    // brief only needs the existing ownerless section under its mutation queue.
    const manifestPath = join(root, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE)
    const manifest = await this.readProjectManifest(manifestPath, false)
    if (manifest.status === 'unavailable') throw manifest.error
    const projectId =
      manifest.status === 'ok'
        ? manifest.value.projectId
        : await this.recoverProjectIdFromStateFiles(root)
    if (manifest.status === 'invalid' && !projectId) throw manifest.error
    if (projectId && (await this.findExistingProjectIdConflict(projectId, root))) return false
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
    const state = sections?.[PROJECT_SYNC_SECTION] as {
      remoteUrl?: string
    } | null
    return Boolean(state?.remoteUrl)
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
    await this.workspaceQueues.get(getWorkspaceId(root))?.catch(() => {})
    return this.recordBrief(await readBrief(root, await this.briefSyncEnabled(root)), generation)
  }
  async saveBrief(input: SaveBrief, authorize: (root: string) => void) {
    const root = await this.resolveLocalWorkspacePath(input.workspacePath)
    return this.enqueueWorkspaceMutation(getWorkspaceId(root), async () => {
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
        await this.ensureProjectStateGitExclude(root)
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
    const parent = await this.resolveLocalWorkspacePath(value.parentPath)
    authorize?.(parent)
    const root = join(parent, value.directoryName)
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
      await this.getSnapshot(root)
      return saved
    } catch (error) {
      throw Error(`创建未完成，已保留目录 ${root}：${String(error)}`)
    }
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
    await this.inspectFixedIdentity(path, projectId)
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
    return this.fixedOperation(async () => {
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
    const result = await this.readProjectManifestFile(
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

  async inspectCompanySpace(path: string): Promise<CompanySpaceCandidate> {
    try {
      const ref = await this.inspectFixedIdentity(path)
      const company = await CompanyWorkspaceService.describeExisting({
        workspacePath: ref.workspacePath,
        workspaceId: ref.projectId,
      })
      this.assertBoundCompanyDatabase(ref, company)
      let relatedData: CompanySpaceCandidate['relatedData']
      if (!company) {
        for (const [suffix, kind] of [
          ['.cclink-studio/company-accounts/accounts.sqlite', 'ledger'],
          ['运营/原稿', 'manuscripts'],
        ] as const) {
          const info = await lstat(join(ref.workspacePath, suffix)).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return null
              throw error
            },
          )
          if (info) {
            relatedData = kind
            break
          }
        }
      }
      return {
        ...ref,
        state: company ? 'company' : 'empty',
        ...company,
        ...(relatedData ? { relatedData } : {}),
      }
    } catch (error) {
      return {
        workspacePath: path,
        projectId: null,
        state: 'unavailable',
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async listCompanySpaces(): Promise<CompanySpaceCandidate[]> {
    this.assertCentralStateAvailable()
    const paths = new Set(
      Object.values(this.state.localWorkspaces).map((entry) => entry.workspacePath),
    )
    const fixed = this.getFixedSpaces()
    if (fixed.company) paths.add(fixed.company.workspacePath)
    if (fixed.legacyDefaultPath) paths.add(fixed.legacyDefaultPath)
    const result: CompanySpaceCandidate[] = []
    for (const path of paths) {
      const candidate = await this.inspectCompanySpace(path)
      if (candidate.state !== 'empty' || candidate.relatedData) result.push(candidate)
    }
    return result
  }

  private assertSeparateRoots(first: string, second: string): void {
    const contains = (parent: string, child: string): boolean => {
      const rel = relative(parent, child)
      return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
    }
    if (contains(first, second) || contains(second, first))
      throw Error('固定空间必须使用独立目录，不能是目录别名或相互包含的目录')
  }

  private assertIndependent(first: FixedSpaceRef, second: FixedSpaceRef): void {
    if (first.projectId === second.projectId) throw Error('固定空间必须使用独立目录和身份')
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
    return this.fixedOperation(async () => {
      const fixed = this.getFixedSpaces()
      const root = await this.personalRootPath()
      if (fixed.personal) {
        const valid =
          fixed.personal.workspacePath === root &&
          fixed.personal.diaryRootConfirmed === true &&
          (await this.inspectFixedIdentity(root, fixed.personal.projectId).then(
            () => true,
            () => false,
          ))
        if (valid) return fixed
        return this.commitFixedSpaces({
          ...fixed,
          personal: null,
          importSuggestion:
            fixed.personal.workspacePath !== root
              ? fixed.personal.workspacePath
              : fixed.importSuggestion,
        })
      }
      if (!createDefault) return fixed
      return this.commitPersonalRoot(fixed)
    })
  }

  async resolveFixedSpace(role: FixedSpaceRole): Promise<string> {
    // Only an explicit first open may initialize these spaces. Never adopt a source or
    // recreate a missing bound workspace, even when its directory no longer exists.
    if (role === 'hub' || role === 'hosts' || role === 'settings') {
      const label = role === 'hub' ? '项目管理' : role === 'hosts' ? '主机' : '设置'
      await this.fixedOperation(async () => {
        const fixed = this.getFixedSpaces()
        const root = join(await realpath(app.getPath('home')), 'CCLink Studio', label)
        const bound = fixed[role]
        if (bound) {
          if (bound.workspacePath !== root) throw Error(label + '固定目录已变化，请恢复原目录')
          return
        }
        for (const other of fixedSpaceRefs(fixed))
          this.assertSeparateRoots(root, other.workspacePath)
        if (fixed.hubDirectory) this.assertSeparateRoots(root, fixed.hubDirectory)
        const path = await this.ensureDefaultWorkspace('', label, { requireNew: true })
        await this.commitFixedSpaces({ ...fixed, [role]: await this.inspectFixedIdentity(path) })
      })
    }
    const ref = this.getFixedSpaces()[role]
    if (!ref)
      throw new Error(role === 'company' ? '请先选择已有公司或启用新公司' : '我的空间尚未初始化')
    const verified = await this.inspectFixedIdentity(ref.workspacePath, ref.projectId)
    if (verified.workspacePath !== ref.workspacePath)
      throw Error('固定空间目录指向已变化，请恢复原目录')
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
    return this.fixedOperation(async () => {
      const fixed = this.getFixedSpaces()
      if (fixed.personal?.diaryRootConfirmed) throw Error('我的空间已设置，请刷新后重试')
      return this.commitPersonalRoot(fixed)
    })
  }

  private async commitPersonalRoot(fixed: FixedSpaces): Promise<FixedSpaces> {
    const root = await this.ensureDefaultWorkspace('', '我的空间', { adoptExisting: true })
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
    return this.commitFixedSpaces(next)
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

  async connectCompanySpace(
    input: ConnectCompanySpaceInput,
    configure: (
      target: { workspacePath: string; workspaceId: string },
      name: string,
    ) => Promise<void>,
  ): Promise<FixedSpaces> {
    return this.fixedOperation(async () => {
      const fixed = this.getFixedSpaces()
      if (!input.workspacePath && !input.initializeName) throw new Error('请填写公司名称')
      // A broken bound company must never be replaced by an automatically created empty root.
      if (!input.workspacePath && fixed.company)
        throw new Error('已关联公司，请定位原目录或明确选择另一份已有公司')
      const path = input.workspacePath ?? (await this.ensureDefaultWorkspace('', '我的公司'))
      const company = await this.inspectFixedIdentity(path)
      if (fixed.hub) this.assertIndependent(company, fixed.hub)
      if (fixed.hosts) this.assertIndependent(company, fixed.hosts)
      if (fixed.settings) this.assertIndependent(company, fixed.settings)
      const description = await CompanyWorkspaceService.describeExisting({
        workspacePath: company.workspacePath,
        workspaceId: company.projectId,
      })
      this.assertBoundCompanyDatabase(company, description)
      if (input.shortcutOnly) {
        if (!input.workspacePath || input.initializeName)
          throw Error('快捷入口关联必须明确选择已有项目')
        if (
          !description &&
          (await readWorkspaceSettings(company.workspacePath)).settings.type === 'company'
        )
          throw Error('请先在公司首页明确启用公司，再关联固定入口')
        if (fixed.personal) this.assertIndependent(fixed.personal, company)
        return this.commitFixedSpaces({
          ...fixed,
          company: { ...company, requireCompanyData: !!description },
        })
      }

      if (!description && !input.initializeName)
        throw new Error('此目录尚未启用公司，请填写名称并明确启用')
      const personal = fixed.personal
      if (
        personal?.projectId === company.projectId ||
        personal?.workspacePath === company.workspacePath
      )
        throw new Error('这是我的空间的目录，不能用作公司；请选择其他目录')
      if (personal) this.assertIndependent(personal, company)
      if (!description)
        await configure(
          { workspacePath: company.workspacePath, workspaceId: company.projectId },
          input.initializeName!,
        )
      // Check again after the domain operation; an existing company is never configured here.
      await this.inspectFixedIdentity(company.workspacePath, company.projectId)
      return this.commitFixedSpaces({ ...fixed, personal, company })
    })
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
  hasOfflineProjection(ref: RemoteWorkspaceRef): boolean {
    const strip = this.getCentralSnapshot(null, null).sections.projectStrip as
      | { openRemoteWorkspaceRefs?: unknown }
      | undefined
    const refs = strip?.openRemoteWorkspaceRefs
    return (
      Array.isArray(refs) &&
      refs.some((value) => {
        const parsed = anyRemoteWorkspaceRefSchema.safeParse(value)
        return parsed.success && sameWorkspaceIdentity(parsed.data, ref)
      })
    )
  }

  isLocalProjectOpen(path: string): boolean {
    if (this.activeLocalWorkspace.workspacePath === path) return true
    const strip = this.state.workspaces[getWorkspaceId(null, null)]?.sections.projectStrip as
      | { openProjectPaths?: string[] }
      | undefined
    return Array.isArray(strip?.openProjectPaths) && strip.openProjectPaths.includes(path)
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
    const previous = this.activeLocalWorkspace.workspacePath
    this.activeLocalWorkspace = {
      ref: canonicalPath
        ? { kind: 'local', path: canonicalPath }
        : (request?.remote ?? { kind: 'global' }),
      requestId: request?.requestId,
      workspacePath: canonicalPath,
      generation: this.activeLocalWorkspace.generation + 1,
    }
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
      const manifest = await this.readProjectManifestFile(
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

  /** Refresh the retiring session's project even when the renderer is displaying another one. */
  async refreshOwnerSessionSnapshots(workspaceKey: string | null): Promise<void> {
    const keys = new Set<string | null>()
    for (const entry of [
      ...Object.values(this.state.localWorkspaces),
      ...Object.values(this.state.workspaces),
    ])
      if (entry.workspaceKey === workspaceKey) keys.add(entry.ownerKey ?? null)
    for (const ownerKey of keys) {
      try {
        await this.setSection(workspaceKey, 'agentConversations', reconcileOwnerSessions, ownerKey)
      } catch (error) {
        // Detached projects are reconciled when their snapshot is next opened.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }

  private deskArchiveTime?: (id: string) => number | null | undefined
  setOwnerDeskArchiveLookup(lookup: (id: string) => number | null | undefined) {
    this.deskArchiveTime = lookup
  }

  private reconcileSingleConversation(
    id: string,
    item: Record<string, unknown>,
    prior?: Record<string, unknown>,
  ): Record<string, unknown> {
    let nextItem = item
    if (id.startsWith('owner-desk-') && this.deskArchiveTime) {
      const at = this.deskArchiveTime(id.slice('owner-desk-'.length))
      const desk = nextItem as { archivedAt?: number | null; ownerArchived?: boolean }
      if (
        (at && (!desk.ownerArchived || !desk.archivedAt)) ||
        (at === null && desk.ownerArchived)
      ) {
        nextItem = { ...nextItem, archivedAt: at, ownerArchived: Boolean(at) }
      }
    }
    if (!this.isOwnerSessionCurrent || !isOwnerConversationId(id) || !('sessionId' in nextItem)) {
      return nextItem
    }
    if (
      typeof nextItem.sessionId !== 'string' ||
      this.isOwnerSessionCurrent(id, nextItem.sessionId)
    )
      return nextItem
    // A delayed renderer flush may arrive after the replacement session was already persisted.
    const priorSession = prior as
      | { sessionId?: string; sessionCompatibilityFingerprint?: string | null }
      | undefined
    const current =
      priorSession?.sessionId && this.isOwnerSessionCurrent(id, priorSession.sessionId)
        ? priorSession
        : null
    return {
      ...nextItem,
      sessionId: current?.sessionId ?? null,
      sessionCompatibilityFingerprint: current?.sessionCompatibilityFingerprint ?? null,
    }
  }

  private reconcileOwnerSessionIds(value: unknown, previous?: unknown): unknown {
    const saved = value as ConversationSnapshotShape | undefined
    if (!saved?.conversations) return value
    let conversations = saved.conversations
    for (const [id, rawItem] of Object.entries(saved.conversations)) {
      if (!isPlainObject(rawItem)) continue
      const priorRaw = (previous as ConversationSnapshotShape | undefined)?.conversations?.[id]
      const reconciled = this.reconcileSingleConversation(
        id,
        rawItem,
        isPlainObject(priorRaw) ? priorRaw : undefined,
      )
      if (reconciled !== rawItem) {
        if (conversations === saved.conversations) conversations = { ...conversations }
        conversations[id] = reconciled
      }
    }
    return conversations === saved.conversations ? value : { ...saved, conversations }
  }

  private async reconcileSnapshot(
    snapshot: WorkspaceStateSnapshot,
  ): Promise<WorkspaceStateSnapshot> {
    const section = snapshot.sections.agentConversations
    if (this.reconcileOwnerSessionIds(section) === section) return snapshot
    await this.setSection(
      snapshot.workspaceKey,
      'agentConversations',
      reconcileOwnerSessions,
      snapshot.ownerKey,
    )
    return this.readAssembledSnapshot(snapshot.workspaceKey, snapshot.ownerKey, false)
  }

  async getSnapshot(
    workspaceKey?: string | null,
    ownerKey?: string | null,
    known?: [string, string][],
    deferText = false,
  ): Promise<WorkspaceStateSnapshot> {
    const snapshot = await this.readAssembledSnapshot(
      workspaceKey,
      ownerKey,
      true,
      false,
      known,
      deferText,
    )
    return this.reconcileSnapshot(snapshot)
  }

  /** Tab, browser and bookmark models never consume conversation bodies. */
  async getWorkbenchSnapshot(workspaceKey: string | null, ownerKey: string | null) {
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
              await this.migrateAndSaveCentralEmbeddedConversations(undefined, [workspaceId])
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
        return this.enqueueWorkspaceMutation(getWorkspaceId(workspacePath, ownerKey), async () => {
          try {
            const local = await this.getLocalIndexSnapshot(
              workspacePath,
              ownerKey,
              workspaceKey,
              diagnoseSelection,
              true,
            )
            const projected = await this.restoreLocalTabs(local.snapshot)
            if (indexOnly) return projected
            const convDir =
              local.storage === 'project'
                ? this.getProjectConversationsDirPath(workspacePath, ownerKey)
                : this.getCentralConversationsDirPath(getWorkspaceId(workspacePath, ownerKey))
            const section = local.snapshot.sections.agentConversations
            const reuse: ReadConversationOptions['reuse'] =
              known && isSplitConversationIndex(section) && Array.isArray(section.conversationOrder)
                ? {
                    known: new Map(
                      known.filter(
                        ([id]) =>
                          !isOwnerConversationId(id) &&
                          id !== 'agent-default' &&
                          section.conversationOrder.includes(id),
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
            const assembled = await this.assembleConversationSection(
              local.snapshot.sections.agentConversations,
              convDir,
              local.projectId,
              readOptions,
              diagnoseSelection
                ? { workspaceKey: workspacePath, ownerKey, source: traceSource }
                : undefined,
            )
            const snapshot = withAssembledConversations(projected, assembled)
            if (reuse && assembled)
              snapshot.conversationFiles = { versions: reuse.versions, reused: reuse.reused }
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

  /** Resolve storage under the normal workspace queue, release it before reading any bodies. */
  async memoryConversationIndex(root: string, ownerKey: string) {
    const path = await this.resolveLocalWorkspacePath(root)
    const key = getWorkspaceId(path, ownerKey)
    return this.trackOperation(
      this.enqueueWorkspaceMutation(key, async () => {
        const local = await this.getLocalIndexSnapshot(path, ownerKey, root, false, true)
        const section = local.snapshot.sections.agentConversations
        const project = local.storage === 'project'
        return {
          ids: isPlainObject(section) ? toStoredConversationIndex(section).conversationOrder : [],
          dir: project
            ? this.getProjectConversationsDirPath(path, ownerKey)
            : this.getCentralConversationsDirPath(key),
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

  async setSection(
    workspaceKey: string | null | undefined,
    section: string,
    value: unknown,
    ownerKey?: string | null,
    options?: WorkspaceStateSetSectionOptions,
  ): Promise<WorkspaceStateSnapshot> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateAvailable()
      try {
        const snapshot = await this.trackOperation(
          this.enqueueWorkspaceMutation(getWorkspaceId(workspaceKey, ownerKey), async () => {
            if (section === 'agentConversations') {
              return this.setCentralAgentConversationsSection(
                workspaceKey,
                ownerKey,
                value,
                options,
              )
            }
            const current = this.getCentralSnapshot(workspaceKey, ownerKey)
            const protectedValue = this.protectSectionValue(
              current,
              section,
              (await this.partitionSection(current, section, value)).value,
            )
            if (isDeepStrictEqual(current.sections[section], protectedValue)) {
              // Failed writes leave a newer snapshot in memory. An identical retry must
              // wait for the central file to be durable before acknowledging a draft.
              if (section === 'editorDrafts') await this.saveQueue.catch(() => this.saveState())
              return current
            }
            const next = this.withSection(current, workspaceKey, ownerKey, section, protectedValue)
            this.state.workspaces[next.workspaceId] = next
            await this.saveState()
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
      return this.enqueueWorkspaceMutation(getWorkspaceId(workspacePath, ownerKey), async () => {
        if (section === 'agentConversations') {
          return this.setLocalAgentConversationsSection(
            workspacePath,
            ownerKey,
            workspaceKey,
            value,
            options,
          )
        }
        const local = await this.getLocalIndexSnapshot(workspacePath, ownerKey, workspaceKey, false)
        const { snapshot: current, value: partitioned } = await this.partitionSection(
          local.snapshot,
          section,
          value,
        )
        const protectedValue = this.protectSectionValue(current, section, partitioned)
        if (
          current === local.snapshot &&
          isDeepStrictEqual(current.sections[section], protectedValue)
        ) {
          if (section === 'editorDrafts' && local.storage === 'fallback')
            await this.saveQueue.catch(() => this.saveState())
          return current
        }
        const next = this.withSection(current, workspacePath, ownerKey, section, protectedValue)
        await this.persistLocalSnapshot(workspacePath, ownerKey, next, local.storage)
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
      this.assertCentralStateAvailable()
      return this.trackOperation(
        this.enqueueWorkspaceMutation(getWorkspaceId(workspaceKey, ownerKey), async () => {
          const current = this.getCentralSnapshot(workspaceKey, ownerKey)
          const browserTabs = removeLegacyBrowserBookmarks(current.sections.browserTabs)
          if (isDeepStrictEqual(current.sections.browserTabs, browserTabs)) return current
          const next = this.withSection(current, workspaceKey, ownerKey, 'browserTabs', browserTabs)
          this.state.workspaces[next.workspaceId] = next
          await this.saveState()
          return next
        }),
      )
    }

    const inputQueueKey = `input:${getWorkspaceId(workspaceKey, ownerKey)}`
    return this.trackOperation(
      this.enqueueWorkspaceMutation(inputQueueKey, async () => {
        const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
        return this.enqueueWorkspaceMutation(getWorkspaceId(workspacePath, ownerKey), async () => {
          const local = await this.getLocalIndexSnapshot(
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
          await this.persistLocalSnapshot(workspacePath, ownerKey, next, local.storage)
          return next
        })
      }),
    )
  }

  async clear(workspaceKey?: string | null, ownerKey?: string | null): Promise<void> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateAvailable()
      const workspaceId = getWorkspaceId(workspaceKey, ownerKey)
      await this.trackOperation(
        this.enqueueWorkspaceMutation(workspaceId, async () => {
          await rm(this.getCentralConversationsDirPath(workspaceId), {
            recursive: true,
            force: true,
          })
          delete this.state.workspaces[workspaceId]
          await this.saveState()
        }),
      )
      return
    }

    const inputQueueKey = `input:${getWorkspaceId(workspaceKey, ownerKey)}`
    const operation = this.enqueueWorkspaceMutation(inputQueueKey, async () => {
      const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
      const canonicalId = getWorkspaceId(workspacePath, ownerKey)
      const candidateIds = getCandidateCentralWorkspaceIds(workspacePath, ownerKey, workspaceKey)
      await this.enqueueWorkspaceMutation(canonicalId, async () => {
        const context = await this.ensureProjectContext(workspacePath)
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
          const stateFilePath = this.getProjectStateFilePath(workspacePath, ownerKey)
          await Promise.all([
            rm(stateFilePath, { force: true }),
            rm(`${stateFilePath}.bak`, { force: true }),
          ])
        }
        for (const id of candidateIds) {
          delete this.state.workspaces[id]
        }
        this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          Date.now(),
          context.writable ? 'project' : 'fallback',
          context.projectId,
        )
        await this.saveState()
        if (canonicalId === this.memoryWorkspaceId) this.conversationRevision++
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
  ): WorkspaceStateSnapshot {
    const snapshot = this.state.workspaces[getWorkspaceId(workspaceKey, ownerKey)]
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

  private async migrateAndSaveCentralEmbeddedConversations(
    sourceFilePath: string = this.loadedCentralSourcePath ?? this.stateFilePath,
    onlyWorkspaceIds?: Iterable<string>,
  ): Promise<boolean> {
    const allowed = onlyWorkspaceIds ? new Set(onlyWorkspaceIds) : null
    const previousSnapshots = new Map<string, WorkspaceStateSnapshot>()
    for (const [key, snapshot] of Object.entries(this.state.workspaces)) {
      if (allowed && !allowed.has(key)) continue
      if (hasEmbeddedConversations(snapshot?.sections?.agentConversations)) {
        previousSnapshots.set(key, snapshot)
      }
    }
    if (previousSnapshots.size === 0) return false
    try {
      const migrated = await this.migrateCentralEmbeddedConversations(
        sourceFilePath,
        previousSnapshots.keys(),
      )
      if (!migrated) return false
      await this.saveState()
      return true
    } catch (error) {
      for (const [key, prev] of previousSnapshots) {
        this.state.workspaces[key] = prev
      }
      throw error
    }
  }

  private async migrateCentralEmbeddedConversations(
    sourceFilePath: string = this.loadedCentralSourcePath ?? this.stateFilePath,
    onlyWorkspaceIds?: Iterable<string>,
  ): Promise<boolean> {
    const allowed = onlyWorkspaceIds ? new Set(onlyWorkspaceIds) : null
    const targets = Object.entries(this.state.workspaces).filter(
      ([key, snapshot]) =>
        (!allowed || allowed.has(key)) &&
        hasEmbeddedConversations(snapshot?.sections?.agentConversations),
    )
    if (targets.length === 0) return false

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
      this.state.workspaces[target.key] = {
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
        mergedConv = this.reconcileSingleConversation(
          convId,
          merged.conversation,
          existing.conversation,
        )
        if (isDeepStrictEqual(existing.conversation, mergedConv)) continue
      } else {
        mergedConv = this.reconcileSingleConversation(
          convId,
          sanitizeIncomingConversation(rawConv).conversation,
        )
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
        nextConv = this.reconcileSingleConversation(convId, nextConv, existing.conversation)
        if (isDeepStrictEqual(existing.conversation, nextConv)) {
          copied[convId] = nextConv
          continue
        }
      } else {
        nextConv = this.reconcileSingleConversation(convId, nextConv)
      }
      await writeConversationBody(targetDir, convId, targetProjectId, nextConv)
      copied[convId] = nextConv
    }
    return { copied, hasSourceFailures }
  }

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
          mergedConversations[convId] = this.reconcileSingleConversation(
            convId,
            merged.conversation,
            existingConv,
          )
        } else {
          mergedConversations[convId] = this.reconcileSingleConversation(
            convId,
            sanitizeIncomingConversation(rawConv).conversation,
          )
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
      conversationOrder,
      activeConversationId,
    }
  }

  private async setCentralAgentConversationsSection(
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    value: unknown,
    options?: WorkspaceStateSetSectionOptions,
  ): Promise<WorkspaceStateSnapshot> {
    const workspaceId = getWorkspaceId(workspaceKey, ownerKey)
    if (hasEmbeddedConversations(this.state.workspaces[workspaceId]?.sections.agentConversations)) {
      await this.migrateAndSaveCentralEmbeddedConversations(undefined, [workspaceId])
    }
    const current = this.getCentralSnapshot(workspaceKey, ownerKey)
    const convDir = this.getCentralConversationsDirPath(workspaceId)
    return this.applyAgentConversationsMutation({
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
        const hasBodyWrites = Object.keys(conversationsToWrite).length > 0
        for (const [convId, conv] of Object.entries(conversationsToWrite)) {
          await writeConversationBody(convDir, convId, null, conv, previous?.[convId])
        }
        const deletedFromDisk = deleteTargetId
          ? await deleteConversationBody(convDir, deleteTargetId)
          : false
        if (!hasBodyWrites && !deletedFromDisk && !indexChanged) {
          return null
        }
        this.state.workspaces[nextIndexSnapshot.workspaceId] = nextIndexSnapshot
        await this.saveState()
        return { source: 'central', deletedFromDisk }
      },
    })
  }

  private async setLocalAgentConversationsSection(
    workspacePath: string,
    ownerKey: string | null | undefined,
    legacyWorkspaceKey: string,
    value: unknown,
    options?: WorkspaceStateSetSectionOptions,
  ): Promise<WorkspaceStateSnapshot> {
    const local = await this.getLocalIndexSnapshot(
      workspacePath,
      ownerKey,
      legacyWorkspaceKey,
      false,
    )
    const workspaceId = getWorkspaceId(workspacePath, ownerKey)
    const useProjectDir = local.storage === 'project' && Boolean(local.projectId)
    const convDir = useProjectDir
      ? this.getProjectConversationsDirPath(workspacePath, ownerKey)
      : this.getCentralConversationsDirPath(workspaceId)
    const readOptions = useProjectDir ? undefined : { allowNullProjectId: true }
    const previousOrder = isPlainObject(local.snapshot.sections.agentConversations)
      ? toStoredConversationIndex(local.snapshot.sections.agentConversations).conversationOrder
      : undefined

    return this.applyAgentConversationsMutation({
      current: local.snapshot,
      workspaceKey: workspacePath,
      ownerKey,
      value,
      options,
      convDir,
      projectId: local.projectId,
      readOptions,
      source: useProjectDir ? 'project-primary' : 'fallback',
      persist: async (
        conversationsToWrite,
        deleteTargetId,
        nextIndexSnapshot,
        indexChanged,
        previous,
      ) => {
        const hasBodyWrites = Object.keys(conversationsToWrite).length > 0
        if (useProjectDir && local.projectId) {
          try {
            if (hasBodyWrites || deleteTargetId || indexChanged) {
              await this.ensureProjectStateGitExclude(workspacePath)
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
            const deletedFromDisk = deleteTargetId
              ? await deleteConversationBody(convDir, deleteTargetId)
              : false
            if (!hasBodyWrites && !deletedFromDisk && !indexChanged) {
              return null
            }
            await this.writeProjectSnapshot(
              workspacePath,
              ownerKey,
              local.projectId,
              nextIndexSnapshot,
            )
            const indexTouched = this.recordLocalWorkspace(
              workspacePath,
              ownerKey,
              nextIndexSnapshot.updatedAt,
              'project',
              local.projectId,
            )
            if (indexTouched) await this.saveState()
            return { source: 'project-primary', deletedFromDisk }
          } catch (error: unknown) {
            console.warn('[WorkspaceStateService] 项目目录不可写，切换到全局 fallback:', error)
          }

          this.assertCentralStateAvailable()
          const fallbackDir = this.getCentralConversationsDirPath(workspaceId)
          const excluded = new Set(Object.keys(conversationsToWrite))
          if (deleteTargetId) excluded.add(deleteTargetId)
          let copyIncomplete = false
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
            if (copyResult.hasSourceFailures) copyIncomplete = true
          } catch (copyError: unknown) {
            copyIncomplete = true
            console.warn(
              '[WorkspaceStateService] 切换到全局 fallback 时复制项目会话失败:',
              copyError,
            )
          }
          for (const [convId, conv] of Object.entries(conversationsToWrite)) {
            await writeConversationBody(fallbackDir, convId, local.projectId, conv)
          }
          const deletedFromFallback = deleteTargetId
            ? await deleteConversationBody(fallbackDir, deleteTargetId)
            : false
          const fallbackSnapshot = copyIncomplete
            ? preserveIndexOrderOnIncompleteCopy(nextIndexSnapshot, previousOrder, deleteTargetId)
            : nextIndexSnapshot
          this.state.workspaces[workspaceId] = fallbackSnapshot
          this.recordLocalWorkspace(
            workspacePath,
            ownerKey,
            fallbackSnapshot.updatedAt,
            'fallback',
            local.projectId,
          )
          await this.saveState()
          return {
            source: 'fallback',
            deletedFromDisk: deletedFromFallback || Boolean(deleteTargetId),
            persistedSnapshot: fallbackSnapshot,
          }
        }

        this.assertCentralStateAvailable()
        const fallbackDir = this.getCentralConversationsDirPath(workspaceId)
        for (const [convId, conv] of Object.entries(conversationsToWrite)) {
          await writeConversationBody(
            fallbackDir,
            convId,
            local.projectId,
            conv,
            previous?.[convId],
          )
        }
        const deletedFromDisk = deleteTargetId
          ? await deleteConversationBody(fallbackDir, deleteTargetId)
          : false
        if (!hasBodyWrites && !deletedFromDisk && !indexChanged) {
          return null
        }
        this.state.workspaces[workspaceId] = nextIndexSnapshot
        this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          nextIndexSnapshot.updatedAt,
          'fallback',
          local.projectId,
        )
        await this.saveState()
        return { source: 'fallback', deletedFromDisk }
      },
    })
  }

  private async applyAgentConversationsMutation(input: {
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

    if (value === reconcileOwnerSessions) {
      const all = await readAllConversations(convDir, projectId, readOptions)
      const previousChanged: Record<string, Record<string, unknown>> = {}
      const nextChanged: Record<string, Record<string, unknown>> = {}
      for (const [id, currentConv] of Object.entries(all.conversations)) {
        const reconciled = this.reconcileSingleConversation(id, currentConv)
        if (!isDeepStrictEqual(currentConv, reconciled)) {
          previousChanged[id] = currentConv
          nextChanged[id] = reconciled
        }
      }
      if (Object.keys(nextChanged).length === 0) return current
      const nextIndex =
        currentIndex ??
        buildSplitIndexFromEmbeddedAndDisk({ conversations: all.conversations }, all.conversations)
      const indexChanged = !isDeepStrictEqual(rawCurrentSection, nextIndex)
      const nextIndexSnapshot = this.withSection(
        current,
        workspaceKey,
        ownerKey,
        'agentConversations',
        nextIndex,
      )
      const persisted = await input.persist(nextChanged, null, nextIndexSnapshot, indexChanged)
      if (!persisted) return current
      this.recordPartialConversationWrite(
        workspaceKey,
        ownerKey,
        currentIndex,
        previousChanged,
        nextIndex,
        nextChanged,
        persisted.source,
      )
      return snapshotWithPartialConversations(nextIndexSnapshot, nextIndex, nextChanged)
    }

    const mutation = options?.conversationHistoryMutation
    const mutationId = mutation?.conversationId
    if (
      mutationId?.startsWith('owner-desk-') &&
      this.deskArchiveTime?.(mutationId.slice('owner-desk-'.length))
    ) {
      throw Error('已删除 Bot 的主聊天归档只读')
    }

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
      if (currentConv && convId !== clearTargetId) {
        const merged = await mergeSingleConversation(
          convId,
          currentConv,
          rawNext,
          normalizeRedundantRawText,
        )
        candidateConv = merged.conversation
        if (merged.protected) protectedAny = true
      } else {
        candidateConv = sanitizeIncomingConversation(rawNext).conversation
      }

      const finalConv = this.reconcileSingleConversation(convId, candidateConv, currentConv)
      nextInvolved[convId] = finalConv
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

    if (!hasBodyWrites && !deleteTargetId && !indexChanged) {
      return snapshotWithPartialConversations(current, nextIndex, nextInvolved)
    }
    const nextIndexSnapshot = this.withSection(
      current,
      workspaceKey,
      ownerKey,
      'agentConversations',
      nextIndex,
    )
    const persisted = await input.persist(
      conversationsToWrite,
      deleteTargetId,
      nextIndexSnapshot,
      indexChanged,
      previousInvolved,
    )
    if (!persisted) {
      return snapshotWithPartialConversations(current, nextIndex, nextInvolved)
    }
    const removedIndexedConversation = Boolean(
      deleteTargetId && currentIndex?.conversationOrder.includes(deleteTargetId),
    )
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
      persisted.deletedFromDisk || removedIndexedConversation,
    )
    return snapshotWithPartialConversations(finalIndexSnapshot, finalIndex, nextInvolved)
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
    workspacePath: string,
    ownerKey?: string | null,
    legacyWorkspaceKey?: string,
    diagnoseSelection = true,
    allowReadOnlyEmbeddedFallback = false,
  ): Promise<LocalIndexSnapshotRead> {
    const context = await this.ensureProjectContext(workspacePath)
    const canonicalId = getWorkspaceId(workspacePath, ownerKey)
    const candidateIds = getCandidateCentralWorkspaceIds(
      workspacePath,
      ownerKey,
      legacyWorkspaceKey,
    )

    const sources = this.stateLoadError
      ? []
      : candidateIds.filter((id) => this.state.workspaces[id])
    if (sources.length > 1) throw Error('存在多个旧工作空间快照，已保留原件')
    const source = sources[0]
    // Old recovery scripts encoded the unowned bucket using an empty
    // prefix. Only accept an alias with one consistent registration.
    const entries = candidateIds.flatMap((id) => this.state.localWorkspaces[id] ?? [])
    const fallbackEntry = source ? entries[0] : undefined
    if (source) {
      const snapshot = this.state.workspaces[source]!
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
      if (context.projectId && context.writable)
        await this.preserveFallback(source, snapshot, fallbackEntry)
    }

    if (context.projectId) {
      const projectRead = await this.readProjectSnapshotWithSource(
        workspacePath,
        ownerKey,
        context,
        diagnoseSelection,
      )
      if (projectRead) {
        let currentSnapshot = normalizeSnapshot(projectRead.snapshot, ownerKey, workspacePath)

        if (!this.stateLoadError) {
          const matchedFallbackId = candidateIds.find((id) => Boolean(this.state.workspaces[id]))
          const pendingFallback = matchedFallbackId
            ? this.state.workspaces[matchedFallbackId]
            : undefined
          if (pendingFallback) {
            if (context.writable) {
              try {
                currentSnapshot = await this.mergeCentralFallbackIntoProject(
                  workspacePath,
                  ownerKey,
                  context.projectId,
                  candidateIds,
                  currentSnapshot,
                  pendingFallback,
                  fallbackEntry?.projectId ?? null,
                  projectRead.sourceFilePath,
                )
                const changed = this.recordLocalWorkspace(
                  workspacePath,
                  ownerKey,
                  currentSnapshot.updatedAt,
                  'project',
                  context.projectId,
                )
                if (changed) await this.saveState()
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
                  await this.migrateAndSaveCentralEmbeddedConversations(undefined, candidateIds)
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
                  (matchedFallbackId ? this.state.workspaces[matchedFallbackId] : undefined) ??
                  this.state.workspaces[canonicalId] ??
                  pendingFallback
                const normalizedFallback = normalizeSnapshot(
                  latestFallback,
                  ownerKey,
                  workspacePath,
                )
                if (matchedFallbackId && matchedFallbackId !== canonicalId) {
                  this.state.workspaces[canonicalId] = normalizedFallback
                  delete this.state.workspaces[matchedFallbackId]
                  await this.saveState()
                  if (!preserveSourceDir) {
                    await rm(this.getCentralConversationsDirPath(matchedFallbackId), {
                      recursive: true,
                      force: true,
                    })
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

        if (!unmigratedEmbedded) {
          const changed = this.recordLocalWorkspace(
            workspacePath,
            ownerKey,
            currentSnapshot.updatedAt,
            'project',
            context.projectId,
          )
          if (changed) {
            if (allowReadOnlyEmbeddedFallback) {
              await this.saveState().catch((saveError: unknown) => {
                console.warn('[WorkspaceStateService] 读取项目快照时更新中央索引失败:', saveError)
              })
            } else {
              await this.saveState()
            }
          }
        }
        return {
          snapshot: currentSnapshot,
          storage: 'project',
          projectId: context.projectId,
          source: projectRead.source,
          primaryStatus: projectRead.primaryStatus,
          backupStatus: projectRead.backupStatus,
        }
      }
    }
    if (!context.projectId) this.assertCentralStateAvailable()

    const matchedLegacyId = !this.stateLoadError
      ? candidateIds.find((id) => Boolean(this.state.workspaces[id]))
      : undefined
    const legacy = matchedLegacyId ? this.state.workspaces[matchedLegacyId] : undefined
    if (legacy) {
      let centralMigrationFailed = false
      if (hasEmbeddedConversations(legacy.sections.agentConversations)) {
        try {
          await this.migrateAndSaveCentralEmbeddedConversations(undefined, candidateIds)
        } catch (error: unknown) {
          if (!allowReadOnlyEmbeddedFallback) throw error
          centralMigrationFailed = true
          console.warn(
            '[WorkspaceStateService] 读取旧本地 fallback 时迁移中央内嵌会话失败，返回只读内嵌会话:',
            error,
          )
          this.recordCentralEmbeddedMigrationFailures(candidateIds)
        }
      }
      const refreshedLegacy =
        (matchedLegacyId ? this.state.workspaces[matchedLegacyId] : undefined) ??
        this.state.workspaces[canonicalId] ??
        legacy
      const normalized = normalizeSnapshot(refreshedLegacy, ownerKey, workspacePath)

      if (!centralMigrationFailed && context.projectId && context.writable) {
        try {
          const projectConvDir = this.getProjectConversationsDirPath(workspacePath, ownerKey)
          const sourceProjectId = fallbackEntry?.projectId ?? context.projectId
          const dirsWithSourceFailures = new Set<string>()
          for (const id of candidateIds) {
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
          await this.writeProjectSnapshot(
            workspacePath,
            ownerKey,
            context.projectId,
            snapshotToWrite,
          )
          for (const id of candidateIds) {
            delete this.state.workspaces[id]
          }
          this.recordLocalWorkspace(
            workspacePath,
            ownerKey,
            snapshotToWrite.updatedAt,
            'project',
            context.projectId,
          )
          await this.saveState()
          for (const id of candidateIds) {
            if (dirsWithSourceFailures.has(id)) continue
            await rm(this.getCentralConversationsDirPath(id), {
              recursive: true,
              force: true,
            })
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

      const dirsWithSourceFailures = new Set<string>()
      for (const id of candidateIds) {
        if (id === canonicalId) continue
        const copyResult = await this.copyConversationsToDir(
          this.getCentralConversationsDirPath(id),
          fallbackEntry?.projectId ?? context.projectId,
          { allowNullProjectId: true },
          this.getCentralConversationsDirPath(canonicalId),
          context.projectId,
          { allowNullProjectId: true },
        )
        if (copyResult.hasSourceFailures) dirsWithSourceFailures.add(id)
      }
      this.state.workspaces[canonicalId] = normalized
      for (const id of candidateIds) {
        if (id !== canonicalId) delete this.state.workspaces[id]
      }
      this.recordLocalWorkspace(
        workspacePath,
        ownerKey,
        normalized.updatedAt,
        'fallback',
        context.projectId,
      )
      await this.saveState()
      for (const id of candidateIds) {
        if (id === canonicalId || dirsWithSourceFailures.has(id)) continue
        await rm(this.getCentralConversationsDirPath(id), {
          recursive: true,
          force: true,
        })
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
    const changed = this.recordLocalWorkspace(
      workspacePath,
      ownerKey,
      empty.updatedAt,
      storage,
      context.projectId,
    )
    if (changed) {
      if (allowReadOnlyEmbeddedFallback) {
        await this.saveState().catch((saveError: unknown) => {
          console.warn('[WorkspaceStateService] 读取空项目快照时更新中央索引失败:', saveError)
        })
      } else {
        await this.saveState()
      }
    }
    return {
      snapshot: empty,
      storage,
      projectId: context.projectId,
      source: 'empty',
    }
  }

  private async migrateProjectEmbeddedConversations(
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
    const stateFilePath = this.getProjectStateFilePath(workspacePath, ownerKey)
    const preSplitPath = stateFilePath.replace(/\.json$/, '.pre-split.json')

    try {
      await this.ensureProjectStateGitExclude(workspacePath)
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
      await this.writeProjectSnapshot(workspacePath, ownerKey, projectId, migratedSnapshot)
      return { snapshot: migratedSnapshot, storage: 'project' }
    } catch (error: unknown) {
      console.warn('[WorkspaceStateService] 项目会话拆分迁移不可写，切换到中央 fallback:', error)
      const workspaceId = getWorkspaceId(workspacePath, ownerKey)
      const previousCentralSnapshot = this.state.workspaces[workspaceId]
      const previousLocalEntry = this.state.localWorkspaces[workspaceId]
      try {
        this.assertCentralStateAvailable()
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
        this.state.workspaces[workspaceId] = migratedSnapshot
        this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          migratedSnapshot.updatedAt,
          'fallback',
          projectId,
        )
        await this.saveState()
        return { snapshot: migratedSnapshot, storage: 'fallback' }
      } catch (fallbackError: unknown) {
        if (previousCentralSnapshot === undefined) {
          delete this.state.workspaces[workspaceId]
        } else {
          this.state.workspaces[workspaceId] = previousCentralSnapshot
        }
        if (previousLocalEntry === undefined) {
          delete this.state.localWorkspaces[workspaceId]
        } else {
          this.state.localWorkspaces[workspaceId] = previousLocalEntry
        }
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
    workspacePath: string,
    ownerKey: string | null | undefined,
    projectId: string,
    candidateIds: string[],
    projectSnapshot: WorkspaceStateSnapshot,
    centralSnapshot: WorkspaceStateSnapshot,
    fallbackProjectId: string | null,
    projectSourceFilePath?: string,
  ): Promise<WorkspaceStateSnapshot> {
    const projectConvDir = this.getProjectConversationsDirPath(workspacePath, ownerKey)
    if (hasEmbeddedConversations(projectSnapshot.sections.agentConversations)) {
      const embedded = projectSnapshot.sections.agentConversations
      await this.ensureProjectStateGitExclude(workspacePath)
      await this.writeEmbeddedConversationsToDir(projectConvDir, projectId, embedded)
      if (projectSourceFilePath) {
        const preSplitPath = this.getProjectStateFilePath(workspacePath, ownerKey).replace(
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
      await this.migrateAndSaveCentralEmbeddedConversations(undefined, candidateIds)
      const refreshed = candidateIds.map((id) => this.state.workspaces[id]).find(Boolean)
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
    await this.writeProjectSnapshot(workspacePath, ownerKey, projectId, mergedSnapshot)
    for (const id of candidateIds) {
      delete this.state.workspaces[id]
    }
    this.recordLocalWorkspace(
      workspacePath,
      ownerKey,
      mergedSnapshot.updatedAt,
      'project',
      projectId,
    )
    await this.saveState()
    for (const id of candidateIds) {
      if (dirsWithSourceFailures.has(id)) continue
      await rm(this.getCentralConversationsDirPath(id), {
        recursive: true,
        force: true,
      })
    }
    return mergedSnapshot
  }

  private async persistLocalSnapshot(
    workspacePath: string,
    ownerKey: string | null | undefined,
    snapshot: WorkspaceStateSnapshot,
    previousStorage?: 'project' | 'fallback',
  ): Promise<'project-primary' | 'fallback'> {
    const context = await this.ensureProjectContext(workspacePath)
    const workspaceId = getWorkspaceId(workspacePath, ownerKey)

    if (context.projectId && context.writable) {
      try {
        await this.writeProjectSnapshot(workspacePath, ownerKey, context.projectId, snapshot)
        const indexChanged = this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          snapshot.updatedAt,
          'project',
          context.projectId,
        )
        if (indexChanged) await this.saveState()
        return 'project-primary'
      } catch (error: unknown) {
        console.warn('[WorkspaceStateService] 项目目录不可写，切换到全局 fallback:', error)
      }
    }

    this.assertCentralStateAvailable()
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
    this.state.workspaces[workspaceId] = snapshot
    this.recordLocalWorkspace(
      workspacePath,
      ownerKey,
      snapshot.updatedAt,
      'fallback',
      context.projectId,
    )
    await this.saveState()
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
      summary:
        value === reconcileOwnerSessions ? null : summarizeWorkspaceConversationSnapshot(value),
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
    const result = await this.readProjectManifestFile(
      join(root, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE),
    )
    if (result.status !== 'ok' || result.value.projectId !== expected)
      throw Error('项目身份已变化或暂不可读，已拒绝原操作')
  }

  private async ensureProjectContext(workspacePath: string): Promise<ProjectContext> {
    const disk = workspaceDirectoryIdentity(workspacePath)
    const previous = this.roots.get(workspacePath)
    if (!disk || (previous && previous.disk !== disk))
      throw Error('项目目录已被替换或不可用，已保留原记录')
    const context = await this.resolveProjectContext(workspacePath)
    const bound = this.roots.get(workspacePath)
    if (
      workspaceDirectoryIdentity(workspacePath) !== disk ||
      (bound && (bound.disk !== disk || (bound.projectId && bound.projectId !== context.projectId)))
    )
      throw Error('项目身份已变化，已保留原记录')
    this.roots.set(workspacePath, { disk, projectId: context.projectId })
    return context
  }

  private async resolveProjectContext(workspacePath: string): Promise<ProjectContext> {
    const manifestPath = join(workspacePath, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE)
    const manifestResult = await this.readProjectManifest(manifestPath)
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
          try {
            await this.writeProjectManifest(manifestPath, manifest, false)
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
        manifest = {
          version: PROJECT_FILE_VERSION,
          projectId: randomUUID(),
          createdAt: Date.now(),
        }
        try {
          await this.writeProjectManifest(manifestPath, manifest)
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
      const forkedManifest: ProjectManifest = {
        version: PROJECT_FILE_VERSION,
        projectId: randomUUID(),
        createdAt: Date.now(),
        forkedFromProjectId: manifest.projectId,
      }
      try {
        await this.writeProjectManifest(manifestPath, forkedManifest)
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
      writable: true,
      ignoredProjectId: manifest.forkedFromProjectId,
    }
  }

  private async readProjectManifest(
    filePath: string,
    repair = true,
  ): Promise<FileReadResult<ProjectManifest>> {
    const primary = await this.readProjectManifestFile(filePath)
    if (primary.status === 'ok' || primary.status === 'unavailable') return primary

    const backup = await this.readProjectManifestFile(`${filePath}.bak`)
    if (backup.status === 'ok') {
      if (repair) await this.writeProjectManifest(filePath, backup.value, false).catch(() => {})
      return backup
    }
    if (backup.status === 'unavailable') return backup
    if (primary.status === 'invalid') return primary
    if (backup.status === 'invalid') return backup
    return { status: 'missing' }
  }

  private async readProjectManifestFile(
    filePath: string,
  ): Promise<FileReadResult<ProjectManifest>> {
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf-8')) as Partial<ProjectManifest>
      if (
        parsed.version !== PROJECT_FILE_VERSION ||
        typeof parsed.projectId !== 'string' ||
        typeof parsed.createdAt !== 'number' ||
        (parsed.forkedFromProjectId !== undefined && typeof parsed.forkedFromProjectId !== 'string')
      ) {
        return { status: 'invalid', error: new Error('项目身份文件格式无效') }
      }
      return { status: 'ok', value: parsed as ProjectManifest }
    } catch (error: unknown) {
      if (isMissingFileError(error)) return { status: 'missing' }
      if (error instanceof SyntaxError) return { status: 'invalid', error }
      return { status: 'unavailable', error }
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
      const result = await this.readProjectStateFile(join(stateDir, fileName))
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
        const manifest = await this.readProjectManifestFile(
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

  private getProjectStateFilePath(workspacePath: string, ownerKey?: string | null): string {
    return join(
      workspacePath,
      PROJECT_METADATA_DIR,
      PROJECT_STATE_DIR,
      getOwnerStateFileName(ownerKey),
    )
  }

  private async readProjectSnapshotWithSource(
    workspacePath: string,
    ownerKey: string | null | undefined,
    context: ProjectContext,
    diagnoseSelection: boolean,
  ): Promise<ProjectSnapshotRead | null> {
    const stateFilePath = this.getProjectStateFilePath(workspacePath, ownerKey)
    const primary = await this.readProjectStateFile(stateFilePath)
    const backup = await this.readProjectStateFile(`${stateFilePath}.bak`)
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

  private async readProjectStateFile(
    filePath: string,
  ): Promise<FileReadResult<ProjectWorkspaceStateFile>> {
    try {
      const parsed = JSON.parse(
        await readFile(filePath, 'utf-8'),
      ) as Partial<ProjectWorkspaceStateFile>
      const snapshot = parsed.snapshot as Partial<WorkspaceStateSnapshot> | undefined
      if (
        parsed.version !== PROJECT_FILE_VERSION ||
        typeof parsed.projectId !== 'string' ||
        !snapshot ||
        snapshot.version !== 1 ||
        typeof snapshot.workspaceId !== 'string' ||
        typeof snapshot.updatedAt !== 'number' ||
        !snapshot.sections ||
        typeof snapshot.sections !== 'object' ||
        Array.isArray(snapshot.sections)
      ) {
        return { status: 'invalid', error: new Error('项目状态文件格式无效') }
      }
      return { status: 'ok', value: parsed as ProjectWorkspaceStateFile }
    } catch (error: unknown) {
      if (isMissingFileError(error)) return { status: 'missing' }
      if (error instanceof SyntaxError) return { status: 'invalid', error }
      return { status: 'unavailable', error }
    }
  }

  private async writeProjectSnapshot(
    workspacePath: string,
    ownerKey: string | null | undefined,
    projectId: string,
    snapshot: WorkspaceStateSnapshot,
  ): Promise<void> {
    const stateFilePath = this.getProjectStateFilePath(workspacePath, ownerKey)
    const tempFilePath = `${stateFilePath}.${process.pid}.tmp`
    const backupFilePath = `${stateFilePath}.bak`
    const payload: ProjectWorkspaceStateFile = {
      version: PROJECT_FILE_VERSION,
      projectId,
      snapshot: normalizeSnapshot(snapshot, ownerKey, workspacePath),
    }

    await this.ensureProjectStateGitExclude(workspacePath)
    await mkdir(dirname(stateFilePath), { recursive: true })
    await writeFile(tempFilePath, JSON.stringify(payload, null, 2), 'utf-8')
    const primary = await this.readProjectStateFile(stateFilePath)
    if (primary.status === 'ok' && primary.value.projectId === projectId) {
      await copyFile(stateFilePath, backupFilePath)
    }
    await rename(tempFilePath, stateFilePath)
  }

  private async writeProjectManifest(
    filePath: string,
    manifest: ProjectManifest,
    preserveCurrent = true,
  ): Promise<void> {
    const tempFilePath = `${filePath}.${process.pid}.tmp`
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(tempFilePath, JSON.stringify(manifest, null, 2), 'utf-8')
    if (preserveCurrent) {
      const current = await this.readProjectManifestFile(filePath)
      if (current.status === 'ok') await copyFile(filePath, `${filePath}.bak`)
    }
    await rename(tempFilePath, filePath)
  }

  private async ensureProjectStateGitExclude(workspacePath: string): Promise<void> {
    try {
      const gitDir = await this.resolveGitDirectory(workspacePath)
      if (!gitDir) return
      const commonGitDir = await this.resolveGitCommonDirectory(gitDir)
      const excludePath = join(commonGitDir, 'info', 'exclude')
      const rules = [
        `/${PROJECT_METADATA_DIR}/${PROJECT_MANIFEST_FILE}`,
        `/${PROJECT_METADATA_DIR}/${PROJECT_STATE_DIR}/`,
      ]
      const current = await readFile(excludePath, 'utf-8').catch((error: unknown) => {
        if (isMissingFileError(error)) return ''
        throw error
      })
      const managed = updateCclinkStudioExcludeBlock(current)
      const existingRules = new Set(managed.split(/\r?\n/))
      const missingRules = rules.filter((rule) => !existingRules.has(rule))
      const next =
        managed +
        (managed.endsWith('\n') ? '' : '\n') +
        missingRules.map((rule) => rule + '\n').join('')
      if (next === current) return
      await mkdir(dirname(excludePath), { recursive: true })
      await writeFile(excludePath, next, 'utf8')
    } catch {
      // Git 本地排除失败不阻断项目状态保存。
    }
  }

  private async resolveGitDirectory(workspacePath: string): Promise<string | null> {
    const markerPath = join(workspacePath, '.git')
    const marker = await stat(markerPath)
    if (marker.isDirectory()) return markerPath
    if (!marker.isFile()) return null

    const content = await readFile(markerPath, 'utf-8')
    const match = /^gitdir:\s*(.+)\s*$/im.exec(content)
    return match?.[1] ? resolve(workspacePath, match[1]) : null
  }

  private async resolveGitCommonDirectory(gitDir: string): Promise<string> {
    try {
      const commonDir = (await readFile(join(gitDir, 'commondir'), 'utf-8')).trim()
      return commonDir ? resolve(gitDir, commonDir) : gitDir
    } catch (error: unknown) {
      if (isMissingFileError(error)) return gitDir
      throw error
    }
  }

  private recordLocalWorkspace(
    workspacePath: string,
    ownerKey: string | null | undefined,
    updatedAt: number,
    storage: 'project' | 'fallback',
    projectId: string | null,
  ): boolean {
    const normalizedOwnerKey = ownerKey || null
    let changed = false

    if (projectId) {
      for (const [id, entry] of Object.entries(this.state.localWorkspaces)) {
        if (
          entry.projectId === projectId &&
          entry.ownerKey === normalizedOwnerKey &&
          entry.workspacePath !== workspacePath
        ) {
          delete this.state.localWorkspaces[id]
          changed = true
        }
      }
    }

    const id = getWorkspaceId(workspacePath, ownerKey)
    const previous = this.state.localWorkspaces[id]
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
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      this.state.localWorkspaces[id] = next
    }
    return changed || structuralChange || shouldPersistTouch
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

  private async saveState(): Promise<void> {
    if (this.stateLoadError) return
    this.saveQueue = this.saveQueue.catch(() => {}).then(() => this.writeStateFile())
    await this.saveQueue
  }

  private assertCentralStateAvailable(): void {
    if (this.stateLoadError) throw this.stateLoadError
  }

  private async readStateFile(filePath: string): Promise<WorkspaceStateFile> {
    return migrateWorkspaceStateFile(JSON.parse(await readFile(filePath, 'utf-8')))
  }

  private async writeStateFile(state: WorkspaceStateFile = this.state): Promise<void> {
    if (state.version > CURRENT_FILE_VERSION) throw Error('工作台数据来自较新版本，已暂停写回')
    await mkdir(dirname(this.stateFilePath), { recursive: true })
    await writeFile(this.tempFilePath, JSON.stringify(state, null, 2), 'utf-8')
    await copyFile(this.stateFilePath, this.backupFilePath).catch((error: unknown) => {
      if (!isMissingFileError(error)) throw error
    })
    await rename(this.tempFilePath, this.stateFilePath)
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
