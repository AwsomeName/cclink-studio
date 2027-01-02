import type { ProjectRef } from '../workspace-ref'
import type { WritingInput, WritingResult } from '../promotion-writing'
import type { PromotionAssetsInput, PromotionAssetsResult } from '../promotion-assets'
import type { LocalFileInfo, LocalFileCheckMode } from '../local-open'
import type { PresentationPreview } from './fs-schema'
import { defineIpcCall } from './contract'
import type { AltiumPreview, AltiumRenderOptions } from '../altium-preview'
import type {
  JlcCheck,
  KicadExportResult,
  KicadPreview,
  KicadRenderOptions,
} from '../kicad-preview'

export type FsRenderOptions = AltiumRenderOptions & KicadRenderOptions
import { isBoundedIpcEventPayload, isBoundedIpcEventString } from './event-payload'

export interface FsDirEntry {
  inCurrentProject?: boolean
  name: string
  path: string
  type: 'directory' | 'file'
  extension?: string
  size: number
  modifiedAt: number
  symbolicLink?: { target?: string; rawTarget?: string; error?: string }
}

export interface FsSearchWorkspaceInput {
  workspaceKey: string
  generation: number
  requestId: string
  query: string
  maxResults?: number
  scope?: 'current' | 'registered'
  includeText?: boolean
  projectPaths?: string[]
}

export interface FsSearchWorkspaceResult {
  workspaceKey: string
  generation: number
  requestId: string
  query: string
  results: Array<
    Pick<FsDirEntry, 'name' | 'path' | 'type' | 'extension'> & {
      root?: string
      snippet?: string
      line?: number
    }
  >
  roots?: string[]
  skippedRoots?: number
  truncated: boolean
  scannedEntries: number
}

export interface FsFileRelocationMove {
  sourcePath: string
  targetPath: string
}

export interface FsFileRelocationJournalEntry {
  operationId: string
  workspacePath: string
  moves: FsFileRelocationMove[]
  state: 'disk-committed' | 'conflict'
  createdAt: number
  updatedAt: number
}

export interface FsBeginFileRelocationInput {
  operationId: string
  workspacePath: string
  moves: FsFileRelocationMove[]
}

export interface FsCommitFileRelocationInput {
  operationId: string
  moves: FsFileRelocationMove[]
}

export interface FsFileStat {
  name: string
  path: string
  type: 'directory' | 'file'
  extension?: string
  size: number
  modifiedAt: number
  createdAt: number
}

export interface FsWatchDirEvent {
  offline?: true
  invalidated?: true
  watchId: string
  event: 'add' | 'change' | 'unlink'
  filePath: string
}

export function parseFsWatchDirEvent(value: unknown): FsWatchDirEvent | null {
  if (
    !isBoundedIpcEventPayload(value) ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return null
  }
  const event = value as { watchId?: unknown; event?: unknown; filePath?: unknown }
  if ('offline' in event && event.offline !== true) return null
  if ('invalidated' in event && event.invalidated !== true) return null
  if (!isBoundedIpcEventString(event.watchId, 512)) return null
  if (event.event !== 'add' && event.event !== 'change' && event.event !== 'unlink') return null
  if (!isBoundedIpcEventString(event.filePath, 4096)) return null
  return value as FsWatchDirEvent
}

export interface FsReadResult {
  content: string
  encoding: 'utf-8' | 'base64'
}

export interface FsTextDocumentSnapshot {
  path: string
  content: string
  size: number
  modifiedAt: number
  hash: string
}

export type FsSaveTextDocumentResult =
  | {
      status: 'saved'
      snapshot: FsTextDocumentSnapshot
    }
  | {
      status: 'conflict'
      current: FsTextDocumentSnapshot | null
    }

export interface FsDocumentAssetResult {
  path: string
  relativePath: string
  fileName: string
}

export interface FsMarkdownAssetManifestEntry {
  path: string
  mediaType: string | null
  size: number
  sha256: string
}

export interface FsMarkdownDocumentInspection {
  documentPath: string
  assetDir: string
  manifestPath: string
  declarationPresent: boolean
  assetDirectoryPresent: boolean
  manifestStatus: 'current' | 'missing' | 'invalid'
  legacyAssetDir?: string
  referencedAssets: string[]
  unmanagedLocalAssets: string[]
  missingAssets: string[]
  modifiedAssets: string[]
  orphanAssets: string[]
  warnings: string[]
}

export interface FsMarkdownSaveAsResult {
  filePath: string
  assetDir?: string
  copiedAssets: number
  snapshot: FsTextDocumentSnapshot
}

export interface FsMarkdownRelocateResult {
  oldPath: string
  newPath: string
  oldAssetDir?: string
  newAssetDir?: string
  snapshot: FsTextDocumentSnapshot
}

export interface FsMarkdownExportResult {
  zipPath: string
  entries: number
}

export interface FsTrashMarkdownDocumentResult {
  trashedPaths: string[]
  failedPaths: string[]
}

export type FsRenderResult =
  | AltiumPreview
  | KicadPreview
  | {
      kind: 'image'
      content: string
      encoding: 'base64'
      mimeType: string
      fileName: string
      path: string
    }
  | {
      kind: 'pdf'
      /** Raw file bytes; IPC structured clone copies them without base64 inflation. */
      content: Uint8Array
      encoding: 'binary'
      mimeType: 'application/pdf'
      fileName: string
      path: string
    }
  | {
      kind: 'media'
      mediaKind: 'video' | 'audio'
      playable: boolean
      content?: string
      encoding?: 'base64'
      mimeType: string | null
      fileName: string
      path: string
      reason?: string
    }
  | PresentationPreview
  | {
      kind: 'office-preview'
      officeKind: 'word' | 'presentation'
      blocks: FsOfficePreviewBlock[]
      truncated: boolean
      warning?: string
      fileName: string
      path: string
    }
  | {
      kind: 'spreadsheet-preview'
      sheets: FsSpreadsheetSheet[]
      sheetsTruncated: boolean
      warning?: string
      fileName: string
      path: string
    }
  | {
      kind: 'unsupported'
      reason: string
      fileName: string
      path: string
    }

export type FsOfficePreviewBlock =
  | {
      type: 'heading' | 'paragraph' | 'list-item'
      text: string
      level?: number
    }
  | {
      type: 'table'
      rows: string[][]
    }
  | {
      type: 'slide'
      index: number
      title: string
      lines: string[]
    }

/** xlsx 只读数据视图中的一个工作表；行列从 A1 开始致密排列。 */
export interface FsSpreadsheetSheet {
  name: string
  hidden: boolean
  rows: FsSpreadsheetCell[][]
  /** 0 起始的合并区域，已裁剪到预览范围内。 */
  merges: FsSpreadsheetMerge[]
  totalRows: number
  totalColumns: number
  truncated: boolean
  error?: string
}

export type FsSpreadsheetCell = { text: string; numeric?: boolean } | null

export interface FsSpreadsheetMerge {
  row: number
  column: number
  rowSpan: number
  columnSpan: number
}

export interface FsExtractZipResult {
  targetDir: string
  extracted: number
}

export interface FsSaveTextDocumentInput {
  saveAsId?: string
  /** Explicit external editor session. Never authorizes a write by itself. */
  externalTabId?: string
  filePath: string
  content: string
  expectedHash?: string | null
  force?: boolean
}

export interface FsSaveDocumentAssetInput {
  documentPath: string
  fileName: string
  mimeType: string
  content: string
  encoding: 'base64'
}

export interface FsMarkdownSaveAsInput {
  saveAsId?: string
  /** Picker snapshot. null requires exclusive creation. */
  expectedHash?: string | null
  sourcePath?: string
  targetPath: string
  content: string
}

export interface FsPathPairInput {
  sourcePath: string
  targetPath: string
}

export interface FsDocumentTargetPathInput {
  documentPath: string
  targetPath: string
}

export interface FsMarkdownTrashInput {
  workspacePath: string
  documentPath: string
  includeAssets: boolean
}

export interface FsBrowseDirectoryInput {
  path: string
  showHidden: boolean
}

/** ADR 0082: a folder of the local disk, listed for the workbench folder tab. */
export interface FsBrowseDirectoryResult {
  path: string
  parent: string | null
  home: string
  entries: FsDirEntry[]
  /** More entries exist than were listed. */
  truncated: boolean
}

export interface FsScopedPathInput {
  workspacePath: string
  targetPath: string
}

export interface FsCopyEntryInput {
  sourceWorkspacePath: string
  sourcePath: string
  targetWorkspacePath: string
  targetDirectory: string
}

export interface FsCopyEntryResult {
  sourcePath: string
  destinationPath: string
}

export interface ClipboardTarget {
  targetWorkspacePath: string
  targetDirectory: string
  internalRevision?: number
}

export interface ClipboardCopies {
  copied: FsCopyEntryResult[]
  errors: string[]
}

export interface FsApiContract {
  promotionWriting: (input: WritingInput) => Promise<WritingResult>
  promotionAssets: (input: PromotionAssetsInput) => Promise<PromotionAssetsResult>
  pathForFile: (file: File) => string
  /** 把文件写入系统剪贴板，返回写入后的剪贴板版本。 */
  copyFileToClipboard: (workspacePath: string, path: string) => Promise<number>
  /** 页面失去焦点时，浏览器剪贴板会拒绝写入，改由主进程写。 */
  writeClipboardText: (text: string) => Promise<void>
  pasteFiles: (input: ClipboardTarget) => Promise<ClipboardCopies | null>
  getHomePath: () => Promise<string>
  scanProduct: (
    root: ProjectRef,
    scanId: string,
    displayedSequence?: number,
  ) => Promise<import('../app-development').ProductScan>
  acceptProductScan: (scanSequence: number) => Promise<boolean>
  cancelProductScan: (scanId: string) => Promise<boolean>
  productTreeAction: (
    input: import('../app-development').ProductTreeAction,
  ) => Promise<import('../app-development').ProductTreeResult>
  productDefineAction: (
    input: import('../app-development').ProductDefineAction,
  ) => Promise<import('../app-development').ProductDefineResult>
  productDevelopAction: (
    input: import('../app-development').ProductDevelopAction,
  ) => Promise<import('../app-development').ProductDevelopResult>
  readProductCases: (
    input: import('../app-development').ProductCasesReadInput,
  ) => Promise<import('../app-development').ProductCasesSnapshot>
  productCasesAction: (
    input: import('../app-development').ProductCasesAction,
  ) => Promise<import('../app-development').ProductCasesResult>
  previewProductRound: (
    input: import('../app-development').ProductRoundPreviewInput,
  ) => Promise<import('../app-development').ProductRoundPreview>
  readProductIterate: (
    input: import('../app-development').ProductIterateReadInput,
  ) => Promise<import('../app-development').ProductIterateSnapshot>
  productIterateAction: (
    input: import('../app-development').ProductIterateAction,
  ) => Promise<import('../app-development').ProductIterateResult>
  readDir: (dirPath: string, namesOnly?: boolean) => Promise<FsDirEntry[]>
  browseDirectory: (input: FsBrowseDirectoryInput) => Promise<FsBrowseDirectoryResult>
  resolveLocalFile: (path: string, mode?: LocalFileCheckMode) => Promise<LocalFileInfo>
  externalOpenStartup: () => Promise<{ workspacePath: string | null; hasFiles: boolean }>
  workbenchReadyForExternalOpen: () => Promise<string[][]>
  onExternalOpenPending: (callback: () => void) => () => void
  releaseExternalWrite: (path: string) => Promise<void>
  revealLocalPath: (path: string) => Promise<void>
  /** macOS「隐私与安全性 › 文件与文件夹」；其他平台无操作。 */
  openFilePrivacySettings: () => Promise<void>
  authorizeLinkedDirectory: (dirPath: string) => Promise<boolean>
  searchWorkspace: (input: FsSearchWorkspaceInput) => Promise<FsSearchWorkspaceResult>
  beginFileRelocation: (input: FsBeginFileRelocationInput) => Promise<void>
  markFileRelocationCommitted: (input: FsCommitFileRelocationInput) => Promise<void>
  completeFileRelocation: (operationId: string) => Promise<void>
  listPendingFileRelocations: (workspacePath: string) => Promise<FsFileRelocationJournalEntry[]>
  readFile: (filePath: string) => Promise<FsReadResult>
  readTextDocument: (filePath: string, maxBytes?: number) => Promise<FsTextDocumentSnapshot>
  renderFile: (filePath: string, options?: FsRenderOptions) => Promise<FsRenderResult>
  /** Gerber/drill zip, BOM, positions and DRC for a `.kicad_pcb`, into a new folder beside it. */
  inspectKicadAssembly: (pcbPath: string) => Promise<JlcCheck>
  exportKicadManufacturing: (pcbPath: string, jlcVersion?: string) => Promise<KicadExportResult>
  writeFile: (filePath: string, content: string) => Promise<void>
  createFile: (filePath: string) => Promise<void>
  saveTextDocument: (input: FsSaveTextDocumentInput) => Promise<FsSaveTextDocumentResult>
  importDocumentAsset: (documentPath: string, sourcePath: string) => Promise<FsDocumentAssetResult>
  saveDocumentAsset: (input: FsSaveDocumentAssetInput) => Promise<FsDocumentAssetResult>
  inspectMarkdownDocument: (documentPath: string) => Promise<FsMarkdownDocumentInspection>
  saveMarkdownDocumentAs: (input: FsMarkdownSaveAsInput) => Promise<FsMarkdownSaveAsResult>
  relocateMarkdownDocument: (input: FsPathPairInput) => Promise<FsMarkdownRelocateResult>
  exportMarkdownDocumentZip: (input: FsDocumentTargetPathInput) => Promise<FsMarkdownExportResult>
  trashMarkdownDocument: (input: FsMarkdownTrashInput) => Promise<FsTrashMarkdownDocumentResult>
  trashPath: (input: FsScopedPathInput) => Promise<{ trashedPath: string }>
  revealPath: (input: FsScopedPathInput) => Promise<void>
  stat: (filePath: string) => Promise<FsFileStat>
  isDirectory: (filePath: string) => Promise<boolean>
  mkdir: (dirPath: string) => Promise<void>
  rename: (oldPath: string, newPath: string) => Promise<void>
  move: (oldPath: string, newPath: string) => Promise<void>
  copyEntry: (input: FsCopyEntryInput) => Promise<FsCopyEntryResult>
  delete: (filePath: string) => Promise<void>
  extractZip: (filePath: string) => Promise<FsExtractZipResult>
  openPath: (path: string) => Promise<void>
  watchDir: (
    dirPath: string | ProjectRef,
    onChange: (event: FsWatchDirEvent) => void,
  ) => Promise<() => void>
}

export const fsIpc = {
  promotionWriting: defineIpcCall<[WritingInput], WritingResult>(
    'fs:promotionWriting',
    'local-root',
  ),
  promotionAssets: defineIpcCall<[PromotionAssetsInput], PromotionAssetsResult>(
    'fs:promotionAssets',
    'local-root',
  ),
  getHomePath: defineIpcCall<[], string>('fs:getHomePath'),
  scanProduct: defineIpcCall<
    [ProjectRef, string, number?],
    import('../app-development').ProductScan
  >('fs:scanProduct', 'workspace'),
  acceptProductScan: defineIpcCall<[number], boolean>('fs:acceptProductScan', 'workspace'),
  cancelProductScan: defineIpcCall<[string], boolean>('fs:cancelProductScan'),
  productTreeAction: defineIpcCall<
    [import('../app-development').ProductTreeAction],
    import('../app-development').ProductTreeResult
  >('fs:productTreeAction', 'workspace'),
  productDefineAction: defineIpcCall<
    [import('../app-development').ProductDefineAction],
    import('../app-development').ProductDefineResult
  >('fs:productDefineAction', 'workspace'),
  productDevelopAction: defineIpcCall<
    [import('../app-development').ProductDevelopAction],
    import('../app-development').ProductDevelopResult
  >('fs:productDevelopAction', 'workspace'),
  readProductCases: defineIpcCall<
    [import('../app-development').ProductCasesReadInput],
    import('../app-development').ProductCasesSnapshot
  >('fs:readProductCases', 'workspace-ref'),
  productCasesAction: defineIpcCall<
    [import('../app-development').ProductCasesAction],
    import('../app-development').ProductCasesResult
  >('fs:productCasesAction', 'workspace'),
  previewProductRound: defineIpcCall<
    [import('../app-development').ProductRoundPreviewInput],
    import('../app-development').ProductRoundPreview
  >('fs:previewProductRound'),
  readProductIterate: defineIpcCall<
    [import('../app-development').ProductIterateReadInput],
    import('../app-development').ProductIterateSnapshot
  >('fs:readProductIterate', 'workspace-ref'),
  productIterateAction: defineIpcCall<
    [import('../app-development').ProductIterateAction],
    import('../app-development').ProductIterateResult
  >('fs:productIterateAction', 'workspace'),
  readDir: defineIpcCall<[string, boolean?], FsDirEntry[]>('fs:readDir'),
  browseDirectory: defineIpcCall<[FsBrowseDirectoryInput], FsBrowseDirectoryResult>(
    'fs:browseDirectory',
  ),
  externalOpenStartup: defineIpcCall<[], { workspacePath: string | null; hasFiles: boolean }>(
    'fs:externalOpenStartup',
  ),
  workbenchReadyForExternalOpen: defineIpcCall<[], string[][]>(
    'fs:workbench-ready-for-external-open',
  ),
  resolveLocalFile: defineIpcCall<[path: string, mode?: LocalFileCheckMode], LocalFileInfo>(
    'fs:resolveLocalFile',
  ),
  releaseExternalWrite: defineIpcCall<[string], void>('fs:releaseExternalWrite'),
  revealLocalPath: defineIpcCall<[string], void>('fs:revealLocalPath'),
  openFilePrivacySettings: defineIpcCall<[], void>('fs:openFilePrivacySettings'),
  authorizeLinkedDirectory: defineIpcCall<[string], boolean>(
    'fs:authorizeLinkedDirectory',
    'workspace',
  ),
  searchWorkspace: defineIpcCall<[FsSearchWorkspaceInput], FsSearchWorkspaceResult>(
    'fs:searchWorkspace',
  ),
  beginFileRelocation: defineIpcCall<[FsBeginFileRelocationInput], void>(
    'fs:beginFileRelocation',
    'workspace',
  ),
  markFileRelocationCommitted: defineIpcCall<[FsCommitFileRelocationInput], void>(
    'fs:markFileRelocationCommitted',
  ),
  completeFileRelocation: defineIpcCall<[string], void>('fs:completeFileRelocation'),
  listPendingFileRelocations: defineIpcCall<[string], FsFileRelocationJournalEntry[]>(
    'fs:listPendingFileRelocations',
  ),
  readFile: defineIpcCall<[string], FsReadResult>('fs:readFile'),
  readTextDocument: defineIpcCall<[string, number?], FsTextDocumentSnapshot>('fs:readTextDocument'),
  renderFile: defineIpcCall<[string, FsRenderOptions?], FsRenderResult>('fs:renderFile'),
  inspectKicadAssembly: defineIpcCall<[string], JlcCheck>('fs:inspectKicadAssembly', 'workspace'),
  exportKicadManufacturing: defineIpcCall<[string, string?], KicadExportResult>(
    'fs:exportKicadManufacturing',
    'workspace',
  ),
  writeFile: defineIpcCall<[string, string], void>('fs:writeFile', 'workspace'),
  createFile: defineIpcCall<[string], void>('fs:createFile', 'workspace'),
  saveTextDocument: defineIpcCall<[FsSaveTextDocumentInput], FsSaveTextDocumentResult>(
    'fs:saveTextDocument',
    'workspace',
  ),
  importDocumentAsset: defineIpcCall<[string, string], FsDocumentAssetResult>(
    'fs:importDocumentAsset',
    'workspace',
  ),
  saveDocumentAsset: defineIpcCall<[FsSaveDocumentAssetInput], FsDocumentAssetResult>(
    'fs:saveDocumentAsset',
    'workspace',
  ),
  inspectMarkdownDocument: defineIpcCall<[string], FsMarkdownDocumentInspection>(
    'fs:inspectMarkdownDocument',
  ),
  saveMarkdownDocumentAs: defineIpcCall<[FsMarkdownSaveAsInput], FsMarkdownSaveAsResult>(
    'fs:saveMarkdownDocumentAs',
    'workspace',
  ),
  relocateMarkdownDocument: defineIpcCall<[FsPathPairInput], FsMarkdownRelocateResult>(
    'fs:relocateMarkdownDocument',
    'workspace',
  ),
  exportMarkdownDocumentZip: defineIpcCall<[FsDocumentTargetPathInput], FsMarkdownExportResult>(
    'fs:exportMarkdownDocumentZip',
    'workspace',
  ),
  trashMarkdownDocument: defineIpcCall<[FsMarkdownTrashInput], FsTrashMarkdownDocumentResult>(
    'fs:trashMarkdownDocument',
    'workspace',
  ),
  trashPath: defineIpcCall<[FsScopedPathInput], { trashedPath: string }>(
    'fs:trashPath',
    'workspace',
  ),
  revealPath: defineIpcCall<[FsScopedPathInput], void>('fs:revealPath'),
  stat: defineIpcCall<[string], FsFileStat>('fs:stat'),
  isDirectory: defineIpcCall<[string], boolean>('fs:isDirectory'),
  mkdir: defineIpcCall<[string], void>('fs:mkdir', 'workspace'),
  rename: defineIpcCall<[string, string], void>('fs:rename', 'workspace'),
  move: defineIpcCall<[string, string], void>('fs:move', 'workspace'),
  copyFileToClipboard: defineIpcCall<[string, string], number>(
    'fs:copyFileToClipboard',
    'workspace',
  ),
  writeClipboardText: defineIpcCall<[string], void>('fs:writeClipboardText', 'workspace'),
  pasteFiles: defineIpcCall<[ClipboardTarget], ClipboardCopies | null>(
    'fs:pasteFiles',
    'workspace',
  ),
  copyEntry: defineIpcCall<[FsCopyEntryInput], FsCopyEntryResult>('fs:copyEntry', 'workspace'),
  delete: defineIpcCall<[string], void>('fs:delete', 'workspace'),
  extractZip: defineIpcCall<[string], FsExtractZipResult>('fs:extractZip', 'workspace'),
  openPath: defineIpcCall<[string], void>('fs:openPath'),
  watchDirStart: defineIpcCall<[string | ProjectRef], string>('fs:watchDirStart'),
  watchDirStop: defineIpcCall<[string], boolean>('fs:watchDirStop'),
} as const

export const fsIpcEvents = {
  externalOpenPending: 'fs:externalOpenPending',
  watchDirChanged: 'fs:watchDirChanged',
} as const
