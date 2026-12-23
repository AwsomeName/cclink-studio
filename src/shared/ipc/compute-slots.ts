import type { AccessAction, AccessStatus } from '../codexhost-access'
import type { DesktopAction, LocalDesktopStatus } from '../codexhost-desktop'
import { defineIpcCall } from './contract'
import type {
  CodexHostRouteAction,
  CodexHostInputPreview,
  CodexHostVerification,
  CodexHostSaveOutcome,
  ComputeSlotBoard,
  ComputeSlotRefreshScope,
  ComputeSlotResult,
  LocalCodexHostCandidate,
} from '../compute-slots'

export interface ComputeSlotRefreshInput {
  nodeId?: string
  scope?: ComputeSlotRefreshScope
}

export type CodexHostPreviewConnectionInput =
  | {
      draftId: string
      text: string
      edit?: { previousId: string; start: number; end: number }
      origin?: string
    }
  | { draftId: string; origin: string; token: string }
  | { draftId: string; origin: string; tokenDraftId: string }
  | { draftId: string; origin?: string }

/** The board's only IPC surface. Reads never probe; probing happens only on explicit refresh. */
export type StartupTarget = 'studio' | 'codexhost'
export type StartupRequest = { target: StartupTarget } & (
  | { action: 'inspect' }
  | {
      action: 'enable' | 'disable'
      confirmed: true
      routes: 'none' | 'lan' | 'relay' | 'both' | 'blocked'
    }
)
export interface StartupStatus {
  state: 'on' | 'off' | 'unsupported' | 'unknown'
  routes: 'none' | 'lan' | 'relay' | 'both' | 'blocked'
  message?: string
}

export const computeSlotsIpc = {
  editRoutes: defineIpcCall<[CodexHostRouteAction], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:edit-routes',
  ),
  getBoard: defineIpcCall<[], ComputeSlotResult<ComputeSlotBoard>>('compute-slots:get-board'),
  refresh: defineIpcCall<[ComputeSlotRefreshInput], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:refresh',
  ),
  cancel: defineIpcCall<[{ nodeId?: string }], ComputeSlotResult<null>>('compute-slots:cancel'),
  /** Offline parse of a pasted or typed link: masked preview only, never the token, no network. */
  previewCodexHostInput: defineIpcCall<
    [{ connection: CodexHostPreviewConnectionInput }],
    ComputeSlotResult<CodexHostInputPreview>
  >('compute-slots:preview-codexhost-input'),
  verifyCodexHostInput: defineIpcCall<
    [{ connection: { draftId: string } }],
    ComputeSlotResult<CodexHostVerification>
  >('compute-slots:verify-codexhost-input'),
  clearCodexHostDraft: defineIpcCall<[{ draftId?: string }], ComputeSlotResult<null>>(
    'compute-slots:clear-codexhost-draft',
  ),
  /** Verifies with one read-only call, then saves; `duplicate` when the machine is already there. */
  addCodexHost: defineIpcCall<
    [{ connection: { draftId: string }; name?: string }],
    ComputeSlotResult<CodexHostSaveOutcome>
  >('compute-slots:add-codexhost'),
  renameNode: defineIpcCall<
    [{ nodeId: string; name: string }],
    ComputeSlotResult<ComputeSlotBoard>
  >('compute-slots:rename-node'),
  /** New link for an existing card; verified first, refused if it is another computer. */
  updateCodexHostConnection: defineIpcCall<
    [{ nodeId: string; connection: { draftId: string } }],
    ComputeSlotResult<CodexHostSaveOutcome>
  >('compute-slots:update-codexhost-connection'),
  removeNode: defineIpcCall<[{ nodeId: string }], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:remove-node',
  ),
  loginStartup: defineIpcCall<[StartupRequest], ComputeSlotResult<StartupStatus>>(
    'compute-slots:login-startup',
  ),
  localAccess: defineIpcCall<[AccessAction], ComputeSlotResult<AccessStatus>>(
    'compute-slots:local-access',
  ),
  localDesktop: defineIpcCall<[DesktopAction], ComputeSlotResult<LocalDesktopStatus>>(
    'compute-slots:local-desktop',
  ),
  /** Reads only the address and version of this computer's CodexHost; never its token. */
  discoverLocalCodexHost: defineIpcCall<[], ComputeSlotResult<LocalCodexHostCandidate | null>>(
    'compute-slots:discover-local-codexhost',
  ),
  /** After the user confirmed: the main process reads the token itself and saves the node. */
  importLocalCodexHost: defineIpcCall<[{ origin: string }], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:import-local-codexhost',
  ),
} as const

/** Main → renderer: the board snapshot changed; payload is a revision number only. */
export const computeSlotsIpcEvents = {
  changed: 'compute-slots:changed',
} as const

export function parseComputeSlotsChangedEvent(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export interface ComputeSlotsApiContract {
  editRoutes(input: CodexHostRouteAction): Promise<ComputeSlotResult<ComputeSlotBoard>>
  getBoard(): Promise<ComputeSlotResult<ComputeSlotBoard>>
  refresh(input: ComputeSlotRefreshInput): Promise<ComputeSlotResult<ComputeSlotBoard>>
  cancel(input: { nodeId?: string }): Promise<ComputeSlotResult<null>>
  previewCodexHostInput(input: {
    connection: CodexHostPreviewConnectionInput
  }): Promise<ComputeSlotResult<CodexHostInputPreview>>
  verifyCodexHostInput(input: {
    connection: { draftId: string }
  }): Promise<ComputeSlotResult<CodexHostVerification>>
  clearCodexHostDraft(input: { draftId?: string }): Promise<ComputeSlotResult<null>>
  addCodexHost(input: {
    connection: { draftId: string }
    name?: string
  }): Promise<ComputeSlotResult<CodexHostSaveOutcome>>
  renameNode(input: { nodeId: string; name: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  updateCodexHostConnection(input: {
    nodeId: string
    connection: { draftId: string }
  }): Promise<ComputeSlotResult<CodexHostSaveOutcome>>
  removeNode(input: { nodeId: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  loginStartup(input: StartupRequest): Promise<ComputeSlotResult<StartupStatus>>
  localAccess(input: AccessAction): Promise<ComputeSlotResult<AccessStatus>>
  localDesktop(action: DesktopAction): Promise<ComputeSlotResult<LocalDesktopStatus>>
  discoverLocalCodexHost(): Promise<ComputeSlotResult<LocalCodexHostCandidate | null>>
  importLocalCodexHost(input: { origin: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  /** Subscribes to board changes; returns an unsubscribe function. */
  onChanged(callback: (revision: number) => void): () => void
}
