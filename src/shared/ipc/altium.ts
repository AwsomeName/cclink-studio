import { defineIpcCall } from './contract'

export const ALTIUM_INDEX_MAX_DEPTH = 2
export const ALTIUM_INDEX_MAX_FILES = 20
export const ALTIUM_INDEX_CACHE_LIMIT = 64

export interface AltiumIndexPartsRequest {
  /** Authorized file or folder paths to discover and index within the active workspace scope. */
  roots: string[]
  /** Bypass cached entries for these paths (used when the user clicks "重新扫描图纸"). */
  forceRefresh?: boolean
}

export interface AltiumIndexedPart {
  designator: string
  comment?: string
  footprint?: string
  side: 'top' | 'bottom' | 'unknown'
  partId?: number
  partCount?: number
}

export interface AltiumIndexedDocument {
  path: string
  fileName: string
  documentKind: 'schematic' | 'pcb'
  mtimeMs: number
  size: number
  projectPath?: string
  projectOrder?: number
  parts: AltiumIndexedPart[]
  pinNames: string[]
}

export type AltiumIndexSkipReason =
  | 'outside-workspace'
  | 'missing'
  | 'too-large'
  | 'limit-reached'
  | 'parse-failed'
  | 'unsupported'

export interface AltiumIndexSkippedEntry {
  path: string
  reason: AltiumIndexSkipReason
}

export interface AltiumIndexPartsResponse {
  documents: AltiumIndexedDocument[]
  skipped: AltiumIndexSkippedEntry[]
}

export interface AltiumApiContract {
  indexParts: (input: AltiumIndexPartsRequest) => Promise<AltiumIndexPartsResponse>
}

export const altiumIpc = {
  indexParts: defineIpcCall<[AltiumIndexPartsRequest], AltiumIndexPartsResponse>(
    'altium:indexParts',
  ),
} as const
