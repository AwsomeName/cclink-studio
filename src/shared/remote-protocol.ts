import type {
  CclinkCapabilityProbeResponseMessage,
  CclinkFileContent,
  CclinkMessageType,
  CclinkRemoteMessage,
  CclinkRemoteSession,
  CclinkTreeNode,
} from './cclink'
import type { RemoteError } from './remote-error'
import type { RemoteWorkspaceRef, RemoteWorkspaceTransport } from './workspace-ref'

export interface RemoteCapabilitySet {
  /** Can attempt read-only Git. Each Web Git operation must still confirm support. */
  git?: { read: boolean }
  file: {
    /** Optional read capabilities; absent on text-only peers. */
    preview?: boolean
    download?: boolean
    search?: boolean
    tree: boolean
    read: boolean
    write: boolean
    create: boolean
    rename: boolean
    delete: boolean
  }
  shell: { pty: boolean; terminalRead?: boolean; unavailableReason?: string }
  agent: { session: boolean; stream: boolean; imageInput?: boolean }
}

export interface RemoteStatus {
  ref: RemoteWorkspaceRef
  state: 'online' | 'offline' | 'connecting' | 'unknown'
  endpointName?: string
  agentVersion?: string
  protocolVersion?: string
  runtime?: string
  capabilityProbe?: {
    state: string
    checkedAt?: string
    stale: boolean
    /** Correlated Agent response with runtime diagnostics reduced to the bounded summary. */
    response: CclinkCapabilityProbeResponseMessage
  }
  compatibility: 'compatible' | 'upgrade-required' | 'unknown'
  workspacePath: string
  capabilities: RemoteCapabilitySet
  remoteError?: RemoteError
}

export interface RemoteDiagnosticEvent {
  timestamp: number
  operation: string
  error: RemoteError
}

export interface RemoteDiagnosticCheck {
  id: string
  label: string
  status: 'pass' | 'warn' | 'fail'
  message: string
  remoteError?: RemoteError
}

export interface RemoteDiagnosticReport {
  ref: RemoteWorkspaceRef
  generatedAt: number
  status: RemoteStatus
  checks: RemoteDiagnosticCheck[]
  recentErrors: RemoteDiagnosticEvent[]
  agentSession?: RemoteAgentSessionDiagnosticSnapshot
}

export interface RemoteAgentSessionDiagnosticEvent {
  timestamp: number
  direction: 'inbound' | 'outbound'
  type: CclinkMessageType
  requestId?: string
  traceId?: string
  messageId?: string
  status?: string
  code?: string
  error?: string
  tool?: string
  toolState?: string
  exitCode?: number
  finalState?: string
  payloadTruncated?: boolean
  count?: number
}

export interface RemoteAgentSessionDiagnosticSnapshot {
  session: CclinkRemoteSession
  messages: CclinkRemoteMessage[]
  messageLimit: number
  events: RemoteAgentSessionDiagnosticEvent[]
  eventLimit: number
  processLocalOnly: true
}

export interface RemoteFileTreeRequest {
  ref: RemoteWorkspaceRef
  path?: string
  depth?: number
}

export interface RemoteFileReadRequest {
  ref: RemoteWorkspaceRef
  path: string
  startLine?: number
  endLine?: number
}

export interface RemoteMutationContext {
  ref: RemoteWorkspaceRef
  sessionId: string
  operationId: string
  operationCreatedAt: number
  operationExpiresAt: number
}

export interface RemoteFileWriteRequest extends RemoteMutationContext {
  path: string
  content: string
  expectedSha256: string
}

export interface RemoteFileCreateRequest extends RemoteMutationContext {
  path: string
  type: 'file' | 'directory'
  content?: string
}

export interface RemoteFileRenameRequest extends RemoteMutationContext {
  oldPath: string
  newPath: string
}

export interface RemoteFileDeleteRequest extends RemoteMutationContext {
  path: string
  recursive?: boolean
  expectedSha256?: string
}

export interface RemoteFileTreeResult {
  success: boolean
  tree?: CclinkTreeNode
  truncated?: boolean
  treeLimit?: number
  /** Agent-owned opaque workspace identity returned by file_tree_response. */
  workspaceId?: string
  error?: string
  unavailable?: boolean
  remoteError?: RemoteError
}

export interface RemoteFileReadResult {
  success: boolean
  file?: CclinkFileContent
  error?: string
  unavailable?: boolean
  remoteError?: RemoteError
}

export interface RemoteFileMutationResult {
  success: boolean
  path?: string
  operationId?: string
  replayed?: boolean
  diskState?: 'unchanged' | 'changed' | 'unknown'
  sha256?: string
  error?: string
  unavailable?: boolean
  remoteError?: RemoteError
}

export interface RemoteProvider {
  readonly treeLimit?: number
  /** Main-process only. Null means confirmed absence. */
  stat?(ref: RemoteWorkspaceRef, path: string): Promise<{ size: number; version: string } | null>
  readGit?(
    request: import('./git').RemoteGitRequest,
    signal: AbortSignal,
  ): Promise<import('./git').RemoteGitResult>
  transport: RemoteWorkspaceTransport
  /** Main-process only. Never exposes arbitrary range reads through the bridge. */
  preview?(
    ref: RemoteWorkspaceRef,
    path: string,
    options?: import('./altium-preview').AltiumRenderOptions,
    owner?: number,
  ): Promise<RemoteFilePreview>
  closeMedia?(owner: number, id?: string): void
  download?(
    ref: RemoteWorkspaceRef,
    path: string,
    choose: () => Promise<string | undefined>,
  ): Promise<boolean>
  /** null means the provider confirmed absence. Other read failures reject. */
  readDocumentAsset?(
    ref: RemoteWorkspaceRef,
    path: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array | null>
  getStatus(ref: RemoteWorkspaceRef): Promise<RemoteStatus>
  diagnose(ref: RemoteWorkspaceRef, sessionId?: string): Promise<RemoteDiagnosticReport>
  listFileTree(request: RemoteFileTreeRequest): Promise<RemoteFileTreeResult>
  readFile(request: RemoteFileReadRequest): Promise<RemoteFileReadResult>
  writeFile(request: RemoteFileWriteRequest): Promise<RemoteFileMutationResult>
  createFile(request: RemoteFileCreateRequest): Promise<RemoteFileMutationResult>
  renameFile(request: RemoteFileRenameRequest): Promise<RemoteFileMutationResult>
  deleteFile(request: RemoteFileDeleteRequest): Promise<RemoteFileMutationResult>
}

// A complete text file may also have a read-only projection. Keep its original
// source and version available for navigation, conflict checks and editing.
export type RemoteTextProjection =
  | Extract<import('./ipc/fs').FsRenderResult, { kind: 'image' }>
  | { kind: 'gerber'; geometry: import('./ipc/hardware').GerberLayerGeometry }
  | { kind: 'model'; content: string; extension: string }

// Providers return the exact same decoded document types the local renderer consumes.
// Only self-contained results are allowed. In particular no local CAD editor or FS handles.
export type RemoteFilePreview =
  | Extract<
      import('./ipc/fs').FsRenderResult,
      {
        kind:
          | 'pdf'
          | 'office-preview'
          | 'presentation'
          | 'spreadsheet-preview'
          | 'altium-project'
          | 'altium-drawing'
          | 'unsupported'
      }
    >
  | {
      kind: 'text'
      text: string
      complete: boolean
      sha256?: string
      prefix?: { shown: number; total: number }
      rendered?: RemoteTextProjection
    }
  | { kind: 'stream'; id: string; url: string; mediaKind: 'video' | 'audio' }
  | RemoteTextProjection
