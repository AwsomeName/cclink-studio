import {
  TERMINAL_TRANSPORTS,
  terminalRuntimeMatchesWorkspace,
  type TerminalAuditEvent,
  type TerminalAuditEventKind,
  type TerminalCommandActor,
  type TerminalCommandConfirmationRequest,
  type TerminalExecutionEvent,
  type TerminalClosePolicy,
  type TerminalPermissionPolicy,
  type TerminalPermissionRisk,
  type TerminalRuntimeRef,
  type TerminalStatus,
  type TerminalCodeBlockSource,
} from '../terminal'
import { defineIpcCall } from './contract'

export interface TerminalAuditListFilter {
  terminalSessionId?: string
  workspaceKey?: string | null
  limit?: number
}

// The original string requests termination. A read-only view can only be detached.
export type TerminalPtyCloseInput = string | { terminalSessionId: string; viewOnly: true }

export interface TerminalOperationResult {
  success: boolean
  error?: string
}

export type TerminalLifecycleAuditKind = Extract<
  TerminalAuditEventKind,
  'created' | 'closed' | 'terminated'
>

export interface TerminalLifecycleAuditInput {
  codeBlockSource?: TerminalCodeBlockSource
  terminalSessionId: string
  workspaceKey?: string | null
  kind: TerminalLifecycleAuditKind
  message?: string
  runtime?: TerminalRuntimeRef
  permissionPolicy?: TerminalPermissionPolicy
  closePolicy?: TerminalClosePolicy
}

export interface TerminalSessionSummary {
  sessionId: string
  runtime: TerminalRuntimeRef
  status: TerminalStatus
  attachable: boolean
  createdAt: number
  updatedAt: number
  exitCode?: number
  errorMessage?: string
  lastCommand?: string
  lastCwd?: string
  resumedFromSessionId?: string
  endedByApp?: true
  fromCodeBlock: boolean
}

export interface TerminalHistory {
  commandHistory?: TerminalSessionCommandRecord[]
  segments: Array<{
    sessionId: string
    endedAt?: number
    status: TerminalStatus
    output: string
  }>
  truncated: boolean
  lastCwd?: string
  lastCwdExists?: boolean
}

export interface TerminalSessionSnapshot {
  resumedFromSessionId?: string
  endedByApp?: true
  hasInput?: boolean
  lastCwd?: string
  codeBlockSource?: TerminalCodeBlockSource
  sessionId: string
  runtime: TerminalRuntimeRef
  status: TerminalStatus
  createdAt: number
  updatedAt: number
  processId?: string | number
  exitCode?: number
  signal?: string
  exitedAt?: number
  detached?: boolean
  errorMessage?: string
  lastCommand?: string
  workspaceKey?: string | null
  permissionPolicy?: TerminalPermissionPolicy
  closePolicy?: TerminalClosePolicy
  attachable?: boolean
  outputBuffer?: TerminalSessionOutputLine[]
  commandHistory?: TerminalSessionCommandRecord[]
}

export type TerminalSessionOutputKind = 'stdout' | 'stderr' | 'system' | 'error' | 'input'

export interface TerminalSessionOutputLine {
  id: string
  truncated?: boolean
  kind: TerminalSessionOutputKind
  text: string
  timestamp: number
}

export interface TerminalSessionCommandRecord {
  id: string
  command: string
  actor: TerminalCommandActor
  timestamp: number
}

export interface TerminalSubmitCommandInput {
  terminalSessionId: string
  command: string
  actor: TerminalCommandActor
  permissionPolicy: TerminalPermissionPolicy
  workspaceKey?: string | null
}

function isBoundedString(value: unknown, maxLength: number, allowEmpty = false): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLength &&
    (allowEmpty || value.length > 0) &&
    !value.includes('\0')
  )
}

function isTerminalRuntimePayload(value: unknown): value is TerminalRuntimeRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const runtime = value as Partial<TerminalRuntimeRef>
  if (runtime.location !== 'local' && runtime.location !== 'remote') return false
  if (!runtime.transport || !TERMINAL_TRANSPORTS.includes(runtime.transport)) return false
  if (!['local-shell', 'remote-shell', 'codex', 'custom'].includes(runtime.backend ?? '')) {
    return false
  }
  if (!runtime.workspaceRef || typeof runtime.workspaceRef !== 'object') return false
  if (runtime.cwd !== undefined && !isBoundedString(runtime.cwd, 32_768)) return false
  if (runtime.shell !== undefined && !isBoundedString(runtime.shell, 4_096)) return false
  if (runtime.endpointId !== undefined && !isBoundedString(runtime.endpointId, 256)) return false
  if (runtime.hostId !== undefined && !isBoundedString(runtime.hostId, 256)) return false
  return (
    runtime.transport !== 'codexhost' ||
    terminalRuntimeMatchesWorkspace(runtime as TerminalRuntimeRef)
  )
}

export function parseTerminalConfirmationRequest(
  value: unknown,
): TerminalCommandConfirmationRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const request = value as Partial<TerminalCommandConfirmationRequest>
  if (!isBoundedString(request.id, 256) || !isBoundedString(request.terminalSessionId, 256)) {
    return null
  }
  if (!Number.isFinite(request.createdAt) || !Number.isFinite(request.expiresAt)) return null
  if (!isBoundedString(request.command, 100_000)) return null
  if (!['user', 'agent', 'system'].includes(request.actor ?? '')) return null
  if (
    !['read', 'write', 'network', 'destructive', 'privileged', 'unknown'].includes(
      request.risk ?? '',
    )
  ) {
    return null
  }
  if (!isBoundedString(request.reason, 10_000, true)) return null
  if (request.cwd !== undefined && !isBoundedString(request.cwd, 32_768)) return null
  if (
    request.workspaceKey !== undefined &&
    request.workspaceKey !== null &&
    !isBoundedString(request.workspaceKey, 32_768, true)
  ) {
    return null
  }
  if (!isTerminalRuntimePayload(request.runtime)) return null
  return value as TerminalCommandConfirmationRequest
}

export function parseTerminalExecutionEvent(value: unknown): TerminalExecutionEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const event = value as Partial<TerminalExecutionEvent>
  if (!isBoundedString(event.sessionId, 256) || !Number.isFinite(event.timestamp)) return null

  switch (event.kind) {
    case 'shell':
      return (event.cwd !== undefined || event.command !== undefined) &&
        (event.cwd === undefined || isBoundedString(event.cwd, 65536)) &&
        (event.command === undefined || isBoundedString(event.command, 4000))
        ? (value as TerminalExecutionEvent)
        : null
    case 'started':
      return event.processId === undefined || ['string', 'number'].includes(typeof event.processId)
        ? (value as TerminalExecutionEvent)
        : null
    case 'output':
      return isBoundedString(event.data, 1_000_000, true) &&
        (event.stream === 'stdout' || event.stream === 'stderr') &&
        (event.reset === undefined || typeof event.reset === 'boolean')
        ? (value as TerminalExecutionEvent)
        : null
    case 'control':
      return ['writable', 'readonly', 'reconnecting'].includes(event.control ?? '')
        ? (value as TerminalExecutionEvent)
        : null
    case 'blocked':
      return isBoundedString(event.command, 100_000) &&
        isBoundedString(event.reason, 10_000, true) &&
        ['user', 'agent', 'system'].includes(event.actor ?? '')
        ? (value as TerminalExecutionEvent)
        : null
    case 'exit':
      return (event.exitCode === undefined || Number.isInteger(event.exitCode)) &&
        (event.signal === undefined || isBoundedString(event.signal, 256))
        ? (value as TerminalExecutionEvent)
        : null
    case 'error':
      return isBoundedString(event.message, 10_000, true) ? (value as TerminalExecutionEvent) : null
    default:
      return null
  }
}

export interface TerminalPtySize {
  columns: number
  rows: number
}

export type TerminalAccessInput =
  | { action: 'mount'; label?: string; sessionId: string; tabId: string; conversationId: string }
  | { action: 'revoke'; mount: string }
  | { action: 'clear'; sessionId: string }

export interface TerminalPtyStartInput {
  resumedFromSessionId?: string
  tabId?: string
  terminalSessionId: string
  runtime: TerminalRuntimeRef
  size?: TerminalPtySize
}

export interface TerminalPtyWriteInput {
  terminalSessionId: string
  data: string
}

export interface TerminalPtyResizeInput {
  terminalSessionId: string
  size: TerminalPtySize
}

export interface TerminalPtyStartResult extends TerminalOperationResult {
  launchCwd?: string
  cwdMissing?: boolean
  processId?: string | number
}

export interface TerminalSubmitCommandAcceptedResult {
  success: true
  status: 'accepted'
  risk: TerminalPermissionRisk
  execution: 'started' | 'not-started'
  message: string
}

export interface TerminalSubmitCommandRejectedResult {
  success: false
  status: 'denied' | 'rejected'
  risk?: TerminalPermissionRisk
  error: string
}

export type TerminalSubmitCommandResult =
  | TerminalSubmitCommandAcceptedResult
  | TerminalSubmitCommandRejectedResult

/** Whether ending this terminal would interrupt something. */
export interface TerminalActivity {
  state: 'idle' | 'busy' | 'awaiting-confirmation' | 'unknown'
  command?: string
}

export interface TerminalApiContract {
  onRequestCommandConfirmation(
    callback: (request: TerminalCommandConfirmationRequest) => void,
  ): () => void
  onExecutionEvent(callback: (event: TerminalExecutionEvent) => void): () => void
  resolveCommandConfirmation(id: string, approved: boolean): Promise<{ success: boolean }>
  recordLifecycleEvent(input: TerminalLifecycleAuditInput): Promise<TerminalOperationResult>
  submitCommand(input: TerminalSubmitCommandInput): Promise<TerminalSubmitCommandResult>
  access(input: TerminalAccessInput): Promise<string>
  startPty(input: TerminalPtyStartInput): Promise<TerminalPtyStartResult>
  writePty(input: TerminalPtyWriteInput): Promise<TerminalOperationResult>
  resizePty(input: TerminalPtyResizeInput): Promise<TerminalOperationResult>
  terminatePty(input: TerminalPtyCloseInput): Promise<TerminalOperationResult>
  inspectActivity(terminalSessionId: string): Promise<TerminalActivity>
  listSessionSummaries(): Promise<TerminalSessionSummary[]>
  readSession(input: { sessionId: string }): Promise<TerminalSessionSnapshot | null>
  readHistory(input: { sessionId: string }): Promise<TerminalHistory>
  listSessions(): Promise<TerminalSessionSnapshot[]>
  listAuditEvents(filter?: TerminalAuditListFilter): Promise<TerminalAuditEvent[]>
  clearAuditSession(terminalSessionId: string): Promise<TerminalOperationResult>
  clearAuditEvents(): Promise<TerminalOperationResult>
}

export const terminalIpc = {
  access: defineIpcCall<[input: TerminalAccessInput], string>('terminal:access'),
  resolveCommandConfirmation: defineIpcCall<
    [id: string, approved: boolean],
    TerminalOperationResult
  >('terminal:resolveCommandConfirmation'),
  recordLifecycleEvent: defineIpcCall<
    [input: TerminalLifecycleAuditInput],
    TerminalOperationResult
  >('terminal:recordLifecycleEvent'),
  submitCommand: defineIpcCall<[input: TerminalSubmitCommandInput], TerminalSubmitCommandResult>(
    'terminal:submitCommand',
    'workspace',
  ),
  startPty: defineIpcCall<[input: TerminalPtyStartInput], TerminalPtyStartResult>(
    'terminal:startPty',
    'workspace',
  ),
  writePty: defineIpcCall<[input: TerminalPtyWriteInput], TerminalOperationResult>(
    'terminal:writePty',
    'session',
  ),
  resizePty: defineIpcCall<[input: TerminalPtyResizeInput], TerminalOperationResult>(
    'terminal:resizePty',
  ),
  terminatePty: defineIpcCall<[input: TerminalPtyCloseInput], TerminalOperationResult>(
    'terminal:terminatePty',
  ),
  inspectActivity: defineIpcCall<[terminalSessionId: string], TerminalActivity>(
    'terminal:inspectActivity',
  ),
  listSessionSummaries: defineIpcCall<[], TerminalSessionSummary[]>(
    'terminal:listSessionSummaries',
    'session',
  ),
  readSession: defineIpcCall<[input: { sessionId: string }], TerminalSessionSnapshot | null>(
    'terminal:readSession',
    'session',
  ),
  readHistory: defineIpcCall<[input: { sessionId: string }], TerminalHistory>(
    'terminal:readHistory',
    'session',
  ),
  listSessions: defineIpcCall<[], TerminalSessionSnapshot[]>('terminal:listSessions'),
  listAuditEvents: defineIpcCall<[filter?: TerminalAuditListFilter], TerminalAuditEvent[]>(
    'terminal:listAuditEvents',
  ),
  clearAuditSession: defineIpcCall<[terminalSessionId: string], TerminalOperationResult>(
    'terminal:clearAuditSession',
  ),
  clearAuditEvents: defineIpcCall<[], TerminalOperationResult>('terminal:clearAuditEvents'),
} as const

export const terminalIpcEvents = {
  requestCommandConfirmation: 'terminal:requestCommandConfirmation',
  executionEvent: 'terminal:executionEvent',
} as const

export interface TerminalIpcEventPayloads {
  [terminalIpcEvents.requestCommandConfirmation]: TerminalCommandConfirmationRequest
  [terminalIpcEvents.executionEvent]: TerminalExecutionEvent
}
