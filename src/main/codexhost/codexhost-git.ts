import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { z } from 'zod'
import {
  gitPathSchema,
  githubRemoteRepository,
  type GitChangeEntry,
  type GitRepositorySnapshot,
  type RemoteGitRequest,
  type RemoteGitResult,
} from '../../shared/git'
import { CodexHostError, type CodexHostClient } from './codexhost-client'

const count = z.int().nonnegative()
const totals = z.object({ additions: count, deletions: count })
const statuses = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: '?',
  conflicted: 'U',
}
const file = z.object({
  path: gitPathSchema,
  originalPath: gitPathSchema.optional(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed', 'copied', 'untracked', 'conflicted']),
  binary: z.boolean().optional(),
})
const files = z.array(file).max(10000)
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const name = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const statusSchema = z.object({
  isGitRepo: z.boolean(),
  reason: z.string().optional(),
  repoRoot: z.string().optional(),
  branch: name.optional(),
  headSha: sha.optional(),
  detached: z.boolean().optional(),
  upstream: name.optional(),
  ahead: count,
  behind: count,
  staged: files,
  unstaged: files,
  conflicted: files,
  stagedTotals: totals,
  unstagedTotals: totals,
})
const diffSchema = z.object({
  path: gitPathSchema,
  scope: z.enum(['staged', 'unstaged']),
  binary: z.boolean(),
  tooLarge: z.boolean(),
  patch: z.string(),
  truncatedReason: z.string().optional(),
})
const historySchema = z.object({
  commits: z
    .array(
      z.object({
        sha,
        subject: z.string().max(8192),
        authorName: z.string().max(1024),
        authoredAt: z.string().max(80),
      }),
    )
    .max(30),
})

function snapshotOf(s: z.infer<typeof statusSchema>, workspacePath: string): GitRepositorySnapshot {
  const entries = new Map<string, GitChangeEntry>()
  for (const group of ['staged', 'unstaged', 'conflicted'] as const) {
    for (const item of s[group]) {
      const change: GitChangeEntry = entries.get(item.path) ?? {
        path: item.path,
        originalPath: null,
        stagedStatus: null,
        unstagedStatus: null,
        untracked: false,
        conflicted: false,
      }
      if (item.originalPath) change.originalPath = item.originalPath
      if (group === 'conflicted' || item.status === 'conflicted') change.conflicted = true
      else if (item.status === 'untracked') change.untracked = true
      else if (group === 'staged') change.stagedStatus = statuses[item.status]
      else change.unstagedStatus = statuses[item.status]
      entries.set(item.path, change)
    }
  }
  const changes = [...entries.values()]
  return {
    workspacePath,
    availability: 'available',
    repositoryName: posix.basename(workspacePath),
    repositoryRoot: workspacePath,
    branch: s.branch ?? null,
    detached: !!s.detached,
    headOid: s.headSha ?? null,
    unborn: !s.headSha,
    upstream: s.upstream ?? null,
    ahead: s.upstream ? s.ahead : null,
    behind: s.upstream ? s.behind : null,
    changes,
    changeCount: changes.length,
    stagedCount: s.staged.length,
    unstagedCount: changes.filter((c) => c.unstagedStatus).length,
    untrackedCount: changes.filter((c) => c.untracked).length,
    conflictedCount: s.conflicted.length,
    additions: s.stagedTotals.additions + s.unstagedTotals.additions,
    deletions: s.stagedTotals.deletions + s.unstagedTotals.deletions,
    lineStatsIncomplete:
      [...s.staged, ...s.unstaged].some((i) => i.binary || i.status === 'untracked') ||
      !!s.conflicted.length,
    revision: createHash('sha256').update(JSON.stringify(s)).digest('hex'),
    refreshedAt: new Date().toISOString(),
  }
}

// Web Git reports no remote address, so read the repository's own config through the file channel.
// Only owner/name leaves this function. A linked worktree has no .git/config and stays unknown.
async function readGithubRepository(
  client: Pick<CodexHostClient, 'workspaceFiles'>,
  scope: { threadId: string; realRoot: string },
  signal: AbortSignal,
): Promise<string | null | undefined> {
  const args = { path: '.git/config' }
  const expected = posix.join(scope.realRoot, args.path)
  try {
    const stat = await client.workspaceFiles('workspaceFiles/stat', scope.threadId, args, {
      signal,
    })
    if (
      !stat.ok ||
      stat.value.absolutePath !== expected ||
      typeof stat.value.bytes !== 'number' ||
      stat.value.bytes > 256 * 1024
    )
      return undefined
    const read = await client.workspaceFiles('workspaceFiles/read', scope.threadId, args, {
      signal,
    })
    if (
      !read.ok ||
      read.value.absolutePath !== expected ||
      read.value.eof === false ||
      typeof read.value.text !== 'string'
    )
      return undefined
    let origin = false
    for (const line of read.value.text.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) origin = /^\s*\[remote "origin"\]/i.test(line)
      const url = origin && /^\s*url\s*=\s*"?([^"\s]+)"?\s*$/i.exec(line)
      if (url) return githubRemoteRepository(url[1])
    }
    return null
  } catch {
    return undefined
  }
}

// Web Git may silently discover a parent repository, a nested repo or another worktree.
// Only the already resolved workspace root can become a repository selector.
export async function readHostGit(
  client: Pick<CodexHostClient, 'readGit' | 'workspaceFiles'>,
  scope: { threadId: string; realRoot: string },
  input: RemoteGitRequest,
  signal: AbortSignal,
  check: () => void,
): Promise<RemoteGitResult> {
  const { realRoot: repoPath, threadId } = scope
  const raw = await client.readGit(threadId, { action: 'status' }, signal)
  check()
  if (raw.reason === 'no-workspace') throw new CodexHostError('not-ready', '工作空间已失效')
  if (raw.reason === 'remote-unsupported') return { kind: 'error', code: 'unsupported' }
  if (raw.isGitRepo === true && raw.repoRoot !== repoPath) return { kind: 'error', code: 'outside' }
  const s = statusSchema.parse(raw)
  if (!s.isGitRepo) return { kind: 'error', code: s.reason ? 'failed' : 'not-repository' }
  const snapshot = snapshotOf(s, input.ref.path)
  if (input.action === 'status') {
    snapshot.githubRepository = await readGithubRepository(client, scope, signal)
    check()
    return { kind: 'status', snapshot }
  }
  const changed = { kind: 'error', code: 'changed' } as const
  if (snapshot.revision !== input.revision) return changed
  if (input.action === 'log') {
    if (!s.headSha) return { kind: 'log', commits: [] }
    const { commits } = historySchema.parse(
      await client.readGit(threadId, { action: 'log', repoPath }, signal),
    )
    check()
    if (commits[0]?.sha !== s.headSha) return changed
    return { kind: 'log', commits }
  }
  const { path, area } = input
  const file = snapshot.changes.find((f) => f.path === path)
  if (
    !file ||
    !{
      staged: file.stagedStatus,
      unstaged: file.unstagedStatus,
      untracked: file.untracked,
      conflicted: file.conflicted,
    }[area]
  )
    return changed
  const side = area === 'staged' ? 'staged' : 'unstaged'
  const diff = diffSchema.parse(
    await client.readGit(threadId, { action: 'diff', repoPath, path, scope: side }, signal),
  )
  check()
  if (diff.scope !== side || diff.path !== path) return changed
  if (diff.tooLarge || diff.patch.length > 1024 * 1024) return { kind: 'error', code: 'too-large' }
  return {
    kind: 'diff',
    diff: {
      workspacePath: input.ref.path,
      path,
      area,
      content: diff.binary ? '二进制文件，无法显示文本差异' : diff.patch,
      binary: diff.binary,
      truncated: !!diff.truncatedReason,
    },
  }
}

export function gitFailure(error: unknown): RemoteGitResult {
  if (error instanceof CodexHostError) {
    switch (error.code) {
      case 'incompatible':
        return { kind: 'error', code: 'unsupported' }
      case 'unreachable':
      case 'timeout':
        return { kind: 'error', code: 'offline' }
      case 'cancelled':
      case 'not-ready':
        return { kind: 'error', code: 'changed' }
      case 'auth':
      case 'local-token-rejected':
        return { kind: 'error', code: 'denied' }
    }
  }
  return { kind: 'error', code: 'failed' }
}
