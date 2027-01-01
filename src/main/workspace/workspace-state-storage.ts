import { stripLiveTerminalRecord } from '../../shared/tab-workspace'
import { updateCclinkStudioExcludeBlock } from '../git/cclink-studio-path-policy'
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import type {
  WorkspaceRecoveryTraceEntry,
  WorkspaceStateSnapshot,
} from '../../shared/ipc/workspace-state'
import {
  type WorkspaceStateFile,
  type ProjectManifest,
  type ProjectWorkspaceStateFile,
  type FileReadResult,
  PROJECT_FILE_VERSION,
  assertSupportedVersion,
  isPlainObject,
  decodeCentralState,
  getOwnerStateFileName,
  normalizeSnapshot,
  decodeProjectManifest,
  decodeProjectState,
} from './workspace-state-codec'

export const PROJECT_METADATA_DIR = '.cclink-studio'
export const PROJECT_MANIFEST_FILE = 'project.json'
export const PROJECT_STATE_DIR = 'state'
export function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

export function diagnosticFileStatus(error: unknown): WorkspaceRecoveryTraceEntry['primaryStatus'] {
  if (isMissingFileError(error)) return 'missing'
  return error instanceof SyntaxError ? 'invalid' : 'unavailable'
}

export async function readProjectManifest(
  filePath: string,
  repair = true,
): Promise<FileReadResult<ProjectManifest>> {
  const primary = await readProjectManifestFile(filePath)
  if (primary.status === 'ok' || primary.status === 'unavailable') return primary

  const backup = await readProjectManifestFile(`${filePath}.bak`)
  if (backup.status === 'ok') {
    if (repair) await writeProjectManifest(filePath, backup.value, false).catch(() => {})
    return backup
  }
  if (backup.status === 'unavailable') return backup
  if (primary.status === 'invalid') return primary
  if (backup.status === 'invalid') return backup
  return { status: 'missing' }
}

async function readProjectFile<T>(
  filePath: string,
  decode: (contents: string) => FileReadResult<T>,
): Promise<FileReadResult<T>> {
  try {
    return decode(await readFile(filePath, 'utf8'))
  } catch (error: unknown) {
    if (isMissingFileError(error)) return { status: 'missing' }
    if (error instanceof SyntaxError) return { status: 'invalid', error }
    return { status: 'unavailable', error }
  }
}

export function readProjectManifestFile(filePath: string) {
  return readProjectFile(filePath, decodeProjectManifest)
}
export function readProjectStateFile(filePath: string) {
  return readProjectFile(filePath, decodeProjectState)
}
export function getProjectStateFilePath(workspacePath: string, ownerKey?: string | null): string {
  return join(
    workspacePath,
    PROJECT_METADATA_DIR,
    PROJECT_STATE_DIR,
    getOwnerStateFileName(ownerKey),
  )
}

// Other sections can trigger a rewrite of legacy tabs before the renderer saves them again.
function snapshotForStorage(snapshot: WorkspaceStateSnapshot): WorkspaceStateSnapshot {
  const section = snapshot.sections.tabs
  if (!isPlainObject(section) || !Array.isArray(section.tabs)) return snapshot
  const tabs = section.tabs.map((tab) => (isPlainObject(tab) ? stripLiveTerminalRecord(tab) : tab))
  return { ...snapshot, sections: { ...snapshot.sections, tabs: { ...section, tabs } } }
}

export async function writeProjectSnapshot(
  workspacePath: string,
  ownerKey: string | null | undefined,
  projectId: string,
  snapshot: WorkspaceStateSnapshot,
): Promise<void> {
  const stateFilePath = getProjectStateFilePath(workspacePath, ownerKey)
  const tempFilePath = `${stateFilePath}.${process.pid}.tmp`
  const backupFilePath = `${stateFilePath}.bak`
  const payload: ProjectWorkspaceStateFile = {
    version: PROJECT_FILE_VERSION,
    projectId,
    snapshot: snapshotForStorage(normalizeSnapshot(snapshot, ownerKey, workspacePath)),
  }

  await ensureProjectStateGitExclude(workspacePath)
  await mkdir(dirname(stateFilePath), { recursive: true })
  await writeFile(tempFilePath, JSON.stringify(payload, null, 2), 'utf-8')
  const primary = await readProjectStateFile(stateFilePath)
  if (primary.status === 'ok' && primary.value.projectId === projectId) {
    await copyFile(stateFilePath, backupFilePath)
  }
  await rename(tempFilePath, stateFilePath)
}

export async function writeProjectManifest(
  filePath: string,
  manifest: ProjectManifest,
  preserveCurrent = true,
): Promise<void> {
  const tempFilePath = `${filePath}.${process.pid}.tmp`
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(tempFilePath, JSON.stringify(manifest, null, 2), 'utf-8')
  if (preserveCurrent) {
    const current = await readProjectManifestFile(filePath)
    if (current.status === 'ok') await copyFile(filePath, `${filePath}.bak`)
  }
  await rename(tempFilePath, filePath)
}

// Worktrees share one exclude file, and projects save concurrently. Only one may rewrite
// it at a time: reading while another truncates would drop the user's own rules.
let excludeWrites: Promise<void> = Promise.resolve()

export async function ensureProjectStateGitExclude(workspacePath: string): Promise<void> {
  try {
    const gitDir = await resolveGitDirectory(workspacePath)
    if (!gitDir) return
    const commonGitDir = await resolveGitCommonDirectory(gitDir)
    const excludePath = join(commonGitDir, 'info', 'exclude')
    const rules = [
      `/${PROJECT_METADATA_DIR}/${PROJECT_MANIFEST_FILE}`,
      `/${PROJECT_METADATA_DIR}/${PROJECT_STATE_DIR}/`,
    ]
    const plan = async () => {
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
      return next === current ? null : next
    }
    if ((await plan()) === null) return
    const write = excludeWrites.then(async () => {
      const next = await plan()
      if (next === null) return
      await mkdir(dirname(excludePath), { recursive: true })
      await writeFile(excludePath, next, 'utf8')
    })
    excludeWrites = write.catch(() => {})
    await write
  } catch {
    // Git 本地排除失败不阻断项目状态保存。
  }
}

async function resolveGitDirectory(workspacePath: string): Promise<string | null> {
  const markerPath = join(workspacePath, '.git')
  const marker = await stat(markerPath)
  if (marker.isDirectory()) return markerPath
  if (!marker.isFile()) return null

  const content = await readFile(markerPath, 'utf-8')
  const match = /^gitdir:\s*(.+)\s*$/im.exec(content)
  return match?.[1] ? resolve(workspacePath, match[1]) : null
}

async function resolveGitCommonDirectory(gitDir: string): Promise<string> {
  try {
    const commonDir = (await readFile(join(gitDir, 'commondir'), 'utf-8')).trim()
    return commonDir ? resolve(gitDir, commonDir) : gitDir
  } catch (error: unknown) {
    if (isMissingFileError(error)) return gitDir
    throw error
  }
}

export async function readStateFile(filePath: string) {
  return decodeCentralState(await readFile(filePath))
}

/** Only the verified original bytes may be rotated, including pre-migration V1. */
export async function readCentralWriteSource(filePath: string): Promise<Buffer | null> {
  try {
    const bytes = await readFile(filePath)
    assertSupportedVersion(decodeCentralState(bytes).version)
    return bytes
  } catch (error) {
    if (isMissingFileError(error) || error instanceof SyntaxError) return null
    throw error
  }
}

export async function writeStateFile(
  stateFilePath: string,
  state: WorkspaceStateFile,
  source?: Buffer | null,
): Promise<void> {
  const backupFilePath = stateFilePath + '.bak'
  const tempFilePath = stateFilePath + '.' + process.pid + '.tmp'
  assertSupportedVersion(state.version)
  const bytes = source === undefined ? await readCentralWriteSource(stateFilePath) : source
  if (bytes) {
    const backupTemp = backupFilePath + '.' + process.pid + '.tmp'
    await writeFile(backupTemp, bytes)
    await rename(backupTemp, backupFilePath)
  }
  await mkdir(dirname(stateFilePath), { recursive: true })
  const workspaces = Object.fromEntries(
    Object.entries(state.workspaces).map(([id, snapshot]) => [id, snapshotForStorage(snapshot)]),
  )
  await writeFile(tempFilePath, JSON.stringify({ ...state, workspaces }, null, 2), 'utf8')
  await rename(tempFilePath, stateFilePath)
}
