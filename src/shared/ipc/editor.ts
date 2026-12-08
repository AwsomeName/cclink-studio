import { isBoundedIpcEventString, isBoundedIpcEventPayload } from './event-payload'
import type { FsFileRelocationMove } from './fs'
import { defineIpcCall } from './contract'

export type EditorContentUpdateType = 'write' | 'append' | 'insert'

export interface EditorContentUpdate {
  /** 唯一请求 ID */
  id: string
  /** 操作类型 */
  type: EditorContentUpdateType
  /** Markdown 内容 */
  content: string
  /** 目标文件路径（空 = 当前活跃编辑器） */
  filePath?: string
  /** 插入位置（仅 insert 类型） */
  position?: string
  /** 用于创建新 Tab 时的标题 */
  title?: string
  /** 时间戳 */
  timestamp: number
}

export interface EditorReadRequest {
  id: string
  filePath?: string
}

export interface EditorSaveRequest {
  id: string
  filePath?: string
}

/** Main asks the renderer whether an Agent write would land under an open document session. */
export interface EditorSessionStateRequest {
  id: string
  filePath: string
}

export interface EditorSessionState {
  /** The file has an editor session in this window (any Tab or page-embedded editor). */
  open: boolean
  /** The session holds edits that are not on disk yet. */
  dirty: boolean
  /** The session is showing an unresolved external-change conflict. */
  conflict: boolean
}

function parseEditorRequest<T extends EditorReadRequest | EditorSaveRequest>(
  value: unknown,
): T | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const request = value as Partial<T>
  if (
    typeof request.id !== 'string' ||
    request.id.length === 0 ||
    request.id.length > 256 ||
    request.id.includes('\0')
  ) {
    return null
  }
  if (
    request.filePath !== undefined &&
    (typeof request.filePath !== 'string' ||
      request.filePath.length === 0 ||
      request.filePath.length > 32_768 ||
      request.filePath.includes('\0'))
  ) {
    return null
  }
  return value as T
}

export const parseEditorReadRequest = (value: unknown): EditorReadRequest | null =>
  parseEditorRequest<EditorReadRequest>(value)

export const parseEditorSaveRequest = (value: unknown): EditorSaveRequest | null =>
  parseEditorRequest<EditorSaveRequest>(value)

export const parseEditorSessionStateRequest = (
  value: unknown,
): EditorSessionStateRequest | null => {
  const request = parseEditorRequest<EditorSaveRequest>(value)
  return request?.filePath ? { id: request.id, filePath: request.filePath } : null
}

export interface RelocationPrepare {
  id: string
  workspacePath: string
  sourcePaths: string[]
  targetPaths: string[]
}
export interface RelocationPrepareResult {
  id: string
  ok: boolean
  lockId?: string
  dirtyPaths?: string[]
  activeWorkspaceMismatch?: boolean
}
export interface RelocationCommit {
  id: string
  workspacePath: string
  operationId: string
  lockId?: string
  moves: Array<FsFileRelocationMove & { companionMoves?: FsFileRelocationMove[] }>
  relocatedMarkdownTargets: string[]
}
export interface RelocationCommitResult {
  id: string
  applied: boolean
  deferredToRecovery?: boolean
  warnings?: string[]
}
export interface RelocationAbort {
  lockId: string
  reason: string
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
const validPath = (value: unknown): value is string =>
  isBoundedIpcEventString(value, 4096) && value.trim() !== ''
const validId = (value: unknown): value is string =>
  isBoundedIpcEventString(value, 256) && /^[a-zA-Z0-9_-]+$/.test(value)
const validPaths = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 200 && value.every(validPath)
function validMove(value: unknown): value is FsFileRelocationMove {
  return record(value) && validPath(value.sourcePath) && validPath(value.targetPath)
}
function bounded(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    isBoundedIpcEventPayload(value, {
      maxTotalStringLength: 4_110_000,
      maxDepth: 6,
      maxArrayLength: 200,
      maxStringLength: 4096,
      maxObjectKeys: 8,
    })
  )
}
export function parseRelocationPrepare(value: unknown): RelocationPrepare | null {
  if (
    !bounded(value) ||
    !validId(value.id) ||
    !validPath(value.workspacePath) ||
    !validPaths(value.sourcePaths) ||
    !validPaths(value.targetPaths) ||
    !value.sourcePaths.length ||
    value.sourcePaths.length !== value.targetPaths.length
  )
    return null
  return {
    id: value.id,
    workspacePath: value.workspacePath,
    sourcePaths: value.sourcePaths,
    targetPaths: value.targetPaths,
  }
}
export function parseRelocationCommit(value: unknown): RelocationCommit | null {
  if (
    !bounded(value) ||
    !validId(value.id) ||
    !validId(value.operationId) ||
    !validPath(value.workspacePath) ||
    (value.lockId !== undefined && !validId(value.lockId)) ||
    !validPaths(value.relocatedMarkdownTargets) ||
    !Array.isArray(value.moves) ||
    !value.moves.length ||
    !value.moves.every(
      (move) =>
        validMove(move) &&
        (!('companionMoves' in move) ||
          move.companionMoves === undefined ||
          (Array.isArray(move.companionMoves) &&
            move.companionMoves.length <= 1 &&
            move.companionMoves.every(validMove))),
    )
  )
    return null
  return {
    id: value.id,
    operationId: value.operationId,
    workspacePath: value.workspacePath,
    lockId: value.lockId,
    moves: value.moves.map(({ sourcePath, targetPath, companionMoves }) => ({
      sourcePath,
      targetPath,
      ...(companionMoves
        ? {
            companionMoves: companionMoves.map((move: FsFileRelocationMove) => ({
              sourcePath: move.sourcePath,
              targetPath: move.targetPath,
            })),
          }
        : {}),
    })),
    relocatedMarkdownTargets: value.relocatedMarkdownTargets,
  }
}
export function parseRelocationAbort(value: unknown): RelocationAbort | null {
  return bounded(value) && validId(value.lockId) && isBoundedIpcEventString(value.reason, 256)
    ? { lockId: value.lockId, reason: value.reason }
    : null
}

export interface EditorApiContract {
  onRelocationPrepareRequest: (callback: (request: RelocationPrepare) => void) => () => void
  onRelocationCommitRequest: (callback: (request: RelocationCommit) => void) => () => void
  onRelocationAbort: (callback: (request: RelocationAbort) => void) => () => void
  relocationPrepareResult: (result: RelocationPrepareResult) => Promise<void>
  relocationCommitResult: (result: RelocationCommitResult) => Promise<void>
  onReadRequest: (callback: (request: EditorReadRequest) => void) => () => void
  readResponse: (id: string, content: string) => Promise<void>
  onSaveRequest: (callback: (request: EditorSaveRequest) => void) => () => void
  saveResult: (id: string, success: boolean, error?: string) => Promise<void>
  onSessionStateRequest: (callback: (request: EditorSessionStateRequest) => void) => () => void
  sessionStateResult: (id: string, state: EditorSessionState) => Promise<void>
}

export const editorIpc = {
  relocationPrepareResult: defineIpcCall<[result: RelocationPrepareResult], void>(
    'editor:relocationPrepareResult',
  ),
  relocationCommitResult: defineIpcCall<[result: RelocationCommitResult], void>(
    'editor:relocationCommitResult',
  ),
  readResponse: defineIpcCall<[id: string, content: string], void>('editor:readResponse'),
  saveResult: defineIpcCall<[id: string, success: boolean, error: string | undefined], void>(
    'editor:saveResult',
  ),
  sessionStateResult: defineIpcCall<[id: string, state: EditorSessionState], void>(
    'editor:sessionStateResult',
  ),
} as const

export const editorIpcEvents = {
  readRequest: 'editor:readRequest',
  saveRequest: 'editor:saveRequest',
  sessionStateRequest: 'editor:sessionStateRequest',
  relocationPrepareRequest: 'editor:relocationPrepareRequest',
  relocationCommitRequest: 'editor:relocationCommitRequest',
  relocationAbort: 'editor:relocationAbort',
} as const
