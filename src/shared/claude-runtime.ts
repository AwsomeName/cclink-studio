import type { ClaudeRuntimeSource } from './settings-constants'

export type { ClaudeRuntimeSource } from './settings-constants'

export type ClaudeRuntimeState = 'ready' | 'degraded' | 'unavailable' | 'failed'

export type ClaudeRuntimeErrorCode =
  | 'BUNDLED_RUNTIME_MISSING'
  | 'BUNDLED_RUNTIME_INTEGRITY_FAILED'
  | 'MANAGED_RUNTIME_MISSING'
  | 'MANAGED_RUNTIME_INTEGRITY_FAILED'
  | 'CLAUDE_SDK_MISSING'
  | 'CLAUDE_SDK_INTEGRITY_FAILED'
  | 'RUNTIME_ARCH_MISMATCH'
  | 'RUNTIME_NOT_EXECUTABLE'
  | 'RUNTIME_VERSION_MISMATCH'
  | 'SYSTEM_RUNTIME_NOT_FOUND'
  | 'CUSTOM_RUNTIME_INVALID'
  | 'RUNTIME_PROBE_TIMEOUT'
  | 'AUTH_REQUIRED'
  | 'RUNTIME_SWITCH_PENDING'
  | 'RUNTIME_SESSION_INCOMPATIBLE'

export type ClaudeRuntimeSelection =
  | { source: 'bundled' }
  | { source: 'managed'; version: string }
  | { source: 'system' }
  | { source: 'custom'; customPath: string }

export interface BundledClaudeRuntimeManifest {
  schemaVersion: 1
  source: 'anthropic-agent-sdk-platform-package'
  sdkPackage: '@anthropic-ai/claude-agent-sdk'
  sdkVersion: string
  claudeCodePackage: string
  claudeCodeVersion: string
  platform: 'darwin'
  arch: 'arm64' | 'x64'
  executable: 'claude'
  sha256: string
  size: number
}

export interface ResolvedClaudeRuntime {
  source: ClaudeRuntimeSource
  executablePath: string
  claudeCodeVersion: string
  sdkVersion?: string
  fingerprint: string
  integrity: 'manifest-sha256' | 'catalog-sha256' | 'filesystem-probe'
  probedAt: number
}

/** Safe runtime facts exposed to renderer status and copied diagnostics. */
export interface ClaudeRuntimeProvenance {
  source: ClaudeRuntimeSource
  sdkVersion: string | null
  claudeCodeVersion: string
}

export interface ClaudeRuntimeFailure {
  code: ClaudeRuntimeErrorCode
  message: string
}

/** 运行时不可用时给用户的统一出路（ADR 0051）。 */
export const CLAUDE_RUNTIME_MANAGED_HINT = '可到 设置 → 组件管理 安装并启用 Studio 管理版本。'

export const MANAGED_CLAUDE_RUNTIME_MISSING_MESSAGE =
  'Studio 管理的 Claude Code 尚未安装，请到 设置 → 组件管理 点击“安装并启用”。'

export const MANAGED_CLAUDE_SDK_MISSING_MESSAGE =
  '缺少 Claude 连接组件（约 1 MB），请先补充下载后重试。'

const MANAGED_REMEDY_CODES: ReadonlySet<ClaudeRuntimeErrorCode> = new Set([
  'BUNDLED_RUNTIME_MISSING',
  'BUNDLED_RUNTIME_INTEGRITY_FAILED',
  'MANAGED_RUNTIME_MISSING',
  'MANAGED_RUNTIME_INTEGRITY_FAILED',
  'CLAUDE_SDK_MISSING',
  'CLAUDE_SDK_INTEGRITY_FAILED',
  'RUNTIME_ARCH_MISMATCH',
  'RUNTIME_NOT_EXECUTABLE',
  'RUNTIME_VERSION_MISMATCH',
  'SYSTEM_RUNTIME_NOT_FOUND',
  'CUSTOM_RUNTIME_INVALID',
  'RUNTIME_PROBE_TIMEOUT',
])

/**
 * 可执行文件层面的失败可以靠安装/启用 Studio 管理版本解决；缺 Key、会话不兼容和
 * 切换等待不属于此类，不能把用户引到组件页。
 */
export function claudeRuntimeFailureOffersManaged(
  code: ClaudeRuntimeErrorCode | undefined | null,
): boolean {
  return code !== undefined && code !== null && MANAGED_REMEDY_CODES.has(code)
}

export type ClaudeRuntimeProbeResult =
  | { success: true; runtime: ResolvedClaudeRuntime }
  | { success: false; failure: ClaudeRuntimeFailure }

export interface ClaudeRuntimeStatus {
  state: ClaudeRuntimeState
  selection: ClaudeRuntimeSelection
  active: ResolvedClaudeRuntime | null
  pending: ClaudeRuntimeSelection | null
  failure: ClaudeRuntimeFailure | null
  generation: number
  updatedAt: number
}
