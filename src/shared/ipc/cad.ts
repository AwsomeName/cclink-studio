import type { DesignAction, DesignResult } from '../cad/speaker-fit'
import type { TaskResult } from './task-common'
import type { CadBackend } from '../settings-constants'
import type { LegacyPartGroup, PartSnapshot } from '../cad/part'
import { defineIpcCall } from './contract'

export type CadPreviewFormat = 'stl' | 'obj' | 'glb'

export type CadModelPreviewMode = 'native-mesh' | 'cad-conversion' | 'unsupported'

export type CadModelUnit = 'mm' | 'model-units' | 'unknown'

export type CadModelUnitConfidence = 'cad-backend' | 'mesh-derived' | 'unknown'

export type CadErrorCode =
  | 'backend-not-configured'
  | 'backend-not-found'
  | 'backend-not-implemented'
  | 'backend-version-unsupported'
  | 'conversion-timeout'
  | 'conversion-empty-output'
  | 'source-file-invalid'
  | 'reverse-conversion-unsupported'
  | 'unsupported-format'
  | 'unknown'

export interface CadConversionError {
  code: CadErrorCode
  message: string
  detail?: string
  retryable: boolean
}

export interface CadDiagnostic {
  level: 'info' | 'warning' | 'error'
  message: string
  detail?: string
}

export interface CadBackendStatus {
  kind: CadBackend
  available: boolean
  version?: string
  path?: string
  source:
    | 'disabled'
    | 'configured'
    | 'known-path'
    | 'shell-path'
    | 'bundled'
    | 'managed'
    | 'not-found'
  error?: CadConversionError
}

export interface CadConvertRequest {
  inputPath: string
  targetFormat?: CadPreviewFormat
  force?: boolean
}

export interface CadVector3 {
  x: number
  y: number
  z: number
}

export interface CadModelBounds {
  min: CadVector3
  max: CadVector3
  size: CadVector3
}

export interface CadModelMetadata {
  inputPath: string
  sourceHash?: string
  previewPath?: string
  previewFormat?: CadPreviewFormat
  bounds?: CadModelBounds
  unit: CadModelUnit
  unitConfidence: CadModelUnitConfidence
  generatedAt: string
  generator: string
  diagnostics: CadDiagnostic[]
}

export interface CadConvertResult {
  success: boolean
  previewRef?: string
  previewPath?: string
  format?: CadPreviewFormat
  sourceHash?: string
  cached?: boolean
  metadata?: CadModelMetadata
  diagnostics: CadDiagnostic[]
  error?: CadConversionError
}

export interface CadPreviewPayload {
  previewRef: string
  format: CadPreviewFormat
  content: string
  encoding: 'base64'
  byteLength: number
}

export interface CadModelSupport {
  inputPath: string
  extension: string
  mode: CadModelPreviewMode
  canPreview: boolean
  requiresBackend: boolean
  preferredFormat?: CadPreviewFormat
  backend?: CadBackendStatus
  message: string
}

export interface CadCacheStatus {
  enabled: boolean
  limitMb: number
  cachePath: string
  entryCount: number
  bytes: number
}

export interface CadInspectModelResult {
  support: CadModelSupport
  sourceHash?: string
  cacheHit: boolean
  metadata?: CadModelMetadata
  diagnostics: CadDiagnostic[]
}

export type DesignRequest =
  | DesignAction
  | {
      ref: import('../workspace-ref').ProjectRef
      generation: number
      id: string
      action: DesignAction | { kind: 'cancel' }
    }

export interface CadApiContract {
  designStep(input: DesignRequest): Promise<TaskResult<DesignResult>>
  getBackendStatus(): Promise<CadBackendStatus>
  getModelSupport(inputPath: string): Promise<CadModelSupport>
  inspectModel(inputPath: string): Promise<CadInspectModelResult>
  getCacheStatus(): Promise<CadCacheStatus>
  clearCache(): Promise<CadCacheStatus>
  convertModel(request: CadConvertRequest): Promise<CadConvertResult>
  readPreview(previewRef: string): Promise<CadPreviewPayload>
  listParts(): Promise<PartListItem[]>
  getPart(partDir: string): Promise<PartSnapshot>
  setPartCurrentVersion(partDir: string, versionId: string): Promise<PartSnapshot>
  createPart(name: string): Promise<PartSnapshot>
  listLegacyPartGroups(): Promise<LegacyPartGroup[]>
  adoptLegacyPartGroup(rootId: string, name: string): Promise<PartSnapshot>
}

export interface PartListItem {
  dir: string
  name: string
  currentVersionId: string | null
}

export const cadIpc = {
  designStep: defineIpcCall<[DesignRequest], TaskResult<DesignResult>>('cad:design-step'),
  getBackendStatus: defineIpcCall<[], CadBackendStatus>('cad:getBackendStatus'),
  getModelSupport: defineIpcCall<[inputPath: string], CadModelSupport>('cad:getModelSupport'),
  inspectModel: defineIpcCall<[inputPath: string], CadInspectModelResult>('cad:inspectModel'),
  getCacheStatus: defineIpcCall<[], CadCacheStatus>('cad:getCacheStatus'),
  clearCache: defineIpcCall<[], CadCacheStatus>('cad:clearCache'),
  convertModel: defineIpcCall<[request: CadConvertRequest], CadConvertResult>('cad:convertModel'),
  readPreview: defineIpcCall<[previewRef: string], CadPreviewPayload>('cad:readPreview'),
  listParts: defineIpcCall<[], PartListItem[]>('cad:listParts'),
  getPart: defineIpcCall<[partDir: string], PartSnapshot>('cad:getPart'),
  setPartCurrentVersion: defineIpcCall<[partDir: string, versionId: string], PartSnapshot>(
    'cad:setPartCurrentVersion',
  ),
  createPart: defineIpcCall<[name: string], PartSnapshot>('cad:createPart'),
  listLegacyPartGroups: defineIpcCall<[], LegacyPartGroup[]>('cad:listLegacyPartGroups'),
  adoptLegacyPartGroup: defineIpcCall<[rootId: string, name: string], PartSnapshot>(
    'cad:adoptLegacyPartGroup',
  ),
} as const
