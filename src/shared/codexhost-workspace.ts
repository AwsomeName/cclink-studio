import type { CodexHostOriginKind } from './compute-slots'

/** Renderer-safe shapes for opening CodexHost remote workspaces (ADR 0045). Never tokens. */

export interface CodexHostWorkspaceError {
  code: string
  message: string
  /** Only the Studio-scoped session key and an opaque submission ID. */
  createdSessionId?: string
  pendingMessageId?: string
  /** Sanitized network code (e.g. `ECONNREFUSED`), never a URL or token. */
  networkCode?: string
  retryAfterSec?: number
}

export type CodexHostWorkspaceResult<T> =
  | { success: true; value: T }
  | { success: false; error: CodexHostWorkspaceError }

/** Files of one message are held in memory on both computers while they are copied. */
export const MAX_CODEXHOST_ATTACHMENT_BYTES = 64 * 1024 * 1024

export interface CodexHostAttachedFile {
  /** Absolute path on the remote computer, outside the project. */
  path: string
  name: string
  bytes: number
}

const ATTACHMENT_PATH = /\/\.codexhost\/web\/attachments\/files\/[0-9a-f]{64}\/[^/]+$/u

/** The only place outside the project that a remote file reference may point to. */
export function isCodexHostAttachmentPath(path: string | undefined): boolean {
  if (!path || /[\u0000-\u001f\u007f]/u.test(path)) return false
  const windows = /^[a-z]:\\/iu.test(path)
  if (windows ? path.includes('/') : !path.startsWith('/') || path.includes('\\')) return false
  const absolute = windows ? path.slice(2).replaceAll('\\', '/') : path
  return (
    ATTACHMENT_PATH.test(absolute) &&
    absolute
      .slice(1)
      .split('/')
      .every((part) => part && part !== '.' && part !== '..')
  )
}

export interface CodexHostMachine {
  /** Connection id from 设置 → CodexHost; becomes `RemoteWorkspaceRef.endpointId`. */
  id: string
  name: string
  originKind: CodexHostOriginKind
}

export interface CodexHostProjectSummary {
  name: string
  path: string
  threadCount: number
}

export interface CodexHostProjectList {
  machineId: string
  machineName: string
  hostname: string
  version: string
  homeDir?: string
  sharedFolder?: boolean
  /** Present only if the host has a first-clone implementation (ADR 0090). */
  firstClone?: boolean
  /** `false` when the Host's file service is down: the workspace still opens, without files. */
  filesAvailable: boolean
  projects: CodexHostProjectSummary[]
}

export type CodexHostPrepareOpenErrorCode =
  | 'INVALID_PATH'
  | 'WORKSPACE_NOT_FOUND'
  | 'ACCESS_DENIED'
  | 'UNVERIFIED_PATH'
  | 'NOT_A_DIRECTORY'
  | 'FILES_SERVICE_UNAVAILABLE'
  | 'UNREACHABLE'
  | 'TIMEOUT'
  | 'NOT_READY'
  | 'AUTH_FAILED'
  | 'LOCAL_TOKEN_REJECTED'
  | 'RATE_LIMITED'
  | 'INCOMPATIBLE'
  | 'NOT_CONFIGURED'
  | 'REMOTE_ERROR'

export type CodexHostPrepareOpenResult =
  | {
      ok: true
      path: string
      machineName: string
      filesAvailable: boolean
    }
  | {
      ok: false
      code: CodexHostPrepareOpenErrorCode
      message: string
      /** Normalized POSIX parent directory when `code === 'NOT_A_DIRECTORY'`. */
      parentDir?: string
      networkCode?: string
      retryAfterSec?: number
    }

export interface CodexHostDirectory {
  path: string
  parent: string | null
  children: string[]
  truncated?: boolean
}
export interface CodexHostSearch {
  hits: { path: string; line?: number }[]
  partial: boolean
}
