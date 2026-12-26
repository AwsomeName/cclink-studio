import { defineIpcCall } from './contract'
import type { ExternalToolId, ExternalToolStatus } from '../external-tools'

export type ManagedClaudeInstallPhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'uninstalling'
  | 'installed'
  | 'failed'

export type ManagedClaudeInstallErrorCode =
  | 'PLATFORM_UNSUPPORTED'
  | 'DOWNLOAD_FAILED'
  | 'DOWNLOAD_CANCELLED'
  | 'DOWNLOAD_TOO_LARGE'
  | 'PACKAGE_INTEGRITY_FAILED'
  | 'PACKAGE_CONTENT_INVALID'
  | 'BINARY_INTEGRITY_FAILED'
  | 'BINARY_SIGNATURE_FAILED'
  | 'RUNTIME_VERSION_MISMATCH'
  | 'INSTALL_BUSY'
  | 'COMPONENT_IN_USE'
  | 'INSTALL_FAILED'

export type RuntimeComponentHealth = 'not-installed' | 'healthy' | 'damaged'

export interface ManagedClaudeInstallProgress {
  receivedBytes: number
  totalBytes: number | null
  percent: number | null
}

export interface ManagedClaudeInstallFailure {
  code: ManagedClaudeInstallErrorCode
  message: string
}

export interface ManagedClaudeRuntimeStatus {
  componentId: 'claude-runtime'
  platform: string
  arch: string
  supported: boolean
  constrainedVersion: string | null
  availableVersion: string | null
  updateAvailable: boolean
  health: RuntimeComponentHealth
  installedVersions: string[]
  phase: ManagedClaudeInstallPhase
  progress: ManagedClaudeInstallProgress | null
  failure: ManagedClaudeInstallFailure | null
}

export interface ManagedClaudeRuntimeOperationResult {
  success: boolean
  status: ManagedClaudeRuntimeStatus
  error?: string
}

export interface ManagedClaudeSdkStatus {
  componentId: 'claude-sdk'
  constrainedVersion: string
  availableVersion: string
  health: RuntimeComponentHealth
  installedVersion: string | null
  phase: ManagedClaudeInstallPhase
  progress: ManagedClaudeInstallProgress | null
  failure: ManagedClaudeInstallFailure | null
}

export interface ManagedClaudeSdkOperationResult {
  success: boolean
  status: ManagedClaudeSdkStatus
  error?: string
}

export type RuntimeResourceComponentId =
  | 'kokoro-tts-model'
  | 'xasr-zh-en-model'
  | 'occt-runtime'
  | 'scrcpy-server'
  | 'agent-device-android-helpers'
  | 'proxy-core-mihomo'
  | 'wechat-readonly'
  | 'cclink-tim-sdk'

export interface RuntimeResourceStatus {
  componentId: RuntimeResourceComponentId
  displayName: string
  constrainedVersion: string
  availableVersion: string
  updateAvailable: boolean
  health: RuntimeComponentHealth
  installedVersion: string | null
  phase: ManagedClaudeInstallPhase
  activation: 'domain-managed' | 'awaiting-host'
  progress: ManagedClaudeInstallProgress | null
  failure: ManagedClaudeInstallFailure | null
}

export interface RuntimeResourceOperationResult {
  success: boolean
  status: RuntimeResourceStatus
  error?: string
}

import type { OpenCodeAction, OpenCodeStatus } from '../opencode'
export interface RuntimeComponentsApiContract {
  openCode(input: OpenCodeAction): Promise<OpenCodeStatus>
  getManagedClaudeStatus(): Promise<ManagedClaudeRuntimeStatus>
  checkManagedClaude(): Promise<ManagedClaudeRuntimeOperationResult>
  /** Installs (or reuses) the verified Studio runtime, then persists and applies it. */
  installManagedClaude(): Promise<ManagedClaudeRuntimeOperationResult>
  /** Repairs and enables the Studio runtime under the same Agent configuration lock. */
  repairManagedClaude(): Promise<ManagedClaudeRuntimeOperationResult>
  uninstallManagedClaude(): Promise<ManagedClaudeRuntimeOperationResult>
  getManagedClaudeSdkStatus(): Promise<ManagedClaudeSdkStatus>
  checkManagedClaudeSdk(): Promise<ManagedClaudeSdkOperationResult>
  installManagedClaudeSdk(): Promise<ManagedClaudeSdkOperationResult>
  repairManagedClaudeSdk(): Promise<ManagedClaudeSdkOperationResult>
  uninstallManagedClaudeSdk(): Promise<ManagedClaudeSdkOperationResult>
  listRuntimeResources(): Promise<RuntimeResourceStatus[]>
  checkRuntimeResource(
    componentId: RuntimeResourceComponentId,
  ): Promise<RuntimeResourceOperationResult>
  installRuntimeResource(
    componentId: RuntimeResourceComponentId,
  ): Promise<RuntimeResourceOperationResult>
  cancelRuntimeResourceInstall(
    componentId: RuntimeResourceComponentId,
  ): Promise<RuntimeResourceOperationResult>
  repairRuntimeResource(
    componentId: RuntimeResourceComponentId,
  ): Promise<RuntimeResourceOperationResult>
  uninstallRuntimeResource(
    componentId: RuntimeResourceComponentId,
  ): Promise<RuntimeResourceOperationResult>
  /** Last known status of every external tool; detects once if never checked. */
  listExternalTools(): Promise<ExternalToolStatus[]>
  /** Detects one tool again (e.g. after the user installed it). */
  checkExternalTool(toolId: ExternalToolId): Promise<ExternalToolStatus>
  /** Lets the user pick the executable in a system dialog; null when cancelled. */
  chooseExternalToolPath(toolId: ExternalToolId): Promise<ExternalToolStatus | null>
  openExternalToolWebsite(toolId: ExternalToolId): Promise<void>
  /** Starts the one-click install in the background; poll listExternalTools for progress. */
  installExternalTool(toolId: ExternalToolId): Promise<ExternalToolStatus>
  cancelExternalToolInstall(toolId: ExternalToolId): Promise<ExternalToolStatus>
  /** Moves the copy Studio installed to the Trash; a copy the user installed is never touched. */
  uninstallExternalTool(toolId: ExternalToolId): Promise<ExternalToolStatus>
}

export const runtimeComponentsIpc = {
  openCode: defineIpcCall<[OpenCodeAction], OpenCodeStatus>('runtime-components:openCode'),
  getManagedClaudeStatus: defineIpcCall<[], ManagedClaudeRuntimeStatus>(
    'runtime-components:getManagedClaudeStatus',
  ),
  checkManagedClaude: defineIpcCall<[], ManagedClaudeRuntimeOperationResult>(
    'runtime-components:checkManagedClaude',
  ),
  installManagedClaude: defineIpcCall<[], ManagedClaudeRuntimeOperationResult>(
    'runtime-components:installManagedClaude',
  ),
  repairManagedClaude: defineIpcCall<[], ManagedClaudeRuntimeOperationResult>(
    'runtime-components:repairManagedClaude',
  ),
  uninstallManagedClaude: defineIpcCall<[], ManagedClaudeRuntimeOperationResult>(
    'runtime-components:uninstallManagedClaude',
  ),
  getManagedClaudeSdkStatus: defineIpcCall<[], ManagedClaudeSdkStatus>(
    'runtime-components:getManagedClaudeSdkStatus',
  ),
  checkManagedClaudeSdk: defineIpcCall<[], ManagedClaudeSdkOperationResult>(
    'runtime-components:checkManagedClaudeSdk',
  ),
  installManagedClaudeSdk: defineIpcCall<[], ManagedClaudeSdkOperationResult>(
    'runtime-components:installManagedClaudeSdk',
  ),
  repairManagedClaudeSdk: defineIpcCall<[], ManagedClaudeSdkOperationResult>(
    'runtime-components:repairManagedClaudeSdk',
  ),
  uninstallManagedClaudeSdk: defineIpcCall<[], ManagedClaudeSdkOperationResult>(
    'runtime-components:uninstallManagedClaudeSdk',
  ),
  listRuntimeResources: defineIpcCall<[], RuntimeResourceStatus[]>(
    'runtime-components:listRuntimeResources',
  ),
  installRuntimeResource: defineIpcCall<
    [componentId: RuntimeResourceComponentId],
    RuntimeResourceOperationResult
  >('runtime-components:installRuntimeResource'),
  cancelRuntimeResourceInstall: defineIpcCall<
    [componentId: RuntimeResourceComponentId],
    RuntimeResourceOperationResult
  >('runtime-components:cancelRuntimeResourceInstall'),
  checkRuntimeResource: defineIpcCall<
    [componentId: RuntimeResourceComponentId],
    RuntimeResourceOperationResult
  >('runtime-components:checkRuntimeResource'),
  repairRuntimeResource: defineIpcCall<
    [componentId: RuntimeResourceComponentId],
    RuntimeResourceOperationResult
  >('runtime-components:repairRuntimeResource'),
  uninstallRuntimeResource: defineIpcCall<
    [componentId: RuntimeResourceComponentId],
    RuntimeResourceOperationResult
  >('runtime-components:uninstallRuntimeResource'),
  listExternalTools: defineIpcCall<[], ExternalToolStatus[]>(
    'runtime-components:listExternalTools',
  ),
  checkExternalTool: defineIpcCall<[toolId: ExternalToolId], ExternalToolStatus>(
    'runtime-components:checkExternalTool',
  ),
  chooseExternalToolPath: defineIpcCall<[toolId: ExternalToolId], ExternalToolStatus | null>(
    'runtime-components:chooseExternalToolPath',
  ),
  openExternalToolWebsite: defineIpcCall<[toolId: ExternalToolId], void>(
    'runtime-components:openExternalToolWebsite',
  ),
  installExternalTool: defineIpcCall<[toolId: ExternalToolId], ExternalToolStatus>(
    'runtime-components:installExternalTool',
  ),
  cancelExternalToolInstall: defineIpcCall<[toolId: ExternalToolId], ExternalToolStatus>(
    'runtime-components:cancelExternalToolInstall',
  ),
  uninstallExternalTool: defineIpcCall<[toolId: ExternalToolId], ExternalToolStatus>(
    'runtime-components:uninstallExternalTool',
  ),
} as const
