import type { Readable, Writable } from 'node:stream'

export type ClaudeLane = 'studio-api-key' | 'own-login'

export interface ClaudeSpawnOptions {
  command: string
  args: string[]
  cwd?: string
  env: Record<string, string | undefined>
  signal: AbortSignal
}

export interface ClaudeSpawnedProcess {
  stdin: Writable
  stdout: Readable
  readonly killed: boolean
  readonly exitCode: number | null
  readonly pid?: number
  readonly signalCode?: NodeJS.Signals | null
  kill(signal: NodeJS.Signals): boolean
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  on(event: 'error', listener: (error: Error) => void): void
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  once(event: 'error', listener: (error: Error) => void): void
  off(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  off(event: 'error', listener: (error: Error) => void): void
}

export type ClaudeUserMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | {
          type: 'image'
          source: {
            type: 'base64'
            media_type: string
            data: string
          }
        }
    >

export interface ClaudeUserMessage {
  type: 'user'
  uuid?: `${string}-${string}-${string}-${string}-${string}`
  priority?: 'next'
  message: {
    role: 'user'
    content: ClaudeUserMessageContent
  }
  parent_tool_use_id: null
}

export type ClaudeMcpServerConfig = Record<string, unknown>

export interface ClaudeSandboxSettings {
  enabled: boolean
  failIfUnavailable?: boolean
  allowUnsandboxedCommands?: boolean
  autoAllowBashIfSandboxed?: boolean
  filesystem?: {
    denyRead?: string[]
    denyWrite?: string[]
    allowWrite?: string[]
  }
}

export type ClaudeAssistantMessageError =
  | 'authentication_failed'
  | 'billing_error'
  | 'rate_limit'
  | 'invalid_request'
  | 'server_error'
  | 'unknown'
  | 'max_output_tokens'
  | 'model_not_found'
  | 'overloaded'
  | 'oauth_org_not_allowed'
  | (string & {})

export type ClaudeSdkMessage = Record<string, unknown> & {
  type: string
}

export interface ClaudePreToolUseInput {
  hook_event_name: string
  tool_name: string
  tool_input: unknown
  tool_use_id?: string
}

export interface ClaudePreToolUseOutput {
  continue: boolean
  hookSpecificOutput?: {
    hookEventName: 'PreToolUse'
    permissionDecision: 'allow' | 'deny'
    permissionDecisionReason?: string
    updatedInput?: Record<string, unknown>
  }
}

export interface ClaudeCanUseToolOptions {
  toolUseID: string
  decisionReason?: string
}

export type ClaudeCanUseToolDecision =
  | {
      behavior: 'allow'
      updatedInput?: Record<string, unknown>
      toolUseID?: string
    }
  | {
      behavior: 'deny'
      message: string
      toolUseID?: string
    }

export interface ClaudeQueryStartOptions {
  lane: ClaudeLane
  /** Explicit absolute path to the claude binary; worker rejects missing/relative paths. */
  executablePath: string
  cwd: string
  env: Record<string, string | undefined>
  additionalDirectories?: string[]
  sandbox?: ClaudeSandboxSettings
  settingSources?: Array<'user' | 'project' | 'local'>
  includePartialMessages?: boolean
  mcpServers?: Record<string, ClaudeMcpServerConfig>
  strictMcpConfig?: boolean
  allowedTools?: string[]
  disallowedTools?: string[]
  tools?: string[] | { type: 'preset'; preset: 'claude_code' }
  systemPrompt?: string | { type: 'preset'; preset: 'claude_code'; append?: string }
  settings?: Record<string, unknown>
  model?: string
  resume?: string
  maxTurns?: number
  persistSession?: boolean
  permissionMode?: string
  promptSuggestions?: boolean
  hasPreToolUseHook?: boolean
  preToolUseTimeoutSec?: number
  hasCanUseTool?: boolean
  /** Main-process-computed Seatbelt deny rules (e.g. space-source protection) forwarded to worker. */
  extraSandboxDenyRules?: string[]
}

export interface ClaudeQueryCallbacks {
  onPreToolUse?: (
    input: ClaudePreToolUseInput,
    toolUseID?: string,
  ) => Promise<ClaudePreToolUseOutput>
  onCanUseTool?: (
    toolName: string,
    input: Record<string, unknown>,
    options: ClaudeCanUseToolOptions,
  ) => Promise<ClaudeCanUseToolDecision>
  onStderr?: (chunk: string) => void
}

export interface ClaudeNativeCommandInfo {
  name: string
  description?: string
  argumentHint?: string
}

export interface ClaudeModelInfo {
  value: string
  displayName?: string
  description?: string
}

export type ClaudeUsageProbeResponse =
  | { supported: true; usage: unknown }
  | { supported: false; reason: string }

export interface ClaudeActiveQuery extends AsyncIterable<ClaudeSdkMessage> {
  readonly pid: number | null
  pushUserMessage(message: ClaudeUserMessage): void
  closeInput(): void
  getContextUsage(): Promise<unknown>
  supportedCommands(): Promise<ClaudeNativeCommandInfo[]>
  supportedModels(): Promise<ClaudeModelInfo[]>
  initializationResult(): Promise<Record<string, unknown>>
  getUsage(): Promise<ClaudeUsageProbeResponse>
  close(): void
  forceKill(): void
}

export interface ClaudeForkBranchPoint {
  runId: string
  nativeId: string
}

export interface ClaudeForkSessionInput {
  sessionId: string
  dir: string
  points: ClaudeForkBranchPoint[]
  configDir: string
}

export interface ClaudeForkSessionResult {
  sessionId: string
  points: ClaudeForkBranchPoint[]
}

export interface ClaudeTransport {
  startQuery(
    options: ClaudeQueryStartOptions,
    callbacks?: ClaudeQueryCallbacks,
  ): Promise<ClaudeActiveQuery>
  forkSession(input: ClaudeForkSessionInput, signal?: AbortSignal): Promise<ClaudeForkSessionResult>
}

export type ClaudeControlMethod =
  | 'get_context_usage'
  | 'supported_commands'
  | 'supported_models'
  | 'initialization_result'
  | 'get_usage'

export type MainToWorkerMessage =
  | { type: 'query.start'; options: ClaudeQueryStartOptions }
  | { type: 'query.user_message'; message: ClaudeUserMessage }
  | { type: 'query.close_input' }
  | { type: 'query.close' }
  | { type: 'query.force_kill' }
  | { type: 'control.request'; id: string; method: ClaudeControlMethod }
  | { type: 'callback.response'; id: string; result?: unknown; error?: string }
  | {
      type: 'session.fork'
      id: string
      sessionId: string
      dir: string
      points: ClaudeForkBranchPoint[]
    }

export type WorkerToMainMessage =
  | { type: 'worker.ready' }
  | { type: 'query.started' }
  | { type: 'query.spawned'; pid: number | null }
  | { type: 'query.stderr'; chunk: string }
  | { type: 'query.event'; event: ClaudeSdkMessage }
  | { type: 'query.end' }
  | { type: 'query.error'; message: string }
  | {
      type: 'callback.pre_tool_use'
      id: string
      input: ClaudePreToolUseInput
      toolUseID?: string
    }
  | {
      type: 'callback.can_use_tool'
      id: string
      toolName: string
      input: Record<string, unknown>
      options: ClaudeCanUseToolOptions
    }
  | { type: 'control.response'; id: string; result?: unknown; error?: string }
  | { type: 'session.fork_result'; id: string; result?: ClaudeForkSessionResult; error?: string }
