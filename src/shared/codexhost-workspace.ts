import type { CodexHostOriginKind } from './compute-slots'

/** Renderer-safe shapes for opening CodexHost remote workspaces (ADR 0045). Never tokens. */

export type CodexHostWorkspaceResult<T> =
  | { success: true; value: T }
  | { success: false; error: { code: string; message: string } }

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
  /** `false` when the Host's file service is down: the workspace still opens, without files. */
  filesAvailable: boolean
  projects: CodexHostProjectSummary[]
}

export interface CodexHostDirectory {
  path: string
  parent: string | null
  children: string[]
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
