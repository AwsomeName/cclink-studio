import { sameWorkspaceIdentity, type WorkspaceRef } from './workspace-ref'

export const TERMINAL_SELECTION_LIMIT = 8_000

export interface TerminalExecutionErrorInfo {
  layer: 'execution-backend' | 'permission' | 'workspace' | 'unknown'
  code: string
  message: string
  retryable: boolean
  context?: Record<string, unknown>
}

export type TerminalRuntimeLocation = 'local' | 'remote'

export const TERMINAL_TRANSPORTS = ['local', 'cclink', 'codexhost'] as const
export type TerminalTransport = (typeof TERMINAL_TRANSPORTS)[number]

/** Host-owned input state. Transient: never a session status and never persisted. */
export type TerminalControl = 'writable' | 'readonly' | 'reconnecting'

export type TerminalBackend = 'local-shell' | 'remote-shell' | 'codex' | 'custom'

export type TerminalStatus = 'idle' | 'starting' | 'running' | 'blocked' | 'exited' | 'error'

export function isTerminalFinalStatus(
  status: TerminalStatus,
): status is Extract<TerminalStatus, 'exited' | 'error'> {
  return status === 'exited' || status === 'error'
}

export type TerminalPermissionRisk =
  | 'read'
  | 'write'
  | 'network'
  | 'destructive'
  | 'privileged'
  | 'unknown'

export type TerminalPermissionMode =
  | 'read-only'
  | 'ask-every-command'
  | 'ask-risky-command'
  | 'trusted-session'

export type TerminalClosePolicy = 'close-view' | 'terminate-process' | 'keep-running'

export type TerminalCommandActor = 'user' | 'agent' | 'system'

/** 只保存消息定位；执行事实继续由 Terminal session 拥有。 */
export interface TerminalCodeBlockSource {
  conversationId: string
  messageId: string
  contentIndex: number
  line: number
  /** Ordinal of inline code in the text block. Absent for fenced commands. */
  inlineIndex?: number
}

export function terminalCodeBlockSourceKey(
  source: TerminalCodeBlockSource,
  workspaceKey: string | null,
  ref?: WorkspaceRef,
): string {
  return JSON.stringify([
    workspaceKey,
    // A remote workspace ID can be rebound to a different directory. Keep local keys unchanged.
    ...(ref?.kind === 'remote' ? [ref.path] : []),
    source.conversationId,
    source.messageId,
    source.contentIndex,
    source.line,
    ...(source.inlineIndex === undefined ? [] : [source.inlineIndex]),
  ])
}

export type TerminalPermissionDecisionAction = 'allow' | 'confirm' | 'deny'

export interface TerminalRuntimeRef {
  location: TerminalRuntimeLocation
  transport: TerminalTransport
  backend: TerminalBackend
  workspaceRef: WorkspaceRef
  cwd?: string
  shell?: string
  endpointId?: string
  /** Saved SSH host this local PTY connects to. Main resolves the actual command. */
  hostId?: string
}

/** All Studio PTYs retain their bound root. Shell navigation never changes this origin. */
export function terminalRuntimeMatchesWorkspace(runtime: TerminalRuntimeRef): boolean {
  const ref = runtime.workspaceRef
  if (ref.kind === 'remote')
    return (
      (ref.transport === 'cclink' || ref.transport === 'codexhost') &&
      runtime.location === 'remote' &&
      runtime.transport === ref.transport &&
      runtime.backend === 'remote-shell' &&
      runtime.endpointId === ref.endpointId &&
      runtime.hostId === undefined &&
      (runtime.cwd === ref.path || (ref.transport === 'cclink' && runtime.cwd === undefined))
    )
  return (
    runtime.location === 'local' &&
    runtime.transport === 'local' &&
    runtime.backend === 'local-shell' &&
    runtime.endpointId === undefined &&
    (ref.kind === 'local'
      ? !!ref.path && runtime.cwd === ref.path
      : ref.kind === 'global' && runtime.cwd === undefined)
  )
}

/** Display names may change, but a reused session id cannot change execution target. */
export function sameTerminalRuntime(a: TerminalRuntimeRef, b: TerminalRuntimeRef) {
  return (
    sameWorkspaceIdentity(a.workspaceRef, b.workspaceRef) &&
    a.location === b.location &&
    a.transport === b.transport &&
    a.backend === b.backend &&
    a.cwd === b.cwd &&
    a.shell === b.shell &&
    a.endpointId === b.endpointId &&
    a.hostId === b.hostId
  )
}

export interface TerminalPermissionPolicy {
  mode: TerminalPermissionMode
  requireConfirmationFor: TerminalPermissionRisk[]
  allowlist?: string[]
  denylist?: string[]
}

export interface TerminalPermissionDecision {
  action: TerminalPermissionDecisionAction
  risk: TerminalPermissionRisk
  reason: string
  matchedRule?: string
}

export interface TerminalCommandConfirmationRequest {
  id: string
  createdAt: number
  expiresAt: number
  terminalSessionId: string
  workspaceKey?: string | null
  command: string
  actor: TerminalCommandActor
  risk: TerminalPermissionRisk
  reason: string
  cwd?: string
  runtime: TerminalRuntimeRef
}

export type TerminalExecutionEvent =
  | {
      kind: 'shell'
      sessionId: string
      timestamp: number
      cwd?: string
      command?: string
    }
  | {
      kind: 'started'
      sessionId: string
      processId?: string | number
      timestamp: number
    }
  | {
      kind: 'output'
      sessionId: string
      data: string
      stream: 'stdout' | 'stderr'
      /** data is a full screen snapshot that replaces everything shown so far. */
      reset?: boolean
      timestamp: number
    }
  | {
      kind: 'control'
      sessionId: string
      control: TerminalControl
      timestamp: number
    }
  | {
      kind: 'blocked'
      sessionId: string
      command: string
      reason: string
      actor: TerminalCommandActor
      timestamp: number
    }
  | {
      kind: 'exit'
      sessionId: string
      exitCode?: number
      signal?: string
      timestamp: number
    }
  | {
      kind: 'error'
      sessionId: string
      message: string
      executionError?: TerminalExecutionErrorInfo
      timestamp: number
    }

// One event projection for the registry, persistent history and live UI.
export function terminalExecutionPatch(event: TerminalExecutionEvent) {
  const updatedAt = event.timestamp
  switch (event.kind) {
    case 'started':
      return {
        status: 'running',
        processId: event.processId,
        attachable: true,
        updatedAt,
        exitCode: undefined,
        signal: undefined,
        exitedAt: undefined,
        errorMessage: undefined,
      } as const
    case 'exit':
      return {
        status: 'exited',
        exitCode: event.exitCode,
        signal: event.signal,
        exitedAt: updatedAt,
        errorMessage: event.signal ? 'signal: ' + event.signal : undefined,
        attachable: false,
        updatedAt,
      } as const
    case 'error':
      return { status: 'error', errorMessage: event.message, attachable: false, updatedAt } as const
    default:
      return undefined
  }
}

export function terminalExecutionLine(event: TerminalExecutionEvent) {
  const timestamp = event.timestamp
  switch (event.kind) {
    case 'started':
      return {
        kind: 'system',
        text: `Terminal 进程已启动${event.processId ? `：${event.processId}` : ''}\n`,
        timestamp,
      } as const
    case 'output':
      return { kind: event.stream, text: event.data, timestamp } as const
    case 'exit':
      return {
        kind: 'system',
        text: `\nTerminal 进程已退出${typeof event.exitCode === 'number' ? `，退出码 ${event.exitCode}` : ''}${event.signal ? `，信号 ${event.signal}` : ''}\n`,
        timestamp,
      } as const
    case 'error':
      return { kind: 'error', text: event.message + '\n', timestamp } as const
    default:
      return undefined
  }
}

export interface TerminalTabRef {
  resumedFromSessionId?: string
  codeBlockSource?: TerminalCodeBlockSource
  runtime: TerminalRuntimeRef
  permissionPolicy: TerminalPermissionPolicy
  status: TerminalStatus
  closePolicy: TerminalClosePolicy
  sessionId?: string
  processId?: string | number
  auditLogId?: string
}

export type TerminalAuditEventKind =
  | 'created'
  | 'closed'
  | 'terminated'
  | 'command-confirmation-requested'
  | 'command-confirmation-timeout'
  | 'command-submitted'
  | 'command-approved'
  | 'command-denied'
  | 'output'
  | 'exit'
  | 'error'

export interface TerminalAuditEvent {
  id: string
  terminalSessionId: string
  workspaceKey?: string | null
  timestamp: number
  kind: TerminalAuditEventKind
  actor?: TerminalCommandActor
  command?: string
  risk?: TerminalPermissionRisk
  approved?: boolean
  exitCode?: number
  message?: string
  executionError?: TerminalExecutionErrorInfo
}
