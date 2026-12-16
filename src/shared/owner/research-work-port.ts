import type { IpcInvokeContract } from '../ipc/contract'
import type { ownerDirectoryIpc } from '../ipc/owner-directory'
import type { ownerSourceIpc } from '../ipc/owner-source'
import type { ownerResearchIpc } from '../ipc/owner-research'
import type { ownerWebIpc } from '../ipc/owner-web'
import type { OwnerPreferencesView } from '../ipc/owner-preferences'
import type { ownerMemoryIpc } from '../ipc/owner-memory'
import type { AgentRuntimeRunRecord } from '../agent-protocol'
import type { Affair } from './affair'

/** The call shape of an IPC contract, as the loop uses it (in process or through preload). */
type Call<C> = C extends IpcInvokeContract<infer A, infer R> ? (...args: A) => Promise<R> : never
type Calls<T, K extends keyof T> = { [P in K]: Call<T[P]> }

export type OwnerAgentKind = 'codex' | 'claude-code' | 'agy'
export type OwnerSendResult =
  | { status: 'accepted'; runId: string; memoryUsed?: import('./memory').MemoryInjection['used'] }
  | { status: 'ignored'; reason: string }
  | { status: 'failed'; error: string }

/**
 * Everything the Owner research loop needs from its environment (ADR 0039). The main process
 * implements it with its own services and AgentBridge; tests implement it with the renderer's.
 */
export interface OwnerWorkPort {
  /** The latest known record of an affair. */
  affair(id: string): Affair | undefined
  /** Takes a saved record as the latest one (and tells anyone who shows it); returns it. */
  accept(a: Affair): Affair
  /** A save whose outcome is unknown; the candidate stays visible with the error. */
  unacknowledged(candidate: Affair, cause: unknown): void
  /** Saves an affair that has no directory (legacy local records). False when it fails. */
  saveLocal(a: Affair): boolean
  /** Re-reads every affair from its directory. */
  reload(): Promise<void>
  /** Whether the Owner exists and is not disabled; unknown Owners count as active. */
  ownerActive(ownerId: string): boolean
  /** The Owner's memory changed (a proposal was recorded). */
  memoryChanged(ownerId: string): void
  ownerDirectories: Calls<typeof ownerDirectoryIpc, 'save' | 'confirm' | 'amend'>
  ownerSources: Calls<
    typeof ownerSourceIpc,
    'list' | 'find' | 'excerpt' | 'fileExcerpt' | 'requestFile' | 'grantFile'
  >
  ownerResearch: Calls<typeof ownerResearchIpc, 'findPaths' | 'readFile'>
  ownerWeb: Calls<typeof ownerWebIpc, 'status' | 'search' | 'fetch' | 'more'>
  planningDefaults(
    ownerId?: string | null,
  ): Promise<Pick<OwnerPreferencesView, 'webLimit' | 'sources'>>
  ownerMemory: Calls<typeof ownerMemoryIpc, 'propose'>
  agent: {
    /** The conversation id of an affair's session ('main', 'chat' or an execution letter). */
    conversation(a: Pick<Affair, 'id'>, mode: string): string
    /** The session's conversation; picks and records a runtime the first time it is used. */
    prepare(
      a: Affair,
      mode: string,
    ): Promise<{ id: string; created?: OwnerAgentKind; why?: string }>
    /** Whether the conversation is still running or loading a reply. */
    busy(id: string): boolean
    /** Sends a text-only turn; title names the conversation if it has to be created. */
    send(
      id: string,
      text: string,
      title: string,
      pausedAt?: number,
      externalInput?: boolean,
    ): Promise<OwnerSendResult>
    getStatus(id: string): Promise<{ busy: boolean }>
    getRunStatus(id: string, runId: string): Promise<AgentRuntimeRunRecord | null>
    /** The run's assistant texts, newest first; null while the reply is still being written. */
    replies(id: string, runId: string, untilWorkerSave?: boolean): string[] | null
    /** Release ephemeral replies. Only a resumable worker may need a late receipt. */
    releaseReceipt?(id: string, runId: string, recoverable?: boolean): void
  }
}
