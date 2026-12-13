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
  WorkspaceStateLocalWorkspaceSummary,
  WorkspaceStateResolveResult,
  WorkspaceStateSnapshot,
} from '../../shared/ipc/workspace-state'
import { CompanyWorkspaceService } from '../company-workspace/company-workspace-service'
import type {
  WorkspaceConversationHistoryMutation,
  WorkspaceStateSetSectionOptions,
} from '../../shared/ipc/workspace-state'
import { summarizeWorkspaceConversationSnapshot } from '../../shared/workspace-conversation-diagnostics'
import {
  AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
  deriveAgentMessageRawText,
} from '../../shared/agent-conversation-persistence'
import { getUserDataPathDiagnostics } from '../runtime/user-data-path'
import {
  createWorkspaceRecoveryRef,
  WorkspaceRecoveryDiagnostics,
  type WorkspaceRecoveryTraceInput,
} from './workspace-recovery-diagnostics'

interface WorkspaceStateIndexEntry extends WorkspaceStateLocalWorkspaceSummary {
  storage: 'project' | 'fallback'
  projectId: string | null
}

interface WorkspaceStateFile {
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
const INDEX_TOUCH_INTERVAL_MS = 5_000

// Main-only mutation. IPC values cannot select this operation.
const reconcileOwnerSessions = Symbol('reconcileOwnerSessions')

interface ConversationSnapshotShape {
  schemaVersion?: unknown
  conversations?: Record<string, unknown>
  conversationOrder?: unknown
  activeConversationId?: unknown
}

interface ConversationShape {
  input?: unknown
  affairDraftLoaded?: unknown
  id?: unknown
  createdAt?: unknown
  messages?: unknown
}

interface MessageShape {
  id?: unknown
  timestamp?: unknown
  rawText?: unknown
  content?: unknown
  resources?: unknown
}

function protectConversationHistory(
  currentValue: unknown,
  nextValue: unknown,
  mutation?: WorkspaceConversationHistoryMutation,
): { value: unknown; protected: boolean } {
  if (!currentValue || typeof currentValue !== 'object') {
    return { value: nextValue, protected: false }
  }
  if (!nextValue || typeof nextValue !== 'object') {
    return { value: currentValue, protected: true }
  }

  const current = currentValue as ConversationSnapshotShape
  const next = nextValue as ConversationSnapshotShape
  if (!current.conversations || !next.conversations) {
    return { value: nextValue, protected: false }
  }

  let protectedHistory = false
  const conversations = { ...next.conversations }

  for (const [conversationId, currentRaw] of Object.entries(current.conversations)) {
    if (mutation?.type === 'delete-conversation' && mutation.conversationId === conversationId) {
      continue
    }
    const nextRaw = conversations[conversationId]
    if (!nextRaw || typeof nextRaw !== 'object') {
      conversations[conversationId] = currentRaw
      protectedHistory = true
      continue
    }
    if (mutation?.type === 'clear-messages' && mutation.conversationId === conversationId) {
      continue
    }

    const currentConversation = currentRaw as ConversationShape
    const nextConversation = nextRaw as ConversationShape
    const mergedMessages = mergeConversationMessages(
      currentConversation.messages,
      nextConversation.messages,
      next.schemaVersion === AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
    )
    // An external run can write an empty live composer before its global history is hydrated.
    const mode = parseOwnerConversation(conversationId)?.mode
    const keepDraft =
      (mode === 'main' || mode === 'chat') &&
      nextConversation.affairDraftLoaded !== true &&
      !nextConversation.input &&
      typeof currentConversation.input === 'string' &&
      !!currentConversation.input
    if (!mergedMessages.protected && !keepDraft) continue
    conversations[conversationId] = {
      ...nextConversation,
      ...(mergedMessages.protected ? { messages: mergedMessages.messages } : {}),
      ...(keepDraft ? { input: currentConversation.input } : {}),
    }
    protectedHistory = true
  }

  if (!protectedHistory) return { value: nextValue, protected: false }

  const order = Array.isArray(next.conversationOrder)
    ? next.conversationOrder.filter((id): id is string => typeof id === 'string')
    : []
  for (const id of Object.keys(conversations)) {
    if (!order.includes(id)) order.push(id)
  }
  order.sort((left, right) => {
    const leftConversation = conversations[left] as ConversationShape | undefined
    const rightConversation = conversations[right] as ConversationShape | undefined
    const leftCreatedAt = numberOrInfinity(leftConversation?.createdAt)
    const rightCreatedAt = numberOrInfinity(rightConversation?.createdAt)
    return leftCreatedAt - rightCreatedAt || left.localeCompare(right)
  })

  return {
    value: {
      ...next,
      conversations,
      conversationOrder: order,
      activeConversationId:
        typeof next.activeConversationId === 'string' && conversations[next.activeConversationId]
          ? next.activeConversationId
          : next.activeConversationId === null && current.activeConversationId === null
            ? null
            : (order[0] ?? null),
    },
    protected: true,
  }
}

function mergeConversationMessages(
  currentValue: unknown,
  nextValue: unknown,
  normalizeRedundantRawText: boolean,
): { messages: unknown; protected: boolean } {
  if (!Array.isArray(currentValue) || !Array.isArray(nextValue)) {
    return Array.isArray(currentValue) && !Array.isArray(nextValue)
      ? { messages: currentValue, protected: true }
      : { messages: nextValue, protected: false }
  }

  let protectedHistory = false
  const currentById = new Map<string, unknown>()
  for (const message of currentValue) {
    const id = messageId(message)
    if (id) currentById.set(id, message)
  }

  const seen = new Set<string>()
  const messages = nextValue.map((message) => {
    const id = messageId(message)
    if (!id) return message
    seen.add(id)
    const currentMessage = currentById.get(id)
    if (!currentMessage) return message
    if (
      messagePayloadSize(currentMessage, normalizeRedundantRawText) <=
      messagePayloadSize(message, normalizeRedundantRawText)
    )
      return message
    protectedHistory = true
    return currentMessage
  })

  for (const message of currentValue) {
    const id = messageId(message)
    if (id ? seen.has(id) : messages.some((candidate) => isDeepStrictEqual(candidate, message))) {
      continue
    }
    messages.push(message)
    protectedHistory = true
  }

  if (protectedHistory) {
    messages.sort((left, right) => {
      const leftTimestamp = numberOrInfinity((left as MessageShape | null)?.timestamp)
      const rightTimestamp = numberOrInfinity((right as MessageShape | null)?.timestamp)
      return leftTimestamp - rightTimestamp
    })
  }
  return { messages, protected: protectedHistory }
}

function messageId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const id = (value as MessageShape).id
  return typeof id === 'string' && id ? id : null
}

function messagePayloadSize(value: unknown, normalizeRedundantRawText: boolean): number {
  if (!value || typeof value !== 'object') return 0
  const message = value as MessageShape
  const derivedRawText = normalizeRedundantRawText
    ? deriveAgentMessageRawText(message.content)
    : null
  return JSON.stringify({
    rawText:
      normalizeRedundantRawText && derivedRawText === message.rawText ? undefined : message.rawText,
    content: message.content,
    resources: message.resources,
  }).length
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
      typeof fixed.legacyDefaultPath !== 'string'
    )
      throw new Error('固定空间关联损坏，保留原关联与资料')
    if (
      fixed.personal &&
      fixed.company &&
      (fixed.personal.projectId === fixed.company.projectId ||
        resolve(fixed.personal.workspacePath) === resolve(fixed.company.workspacePath))
    )
      throw new Error('固定空间身份重复，保留原关联与资料')
  }
  return {
    version,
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

function getOwnerStateFileName(ownerKey?: string | null): string {
  if (!ownerKey) return 'unowned.json'
  return `${createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)}.json`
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
  private activeLocalWorkspace: ActiveLocalWorkspaceSnapshot = {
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
  private saveQueue: Promise<void> = Promise.resolve()
  private defaultWorkspaceQueue: Promise<unknown> = Promise.resolve()
  private fixedSpaceQueue: Promise<unknown> = Promise.resolve()
  private readonly workspaceQueues = new Map<string, Promise<unknown>>()
  private readonly pendingOperations = new Set<Promise<unknown>>()
  private readonly fixedSpacesListeners = new Set<() => void>()

  constructor(private readonly isOwnerSessionCurrent?: (id: string, sessionId: string) => boolean) {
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
    try {
      this.state = await this.readStateFile(this.stateFilePath)
      if (removeLegacyGlobalBrowserRestores(this.state)) await this.saveState()
      this.recordRecoveryTrace({
        event: 'state-index-loaded',
        outcome: 'primary',
      })
      console.log('[WorkspaceStateService] 工作台状态索引已加载')
    } catch (error: unknown) {
      if (isMissingFileError(error)) {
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
        if (removeLegacyGlobalBrowserRestores(this.state)) await this.saveState()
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
    await this.recoveryDiagnostics.flush()
  }

  async resolveLocalWorkspace(workspacePath: string): Promise<WorkspaceStateResolveResult> {
    try {
      const resolvedPath = await this.resolveLocalWorkspacePath(workspacePath)
      const fixed = this.state.fixedSpaces
      const bound = [fixed?.personal, fixed?.company].find(
        (ref) => ref?.workspacePath === workspacePath || ref?.workspacePath === resolvedPath,
      )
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
    options: { adoptExisting?: boolean } = {},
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

  /** Called after My Space / My Company bindings were committed. */
  onFixedSpacesChanged(listener: () => void): () => void {
    this.fixedSpacesListeners.add(listener)
    return () => this.fixedSpacesListeners.delete(listener)
  }

  private fixedOperation<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.fixedSpaceQueue.then(task)
    this.fixedSpaceQueue = operation.catch(() => {})
    return this.trackOperation(operation)
  }

  private async commitFixedSpaces(next: FixedSpaces): Promise<FixedSpaces> {
    this.assertCentralStateAvailable()
    this.saveQueue = this.saveQueue
      .catch(() => {})
      .then(async () => {
        await this.writeStateFile({ ...this.state, fixedSpaces: next })
        this.state.fixedSpaces = next
      })
    await this.saveQueue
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
    watchFile(file, { interval: 500, persistent: false }, changed)
    this.unwatchBrief = () => unwatchFile(file, changed)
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
    const snapshot =
      projectId &&
      (await this.readProjectSnapshot(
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
    const sections = snapshot
      ? snapshot.sections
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
    const home = app.getPath('home')
    const root = snapshot.workspaceKey
    return {
      ...snapshot,
      displayPath:
        root === home || root.startsWith(home + sep) ? '~' + root.slice(home.length) : root,
    }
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
  async getWorkspaceSettings(path: string): Promise<WorkspaceSettingsSnapshot> {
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

  async createWorkspace(input: CreateWorkspace): Promise<WorkspaceSettingsSnapshot> {
    const value = createWorkspaceSchema.parse(input)
    const parent = await this.resolveLocalWorkspacePath(value.parentPath)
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

  async diaryDocument(input: DiaryDocumentInput): Promise<DiaryDocument> {
    // A diary project's files always live in its own folder, under its configured directory.
    if (!input.workspacePath) throw Error('请先打开日记项目')
    const config = await this.getWorkspaceSettings(input.workspacePath)
    if (!config.settings.diary) throw Error('此项目未配置日记目录')
    const source = personalDiarySourceSchema.parse({
      version: 1,
      workspacePath: input.workspacePath,
      projectId: await this.getLocalProjectId(input.workspacePath),
      ...config.settings.diary,
    })
    await this.verifyLocalIdentity(source.workspacePath, source.projectId)
    return accessDiaryDocument(source, input)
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

  private assertIndependent(personal: FixedSpaceRef, company: FixedSpaceRef): void {
    const contains = (parent: string, child: string): boolean => {
      const rel = relative(parent, child)
      return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
    }
    if (
      personal.projectId === company.projectId ||
      contains(personal.workspacePath, company.workspacePath) ||
      contains(company.workspacePath, personal.workspacePath)
    )
      throw new Error(
        '我的空间与我的公司必须使用独立目录；不能是同一身份、目录别名或相互包含的目录',
      )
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

  async resolveFixedSpace(role: 'personal' | 'company'): Promise<string> {
    const ref = this.getFixedSpaces()[role]
    if (!ref)
      throw new Error(role === 'company' ? '请先选择已有公司或启用新公司' : '我的空间尚未初始化')
    const verified = await this.inspectFixedIdentity(ref.workspacePath, ref.projectId)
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
    if (fixed.company) this.assertIndependent(personal, fixed.company)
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
    const skipped: string[] = []
    for (const rel of files) if (await lstat(join(target, rel)).catch(() => null)) skipped.push(rel)
    return {
      sourcePath,
      diaryCount: scanned.diaryCount,
      latestFile: scanned.latestFile,
      fileCount: files.length,
      skipCount: skipped.length,
      skipped: skipped.slice(0, 20),
    }
  }

  /** Copies a reviewed history folder into My Space. Never overwrites, never touches the source. */
  async importDiaryHistory(preview: DiaryImportPreview): Promise<DiaryImportResult> {
    const personal = this.getFixedSpaces().personal
    if (!personal?.diaryRootConfirmed) throw Error('请先完成我的空间设置')
    const checked = await this.inspectDiaryImport(preview.sourcePath)
    if (checked.sourcePath !== preview.sourcePath || checked.fileCount !== preview.fileCount)
      throw Error('历史目录内容已变化，请重新核对')
    const target = await this.personalDiaryTarget()
    let copied = 0
    let skipped = 0
    for (const rel of await listImportFiles(checked.sourcePath)) {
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
    return { ...this.activeLocalWorkspace }
  }

  async setActiveLocalWorkspace(
    workspacePath: string | null,
  ): Promise<ActiveLocalWorkspaceSnapshot> {
    const canonicalPath = workspacePath ? await this.resolveLocalWorkspacePath(workspacePath) : null
    this.activeLocalWorkspace = {
      workspacePath: canonicalPath,
      generation: this.activeLocalWorkspace.generation + 1,
    }
    this.bindBriefWatcher()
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
    for (const ref of [fixed?.personal, fixed?.company])
      if (ref?.projectId === projectId) candidates.add(ref.workspacePath)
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
  private reconcileOwnerSessionIds(value: unknown, previous?: unknown): unknown {
    const saved = value as ConversationSnapshotShape | undefined
    if (!saved?.conversations) return value
    let conversations = saved.conversations
    for (const [id, item] of Object.entries(saved.conversations)) {
      if (
        id.startsWith('owner-desk-') &&
        this.deskArchiveTime &&
        item &&
        typeof item === 'object'
      ) {
        const at = this.deskArchiveTime(id.slice('owner-desk-'.length))
        const desk = item as { archivedAt?: number | null; ownerArchived?: boolean }
        if (
          (at && (!desk.ownerArchived || !desk.archivedAt)) ||
          (at === null && desk.ownerArchived)
        ) {
          if (conversations === saved.conversations) conversations = { ...conversations }
          conversations[id] = { ...desk, archivedAt: at, ownerArchived: !!at }
        }
      }
      if (
        !this.isOwnerSessionCurrent ||
        !isOwnerConversationId(id) ||
        !item ||
        typeof item !== 'object' ||
        !('sessionId' in item)
      )
        continue
      if (typeof item.sessionId !== 'string' || this.isOwnerSessionCurrent(id, item.sessionId))
        continue
      if (conversations === saved.conversations) conversations = { ...conversations }
      // A delayed renderer flush may arrive after the replacement session was already persisted.
      const prior = (previous as ConversationSnapshotShape | undefined)?.conversations?.[id] as
        | { sessionId?: string; sessionCompatibilityFingerprint?: string | null }
        | undefined
      const current =
        prior?.sessionId && this.isOwnerSessionCurrent(id, prior.sessionId) ? prior : null
      conversations[id] = {
        ...(conversations[id] as object),
        sessionId: current?.sessionId ?? null,
        sessionCompatibilityFingerprint: current?.sessionCompatibilityFingerprint ?? null,
      }
    }
    return conversations === saved.conversations ? value : { ...saved, conversations }
  }

  private async reconcileSnapshot(
    snapshot: WorkspaceStateSnapshot,
  ): Promise<WorkspaceStateSnapshot> {
    const section = snapshot.sections.agentConversations
    if (this.reconcileOwnerSessionIds(section) === section) return snapshot
    return this.setSection(
      snapshot.workspaceKey,
      'agentConversations',
      reconcileOwnerSessions,
      snapshot.ownerKey,
    )
  }

  async getSnapshot(
    workspaceKey?: string | null,
    ownerKey?: string | null,
  ): Promise<WorkspaceStateSnapshot> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateAvailable()
      const snapshot = this.getCentralSnapshot(workspaceKey, ownerKey)
      this.recordSnapshotSelection(snapshot, workspaceKey, ownerKey, 'central')
      await this.recoveryDiagnostics.flush()
      return this.reconcileSnapshot(snapshot)
    }

    const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)

    await this.workspaceQueues.get(getWorkspaceId(workspacePath, ownerKey))?.catch(() => {})
    try {
      const snapshot = await this.getLocalSnapshot(workspacePath, ownerKey, workspaceKey)
      await this.recoveryDiagnostics.flush()
      return this.reconcileSnapshot(snapshot)
    } catch (error) {
      this.recordRecoveryTrace({
        event: 'snapshot-missing',
        outcome: 'local-snapshot-read-failed',
        workspaceKey: workspacePath,
        ownerKey,
        source: 'empty',
      })
      await this.recoveryDiagnostics.flush()
      throw error
    }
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
            const current = this.getCentralSnapshot(workspaceKey, ownerKey)
            const protectedValue = this.protectSectionValue(current, section, value, options)
            if (isDeepStrictEqual(current.sections[section], protectedValue)) return current
            const next = this.withSection(current, workspaceKey, ownerKey, section, protectedValue)
            this.state.workspaces[next.workspaceId] = next
            await this.saveState()
            this.recordConversationWrite(workspaceKey, ownerKey, current, next, 'central')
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
        const current = await this.getLocalSnapshot(workspacePath, ownerKey, workspaceKey, false)
        const protectedValue = this.protectSectionValue(current, section, value, options)
        if (isDeepStrictEqual(current.sections[section], protectedValue)) return current
        const next = this.withSection(current, workspacePath, ownerKey, section, protectedValue)
        const source = await this.persistLocalSnapshot(workspacePath, ownerKey, next)
        this.recordConversationWrite(workspacePath, ownerKey, current, next, source)
        return next
      })
    })
    try {
      const snapshot = await this.trackOperation(operation)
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
          const current = await this.getLocalSnapshot(workspacePath, ownerKey, workspaceKey, false)
          const browserTabs = removeLegacyBrowserBookmarks(current.sections.browserTabs)
          if (isDeepStrictEqual(current.sections.browserTabs, browserTabs)) return current
          const next = this.withSection(
            current,
            workspacePath,
            ownerKey,
            'browserTabs',
            browserTabs,
          )
          await this.persistLocalSnapshot(workspacePath, ownerKey, next)
          return next
        })
      }),
    )
  }

  async clear(workspaceKey?: string | null, ownerKey?: string | null): Promise<void> {
    if (!workspaceKey || !isAbsolute(workspaceKey)) {
      this.assertCentralStateAvailable()
      await this.trackOperation(
        this.enqueueWorkspaceMutation(getWorkspaceId(workspaceKey, ownerKey), async () => {
          delete this.state.workspaces[getWorkspaceId(workspaceKey, ownerKey)]
          await this.saveState()
        }),
      )
      return
    }

    const operation = (async (): Promise<void> => {
      const workspacePath = await this.resolveLocalWorkspacePath(workspaceKey)
      await this.enqueueWorkspaceMutation(getWorkspaceId(workspacePath, ownerKey), async () => {
        const context = await this.ensureProjectContext(workspacePath)
        if (context.projectId) {
          const stateFilePath = this.getProjectStateFilePath(workspacePath, ownerKey)
          await Promise.all([
            rm(stateFilePath, { force: true }),
            rm(`${stateFilePath}.bak`, { force: true }),
          ])
        }
        delete this.state.workspaces[getWorkspaceId(workspacePath, ownerKey)]
        delete this.state.workspaces[getWorkspaceId(workspaceKey, ownerKey)]
        this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          Date.now(),
          context.writable ? 'project' : 'fallback',
          context.projectId,
        )
        await this.saveState()
      })
    })()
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
    for (const ref of [fixed?.personal, fixed?.company]) if (ref) paths.add(ref.workspacePath)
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
    if (snapshot) return normalizeSnapshot(snapshot, ownerKey, workspaceKey)
    return createEmptySnapshot(workspaceKey, ownerKey)
  }

  private async getLocalSnapshot(
    workspacePath: string,
    ownerKey?: string | null,
    legacyWorkspaceKey?: string,
    diagnoseSelection = true,
  ): Promise<WorkspaceStateSnapshot> {
    const context = await this.ensureProjectContext(workspacePath)
    if (context.projectId) {
      const projectSnapshot = await this.readProjectSnapshot(
        workspacePath,
        ownerKey,
        context,
        diagnoseSelection,
      )
      if (projectSnapshot) {
        const normalized = normalizeSnapshot(projectSnapshot, ownerKey, workspacePath)
        const changed = this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          normalized.updatedAt,
          'project',
          context.projectId,
        )
        if (changed) await this.saveState()
        return normalized
      }
    }
    if (!context.projectId) this.assertCentralStateAvailable()

    const canonicalId = getWorkspaceId(workspacePath, ownerKey)
    const legacyId = getWorkspaceId(legacyWorkspaceKey ?? workspacePath, ownerKey)
    const legacy = this.state.workspaces[canonicalId] ?? this.state.workspaces[legacyId]
    if (legacy) {
      const normalized = normalizeSnapshot(legacy, ownerKey, workspacePath)
      if (context.projectId && context.writable) {
        try {
          await this.writeProjectSnapshot(workspacePath, ownerKey, context.projectId, normalized)
          delete this.state.workspaces[canonicalId]
          delete this.state.workspaces[legacyId]
          this.recordLocalWorkspace(
            workspacePath,
            ownerKey,
            normalized.updatedAt,
            'project',
            context.projectId,
          )
          await this.saveState()
          if (diagnoseSelection) {
            this.recordSnapshotSelection(normalized, workspacePath, ownerKey, 'fallback')
          }
          return normalized
        } catch (error: unknown) {
          console.warn('[WorkspaceStateService] 项目状态迁移失败，使用 fallback:', error)
        }
      }

      this.state.workspaces[canonicalId] = normalized
      if (legacyId !== canonicalId) delete this.state.workspaces[legacyId]
      this.recordLocalWorkspace(
        workspacePath,
        ownerKey,
        normalized.updatedAt,
        'fallback',
        context.projectId,
      )
      await this.saveState()
      if (diagnoseSelection) {
        this.recordSnapshotSelection(normalized, workspacePath, ownerKey, 'fallback')
      }
      return normalized
    }

    const empty = createEmptySnapshot(workspacePath, ownerKey)
    const changed = this.recordLocalWorkspace(
      workspacePath,
      ownerKey,
      empty.updatedAt,
      context.writable ? 'project' : 'fallback',
      context.projectId,
    )
    if (changed) await this.saveState()
    if (diagnoseSelection) {
      this.recordRecoveryTrace({
        event: 'snapshot-missing',
        outcome: 'created-empty',
        workspaceKey: workspacePath,
        ownerKey,
        source: 'empty',
        summary: summarizeWorkspaceConversationSnapshot(empty.sections.agentConversations),
      })
    }
    return empty
  }

  private async persistLocalSnapshot(
    workspacePath: string,
    ownerKey: string | null | undefined,
    snapshot: WorkspaceStateSnapshot,
  ): Promise<'project-primary' | 'fallback'> {
    const context = await this.ensureProjectContext(workspacePath)
    const workspaceId = getWorkspaceId(workspacePath, ownerKey)

    if (context.projectId && context.writable) {
      try {
        await this.writeProjectSnapshot(workspacePath, ownerKey, context.projectId, snapshot)
        const removedFallback = Boolean(this.state.workspaces[workspaceId])
        delete this.state.workspaces[workspaceId]
        const indexChanged = this.recordLocalWorkspace(
          workspacePath,
          ownerKey,
          snapshot.updatedAt,
          'project',
          context.projectId,
        )
        if (removedFallback || indexChanged) await this.saveState()
        return 'project-primary'
      } catch (error: unknown) {
        console.warn('[WorkspaceStateService] 项目目录不可写，切换到全局 fallback:', error)
      }
    }

    this.assertCentralStateAvailable()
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

  private recordConversationWrite(
    workspaceKey: string | null | undefined,
    ownerKey: string | null | undefined,
    current: WorkspaceStateSnapshot,
    next: WorkspaceStateSnapshot,
    source: WorkspaceRecoveryTraceEntry['source'],
  ): void {
    if (current.sections.agentConversations === next.sections.agentConversations) return
    const previousSummary = summarizeWorkspaceConversationSnapshot(
      current.sections.agentConversations,
    )
    const summary = summarizeWorkspaceConversationSnapshot(next.sections.agentConversations)
    const regressed =
      summary.storedConversationCount < previousSummary.storedConversationCount ||
      summary.orderedConversationCount < previousSummary.orderedConversationCount ||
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
    options?: WorkspaceStateSetSectionOptions,
  ): unknown {
    if (section === 'browserTabs') {
      return protectLegacyBrowserBookmarks(current.sections.browserTabs, value)
    }
    if (section !== 'agentConversations') return value
    if (value === reconcileOwnerSessions)
      return this.reconcileOwnerSessionIds(current.sections.agentConversations)
    if (options?.clearActiveConversationId) {
      const saved = current.sections.agentConversations as ConversationSnapshotShape | undefined
      return saved?.activeConversationId === options.clearActiveConversationId
        ? { ...saved, activeConversationId: null }
        : saved
    }
    const mutationId = options?.conversationHistoryMutation?.conversationId
    if (
      mutationId?.startsWith('owner-desk-') &&
      this.deskArchiveTime?.(mutationId.slice('owner-desk-'.length))
    )
      throw Error('已删除 Bot 的主聊天归档只读')
    const result = protectConversationHistory(
      current.sections.agentConversations,
      value,
      options?.conversationHistoryMutation,
    )
    if (result.protected) {
      const previousSummary = summarizeWorkspaceConversationSnapshot(
        current.sections.agentConversations,
      )
      const requestedSummary = summarizeWorkspaceConversationSnapshot(value)
      this.recordRecoveryTrace({
        event: 'conversation-write-regression',
        outcome: 'protected-smaller-snapshot',
        workspaceKey: current.workspaceKey,
        ownerKey: current.ownerKey,
        summary: requestedSummary,
        previousSummary,
      })
    }
    return this.reconcileOwnerSessionIds(result.value, current.sections.agentConversations)
  }

  private async resolveLocalWorkspacePath(workspacePath: string): Promise<string> {
    if (!isAbsolute(workspacePath)) throw new Error('工作区路径必须是绝对路径')
    const resolvedPath = await realpath(workspacePath)
    const homePath = await realpath(app.getPath('home'))
    if (resolvedPath !== homePath && !resolvedPath.startsWith(`${homePath}${sep}`)) {
      throw new Error('工作区路径不在用户主目录下')
    }
    const info = await stat(resolvedPath)
    if (!info.isDirectory()) throw new Error('工作区路径不是目录')
    return resolvedPath
  }

  private async ensureProjectContext(workspacePath: string): Promise<ProjectContext> {
    const manifestPath = join(workspacePath, PROJECT_METADATA_DIR, PROJECT_MANIFEST_FILE)
    const manifestResult = await this.readProjectManifest(manifestPath)
    let manifest = manifestResult.status === 'ok' ? manifestResult.value : null

    if (!manifest) {
      if (manifestResult.status === 'unavailable') {
        return { workspacePath, projectId: null, writable: false }
      }

      const recoveredProjectId = await this.recoverProjectIdFromStateFiles(workspacePath)
      if (recoveredProjectId) {
        manifest = {
          version: PROJECT_FILE_VERSION,
          projectId: recoveredProjectId,
          createdAt: Date.now(),
        }
        try {
          await this.writeProjectManifest(manifestPath, manifest, false)
          return { workspacePath, projectId: manifest.projectId, writable: true }
        } catch {
          return { workspacePath, projectId: manifest.projectId, writable: false }
        }
      }

      if (manifestResult.status === 'invalid') {
        throw new Error('项目身份文件损坏，且无法从项目状态中恢复')
      }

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
    if (primary.status === 'ok') return primary

    const backup = await this.readProjectManifestFile(`${filePath}.bak`)
    if (backup.status === 'ok') {
      if (repair) await this.writeProjectManifest(filePath, backup.value, false).catch(() => {})
      return backup
    }
    if (primary.status === 'unavailable') return primary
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
    let fileNames: string[]
    try {
      fileNames = await readdir(stateDir)
    } catch (error: unknown) {
      if (isMissingFileError(error)) return null
      return null
    }

    const projectIds = new Set<string>()
    for (const fileName of fileNames) {
      if (!fileName.endsWith('.json') && !fileName.endsWith('.json.bak')) continue
      const result = await this.readProjectStateFile(join(stateDir, fileName))
      if (result.status === 'ok') projectIds.add(result.value.projectId)
    }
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
      } catch {
        // 原路径不存在时视为项目移动，不视为复制。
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

  private async readProjectSnapshot(
    workspacePath: string,
    ownerKey: string | null | undefined,
    context: ProjectContext,
    diagnoseSelection: boolean,
  ): Promise<WorkspaceStateSnapshot | null> {
    const stateFilePath = this.getProjectStateFilePath(workspacePath, ownerKey)
    const primary = await this.readProjectStateFile(stateFilePath)
    const backup = await this.readProjectStateFile(`${stateFilePath}.bak`)
    const candidates = [primary, backup]

    const matchingIndex = candidates.findIndex(
      (candidate) => candidate.status === 'ok' && candidate.value.projectId === context.projectId,
    )
    const matching = matchingIndex >= 0 ? candidates[matchingIndex] : null
    if (matching?.status === 'ok') {
      if (!diagnoseSelection) return matching.value.snapshot
      this.recordRecoveryTrace({
        event: 'snapshot-selected',
        outcome: matchingIndex === 0 ? 'project-primary' : 'project-backup',
        workspaceKey: workspacePath,
        ownerKey,
        source: matchingIndex === 0 ? 'project-primary' : 'project-backup',
        summary: summarizeWorkspaceConversationSnapshot(
          matching.value.snapshot.sections.agentConversations,
        ),
        primaryStatus: primary.status,
        backupStatus: backup.status,
      })
      return matching.value.snapshot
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
    }
    const structuralChange =
      !previous ||
      previous.workspaceKey !== next.workspaceKey ||
      previous.workspacePath !== next.workspacePath ||
      previous.ownerKey !== next.ownerKey ||
      previous.storage !== next.storage ||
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
    await mkdir(dirname(this.stateFilePath), { recursive: true })
    await writeFile(this.tempFilePath, JSON.stringify(state, null, 2), 'utf-8')
    await copyFile(this.stateFilePath, this.backupFilePath).catch((error: unknown) => {
      if (!isMissingFileError(error)) throw error
    })
    await rename(this.tempFilePath, this.stateFilePath)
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
  for (const year of await subdirs(base, /^\d{4}$/)) {
    for (const month of await subdirs(join(base, year), /^(0[1-9]|1[0-2])(-(0[1-9]|1[0-2]))?$/)) {
      const names = (await readdir(join(base, year, month), { withFileTypes: true }))
        .filter((e) => e.isFile() && /^\d{4}[_-].+\.md$/i.test(e.name))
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
