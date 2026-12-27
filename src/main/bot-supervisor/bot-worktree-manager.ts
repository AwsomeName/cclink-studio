import { withGateLoopback } from './bot-gate-loopback'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, lstat, open, readlink, realpath } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  macOwnerCommandPolicy,
  runMacOwnerCommand,
} from '../agent-core/backends/macos-owner-command'
import {
  containsBriefSecretText,
  containsObviousSecretText,
} from '../git/cclink-studio-path-policy'
import { hashText, WorkspaceWorktreeService } from '../git/workspace-worktree-service'

export { ReviewedBaselineConflict } from '../git/workspace-worktree-service'
export { hashText }
export interface BotTree {
  path: string
  base: string
  baseHead?: string
}
export interface BotGate {
  exitCode: number
  detail: string
  missingDependencies?: boolean
}
const inside = (path: string, base: string) => path === base || path.startsWith(base + sep)
const execute = promisify(execFile)

async function inputHash(path: string, signal: AbortSignal) {
  const stat = await lstat(path)
  // Never follow a parent replaced with a link by a verification command.
  if ((await realpath(dirname(path))) !== dirname(path)) throw Error('门禁输入路径已变化')
  if (stat.isSymbolicLink()) return 'link:' + (await readlink(path))
  if (!stat.isFile()) throw Error('门禁输入类型已变化')
  const hash = createHash('sha256')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    for await (const chunk of file.createReadStream({ signal })) hash.update(chunk)
  } finally {
    await file.close()
  }
  return (stat.mode & 0o111) + ':' + hash.digest('hex')
}

export class BotWorktreeManager {
  private readonly trees: WorkspaceWorktreeService

  constructor(
    cache: string,
    private userData: string,
    legacyCache?: string,
  ) {
    this.trees = new WorkspaceWorktreeService(
      {
        prefix: 'bot-worktree-',
        parent: async (root) => join(cache, hashText(root)),
        legacyCache,
        dependencies: 'readonly-copy',
      },
      userData,
    )
  }

  create(
    root: string,
    signal?: AbortSignal,
    prior?: { head: string; base: string },
  ): Promise<BotTree> {
    return this.trees.create(root, { signal, prior })
  }

  forgetMissing(root: string, tree: BotTree) {
    return this.trees.forgetMissing(root, tree)
  }

  remove(root: string, tree: BotTree) {
    return this.trees.removeDisposable(root, tree)
  }

  diff(root: string, tree: BotTree) {
    return this.trees.changes(root, tree)
  }

  fingerprint(root: string) {
    return this.trees.fingerprintRoot(root)
  }

  merge(root: string, tree: BotTree, revision: string, checkCurrent: () => void) {
    return this.trees.applyReviewedForBot(root, tree, revision, checkCurrent)
  }

  async verify(root: string, tree: BotTree | undefined, commands: string[], signal: AbortSignal) {
    if (tree) await this.trees.assertTree(root, tree)
    const source = tree?.path ?? root
    const results: BotGate[] = []
    if (!commands.length) return results
    if (process.platform !== 'darwin') throw Error('当前平台无可用的离线命令沙箱')
    const inputs = await this.trees.gateInputs(source)
    for (const command of commands) {
      signal.throwIfAborted()
      // Recreate HOME, dependencies and checkout for every command. A gate
      // cannot plant executables, new sources or test results for the next one.
      const result = await this.trees.withScratch(root, 'gate', async (cache): Promise<BotGate> => {
        const original = new Map<string, string>()
        const cwd = join(cache, 'checkout')
        await cp(source, cwd, {
          recursive: true,
          verbatimSymlinks: true,
          mode: constants.COPYFILE_FICLONE,
          filter: async (path) => {
            signal.throwIfAborted()
            if (
              ['.git', '.cclink-studio', 'node_modules'].some((name) => path === join(source, name))
            )
              return false
            const stat = await lstat(path)
            if (stat.isDirectory()) return true
            if (!stat.isFile() && !stat.isSymbolicLink()) return false
            const name = relative(source, path)
            if (!inputs || inputs.has(name)) original.set(name, await inputHash(path, signal))
            return true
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
          root,
          source,
        ]
        const readRoots: string[] = []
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
        signal.throwIfAborted()
        const { exitCode, stdout, stderr } = await withGateLoopback(
          cache,
          (nodeOptions, relayPort) => {
            const policy = macOwnerCommandPolicy(
              {
                cwd,
                writable: [cache, cwd],
                protected: deniedRoots,
                deskFiles: { workspace: cwd, readRoots, deniedRoots },
              },
              process.env,
              relayPort,
            )
            const env = {
              ...policy.env,
              NODE_OPTIONS: nodeOptions,
              HOME: cache,
              TMPDIR: cache,
              CI: '1',
              npm_config_offline: 'true',
              pnpm_config_verify_deps_before_run: 'false',
              npm_config_manage_package_manager_versions: 'false',
              PATH: join(cwd, 'node_modules/.bin') + ':' + policy.env.PATH,
            }
            return runMacOwnerCommand(
              { ...policy, env },
              ['/bin/sh', '-c', command],
              signal,
              120000,
              'tail',
            )
          },
        )
        for (const [name, hash] of original) {
          if ((await inputHash(join(cwd, name), signal).catch(() => null)) !== hash) {
            signal.throwIfAborted()
            return { exitCode: exitCode || 1, detail: '门禁修改了副本中的源码，核验失败' }
          }
        }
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
        return {
          ...(missingDependencies ? { missingDependencies: true } : {}),
          exitCode,
          detail: !exitCode
            ? ''
            : containsBriefSecretText(tail) || containsObviousSecretText(tail)
              ? '[已隐藏]'
              : tail,
        }
      })
      results.push(result)
      if (result.exitCode) break
    }
    return results
  }
}
