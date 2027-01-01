import type { RemoteDraftRequest, RemoteDraftRead } from './remote-conversation-drafts'
import type {
  RemoteFilePreview,
  RemoteFileReadRequest,
  RemoteFileReadResult,
  RemoteFileWriteRequest,
  RemoteFileCreateRequest,
  RemoteFileRenameRequest,
  RemoteFileDeleteRequest,
  RemoteFileMutationResult,
  RemoteFileTreeRequest,
  RemoteFileTreeResult,
  RemoteStatus,
  RemoteDiagnosticReport,
} from '../remote-protocol'
import type { RemoteWorkspaceRef } from '../workspace-ref'
import type { RemoteFilePendingMutation } from '../remote-mutation-identity'
import { defineIpcCall } from './contract'

export const MAX_REMOTE_DRAFT_STORE_BYTES = 16 * 1024 * 1024
export const MAX_REMOTE_DRAFT_TEXT_BYTES = 2 * 1024 * 1024

export const DOCUMENT_SCHEME = 'studio-document'
export type DocumentPreviewRequest =
  | { action: 'open'; id: string; ref: RemoteWorkspaceRef; path: string; text: string }
  | {
      action: 'bounds'
      id: string
      rect: { x: number; y: number; width: number; height: number } | null
    }
  | { action: 'close'; id: string }
  | { action: 'check'; id: string; assets?: boolean }
export type DocumentPreviewResult =
  | { ok: true; missing?: string[]; assets?: 'unchanged' | 'changed' | 'unavailable' }
  | { ok: false; message: string }

type FileInput = { ref: RemoteWorkspaceRef; path: string }
type PreviewInput = FileInput & { options?: import('../altium-preview').AltiumRenderOptions }
type MediaInput = { ref: RemoteWorkspaceRef; id: string }
type FileResponse<T> = { success: true; value: T } | { success: false; error: { message: string } }
export interface RemoteApiContract {
  preview(input: PreviewInput): Promise<FileResponse<RemoteFilePreview>>
  download(input: FileInput): Promise<FileResponse<boolean>>
  closeMedia(input: MediaInput): Promise<void>
  documentPreview(request: DocumentPreviewRequest): Promise<DocumentPreviewResult>
  getStatus(ref: RemoteWorkspaceRef): Promise<RemoteStatus>
  diagnose(ref: RemoteWorkspaceRef, sessionId?: string): Promise<RemoteDiagnosticReport>
  listFileTree(request: RemoteFileTreeRequest): Promise<RemoteFileTreeResult>
  readFile(request: RemoteFileReadRequest): Promise<RemoteFileReadResult>
  writeFile(request: RemoteFileWriteRequest): Promise<RemoteFileMutationResult>
  createFile(request: RemoteFileCreateRequest): Promise<RemoteFileMutationResult>
  renameFile(request: RemoteFileRenameRequest): Promise<RemoteFileMutationResult>
  deleteFile(request: RemoteFileDeleteRequest): Promise<RemoteFileMutationResult>
  conversationDrafts(input: RemoteDraftRequest): Promise<RemoteDraftRead | void>
  getDraft(input: { ref: RemoteWorkspaceRef; path: string }): Promise<RemoteFileDraft | null>
  saveDraft(draft: RemoteFileDraft): Promise<void>
  deleteDraft(input: { ref: RemoteWorkspaceRef; path: string }): Promise<void>
  deleteDraftPrefix(input: { ref: RemoteWorkspaceRef; pathPrefix: string }): Promise<void>
  rebaseDraftPrefix(input: {
    ref: RemoteWorkspaceRef
    oldPrefix: string
    newPrefix: string
  }): Promise<void>
}

export interface RemoteFileDraft {
  ref: RemoteWorkspaceRef
  path: string
  content: string
  savedContent: string
  sha256: string
  pendingMutation?: RemoteFilePendingMutation
  updatedAt: number
}

export const remoteIpc = {
  preview: defineIpcCall<[PreviewInput], FileResponse<RemoteFilePreview>>('remote:preview'),
  download: defineIpcCall<[FileInput], FileResponse<boolean>>('remote:download'),
  closeMedia: defineIpcCall<[MediaInput], void>('remote:closeMedia'),
  documentPreview: defineIpcCall<[request: DocumentPreviewRequest], DocumentPreviewResult>(
    'remote:documentPreview',
  ),
  getStatus: defineIpcCall<[ref: RemoteWorkspaceRef], RemoteStatus>('remote:getStatus'),
  diagnose: defineIpcCall<
    [ref: RemoteWorkspaceRef, sessionId: string | undefined],
    RemoteDiagnosticReport
  >('remote:diagnose'),
  listFileTree: defineIpcCall<[request: RemoteFileTreeRequest], RemoteFileTreeResult>(
    'remote:listFileTree',
  ),
  readFile: defineIpcCall<[request: RemoteFileReadRequest], RemoteFileReadResult>(
    'remote:readFile',
  ),
  writeFile: defineIpcCall<[request: RemoteFileWriteRequest], RemoteFileMutationResult>(
    'remote:writeFile',
  ),
  createFile: defineIpcCall<[request: RemoteFileCreateRequest], RemoteFileMutationResult>(
    'remote:createFile',
  ),
  renameFile: defineIpcCall<[request: RemoteFileRenameRequest], RemoteFileMutationResult>(
    'remote:renameFile',
  ),
  deleteFile: defineIpcCall<[request: RemoteFileDeleteRequest], RemoteFileMutationResult>(
    'remote:deleteFile',
  ),
  conversationDrafts: defineIpcCall<[RemoteDraftRequest], RemoteDraftRead | void>(
    'remote:conversationDrafts',
  ),
  getDraft: defineIpcCall<
    [input: { ref: RemoteWorkspaceRef; path: string }],
    RemoteFileDraft | null
  >('remote:getDraft'),
  saveDraft: defineIpcCall<[draft: RemoteFileDraft], void>('remote:saveDraft'),
  deleteDraft: defineIpcCall<[input: { ref: RemoteWorkspaceRef; path: string }], void>(
    'remote:deleteDraft',
  ),
  deleteDraftPrefix: defineIpcCall<[input: { ref: RemoteWorkspaceRef; pathPrefix: string }], void>(
    'remote:deleteDraftPrefix',
  ),
  rebaseDraftPrefix: defineIpcCall<
    [input: { ref: RemoteWorkspaceRef; oldPrefix: string; newPrefix: string }],
    void
  >('remote:rebaseDraftPrefix'),
} as const
