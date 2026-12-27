import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { cp, lstat, realpath } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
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

export { hashText }
export interface BotTree {
  path: string
  base: string
}
export interface BotGate {
  exitCode: number
  detail: string
  missingDependencies?: boolean
}
const inside = (path: string, base: string) => path === base || path.startsWith(base + sep)
const execute = promisify(execFile)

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
    return this.trees.applyReviewed(root, tree, revision, checkCurrent)
  }

  async verify(root: string, tree: BotTree | undefined, commands: string[], signal: AbortSignal) {
    if (tree) await this.trees.assertTree(root, tree)
    const source = tree?.path ?? root
    const results: BotGate[] = []
    if (!commands.length) return results
    if (process.platform !== 'darwin') throw Error('当前平台无可用的离线命令沙箱')
    return this.trees.withScratch(root, 'gate', async (cache) => {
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
    })
  }
}
