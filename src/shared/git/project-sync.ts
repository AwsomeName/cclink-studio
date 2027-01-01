/** Project sync contract (ADR 0026). Shared by main and renderer. */

export const PROJECT_SYNC_SECTION = 'project-sync'
/** Files larger than this are listed as 不会上传 and never staged. */
export const PROJECT_SYNC_MAX_FILE_BYTES = 50 * 1024 * 1024
/** More incoming deletions than this pause the round until the user decides. */
export const PROJECT_SYNC_DELETION_LIMIT = 20

/** This computer's choices for one project (项目设置 › Git 同步), always within ADR 0026's limits. */
export interface ProjectSyncOptions {
  /** At most PROJECT_SYNC_MAX_FILE_BYTES. */
  maxFileBytes: number
  /** At least 1; pausing on many incoming deletions cannot be turned off. */
  deletionLimit: number
  /** Extra ignore rules; validated so they can only leave more out. */
  extraExcludes: string[]
  /** keep-both: text conflicts are decided like other files, without AI. */
  textConflict: 'ai' | 'keep-both'
}

export const DEFAULT_PROJECT_SYNC_OPTIONS: ProjectSyncOptions = {
  maxFileBytes: PROJECT_SYNC_MAX_FILE_BYTES,
  deletionLimit: PROJECT_SYNC_DELETION_LIMIT,
  extraExcludes: [],
  textConflict: 'ai',
}

export type ProjectSyncSkipReason = 'large' | 'sensitive' | 'nested-repository'

export interface ProjectSyncSkippedFile {
  path: string
  reason: ProjectSyncSkipReason
  size?: number
}

export interface ProjectSyncConflictFile {
  path: string
  /**
   * text: merged by the user's words through AI. file: the user picks a side or keeps both.
   * record: a company record changed on both computers; the user picks one, never AI.
   */
  kind: 'text' | 'file' | 'record'
  hasLocal: boolean
  hasRemote: boolean
  label?: string
  fields?: Array<{ name: string; local: string; remote: string }>
}

/** “第一次会上传什么” — computed by Git with the exact rules a round uses. */
export interface ProjectSyncPreview {
  originIssue?: import('./git-transfer').SyncOriginIssue
  workspacePath: string
  files: number
  bytes: number
  /** Top-level folders (or “其他文件”) with counts, largest first. */
  groups: Array<{ name: string; files: number; bytes: number }>
  skipped: ProjectSyncSkippedFile[]
  /** Ignored regenerable folders such as node_modules/, listed by name only. */
  generated: string[]
  /** Company projects: records and accounts that travel as the company sync copy. */
  companyIssue?: string
  company?: Array<{ label: string; count: number }>
  /** The folder is itself a Git repository not set up by project sync. */
  gitManaged: boolean
  /**
   * Git-managed only because Studio's manual Git backup set it up: that backup's GitHub address,
   * offered as 改为自动同步（沿用原仓库）. Absent for the user's own repositories.
   */
  backupRemoteUrl?: string
  /** Truncated after this many files; counts are a lower bound. */
  truncated: boolean
  /** The single-file limit this preview used. */
  maxFileBytes?: number
  /** Extra rules from 项目设置 › Git 同步 that this preview applied. */
  extraExcludes?: string[]
  /** Untracked paths left out only because of those extra rules. */
  excluded?: string[]
}

export type ProjectSyncFileResolution = 'local' | 'remote' | 'both'

/**
 * Only `https://github.com/<owner>/<repo>(.git)` is accepted: visibility must be verifiable
 * with the saved GitHub account before anything is sent or received.
 */
export function parseGitHubHttpsRepository(
  value: string,
): { owner: string; name: string; url: string } | null {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    return null
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname.toLowerCase() !== 'github.com' ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    return null
  const match =
    /^\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(
      parsed.pathname,
    )
  if (!match || match[2] === '.' || match[2] === '..') return null
  return { owner: match[1], name: match[2], url: `https://github.com/${match[1]}/${match[2]}.git` }
}

/** Display name of a Git remote. Credentials embedded in the address are dropped, never returned. */
export function githubRemoteRepository(address: string): string | null {
  return githubRepositoryName(address.trim().replace(/^(https:\/\/)[^/@]*@/i, '$1')) ?? null
}

/** Compare diary addresses only. This never authorizes a transport or rewrites a Git remote. */
export function githubRepositoryName(value?: string) {
  if (!value) return
  const address = value
    .trim()
    .replace(
      /^(?:git@github\.com:|ssh:\/\/(?:git@)?(?:github\.com(?::22)?|ssh\.github\.com:443)\/)\/*/i,
      'https://github.com/',
    )
  const parsed = parseGitHubHttpsRepository(
    /^[\w-]+\/[\w.-]+$/.test(address) ? 'https://github.com/' + address : address,
  )
  return parsed ? parsed.owner + '/' + parsed.name : undefined
}
