import { lstat, realpath, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import type { GitSyncTrigger } from '../../shared/git/git-sync-events'
import { isLocalTaskInstructionPath } from '../../shared/scheduled-task/task-instruction-file'
import { diaryScope } from './sync-diary'

/**
 * My Space sync bookkeeping kept beside the last snapshot (`personal-diary-sync`). The snapshot
 * stays the record of the last confirmed round; this section only says whether a round is under
 * way and how the last attempt at quitting went.
 */
export const PERSONAL_SYNC_ROUND_SECTION = 'personal-diary-sync-round'

export interface PersonalSyncRoundState {
  /** Written before Git starts and cleared when the round ends; left behind only by a crash. */
  round?: { id: string; trigger?: GitSyncTrigger; startedAt: string }
  lastExit?: {
    at: string
    outcome: 'succeeded' | 'paused' | 'skipped' | 'failed'
    reasonCode?: string
  }
  recoveredAt?: string
}

export function readRoundState(value: unknown): PersonalSyncRoundState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const state = value as PersonalSyncRoundState
  return {
    ...(state.round && typeof state.round.startedAt === 'string' ? { round: state.round } : {}),
    ...(state.lastExit && typeof state.lastExit.at === 'string'
      ? { lastExit: state.lastExit }
      : {}),
    ...(typeof state.recoveredAt === 'string' ? { recoveredAt: state.recoveredAt } : {}),
  }
}

/** Returns Git's stdout untouched: porcelain lines start with a space that must survive. */
type Run = (args: string[]) => Promise<string>

/**
 * What is waiting to go up: shared files changed on disk, plus local commits the remote has not
 * confirmed. `lastTarget` is the remote commit the last successful round verified.
 */
export async function countPersonalSpacePending(
  run: Run,
  diary: { directory: string; planDirectory?: string },
  lastTarget: string | undefined,
): Promise<{ changed: number; unpushed: number; pendingFiles: number }> {
  const scope = diaryScope(diary)
  const shared = (path: string) => scope.shareable(path) && !isLocalTaskInstructionPath(path)
  const status = await run([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--no-renames',
    '--',
    ...scope.pathspecs,
  ])
  const changedPaths = new Set(
    status
      .split('\0')
      .filter((entry) => entry.length > 3)
      .map((entry) => entry.slice(3))
      .filter(shared),
  )
  const head = (await run(['rev-parse', '--verify', '-q', 'HEAD^{commit}']).catch(() => '')).trim()
  if (!head && lastTarget) throw Error('无法核对本机提交，请检查仓库后重试。')
  // A verified HEAD equal to the last remote tip has no outgoing commits.
  if (!head || head === lastTarget)
    return { changed: changedPaths.size, unpushed: 0, pendingFiles: changedPaths.size }
  const known =
    !!lastTarget &&
    (await run(['cat-file', '-e', lastTarget + '^{commit}']).then(
      () => true,
      () => false,
    ))
  if (lastTarget && !known) throw Error('上次同步的版本在本机不可用，请重新同步。')
  const count = Number(await run(['rev-list', '--count', known ? lastTarget + '..HEAD' : 'HEAD']))
  const unpushed = Number.isFinite(count) ? count : 0
  const outgoing = !unpushed
    ? []
    : (known
        ? await run(['diff', '--no-renames', '--name-only', '-z', lastTarget!, 'HEAD'])
        : await run(['ls-tree', '-r', '--name-only', '-z', 'HEAD'])
      )
        .split('\0')
        .filter(Boolean)
  const files = new Set([...changedPaths, ...outgoing.filter(shared)])
  return { changed: changedPaths.size, unpushed, pendingFiles: files.size }
}

const STALE_LOCKS = ['index.lock', 'HEAD.lock']

/**
 * A round marker survived a quit: Studio was killed mid-round. Remove what only a sync round
 * creates — its review worktree in the temp folder and Git lock files older than this process —
 * so the next round can check the remote again. A lock newer than this process belongs to
 * someone else and stops the round instead.
 */
export async function recoverInterruptedRound(
  run: Run,
  root: string,
  processStartedAt: number,
): Promise<string[]> {
  const done: string[] = []
  const temps = new Set([tmpdir(), await realpath(tmpdir()).catch(() => tmpdir())])
  const inTemp = (path: string): boolean =>
    [...temps].some((temp) => {
      const rel = relative(temp, path)
      return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
    })
  const listing = await run(['worktree', 'list', '--porcelain']).catch(() => '')
  for (const line of listing.split('\n')) {
    if (!line.startsWith('worktree ')) continue
    const path = line.slice('worktree '.length).trim()
    const parent = dirname(path)
    if (basename(path) !== 'review' || !basename(parent).startsWith('studio-sync-')) continue
    if (!inTemp(path)) continue
    await run(['worktree', 'remove', '--force', path]).catch(() => {})
    await rm(parent, { recursive: true, force: true }).catch(() => {})
    done.push('worktree')
  }
  await run(['worktree', 'prune']).catch(() => {})
  const branch = (await run(['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim()
  const locks = [...STALE_LOCKS, ...(branch ? [`refs/heads/${branch}.lock`] : [])]
  for (const name of locks) {
    const path = join(root, '.git', name)
    const info = await lstat(path).catch(() => null)
    if (!info) continue
    if (!info.isFile() || info.mtimeMs >= processStartedAt)
      throw Error('我的空间的 Git 仓库正被其他程序使用，请稍后再同步')
    await unlink(path)
    done.push(name)
  }
  return done
}
