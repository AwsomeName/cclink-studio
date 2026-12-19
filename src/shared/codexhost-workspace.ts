import type { CodexHostOriginKind } from './compute-slots'

/** Renderer-safe shapes for opening CodexHost remote workspaces (ADR 0045). Never tokens. */

export interface CodexHostWorkspaceError {
  code: string
  message: string
  /** Sanitized network code (e.g. `ECONNREFUSED`), never a URL or token. */
  networkCode?: string
  retryAfterSec?: number
}

export type CodexHostWorkspaceResult<T> =
  | { success: true; value: T }
  | { success: false; error: CodexHostWorkspaceError }

export interface CodexHostMachine {
  /** Connection id from 设置 → 远程设备与主机; becomes `RemoteWorkspaceRef.endpointId`. */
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
export type CodexHostPreview =
  | { kind: 'text'; text: string; prefix?: { shown: number; total: number } }
  | { kind: 'media'; id: string; url: string; mediaKind: 'video' | 'audio' }
  | { kind: 'altium'; drawing: import('./altium-preview').AltiumDrawingPreview }
  | { kind: 'gerber'; geometry: import('./ipc/hardware').GerberLayerGeometry }
  | { kind: 'pdf'; content: string }
  /** Whole-file base64 for the 3D viewer; remote STEP arrives converted to STL. */
  | { kind: 'model'; content: string; extension: string }
  | { kind: 'image'; url: string }
  | { kind: 'placeholder'; bytes: number; reason: string }
