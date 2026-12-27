import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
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
    private legacyCache?: string,
  ) {}
  private async parent(root: string) {
    if ([root, this.userData].some((base) => inside(resolve(this.cache), base)))
      throw Error('隔离目录位置无效')
    await mkdir(this.cache, { recursive: true, mode: 0o700 })
    const cache = await realpath(this.cache)
    if (inside(cache, root) || inside(cache, await realpath(this.userData)))
      throw Error('隔离目录不能位于项目或应用数据中')
    const project = join(cache, hashText(root))
    await mkdir(project, { recursive: true, mode: 0o700 })
    if ((await realpath(project)) !== project) throw Error('隔离目录位置无效')
    return project
  }
  private async checkPath(root: string, tree: BotTree) {
    const parent = dirname(tree.path)
    if (
      !/^bot-worktree-[a-zA-Z0-9]+$/.test(basename(tree.path)) ||
      (parent !== (await this.parent(root)) &&
        (!this.legacyCache || parent !== (await realpath(this.legacyCache))))
    )
      throw Error('隔离目录已失效')
  }
  async forgetMissing(root: string, tree: BotTree) {
    await this.checkPath(root, tree)
    if (
      await lstat(tree.path).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    )
      throw Error('隔离目录已恢复')
    const registered = (await git(root, ['worktree', 'list', '--porcelain', '-z'])).split('\0')
    if (registered.includes('worktree ' + tree.path))
      await git(root, ['worktree', 'remove', tree.path])
  }
  private async check(root: string, tree: BotTree) {
    await this.checkPath(root, tree)
    if (
      (await realpath(tree.path)) !== tree.path ||
      !/^[a-f0-9]{40,64}$/.test(tree.base) ||
      !(await git(root, ['worktree', 'list', '--porcelain', '-z']))
        .split('\0')
        .includes('worktree ' + tree.path)
    )
      throw Error('隔离目录已失效')
  }
  async create(
    root: string,
    signal?: AbortSignal,
    prior?: { head: string; base: string },
  ): Promise<BotTree> {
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
      if (prior) {
        // Only reviewed changes from this task. Never snapshot the user's dirty checkout.
        if (prior.head !== commit) throw Error('主项目 HEAD 已变化，无法安全继承前序改动')
        await git(path, ['read-tree', '--reset', '-u', prior.base])
        const touched = (
          await git(root, ['diff', '--no-renames', '--name-only', '-z', commit, prior.base])
        )
          .split('\0')
          .filter(Boolean)
        if (touched.length) {
          for (const name of touched) {
            const original = join(root, name),
              shadow = join(path, name)
            const a = await lstat(original).catch((e) => {
              if (e.code !== 'ENOENT') throw e
            })
            const b = await lstat(shadow).catch((e) => {
              if (e.code !== 'ENOENT') throw e
            })
            if (!a && !b) continue
            if (
              !a?.isFile() ||
              !b?.isFile() ||
              (a.mode & 0o111) !== (b.mode & 0o111) ||
              (await realpath(original)) !== original ||
              !(await readFile(original)).equals(await readFile(shadow))
            )
              throw Error('前序改动已冲突')
          }
        }
      }
      await dependencies(root, path, signal)
      return { path, base: prior?.base ?? commit }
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
        // Literal ignored directories make git add fail even as negative pathspecs.
        ...['[n]ode_modules', '[B]ot', '[.]cclink-studio'].flatMap((name) => [
          ':(exclude,glob)' + name,
          ':(exclude,glob)' + name + '/**',
        ]),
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
        const env = { GIT_INDEX_FILE: join(scratch, 'approved.index') }
        await git(root, ['read-tree', tree.base], env)
        await git(root, ['apply', '--cached', '--whitespace=nowarn', file], env)
        const base = (await git(root, ['write-tree'], env)).trim()
        const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
        checkCurrent()
        await git(root, ['apply', '--whitespace=nowarn', file])
        return { head, base }
      } catch {
        throw Error('主工作区存在冲突或确认已失效，未强制覆盖，请重新审阅')
      }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  async verify(root: string, tree: BotTree | undefined, commands: string[], signal: AbortSignal) {
    if (tree) await this.check(root, tree)
    const source = tree?.path ?? root
    const results: BotGate[] = []
    if (!commands.length) return results
    if (process.platform !== 'darwin') throw Error('当前平台无可用的离线命令沙箱')
    const cache = await mkdtemp(join(await this.parent(root), 'bot-gate-'))
    try {
      // Run in a disposable mirror. Only build caches are writable, even in the
      // mirror. A malicious test cannot rewrite a source file to pass verification.
      const cwd = join(cache, 'checkout')
      await cp(source, cwd, {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter: async (path) => {
          signal.throwIfAborted()
          if (
            ['.git', '.cclink-studio', 'node_modules', 'out'].some(
              (name) => path === join(source, name),
            )
          )
            return false
          const stat = await lstat(path)
          return stat.isDirectory() || stat.isFile() || stat.isSymbolicLink()
        },
      })
      const deps = join(source, 'node_modules')
      if ((await lstat(deps).catch(() => null))?.isDirectory() && (await realpath(deps)) === deps)
        await execute('/bin/cp', ['-cR', deps, join(cwd, 'node_modules')], {
          signal,
          timeout: 60000,
        })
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
          writable: [
            cache,
            join(cwd, 'out'),
            join(cwd, 'node_modules/.vite'),
            join(cwd, 'node_modules/.vite-temp'),
          ],
          protected: deniedRoots,
          deskFiles: { workspace: cwd, readRoots, deniedRoots },
        },
        process.env,
        true,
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
