import { type LocalExternalTabs } from './local-external-tabs'
import { fixedSpaceRefs } from '../../shared/fixed-spaces'
import { hubRepo } from '../../shared/project-hub'
import { createHash } from 'crypto'
import { isAbsolute, resolve } from 'path'
import type {
  FixedSpaceRef,
  FixedSpaces,
  WorkspaceStateLocalWorkspaceSummary,
  WorkspaceStateSnapshot,
} from '../../shared/ipc/workspace-state'

export interface WorkspaceStateIndexEntry extends WorkspaceStateLocalWorkspaceSummary {
  directoryIdentity?: string
  storage: 'project' | 'fallback'
  projectId: string | null
}

export interface WorkspaceStateFile {
  /** Keyed by the same owner + workspace ID as the central index. */
  localExternalTabs?: Record<string, LocalExternalTabs>
  version: number
  fixedSpaces?: FixedSpaces
  /** 全局/非本地状态，以及只读项目的 fallback。 */
  workspaces: Record<string, WorkspaceStateSnapshot>
  /** 本地项目只保留定位索引，不保存项目现场。 */
  localWorkspaces: Record<string, WorkspaceStateIndexEntry>
}

export interface ProjectManifest {
  version: 1
  projectId: string
  createdAt: number
  forkedFromProjectId?: string
}

export interface ProjectWorkspaceStateFile {
  version: 1
  projectId: string
  snapshot: WorkspaceStateSnapshot
}

export type FileReadResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'missing' }
  | { status: 'invalid'; error: unknown }
  | { status: 'unavailable'; error: unknown }

export const CURRENT_FILE_VERSION = 2
export const PROJECT_FILE_VERSION = 1
const GLOBAL_WORKSPACE_ID = 'global'
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export class MissingConversationBaseError extends Error {
  constructor() {
    super('会话历史已变化，需要重新提交完整会话')
  }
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

function isObjectDictionary(value: unknown): value is Record<string, Record<string, unknown>> {
  return isPlainObject(value) && Object.values(value).every(isPlainObject)
}

function validIdentityFields(entry: Record<string, unknown>) {
  return (
    ['workspaceKey', 'workspacePath', 'ownerKey', 'projectId', 'directoryIdentity'].every(
      (key) => entry[key] == null || typeof entry[key] === 'string',
    ) &&
    (entry.workspaceId === undefined || typeof entry.workspaceId === 'string') &&
    (entry.updatedAt === undefined || typeof entry.updatedAt === 'number')
  )
}

function validExternalTabs(value: unknown) {
  if (!isPlainObject(value)) return false
  const { tabs, editorDrafts, browserTabs, recentlyClosedTabs } = value
  return (
    (tabs === undefined ||
      (isPlainObject(tabs) &&
        Array.isArray(tabs.items) &&
        tabs.items.every(
          (item) => isPlainObject(item) && Number.isInteger(item.index) && isPlainObject(item.tab),
        ) &&
        (tabs.activeTabId == null || typeof tabs.activeTabId === 'string'))) &&
    (editorDrafts === undefined || isObjectDictionary(editorDrafts)) &&
    (browserTabs === undefined || isObjectDictionary(browserTabs)) &&
    (recentlyClosedTabs === undefined ||
      (Array.isArray(recentlyClosedTabs) && recentlyClosedTabs.every(isPlainObject)))
  )
}

function validatedEntries<T>(value: Record<string, T>, accepts: (entry: unknown) => boolean) {
  const all = isPlainObject(value) ? Object.entries(value) : []
  const kept = all.filter(([, entry]) => accepts(entry))
  return {
    valid: isPlainObject(value) && all.length === kept.length,
    entries: Object.fromEntries(kept) as Record<string, T>,
  }
}

function migrateWorkspaceStateFile(raw: unknown) {
  const input = (raw ?? {}) as Partial<WorkspaceStateFile>
  if (
    !isObjectDictionary(input.workspaces) ||
    Object.values(input.workspaces).some(
      (snapshot) => !validIdentityFields(snapshot) || !isPlainObject(snapshot.sections),
    ) ||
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
  // Optional projections may be ignored for startup, but their original bytes are unsafe to rotate.
  let canRotate = version <= CURRENT_FILE_VERSION
  if (input.localWorkspaces !== undefined) {
    const { entries, valid } = validatedEntries(
      input.localWorkspaces,
      (entry) =>
        isPlainObject(entry) &&
        validIdentityFields(entry) &&
        typeof entry.workspacePath === 'string' &&
        isAbsolute(entry.workspacePath) &&
        (entry.storage === undefined ||
          entry.storage === 'project' ||
          entry.storage === 'fallback'),
    )
    if (!valid) {
      canRotate = false
      if (version === input.version) file.localWorkspaces = entries
    }
  }
  if (input.localExternalTabs !== undefined) {
    const { entries, valid } = validatedEntries(input.localExternalTabs, validExternalTabs)
    if (!valid) {
      canRotate = false
      if (file.localExternalTabs !== undefined) file.localExternalTabs = entries
    }
  }
  if (file.fixedSpaces !== undefined) {
    const fixed = file.fixedSpaces
    if (fixed.hubRepository !== undefined && !hubRepo.safeParse(fixed.hubRepository).success) {
      canRotate = false
      delete fixed.hubRepository
    }
    if (
      fixed.hubDirectory !== undefined &&
      (typeof fixed.hubDirectory !== 'string' || !isAbsolute(fixed.hubDirectory))
    ) {
      canRotate = false
      delete fixed.hubDirectory
    }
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
  const state: WorkspaceStateFile = {
    version,
    ...(file.localExternalTabs ? { localExternalTabs: file.localExternalTabs } : {}),
    ...(file.fixedSpaces ? { fixedSpaces: file.fixedSpaces } : {}),
    workspaces: file.workspaces ?? {},
    localWorkspaces: file.localWorkspaces ?? {},
  }
  return { state, canRotate }
}

export class FutureWorkspaceStateError extends Error {}

export function assertSupportedVersion(version: number) {
  if (version > CURRENT_FILE_VERSION)
    throw new FutureWorkspaceStateError('工作台数据来自较新版本，已暂停写回')
}

export function decodeCentralState(bytes: Buffer): WorkspaceStateFile {
  return inspectCentralState(bytes).state
}

export function inspectCentralState(bytes: Buffer): {
  state: WorkspaceStateFile
  canRotate: boolean
} {
  const raw: unknown = JSON.parse(bytes.toString('utf8'))
  const version = isPlainObject(raw) ? raw.version : undefined
  // A future format is never evidence of corruption. Keep compatible projections readable.
  if (typeof version === 'number' && Number.isInteger(version) && version > CURRENT_FILE_VERSION) {
    try {
      return migrateWorkspaceStateFile(raw)
    } catch {
      return { state: { version, workspaces: {}, localWorkspaces: {} }, canRotate: false }
    }
  }
  try {
    return migrateWorkspaceStateFile(raw)
  } catch (error) {
    throw new SyntaxError(error instanceof Error ? error.message : '工作台状态结构无效', {
      cause: error,
    })
  }
}

export function removeLegacyGlobalBrowserRestores(file: WorkspaceStateFile): boolean {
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

export function getWorkspaceId(workspaceKey?: string | null, ownerKey?: string | null): string {
  if (!workspaceKey && !ownerKey) return GLOBAL_WORKSPACE_ID
  return createHash('sha256')
    .update(`${ownerKey}\0${workspaceKey || GLOBAL_WORKSPACE_ID}`)
    .digest('hex')
    .slice(0, 16)
}

export function getEmptyOwnerWorkspaceId(workspaceKey: string): string {
  return createHash('sha256').update(`\0${workspaceKey}`).digest('hex').slice(0, 16)
}

export function getCandidateCentralWorkspaceIds(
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

export function getOwnerStateStem(ownerKey?: string | null): string {
  if (!ownerKey) return 'unowned'
  return createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
}

export function getOwnerStateFileName(ownerKey?: string | null): string {
  return `${getOwnerStateStem(ownerKey)}.json`
}

export function getOwnerConversationsDirName(ownerKey?: string | null): string {
  return `${getOwnerStateStem(ownerKey)}.conversations`
}

export function createEmptySnapshot(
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

export function normalizeSnapshot(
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

export function decodeProjectManifest(contents: string): FileReadResult<ProjectManifest> {
  const parsed = JSON.parse(contents) as Partial<ProjectManifest>
  if (
    parsed.version !== PROJECT_FILE_VERSION ||
    typeof parsed.projectId !== 'string' ||
    typeof parsed.createdAt !== 'number' ||
    (parsed.forkedFromProjectId !== undefined && typeof parsed.forkedFromProjectId !== 'string')
  ) {
    return { status: 'invalid', error: new Error('项目身份文件格式无效') }
  }
  return { status: 'ok', value: parsed as ProjectManifest }
}
export function decodeProjectState(contents: string): FileReadResult<ProjectWorkspaceStateFile> {
  const parsed = JSON.parse(contents) as Partial<ProjectWorkspaceStateFile>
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
}
