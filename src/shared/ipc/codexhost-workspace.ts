import type { AgentSupplementInput } from '../agent-protocol'
import { defineIpcCall } from './contract'
import type {
  CodexHostDirectory,
  CodexHostSearch,
  CodexHostPreview,
  CodexHostMachine,
  CodexHostPrepareOpenResult,
  CodexHostProjectList,
  CodexHostWorkspaceResult,
} from '../codexhost-workspace'
import type {
  CodexHostSessionChangedEvent,
  CodexHostSessionHarness,
  CodexHostSessionSummary,
  CodexHostSessionView,
  CodexHostWorkspaceSessions,
} from '../codexhost-session'
import type { RemoteWorkspaceRef } from '../workspace-ref'
import type { TransientImageAttachment } from '../image-attachment'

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
  relay?: {
    conversationId: string
    images?: TransientImageAttachment[]
    previous?: { sessionId: string; turnId: string }
  }
}
interface PreviewInput {
  ref: RemoteWorkspaceRef
  path: string
  options?: import('../altium-preview').AltiumRenderOptions
}
export interface CodexHostSessionUpdate {
  sessionId: string
  title?: string
  annotation?: string
  archived?: boolean
}
export interface CodexHostWorkspaceApiContract {
  closeDirectories(): Promise<CodexHostWorkspaceResult<null>>
  closeMedia(id: string): Promise<CodexHostWorkspaceResult<null>>
  directories(input: {
    machineId: string
    path: string
  }): Promise<CodexHostWorkspaceResult<CodexHostDirectory>>
  search(input: {
    ref: RemoteWorkspaceRef
    query: string
  }): Promise<CodexHostWorkspaceResult<CodexHostSearch>>
  preview(input: PreviewInput): Promise<CodexHostWorkspaceResult<CodexHostPreview>>
  download(input: {
    ref: RemoteWorkspaceRef
    path: string
  }): Promise<CodexHostWorkspaceResult<boolean>>
  listMachines(): Promise<CodexHostWorkspaceResult<CodexHostMachine[]>>
  listProjects(input: {
    machineId: string
  }): Promise<CodexHostWorkspaceResult<CodexHostProjectList>>
  prepareOpen(input: {
    machineId: string
    path: string
  }): Promise<CodexHostWorkspaceResult<CodexHostPrepareOpenResult>>
  listSessions(input: {
    probeHarnesses?: boolean
    /** Loads the next page of older sessions first. */
    more?: boolean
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
  createSession(input: {
    ref: RemoteWorkspaceRef
    harness: CodexHostSessionHarness
    text: string
    /** Sent as data-URL image input; never persisted by Studio. */
    images?: TransientImageAttachment[]
  }): Promise<CodexHostWorkspaceResult<CodexHostSessionSummary>>
  sendMessage(input: {
    sessionId: string
    text: string
    images?: TransientImageAttachment[]
    /** The user accepted that this session's AI may act without asking. */
    allowUnattended?: boolean
    afterStop?: Pick<CodexHostStopInput, 'turnId' | 'epoch'>
  }): Promise<CodexHostWorkspaceResult<null>>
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
  respond(input: {
    sessionId: string
    requestId: string
    actionId: string
    epoch?: string
    answers?: Record<string, string[]>
  }): Promise<CodexHostWorkspaceResult<null>>
  onSessionChanged(callback: (event: CodexHostSessionChangedEvent) => void): () => void
}

/**
 * CodexHost remote workspaces (ADR 0045): picker, and conversations Studio created in them.
 * File access goes through the generic `remote:*` calls.
 */
export const codexHostWorkspaceIpc = {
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
  closeMedia: defineIpcCall<[string], CodexHostWorkspaceResult<null>>(
    'codexhost-workspace:close-media',
  ),
  preview: defineIpcCall<[PreviewInput], CodexHostWorkspaceResult<CodexHostPreview>>(
    'codexhost-workspace:preview',
  ),
  download: defineIpcCall<
    [{ ref: RemoteWorkspaceRef; path: string }],
    CodexHostWorkspaceResult<boolean>
  >('codexhost-workspace:download'),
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
    [{ ref: RemoteWorkspaceRef; probeHarnesses?: boolean; more?: boolean }],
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
  createSession: defineIpcCall<
    [
      {
        ref: RemoteWorkspaceRef
        harness: CodexHostSessionHarness
        text: string
        images?: TransientImageAttachment[]
      },
    ],
    CodexHostWorkspaceResult<CodexHostSessionSummary>
  >('codexhost-workspace:create-session'),
  sendMessage: defineIpcCall<
    [
      {
        sessionId: string
        text: string
        images?: TransientImageAttachment[]
        allowUnattended?: boolean
        afterStop?: Pick<CodexHostStopInput, 'turnId' | 'epoch'>
      },
    ],
    CodexHostWorkspaceResult<null>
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
  respond: defineIpcCall<
    [
      {
        sessionId: string
        requestId: string
        actionId: string
        epoch?: string
        answers?: Record<string, string[]>
      },
    ],
    CodexHostWorkspaceResult<null>
  >('codexhost-workspace:respond'),
}

/** Main → renderer: a session or machine connection changed; payload never carries content. */
export const codexHostWorkspaceIpcEvents = {
  sessionChanged: 'codexhost-workspace:session-changed',
} as const
