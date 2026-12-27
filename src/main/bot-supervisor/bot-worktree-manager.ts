import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  cp,
  readdir,
  readlink,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  macOwnerCommandPolicy,
  runMacOwnerCommand,
} from '../agent-core/backends/macos-owner-command'
import {
  containsBriefSecretText,
  containsObviousSecretText,
} from '../git/cclink-studio-path-policy'

export interface BotTree {
  path: string
  base: string
}
export interface BotGate {
  exitCode: number
  detail: string
  missingDependencies?: boolean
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

export class BotWorktreeManager {
  constructor(
    private cache: string,
    private userData: string,
  ) {}
  private async parent(root: string) {
    const cache = await realpath(this.cache)
    if (inside(cache, root) || inside(cache, await realpath(this.userData)))
      throw Error('隔离目录不能位于项目或应用数据中')
    return cache
  }
  private async check(root: string, tree: BotTree) {
    if (
      dirname(tree.path) !== (await this.parent(root)) ||
      !/^bot-worktree-[a-zA-Z0-9]+$/.test(basename(tree.path)) ||
      (await realpath(tree.path)) !== tree.path ||
      !/^[a-f0-9]{40,64}$/.test(tree.base) ||
      !(await git(root, ['worktree', 'list', '--porcelain', '-z']))
        .split('\0')
        .includes('worktree ' + tree.path)
    )
      throw Error('隔离目录已失效')
  }
  async create(root: string, signal?: AbortSignal): Promise<BotTree> {
    const parent = await this.parent(root)
    const base = await git(root, ['rev-parse', '--show-toplevel', '--verify', 'HEAD']).catch(
      () => '',
    )
    const [top, commit] = base.trimEnd().split('\n')
    if (top !== root || !commit) throw Error('请先在项目根初始化 Git 并提交，或明确选择原地写锁')
    const path = await mkdtemp(join(parent, 'bot-worktree-'))
    let attached = false
    try {
      await git(root, ['worktree', 'add', '--detach', path, commit])
      attached = true
      await dependencies(root, path, signal)
      return { path, base: commit }
    } catch (error) {
      if (attached) await git(root, ['worktree', 'remove', '--force', path])
      else await rm(path, { recursive: true, force: true })
      throw error
    }
  }
  async remove(root: string, tree: BotTree) {
    await this.check(root, tree)
    await git(root, ['worktree', 'remove', '--force', tree.path])
  }
  async diff(root: string, tree: BotTree) {
    await this.check(root, tree)
    return this.changes(root, tree)
  }
  async fingerprint(root: string) {
    const base = (await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim()
    if (!base) return
    return (await this.changes(root, { base, path: root })).revision
  }
  private async changes(root: string, tree: BotTree) {
    const scratch = await mkdtemp(join(await this.parent(root), 'bot-index-'))
    try {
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
      await run('read-tree', tree.base)
      await run(
        'add',
        '-A',
        '--',
        '.',
        ':(exclude)node_modules',
        ':(exclude)Bot',
        ':(exclude).cclink-studio',
      )
      const args = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', tree.base]
      const stats = await run(...args, '--numstat', '-z')
      const files = stats
        .split('\0')
        .filter(Boolean)
        .map((row) => {
          const [added, removed, ...path] = row.split('\t')
          return { path: path.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }
        })
      const patch = await run(...args, '--binary', '--full-index')
      if (
        patch.includes('\uFFFD') ||
        containsObviousSecretText(patch) ||
        containsBriefSecretText(patch)
      )
        throw Error('差异包含疑似凭证或不支持的编码')
      return { files, patch, revision: hashText(tree.base + '\0' + patch) }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  async merge(root: string, tree: BotTree, revision: string, checkCurrent: () => void) {
    const diff = await this.diff(root, tree)
    if (revision !== diff.revision || !diff.files.length)
      throw Error('差异已变化或为空，请重新审阅')
    const scratch = await mkdtemp(join(await this.parent(root), 'bot-merge-'))
    try {
      const file = join(scratch, 'reviewed.patch')
      await writeFile(file, diff.patch, { mode: 0o600, flag: 'wx' })
      try {
        await git(root, ['apply', '--check', '--whitespace=nowarn', file])
        checkCurrent()
        await git(root, ['apply', '--whitespace=nowarn', file])
      } catch {
        throw Error('主工作区存在冲突或确认已失效，未强制覆盖，请重新审阅')
      }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  async verify(root: string, tree: BotTree | undefined, commands: string[], signal: AbortSignal) {
    if (tree) await this.check(root, tree)
    const cwd = tree?.path ?? root
    const results: BotGate[] = []
    if (!commands.length) return results
    if (process.platform !== 'darwin') throw Error('当前平台无可用的离线命令沙箱')
    const cache = await mkdtemp(join(await this.parent(root), 'bot-gate-'))
    try {
      const deniedRoots = [
        join(cwd, '.git'),
        join(cwd, '.cclink-studio'),
        this.userData,
        ...(tree ? [root] : []),
      ]
      const readRoots = [cwd]
      // Standalone Node installs place package managers outside Homebrew. Expose only
      // the installed CLI package, never the user's home, pnpm store or configuration.
      for (const bin of (process.env.PATH ?? '')
        .split(':')
        .filter((path) => path.startsWith('/'))) {
        for (const tool of ['pnpm', 'npm']) {
          const entry = await realpath(join(bin, tool)).catch(() => null)
          if (
            entry &&
            entry.endsWith(
              '/node_modules/' + tool + '/bin/' + (tool === 'pnpm' ? 'pnpm.mjs' : 'npm-cli.js'),
            )
          ) {
            const pkg = dirname(dirname(entry))
            if (!inside(pkg, this.userData) && !inside(pkg, root)) readRoots.push(pkg)
          }
        }
      }
      const policy = macOwnerCommandPolicy(
        {
          cwd,
          writable: [cache],
          protected: deniedRoots,
          deskFiles: { workspace: cwd, readRoots, deniedRoots },
        },
        process.env,
      )
      const env = {
        ...policy.env,
        HOME: cache,
        TMPDIR: cache,
        CI: '1',
        npm_config_offline: 'true',
        pnpm_config_verify_deps_before_run: 'false',
        npm_config_manage_package_manager_versions: 'false',
        PATH: join(cwd, 'node_modules/.bin') + ':' + policy.env.PATH,
      }
      for (const command of commands) {
        signal.throwIfAborted()
        const { exitCode, stdout, stderr } = await runMacOwnerCommand(
          { ...policy, env },
          ['/bin/sh', '-c', command],
          signal,
          120000,
          'tail',
        )
        const tail = (stdout + '\n' + stderr)
          .replaceAll(cwd, '<cwd>')
          .replaceAll(root, '<project>')
          .replaceAll(cache, '<tmp>')
          .replace(/(?:token|password|secret|api[_-]?key)\s*[:=]\s*\S+/gi, '[已隐藏]')
          .trim()
          .slice(-1600)
        const missingDependencies =
          exitCode !== 0 &&
          /cannot find (?:package|module)|node_modules missing|command not found|: not found|MODULE_NOT_FOUND/i.test(
            tail,
          ) &&
          !(await lstat(join(cwd, 'node_modules')).catch(() => null))
        results.push({
          ...(missingDependencies ? { missingDependencies: true } : {}),
          exitCode,
          detail: !exitCode
            ? ''
            : containsBriefSecretText(tail) || containsObviousSecretText(tail)
              ? '[已隐藏]'
              : tail,
        })
        if (exitCode) break
      }
      return results
    } finally {
      await rm(cache, { recursive: true, force: true })
    }
  }
}
