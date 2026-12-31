import type {
  DiaryPreviewInput,
  DiaryRepositoryPreview,
  GitTransferInput,
  GitTransferResult,
  GitTransferSnapshot,
} from './git-transfer'
export type GitRepositoryAvailability =
  | 'available'
  | 'not-repository'
  | 'repository-outside-workspace'
  | 'git-unavailable'
  | 'invalid-workspace'
  | 'unavailable'

export type GitSnapshotErrorCode =
  | 'GIT_NOT_FOUND'
  | 'NOT_A_REPOSITORY'
  | 'REPOSITORY_OUTSIDE_WORKSPACE'
  | 'INVALID_WORKSPACE'
  | 'GIT_COMMAND_FAILED'

export type GitChangeArea = 'staged' | 'unstaged' | 'untracked' | 'conflicted'

export interface GitChangeEntry {
  path: string
  originalPath: string | null
  stagedStatus: string | null
  unstagedStatus: string | null
  untracked: boolean
  conflicted: boolean
}

export interface GitDiffRequest {
  workspacePath: string
  path: string
  area: GitChangeArea
}

export interface GitDiffResult {
  workspacePath: string
  path: string
  area: GitChangeArea
  content: string
  truncated: boolean
  binary: boolean
  error?: string
}

export interface GitCommitInput {
  workspacePath: string
  expectedRevision: string
  message: string
  pathsToStage: string[]
}

export interface GitSyncInput {
  workspacePath: string
  expectedRevision: string
  commit?: Pick<GitCommitInput, 'message' | 'pathsToStage'>
}

export type GitSyncPhase = 'commit' | 'fetch' | 'pull' | 'push'

export interface GitPushInput {
  workspacePath: string
  expectedHeadOid: string
}

export interface GitOperationResult {
  success: boolean
  message: string
  snapshot: GitRepositorySnapshot
  conflictPaths?: string[]
  errorCode?: string
}

export interface GitRepositorySnapshot {
  workspacePath: string
  availability: GitRepositoryAvailability
  repositoryRoot: string | null
  repositoryName: string | null
  /** origin 对应的 GitHub `owner/name`；null 表示不是 GitHub，缺省表示未读到。不含原始地址。 */
  githubRepository?: string | null
  branch: string | null
  headOid: string | null
  detached: boolean
  unborn: boolean
  upstreamProtocol?: 'https' | 'ssh' | 'unsupported'
  checkedAt?: string
  syncPhase?: GitSyncPhase
  upstream: string | null
  ahead: number | null
  behind: number | null
  changeCount: number
  stagedCount: number
  unstagedCount: number
  untrackedCount: number
  conflictedCount: number
  changes: GitChangeEntry[]
  additions: number
  deletions: number
  lineStatsIncomplete: boolean
  refreshedAt: string
  revision: string
  workspaceSettingsTracked?: boolean
  ignoredSharedTaskDefinitions?: Array<{ path: string; rule: string }>
  errorCode?: GitSnapshotErrorCode
  error?: string
}

/** My Space: what is still waiting to go up, as this computer's main process sees it. */
export interface PersonalSpaceSyncStatus {
  originIssue?: import('./git-transfer').SyncOriginIssue
  snapshot?: GitTransferSnapshot
  directories?: { diary: string; plan: string }
  /** No usable repository for an existing binding. Zero counts are not evidence of success. */
  unavailable?: string
  /** A sync address is saved for My Space on this computer. */
  configured: boolean
  /** Shared files changed on disk since the last local commit. */
  changed: number
  /** Local commits the remote has not confirmed yet (for example a push that failed). */
  unpushed: number
  /** Files waiting to go up: changed on disk or in local commits the remote has not confirmed. */
  pendingFiles: number
  /** A round paused for the user (conflict). */
  paused: boolean
  /** When the last round was confirmed against the remote. */
  lastSuccessAt?: string
  /** The last attempt while quitting Studio. */
  lastExit?: {
    at: string
    outcome: 'succeeded' | 'paused' | 'skipped' | 'failed'
    reasonCode?: string
  }
  /** When an interrupted round was cleaned up and checked again. */
  recoveredAt?: string
}

export type RemoteGitRequest = { ref: import('../workspace-ref').RemoteWorkspaceRef } & (
  | { action: 'status' }
  | { action: 'diff'; revision: string; path: string; area: GitChangeArea }
  | { action: 'log'; revision: string }
)
export type GitHistoryEntry = {
  sha: string
  subject: string
  authorName: string
  authoredAt: string
}
export type RemoteGitResult =
  | { kind: 'status'; snapshot: GitRepositorySnapshot }
  | { kind: 'diff'; diff: GitDiffResult }
  | { kind: 'log'; commits: GitHistoryEntry[] }
  | {
      kind: 'error'
      code:
        | 'unsupported'
        | 'offline'
        | 'changed'
        | 'denied'
        | 'failed'
        | 'outside'
        | 'not-repository'
        | 'too-large'
    }

export interface GitApiContract {
  readRemote(input: RemoteGitRequest): Promise<RemoteGitResult>
  shareWorkspaceSettings(workspacePath: string): Promise<GitOperationResult>
  transfer(input: GitTransferInput): Promise<GitTransferResult>
  getSnapshot(workspacePath: string): Promise<GitRepositorySnapshot>
  getDiff(input: GitDiffRequest): Promise<GitDiffResult>
  commit(input: GitCommitInput): Promise<GitOperationResult>
  sync(input: GitSyncInput): Promise<GitOperationResult>
  push(input: GitPushInput): Promise<GitOperationResult>
  /** Project sync: what the first / next round would upload (ADR 0026). */
  previewProjectSync(workspacePath: string): Promise<import('./project-sync').ProjectSyncPreview>
  /** Recent sync records: a project's last 10 on this computer, or all recent when null. */
  listSyncEvents(workspacePath: string | null): Promise<import('./git-sync-events').GitSyncEvent[]>
  recordSyncSkip(input: import('./git-sync-events').GitSyncSkipInput): Promise<void>
  /** This computer's Git sync preferences for one project (never synced). */
  getSyncPrefs(workspacePath: string): Promise<import('./git-sync-prefs').GitSyncPrefs>
  /** My Space only: pending uploads, including commits that were never pushed. */
  previewDiaryRepository(input: DiaryPreviewInput): Promise<DiaryRepositoryPreview>
  getPersonalSpaceSyncStatus(workspacePath: string): Promise<PersonalSpaceSyncStatus>
  setSyncPrefs(
    workspacePath: string,
    prefs: import('./git-sync-prefs').GitSyncPrefs,
  ): Promise<import('./git-sync-prefs').GitSyncPrefs>
}
