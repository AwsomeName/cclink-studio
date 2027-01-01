import type { CapabilityBinding } from '../custom-capability/capability-prompt'
import type { AgentModelCatalog } from '../agent-model'
import type { AgentSupplementInput } from '../agent-protocol'
import type { RemoteCloneInput, RemoteCloneOptions } from '../git/remote-clone'
import { defineIpcCall } from './contract'
import type {
  CodexHostAttachedFile,
  CodexHostDirectory,
  CodexHostSearch,
  CodexHostMachine,
  CodexHostPrepareOpenResult,
  CodexHostProjectList,
  CodexHostWorkspaceResult,
} from '../codexhost-workspace'
import type {
  CodexHostRequestId,
  CodexHostHistoryPage,
  CodexHostSessionChangedEvent,
  CodexHostSessionHarness,
  CodexHostSessionSummary,
  CodexHostSessionView,
  CodexHostWorkspaceSessions,
} from '../codexhost-session'
import type { RemoteWorkspaceRef } from '../workspace-ref'
import type { TransientImageAttachment } from '../image-attachment'

export interface CodexHostBranchInput {
  sessionId: string
  turnId: string
}

export interface CodexHostHandoffInput extends CodexHostStopInput {
  /** The newest turn and the last successful turn differ only after failure/interruption. */
  completedTurnId: string
  target: 'codex' | 'claude-code' | 'antigravity'
}
export interface CodexHostHistoryInput {
  sessionId: string
  sourceId: string
  before?: number
}
export interface CodexHostResponseInput {
  sessionId: string
  requestId: CodexHostRequestId
  actionId: string
  epoch?: string
  questionTurnId?: string
  answers?: Record<string, string[]>
}

export interface CodexHostSendReceipt {
  turnId: string
}

export interface CodexHostSteerInput extends Pick<AgentSupplementInput, 'messageId' | 'content'> {
  ref: RemoteWorkspaceRef
  sessionId: string
  epoch: string
  turnId: string
}
export type CodexHostStopInput = Pick<CodexHostSteerInput, 'ref' | 'sessionId' | 'turnId' | 'epoch'>
export type CodexHostSteerResult = import('../agent-protocol').AgentSupplementResult & {
  replacementTurnId?: string
}

export interface CodexHostReviewInput {
  machineId: string
  text: string
}
export interface CodexHostSessionUpdate {
  sessionId: string
  title?: string
  annotation?: string
  archived?: boolean
  seenTurnId?: string
}
export interface CodexHostWorkspaceApiContract {
  cloneOptions(input: { machineId: string }): Promise<CodexHostWorkspaceResult<RemoteCloneOptions>>
  cloneProject(input: RemoteCloneInput): Promise<CodexHostWorkspaceResult<{ path: string }>>
  cancelClone(input: { requestId: string }): Promise<CodexHostWorkspaceResult<null>>
  closeDirectories(): Promise<CodexHostWorkspaceResult<null>>
  directories(input: {
    machineId: string
    path: string
  }): Promise<CodexHostWorkspaceResult<CodexHostDirectory>>
  search(input: {
    ref: RemoteWorkspaceRef
    query: string
  }): Promise<CodexHostWorkspaceResult<CodexHostSearch>>
  /** Copies one local file to the remote computer for the draft of a conversation. */
  attachFile(input: {
    ref: RemoteWorkspaceRef
    path: string
  }): Promise<CodexHostWorkspaceResult<CodexHostAttachedFile>>
  listMachines(): Promise<CodexHostWorkspaceResult<CodexHostMachine[]>>
  listProjects(input: {
    machineId: string
  }): Promise<CodexHostWorkspaceResult<CodexHostProjectList>>
  prepareOpen(input: {
    machineId: string
    path: string
  }): Promise<CodexHostWorkspaceResult<CodexHostPrepareOpenResult>>
  listSessions(input: {
    probeHarnesses?: boolean | 'refresh'
    /** Prioritize this workspace's selected session when probing handoff support. */
    handoffSessionId?: string
    /** Loads the next page of older sessions first. */
    more?: boolean
    /** Pinned sessions are listed however old they are. */
    pinned?: string[]
    ref: RemoteWorkspaceRef
  }): Promise<CodexHostWorkspaceResult<CodexHostWorkspaceSessions>>
  /** Machines with an open CodexHost workspace; their change streams stay connected. */
  watch(input: {
    machineIds: string[]
    /** The workspaces themselves; only their session lists are kept current. */
    refs?: RemoteWorkspaceRef[]
  }): Promise<CodexHostWorkspaceResult<null>>
  setChatEnabled(input: {
    machineId: string
    enabled: boolean
  }): Promise<CodexHostWorkspaceResult<null>>
  startReview(
    input: CodexHostReviewInput,
  ): Promise<CodexHostWorkspaceResult<{ sessionId: string; turnId?: string }>>
  branchSession(
    input: CodexHostBranchInput,
  ): Promise<CodexHostWorkspaceResult<CodexHostSessionSummary>>
  handoff(input: CodexHostHandoffInput): Promise<CodexHostWorkspaceResult<CodexHostSessionSummary>>
  handoffHistory(
    input: CodexHostHistoryInput,
  ): Promise<CodexHostWorkspaceResult<CodexHostHistoryPage>>
  reconcileHandoff(input: {
    sessionId: string
  }): Promise<CodexHostWorkspaceResult<CodexHostSessionSummary[]>>
  createSession(input: {
    capability?: CapabilityBinding
    purpose?: 'create-home'
    ref: RemoteWorkspaceRef
    harness: CodexHostSessionHarness
    model?: string
    text: string
    /** Sent as data-URL image input; never persisted by Studio. */
    images?: TransientImageAttachment[]
    terminalMounts?: string[]
    terminalSelections?: string[]
  }): Promise<CodexHostWorkspaceResult<CodexHostSessionSummary & CodexHostSendReceipt>>
  listModels(input: {
    ref: RemoteWorkspaceRef
    harness: CodexHostSessionHarness
    force?: boolean
  }): Promise<CodexHostWorkspaceResult<AgentModelCatalog>>
  selectModel(input: {
    sessionId: string
    ref: RemoteWorkspaceRef
    model: string
  }): Promise<CodexHostWorkspaceResult<{ effectiveModel?: string; resolvedModelLabel?: string }>>
  /** User has reviewed the original thread. Does not send or acknowledge anything on the Host. */
  resolveDelivery(input: {
    sessionId: string
    messageId: string
  }): Promise<CodexHostWorkspaceResult<null>>
  sendMessage(input: {
    sessionId: string
    text: string
    images?: TransientImageAttachment[]
    terminalMounts?: string[]
    terminalSelections?: string[]
    /** The user accepted that this session's AI may act without asking. */
    allowUnattended?: boolean
    afterStop?: Pick<CodexHostStopInput, 'turnId' | 'epoch'>
  }): Promise<CodexHostWorkspaceResult<CodexHostSendReceipt>>
  /** `recent` skips older history: enough for a list row's status and preview. */
  readSession(input: {
    sessionId: string
    recent?: boolean
  }): Promise<CodexHostWorkspaceResult<CodexHostSessionView>>
  /** Title, note and archive mark in Studio's own index; never changes the remote Thread. */
  updateSession(
    input: CodexHostSessionUpdate,
  ): Promise<CodexHostWorkspaceResult<CodexHostSessionSummary>>
  /** Hides the session in Studio; the remote Thread stays. */
  removeSession(input: { sessionId: string }): Promise<CodexHostWorkspaceResult<null>>
  forgetRemoved(input: { sessionId: string }): Promise<CodexHostWorkspaceResult<null>>
  steer(input: CodexHostSteerInput): Promise<CodexHostWorkspaceResult<CodexHostSteerResult>>
  interrupt(input: CodexHostStopInput): Promise<CodexHostWorkspaceResult<null>>
  respond(input: CodexHostResponseInput): Promise<CodexHostWorkspaceResult<null>>
  onSessionChanged(callback: (event: CodexHostSessionChangedEvent) => void): () => void
}

/**
 * CodexHost remote workspaces (ADR 0045): picker, and conversations Studio created in them.
 * File access goes through the generic `remote:*` calls.
 */
export const codexHostWorkspaceIpc = {
  cloneOptions: defineIpcCall<
    [{ machineId: string }],
    CodexHostWorkspaceResult<RemoteCloneOptions>
  >('codexhost-workspace:clone-options'),
  cloneProject: defineIpcCall<[RemoteCloneInput], CodexHostWorkspaceResult<{ path: string }>>(
    'codexhost-workspace:clone-project',
  ),
  cancelClone: defineIpcCall<[{ requestId: string }], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:cancel-clone',
  ),
  closeDirectories: defineIpcCall<[], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:close-directories',
  ),
  directories: defineIpcCall<
    [{ machineId: string; path: string }],
    CodexHostWorkspaceResult<CodexHostDirectory>
  >('codexhost-workspace:directories'),
  search: defineIpcCall<
    [{ ref: RemoteWorkspaceRef; query: string }],
    CodexHostWorkspaceResult<CodexHostSearch>
  >('codexhost-workspace:search'),
  attachFile: defineIpcCall<
    [{ ref: RemoteWorkspaceRef; path: string }],
    CodexHostWorkspaceResult<CodexHostAttachedFile>
  >('codexhost-workspace:attach-file'),
  listMachines: defineIpcCall<[], CodexHostWorkspaceResult<CodexHostMachine[]>>(
    'codexhost-workspace:list-machines',
  ),
  listProjects: defineIpcCall<
    [{ machineId: string }],
    CodexHostWorkspaceResult<CodexHostProjectList>
  >('codexhost-workspace:list-projects'),
  prepareOpen: defineIpcCall<
    [{ machineId: string; path: string }],
    CodexHostWorkspaceResult<CodexHostPrepareOpenResult>
  >('codexhost-workspace:prepare-open'),
  listSessions: defineIpcCall<
    Parameters<CodexHostWorkspaceApiContract['listSessions']>,
    CodexHostWorkspaceResult<CodexHostWorkspaceSessions>
  >('codexhost-workspace:list-sessions'),
  watch: defineIpcCall<
    [{ machineIds: string[]; refs?: RemoteWorkspaceRef[] }],
    CodexHostWorkspaceResult<null>
  >('codexhost-workspace:watch'),
  setChatEnabled: defineIpcCall<
    [{ machineId: string; enabled: boolean }],
    CodexHostWorkspaceResult<null>
  >('codexhost-workspace:set-chat-enabled'),
  startReview: defineIpcCall<
    [CodexHostReviewInput],
    CodexHostWorkspaceResult<{ sessionId: string; turnId?: string }>
  >('codexhost-workspace:start-review'),
  branchSession: defineIpcCall<
    [CodexHostBranchInput],
    CodexHostWorkspaceResult<CodexHostSessionSummary>
  >('codexhost-workspace:branch-session'),
  handoff: defineIpcCall<
    [CodexHostHandoffInput],
    CodexHostWorkspaceResult<CodexHostSessionSummary>
  >('codexhost-workspace:handoff'),
  handoffHistory: defineIpcCall<
    [CodexHostHistoryInput],
    CodexHostWorkspaceResult<CodexHostHistoryPage>
  >('codexhost-workspace:handoff-history'),
  reconcileHandoff: defineIpcCall<
    [{ sessionId: string }],
    CodexHostWorkspaceResult<CodexHostSessionSummary[]>
  >('codexhost-workspace:reconcile-handoff'),
  createSession: defineIpcCall<
    Parameters<CodexHostWorkspaceApiContract['createSession']>,
    Awaited<ReturnType<CodexHostWorkspaceApiContract['createSession']>>
  >('codexhost-workspace:create-session'),
  listModels: defineIpcCall<
    Parameters<CodexHostWorkspaceApiContract['listModels']>,
    Awaited<ReturnType<CodexHostWorkspaceApiContract['listModels']>>
  >('codexhost-workspace:list-models'),
  selectModel: defineIpcCall<
    Parameters<CodexHostWorkspaceApiContract['selectModel']>,
    Awaited<ReturnType<CodexHostWorkspaceApiContract['selectModel']>>
  >('codexhost-workspace:select-model'),
  resolveDelivery: defineIpcCall<
    [{ sessionId: string; messageId: string }],
    CodexHostWorkspaceResult<null>
  >('codexhost-workspace:resolve-delivery'),
  sendMessage: defineIpcCall<
    Parameters<CodexHostWorkspaceApiContract['sendMessage']>,
    Awaited<ReturnType<CodexHostWorkspaceApiContract['sendMessage']>>
  >('codexhost-workspace:send-message'),
  readSession: defineIpcCall<
    [{ sessionId: string; recent?: boolean }],
    CodexHostWorkspaceResult<CodexHostSessionView>
  >('codexhost-workspace:read-session'),
  updateSession: defineIpcCall<
    [CodexHostSessionUpdate],
    CodexHostWorkspaceResult<CodexHostSessionSummary>
  >('codexhost-workspace:update-session'),
  removeSession: defineIpcCall<[{ sessionId: string }], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:remove-session',
  ),
  forgetRemoved: defineIpcCall<[{ sessionId: string }], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:forget-removed',
  ),
  steer: defineIpcCall<[CodexHostSteerInput], CodexHostWorkspaceResult<CodexHostSteerResult>>(
    'codexhost-workspace:steer',
  ),
  interrupt: defineIpcCall<[CodexHostStopInput], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:interrupt',
  ),
  respond: defineIpcCall<[CodexHostResponseInput], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:respond',
  ),
}

/** Main → renderer: a session or machine connection changed; payload never carries content. */
export const codexHostWorkspaceIpcEvents = {
  sessionChanged: 'codexhost-workspace:session-changed',
} as const
