import type { UpdateInstallImpact } from '../../shared/update'
import type { MacDmgVerificationInput } from './mac-dmg-verifier'

/** UpdateService owns state; the installer only executes one bounded local transaction. */
export interface StagedUpdateInstallation {
  observeFailure?: (listener: () => void) => void
  arm(): Promise<void>
  commit(): Promise<void>
  cancel(): Promise<void>
}

export interface UpdateInstaller {
  stage(input: MacDmgVerificationInput): Promise<StagedUpdateInstallation>
  acknowledgeStartup?: (argv: string[]) => Promise<boolean>
  cleanupBackups?: (signal: AbortSignal) => Promise<void>
  previousFailure?: () => Promise<string | null>
}

export interface UpdateInstallLifecycle {
  inspect(): Promise<UpdateInstallImpact[]>
  acquire?: () => (() => void) | Promise<() => void>
  /** `patient` allows a slow save to finish; startup acknowledgement needs the short timeout. */
  flush(options?: { patient?: boolean }): Promise<void>
  quit(): void
}

export class UpdateQuitCancelled extends Error {}

export type UpdateInstallFlushFailureCode =
  | 'agent_conversations_too_large'
  | 'workspace_flush_failed'

export class UpdateInstallFlushError extends Error {
  constructor(
    readonly code: UpdateInstallFlushFailureCode,
    /** User-facing: what was not saved, why, and what to do. */
    readonly detail?: string,
  ) {
    super(code)
    this.name = 'UpdateInstallFlushError'
  }
}
