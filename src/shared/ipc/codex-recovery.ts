import type { CodexRecoveryApplyResult, CodexRecoveryScanResult } from '../codex-recovery'
import { defineIpcCall } from './contract'

export type CodexRecoveryIpcResult<T> =
  | { success: true; value: T }
  | { success: false; error: string }

export const codexRecoveryIpc = {
  scan: defineIpcCall<
    [workspacePath: string, ownerKey: string | null],
    CodexRecoveryIpcResult<CodexRecoveryScanResult>
  >('codexRecovery:scan'),
  apply: defineIpcCall<
    [workspacePath: string, ownerKey: string | null, threadIds: string[]],
    CodexRecoveryIpcResult<CodexRecoveryApplyResult>
  >('codexRecovery:apply'),
}

export interface CodexRecoveryApiContract {
  scan(
    workspacePath: string,
    ownerKey: string | null,
  ): Promise<CodexRecoveryIpcResult<CodexRecoveryScanResult>>
  apply(
    workspacePath: string,
    ownerKey: string | null,
    threadIds: string[],
  ): Promise<CodexRecoveryIpcResult<CodexRecoveryApplyResult>>
}
