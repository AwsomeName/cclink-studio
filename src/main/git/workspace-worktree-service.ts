import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  cp,
  readdir,
  readlink,
  readFile,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { withFeatureLock } from '../fs/product-fs-guard'
import { containsBriefSecretText, containsObviousSecretText } from './cclink-studio-path-policy'

export interface WorktreeRef {
  path: string
  base: string
  // The checkout commit can differ from the reviewed overlay (a tree object).
  baseHead?: string
  // Main-only evidence for recovery after a session checkout was replaced.
  checkout?: { directory: string; creator: string }
  branch?: string
}
export interface WorktreePolicy {
  prefix: 'bot-worktree-' | 'session-worktree-'
  parent: (root: string) => Promise<string>
  dependencies: 'readonly-copy' | 'none'
  /** Only for checking pre-migration Bot registrations. Never a creation target. */
  legacyCache?: string
}
export interface WorktreeState {
  head: string
  branch: string | null
  dirty: string[]
  ignored: string[]
  merged: boolean
  truncated: boolean
}

interface ReviewedBaseline {
  head: string
  base: string
}

export const hashText = (text: string) => createHash('sha256').update(text).digest('hex')
const inside = (path: string, base: string) => path === base || path.startsWith(base + sep)
const execute = promisify(execFile)

// Do not inherit a caller's index, hooks, credentials, diff driver or pager.
async function git(root: string, args: string[], env?: NodeJS.ProcessEnv) {
  const { stdout } = await execute(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'submodule.recurse=false',
      ...args,
    ],
    {
      cwd: root,
      timeout: 60000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        LC_ALL: 'C',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: '',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_OPTIONAL_LOCKS: '0',
        ...env,
      },
    },
  )
  return stdout
}

// Never give a worker a writable link or hardlink into the original dependency tree.
// Use filesystem clones where available. Only retain internal relative pnpm links.
async function dependencies(root: string, tree: string, signal?: AbortSignal) {
  const deps = join(root, 'node_modules')
  const stat = await lstat(deps).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!stat) return
  if (!stat.isDirectory() || (await realpath(deps)) !== deps) throw Error('项目依赖目录不安全')
  const target = join(tree, 'node_modules')
  if (await lstat(target).catch(() => null)) throw Error('隔离目录已包含依赖')
  await cp(deps, target, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: async (path) => {
      signal?.throwIfAborted()
      const entry = await lstat(path)
      if (entry.isSymbolicLink()) {
        const link = await readlink(path)
        return (
          !link.startsWith('/') &&
          inside(resolve(dirname(path), link), deps) &&
          inside(await realpath(path).catch(() => ''), deps)
        )
      }
      return entry.isDirectory() || entry.isFile()
    },
  })
  async function protect(path: string) {
    signal?.throwIfAborted()
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      for (const name of await readdir(path)) await protect(join(path, name))
    } else await chmod(path, stat.mode & 0o555)
  }
  await protect(target)
}

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const invalidRevision = /^-|\p{Cc}/u

async function commonDir(root: string) {
  const value = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return realpath(value.slice(0, -1))
}

async function locked<T>(root: string, run: () => Promise<T>) {
  const key = await commonDir(root).catch(() => {
    throw Error('请先在项目根初始化 Git 并提交')
  })
  return withFeatureLock('worktree:' + key, run)
}

async function registrations(root: string) {
  const list = await git(root, ['worktree', 'list', '--porcelain', '-z'])
  return list
    .split('\0\0')
    .filter(Boolean)
    .map((entry) => {
      const [path, ...fields] = entry.split('\0')
      return {
        path: path.slice('worktree '.length),
        branch: fields.find((field) => field.startsWith('branch '))?.slice('branch '.length),
        head: fields.find((field) => field.startsWith('HEAD '))?.slice('HEAD '.length),
      }
    })
}

async function branchExists(root: string, branch: string) {
  try {
    await git(root, ['show-ref', '--verify', '--quiet', 'refs/heads/' + branch])
    return true
  } catch (error) {
    if ((error as { code?: number }).code === 1) return false
    throw error
  }
}

async function merged(root: string, head: string) {
  try {
    await git(root, ['merge-base', '--is-ancestor', head, 'HEAD'])
    return true
  } catch (error) {
    if ((error as { code?: number }).code === 1) return false
    throw error
  }
}

// A branch can be deleted and recreated at the very same commit. Pin the
// unique identity used by worktree add, even after subsequent normal commits.
async function sameCreation(root: string, ref: string, creator: string) {
  const entries = await git(root, ['reflog', 'show', '--format=%ge', ref, '--'])
  return entries.split('\n').includes(creator)
}

// Compare and delete, never reset a branch that moved after inspection.
async function deleteMergedBranch(
  root: string,
  branch: string,
  head: string,
  creator?: string,
  checkout?: WorktreeRef['checkout'],
) {
  const ref = 'refs/heads/' + branch
  if (!(await merged(root, head)) || (await registrations(root)).some((row) => row.branch === ref))
    return false
  if (creator) {
    // Git may have already unwound the checkout and its registration. Only
    // this invocation's reflog identity proves ownership, even at identical HEAD.
    const entry = await git(root, ['reflog', 'show', '-1', '--format=%H %ge', ref, '--'])
    if (entry.trimEnd() !== head + ' ' + creator) return false
  }
  if (checkout && !(await sameCreation(root, ref, checkout.creator))) return false
  await git(root, ['update-ref', '--no-deref', '-d', ref, head])
  return true
}

async function statIfPresent(path: string) {
  return lstat(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
}

export class ReviewedBaselineConflict extends Error {
  constructor(cause?: unknown) {
    super('前序合入与当前 HEAD 或工作区冲突，无法安全继承。请核对后恢复，或确认重设基线。', {
      cause,
    })
  }
}

async function changedNames(root: string, from: string, to: string) {
  const names = await git(root, [
    'diff',
    '--no-ext-diff',
    '--no-renames',
    '--name-only',
    '-z',
    from,
    to,
  ])
  if (names.includes('\uFFFD')) throw new ReviewedBaselineConflict()
  return names.split('\0').filter(Boolean)
}

async function inheritReviewed(
  root: string,
  path: string,
  commit: string,
  prior: ReviewedBaseline,
  patch: string,
) {
  if (!objectId.test(prior.head) || !objectId.test(prior.base)) throw new ReviewedBaselineConflict()
  // Work only in the new detached checkout. A file already committed with its
  // reviewed contents must not be applied twice, even after a partial commit.
  let pending = await changedNames(root, prior.head, prior.base)
  let base = prior.base
  if (prior.head === commit) {
    await git(path, ['read-tree', '--reset', '-u', prior.base])
  } else {
    const different = new Set(await changedNames(root, commit, prior.base))
    pending = pending.filter((name) => different.has(name))
    if (!pending.length) return commit
    const changed = new Set(await changedNames(root, prior.head, commit))
    const writePatch = (files: string[]) =>
      git(root, [
        '--literal-pathspecs',
        'diff',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--binary',
        '--full-index',
        '--output=' + patch,
        prior.head,
        prior.base,
        '--',
        ...files,
      ])
    const apply = (...flags: string[]) =>
      git(path, ['apply', '--index', '--whitespace=nowarn', ...flags, patch])
    // A commit may include the reviewed hunks and further edits in the same file.
    const remaining: string[] = []
    for (const name of pending) {
      if (changed.has(name)) {
        await writePatch([name])
        if (
          await apply('--reverse', '--check').then(
            () => true,
            () => false,
          )
        )
          continue
      }
      remaining.push(name)
    }
    if (!remaining.length) return commit
    pending = remaining
    await writePatch(pending)
    await apply('--check')
    await apply()
    base = (await git(path, ['write-tree'])).trim()
  }
  // Never import unrelated staged or dirty changes from the main checkout.
  for (const name of pending) {
    const original = join(root, name),
      shadow = join(path, name)
    const a = await statIfPresent(original),
      b = await statIfPresent(shadow)
    if (!a && !b) continue
    if (
      !a?.isFile() ||
      !b?.isFile() ||
      (a.mode & 0o111) !== (b.mode & 0o111) ||
      (await realpath(original)) !== original ||
      !(await readFile(original)).equals(await readFile(shadow))
    )
      throw new ReviewedBaselineConflict()
  }
  return base
}

export class WorkspaceWorktreeService {
  constructor(
    private readonly policy: WorktreePolicy,
    private readonly userData: string,
  ) {
    this.policy = { ...policy }
    if (policy.prefix === 'session-worktree-' && policy.dependencies !== 'none')
      throw Error('会话隔离目录不复制依赖')
  }

  private requireDisposable() {
    if (this.policy.prefix !== 'bot-worktree-') throw Error('仅限 Bot 隔离目录')
  }

  private async parent(root: string) {
    const requested = resolve(await this.policy.parent(root))
    const protectedRoots = [await realpath(root), await realpath(this.userData)]
    const check = (dir: string) => {
      if (protectedRoots.some((base) => inside(dir, base)))
        throw Error('隔离目录不能位于项目或应用数据中')
    }
    check(requested)
    // Resolve existing ancestors before mkdir so even a symlinked cache cannot
    // cause new directories to be created inside a protected root.
    let ancestor = requested
    while (!(await statIfPresent(ancestor))) ancestor = dirname(ancestor)
    check(await realpath(ancestor))
    await mkdir(requested, { recursive: true, mode: 0o700 })
    const parent = await realpath(requested)
    check(parent)
    if (!(await lstat(requested)).isDirectory()) throw Error('隔离目录位置无效')
    return parent
  }

  private async checkPath(root: string, tree: WorktreeRef) {
    if (tree.baseHead !== undefined) this.requireDisposable()
    const name = basename(tree.path)
    const { prefix, legacyCache } = this.policy
    if (
      !name.startsWith(prefix) ||
      !/^[a-zA-Z0-9]+$/.test(name.slice(prefix.length)) ||
      !objectId.test(tree.base) ||
      resolve(tree.path) !== tree.path ||
      tree.path === root
    )
      throw Error('隔离目录已失效')
    const parent = dirname(tree.path)
    if (
      parent !== (await this.parent(root)) &&
      (prefix !== 'bot-worktree-' || !legacyCache || parent !== (await realpath(legacyCache)))
    )
      throw Error('隔离目录已失效')
  }

  private async checkedTree(root: string, tree: WorktreeRef) {
    await this.checkPath(root, tree)
    if (
      (await realpath(tree.path)) !== tree.path ||
      (await commonDir(tree.path)) !== (await commonDir(root)) ||
      (await git(tree.path, ['rev-parse', '--show-toplevel'])).slice(0, -1) !== tree.path
    )
      throw Error('隔离目录已失效')
    // A replaced .git file might point at a sibling in the very same repository.
    const gitDir = (await git(tree.path, ['rev-parse', '--absolute-git-dir'])).slice(0, -1)
    const backlink = (await readFile(join(gitDir, 'gitdir'), 'utf8')).trimEnd()
    const rows = await registrations(root)
    const row = rows.find((item) => item.path === tree.path)
    if (
      resolve(gitDir, backlink) !== join(tree.path, '.git') ||
      !row?.head ||
      !objectId.test(row.head)
    )
      throw Error('隔离目录已失效')
    const branch = row.branch?.slice('refs/heads/'.length) ?? null
    if (tree.branch !== undefined && row.branch !== 'refs/heads/' + tree.branch)
      throw Error('隔离目录分支已变化')
    return {
      head: row.head,
      branch,
      occupied: !!row.branch && rows.some((other) => other !== row && other.branch === row.branch),
    }
  }

  async assertTree(root: string, tree: WorktreeRef) {
    await this.checkedTree(root, tree)
  }

  async create(
    root: string,
    options: {
      base?: string
      branch?: string
      signal?: AbortSignal
      prior?: ReviewedBaseline
    } = {},
  ): Promise<WorktreeRef> {
    const { base = 'HEAD', branch, signal } = options
    const prior = options.prior && { ...options.prior }
    if (prior) this.requireDisposable()
    if (!base || base.length > 200 || invalidRevision.test(base)) throw Error('无效的 Git base')
    return locked(root, async () => {
      signal?.throwIfAborted()
      const top = (await git(root, ['rev-parse', '--show-toplevel'])).slice(0, -1)
      if (top !== root) throw Error('请在 Git 项目根创建隔离目录')
      const commit = (
        await git(root, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}']).catch(
          () => '',
        )
      ).trim()
      if (!objectId.test(commit)) throw Error('请检查 Git 初始提交和 base')
      if (branch !== undefined) {
        if (!branch || invalidRevision.test(branch)) throw Error('无效的 Git 分支名')
        const ref = 'refs/heads/' + branch
        await git(root, ['check-ref-format', ref])
        if (await branchExists(root, branch)) throw Error('分支已存在，请换名')
      }
      const creator = branch ? randomUUID() + '@worktree.invalid' : undefined
      const path = await mkdtemp(join(await this.parent(root), this.policy.prefix))
      let attached = false
      try {
        await git(
          root,
          ['worktree', 'add', ...(branch ? ['-b', branch] : ['--detach']), path, commit],
          creator
            ? { GIT_COMMITTER_NAME: 'CCLink Studio', GIT_COMMITTER_EMAIL: creator }
            : undefined,
        )
        attached = true
        signal?.throwIfAborted()
        const reviewed = prior
          ? await this.withScratch(root, 'merge', (scratch) =>
              inheritReviewed(root, path, commit, prior, join(scratch, 'prior.patch')),
            ).catch((cause) => {
              throw new ReviewedBaselineConflict(cause)
            })
          : commit
        if (this.policy.dependencies === 'readonly-copy') await dependencies(root, path, signal)
        signal?.throwIfAborted()
        const directory =
          this.policy.prefix === 'session-worktree-' && creator
            ? workspaceDirectoryIdentity(path)
            : undefined
        return {
          path,
          ...(directory && creator ? { checkout: { directory, creator } } : {}),
          base: reviewed,
          ...(this.policy.prefix === 'bot-worktree-' ? { baseHead: commit } : {}),
          ...(branch ? { branch } : {}),
        }
      } catch (error) {
        try {
          if (attached || (await registrations(root)).some((row) => row.path === path)) {
            if (this.policy.prefix === 'bot-worktree-') {
              await git(root, ['worktree', 'remove', '--force', path])
            } else {
              const { state, removable } = await this.inspectTree(root, {
                path,
                base: commit,
                branch,
              })
              if (!removable || state.head !== commit) throw Error('隔离目录已变化')
              await git(root, ['worktree', 'remove', path])
            }
          } else if (this.policy.prefix === 'bot-worktree-') {
            await rm(path, { recursive: true, force: true })
          } else if (await statIfPresent(path)) {
            await rmdir(path)
          }
        } catch (cleanup) {
          if (branch)
            throw Error('创建失败，隔离目录未能回收，请核对分支 ' + branch, { cause: cleanup })
          throw cleanup
        }
        if (branch) {
          const exists = await branchExists(root, branch).catch(() => undefined)
          if (
            exists === undefined ||
            (exists &&
              !(await deleteMergedBranch(root, branch, commit, creator).catch(() => false)))
          )
            throw Error('创建失败，保留分支 ' + branch, { cause: error })
        }
        throw error
      }
    })
  }

  async forgetMissing(root: string, tree: WorktreeRef) {
    this.requireDisposable()
    await locked(root, async () => {
      await this.checkPath(root, tree)
      if (await statIfPresent(tree.path)) throw Error('隔离目录已恢复')
      if ((await registrations(root)).some((row) => row.path === tree.path))
        await git(root, ['worktree', 'remove', tree.path])
    })
  }

  async removeDisposable(root: string, tree: WorktreeRef) {
    this.requireDisposable()
    await locked(root, async () => {
      await this.assertTree(root, tree)
      await git(root, ['worktree', 'remove', '--force', tree.path])
    })
  }

  async withScratch<T>(
    root: string,
    kind: 'index' | 'merge' | 'gate',
    run: (dir: string) => Promise<T>,
  ) {
    if (!['index', 'merge', 'gate'].includes(kind)) throw Error('隔离目录类型无效')
    const prefix = this.policy.prefix === 'bot-worktree-' ? 'bot-' : 'session-'
    const dir = await mkdtemp(join(await this.parent(root), prefix + kind + '-'))
    try {
      return await run(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  private async withDiff<T>(
    root: string,
    tree: WorktreeRef,
    read: (diff: (...flags: string[]) => Promise<string>) => Promise<T>,
    indexBase = tree.base,
  ) {
    return this.withScratch(root, 'index', async (scratch) => {
      // Read from the pinned base even if the worker staged or committed changes.
      // New blobs must not leak into the main repository's object store.
      const objects = join(scratch, 'objects')
      await mkdir(objects)
      const source = (
        await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])
      ).trimEnd()
      const run = (...args: string[]) =>
        git(root, ['--work-tree=' + tree.path, ...args], {
          GIT_INDEX_FILE: join(scratch, 'index'),
          GIT_OBJECT_DIRECTORY: objects,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(source),
        })
      await run('read-tree', indexBase)
      await run(
        'add',
        '-A',
        '--',
        '.',
        // Literal ignored directories make git add fail even as negative pathspecs.
        ...['[n]ode_modules', '[B]ot', '[.]cclink-studio'].flatMap((name) => [
          ':(exclude,glob)' + name,
          ':(exclude,glob)' + name + '/**',
        ]),
      )
      const args = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', tree.base]
      return read((...flags) => run(...args, ...flags))
    })
  }

  async snapshot(root: string, tree: WorktreeRef): Promise<Map<string, string>> {
    // Start with the tracked files at HEAD, including new files which now
    // match ignore rules. The comparison still uses the initial pinned base.
    const { head } = await this.checkedTree(root, tree)
    return this.withDiff(
      root,
      tree,
      async (diff) => {
        // Raw entries pair a mode/object-id change with a NUL-delimited path.
        const rows = (await diff('--raw', '--no-abbrev', '-z')).split('\0')
        const result = new Map<string, string>()
        for (let i = 0; i < rows.length - 1; i += 2) result.set(rows[i + 1], hashText(rows[i]))
        return result
      },
      head,
    )
  }

  // Existing ignored build output isn't source. For a non-Git project protect
  // every input copied to the disposable checkout.
  async gateInputs(source: string) {
    this.requireDisposable()
    const top = await git(source, ['rev-parse', '--show-toplevel']).catch(() => '')
    if (top.slice(0, -1) !== source) return
    const files = await locked(source, () =>
      git(source, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
    )
    return new Set(files.split('\0'))
  }

  async fingerprintRoot(root: string) {
    const base = (await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim()
    if (!base) return
    return (await this.readChanges(root, { base, path: root })).revision
  }

  async changes(root: string, tree: WorktreeRef) {
    await this.assertTree(root, tree)
    return this.readChanges(root, tree)
  }

  private async readChanges(root: string, tree: WorktreeRef) {
    return this.withDiff(root, tree, async (diff) => {
      const stats = await diff('--numstat', '-z')
      const files = stats
        .split('\0')
        .filter(Boolean)
        .map((row) => {
          const [added, removed, ...path] = row.split('\t')
          return { path: path.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }
        })
      const patch = await diff('--binary', '--full-index')
      if (
        patch.includes('\uFFFD') ||
        containsObviousSecretText(patch) ||
        containsBriefSecretText(patch)
      )
        throw Error('差异包含疑似凭证或不支持的编码')
      return { files, patch, revision: hashText(tree.base + '\0' + patch) }
    })
  }

  async applyReviewed(
    root: string,
    tree: WorktreeRef,
    revision: string,
    checkCurrent: () => void,
  ): Promise<void> {
    await this.applyPatch(root, tree, revision, checkCurrent, async () => {})
  }

  async applyReviewedForBot(
    root: string,
    tree: WorktreeRef,
    revision: string,
    checkCurrent: () => void,
  ) {
    this.requireDisposable()
    return this.applyPatch(root, tree, revision, checkCurrent, async (target, scratch, file) => {
      const env = { GIT_INDEX_FILE: join(scratch, 'approved.index') }
      await git(root, ['read-tree', target.base], env)
      await git(root, ['apply', '--cached', '--whitespace=nowarn', file], env)
      const base = (await git(root, ['write-tree'], env)).trim()
      // Keep the checkout anchor even if HEAD moved during review.
      const head = target.baseHead ?? (await git(root, ['rev-parse', 'HEAD'])).trim()
      return { head, base }
    })
  }

  private async applyPatch<T>(
    root: string,
    tree: WorktreeRef,
    revision: string,
    checkCurrent: () => void,
    prepare: (target: WorktreeRef, scratch: string, file: string) => Promise<T>,
  ) {
    const target = { ...tree }
    return locked(root, async () => {
      const diff = await this.changes(root, target)
      if (revision !== diff.revision || !diff.files.length)
        throw Error('差异已变化或为空，请重新审阅')
      return this.withScratch(root, 'merge', async (scratch) => {
        const file = join(scratch, 'reviewed.patch')
        await writeFile(file, diff.patch, { mode: 0o600, flag: 'wx' })
        try {
          await git(root, ['apply', '--check', '--whitespace=nowarn', file])
          const result = await prepare(target, scratch, file)
          checkCurrent()
          await git(root, ['apply', '--whitespace=nowarn', file])
          return result
        } catch {
          throw Error('主工作区存在冲突或确认已失效，未强制覆盖，请重新审阅')
        }
      })
    })
  }

  async inspect(root: string, tree: WorktreeRef): Promise<WorktreeState> {
    return (await this.inspectTree(root, tree)).state
  }

  private async hiddenChanges(root: string, path: string, head: string) {
    // status trusts assume-unchanged (lowercase) and skip-worktree (S/s).
    // A fresh HEAD index sees the actual files without altering the user's flags.
    const entries = await git(path, ['ls-files', '-v', '-z'])
    if (!/(?:^|\0)[a-zS] /.test(entries)) return
    return this.withScratch(root, 'index', async (scratch) => {
      const env = { GIT_INDEX_FILE: join(scratch, 'index') }
      const config = ['-c', 'core.ignoreStat=false', '-c', 'core.sparseCheckout=false']
      await git(path, [...config, 'read-tree', head], env)
      const names = await git(
        path,
        [
          ...config,
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--name-only',
          '-z',
          head,
          '--',
        ],
        env,
      )
      return names.split('\0').filter(Boolean)
    })
  }

  private async inspectTree(root: string, tree: WorktreeRef) {
    const { head, branch, occupied } = await this.checkedTree(root, tree)
    const state: WorktreeState = {
      head,
      branch,
      dirty: [],
      ignored: [],
      merged: await merged(root, head),
      truncated: false,
    }
    let hiddenFlags = false
    const overLimit = () => {
      if (state.dirty.length + state.ignored.length >= 1000) state.truncated = true
      return state.truncated
    }
    try {
      const status = await git(tree.path, [
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignored',
        '--ignore-submodules=none',
      ])
      for (const row of status.split('\0')) {
        if (!row) continue
        if (overLimit()) break
        const list = row.startsWith('!! ') ? state.ignored : state.dirty
        list.push(row.slice(3))
      }
      if (!state.truncated) {
        const hidden = await this.hiddenChanges(root, tree.path, head)
        hiddenFlags = hidden !== undefined
        const seen = new Set(state.dirty)
        for (const path of hidden ?? []) {
          if (seen.has(path)) continue
          if (overLimit()) break
          state.dirty.push(path)
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
      state.truncated = true
    }
    const removable =
      !occupied &&
      !(hiddenFlags && this.policy.prefix === 'session-worktree-') &&
      !state.truncated &&
      !state.dirty.length &&
      !state.ignored.length &&
      (!!tree.branch || state.merged)
    return { state, removable }
  }

  async removeIf(
    root: string,
    tree: WorktreeRef,
    decide: (state: WorktreeState) => {
      directory: boolean
      branch: boolean
      current?: () => boolean
    },
  ) {
    const target = { ...tree }
    return locked(root, async () => {
      const { state, removable } = await this.inspectTree(root, target)
      const choice = decide(structuredClone(state))
      if (!choice.directory || !removable) return { state, directory: false, branch: false }

      const { checkout } = target
      if (
        checkout &&
        (!target.branch ||
          !(await sameCreation(root, 'refs/heads/' + target.branch, checkout.creator)))
      )
        return { state, directory: false, branch: false }
      // The decision may have raced an external checkout, commit or ignored file.
      const { state: current, removable: stillSafe } = await this.inspectTree(root, target)
      if (
        !stillSafe ||
        current.head !== state.head ||
        current.branch !== state.branch ||
        (checkout && checkout.directory !== workspaceDirectoryIdentity(target.path)) ||
        choice.current?.() === false
      )
        return { state: current, directory: false, branch: false }
      await git(root, ['worktree', 'remove', target.path])
      const branch = !!(
        choice.branch &&
        target.branch &&
        current.merged &&
        (await deleteMergedBranch(root, target.branch, current.head, undefined, checkout))
      )
      return { state: current, directory: true, branch }
    })
  }
}
