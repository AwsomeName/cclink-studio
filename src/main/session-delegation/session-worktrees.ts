import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentOpenSessionResult } from '../../shared/ipc/agent-session-open'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { isEnoent, withFeatureLock } from '../fs/product-fs-guard'
import { hashText, WorkspaceWorktreeService } from '../git/workspace-worktree-service'
import { DelegationRefusal } from './delegation'

const MAX_TREES = 8
const shortName = /^[a-z0-9][a-z0-9._-]{0,47}$/i
const absolutePath = z
  .string()
  .max(32768)
  .refine((p) => isAbsolute(p) && resolve(p) === p && !/\p{Cc}/u.test(p))
const treeSchema = z.strictObject({
  path: absolutePath,
  branch: z.string().regex(/^delegate\/[a-z0-9][a-z0-9._-]{0,47}$/i),
  base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
})
const bindingSchema = z.strictObject({
  version: z.literal(1),
  conversationId: z.string().max(512).refine(ordinaryAgentChat),
  projectRoot: absolutePath,
  state: z.enum(['preparing', 'ready', 'releasing', 'failed']),
  tree: treeSchema.optional(),
  createdAt: z.number().int().nonnegative(),
})
export type SessionWorktreeBinding = z.infer<typeof bindingSchema>
type Tree = z.infer<typeof treeSchema>
export type Resolution = { kind: 'unbound' } | { kind: 'bound'; cwd: string; tree: Tree }

interface Creation {
  projectRoot: string
  sourceId: string
  requestId: string
  worktree?: string
  base?: string
  reuseSession?: boolean
}

const filename = (id: string) => hashText(id) + '.json'
function refusal(message: string, tree?: Tree) {
  return new DelegationRefusal(
    'worktree',
    tree ? message + '（' + tree.branch + '，' + tree.path + '）' : message,
  )
}

// Only read project facts not exposed by WorkspaceWorktreeService. All checkouts,
// registration checks and removals go through its repository locks and policy.
const execute = promisify(execFile)
async function query(root: string, ...args: string[]) {
  const { stdout } = await execute(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd: root,
      timeout: 30000,
      env: {
        PATH: process.env.PATH,
        LC_ALL: 'C',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_ALLOW_PROTOCOL: '',
      },
    },
  )
  return stdout
}

export class SessionWorktreeRegistry {
  private readonly directory: string
  private readonly trees: WorkspaceWorktreeService
  private readonly entries = new Map<string, SessionWorktreeBinding | null>()
  private loading?: Promise<void>

  constructor(
    userData: string,
    private readonly state: AgentRuntimeStateStore,
    private readonly options: {
      parent?: string
      unused?: (root: string, id: string) => Promise<boolean>
    } = {},
  ) {
    const parent = options.parent ?? join(homedir(), '.cclink-worktrees')
    this.directory = join(userData, 'session-worktrees')
    this.trees = new WorkspaceWorktreeService(
      {
        prefix: 'session-worktree-',
        parent: async (root) => join(parent, hashText(root).slice(0, 12)),
        dependencies: 'none',
      },
      userData,
    )
  }

  // No writes, Git calls or window requests during bootstrap. A corrupt entry
  // still reserves its ID, without disabling ordinary sessions or sibling files.
  load(): Promise<void> {
    return (this.loading ??= this.scan().catch(() => {
      this.loading = undefined
      console.warn('[SessionDelegation] 独立目录登记暂时不可读')
    }))
  }

  private async checkDirectory() {
    try {
      if (!(await lstat(this.directory)).isDirectory()) throw refusal('独立目录登记位置无效')
      return true
    } catch (error) {
      if (isEnoent(error)) return false
      throw error
    }
  }

  private async scan() {
    if (!(await this.checkDirectory())) return
    for (const file of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue
      await this.read(file).catch(() => this.entries.set(file, null))
    }
  }

  private async read(file: string) {
    const path = join(this.directory, file)
    let raw: unknown
    try {
      const stat = await lstat(path)
      if (!stat.isFile() || stat.size > 128 * 1024) throw refusal('登记文件无效')
      raw = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if (isEnoent(error)) return
      throw refusal('独立目录的登记已损坏')
    }
    const parsed = bindingSchema.safeParse(raw)
    if (!parsed.success || filename(parsed.data.conversationId) !== file) {
      const hint = treeSchema.safeParse((raw as SessionWorktreeBinding | null)?.tree)
      throw refusal('独立目录的登记已损坏', hint.data)
    }
    this.entries.set(file, parsed.data)
    return parsed.data
  }

  private async write(binding: SessionWorktreeBinding) {
    const file = filename(binding.conversationId)
    const path = join(this.directory, file)
    const tmp = path + '.' + randomUUID() + '.tmp'
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await this.checkDirectory()
    try {
      await writeFile(tmp, JSON.stringify(bindingSchema.parse(binding)), {
        mode: 0o600,
        flag: 'wx',
      })
      await rename(tmp, path)
      this.entries.set(file, binding)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }

  private async forget(id: string) {
    const file = filename(id)
    if (await this.checkDirectory())
      await unlink(join(this.directory, file)).catch((error) => {
        if (!isEnoent(error)) throw error
      })
    this.entries.delete(file)
    await this.state.setWorktree(id, false)
  }

  isBound(id: string) {
    return this.state.hasWorktree(id) || this.entries.has(filename(id))
  }

  async resolve(id: string, workspaceKey: string): Promise<Resolution> {
    await this.load()
    let binding: SessionWorktreeBinding | undefined
    try {
      if (await this.checkDirectory()) binding = await this.read(filename(id))
    } catch (error) {
      if (error instanceof DelegationRefusal) throw error
      throw refusal('独立目录登记不可读')
    }
    if (!binding) {
      if (this.isBound(id)) throw refusal('独立目录的登记已丢失，未在主目录运行')
      return { kind: 'unbound' }
    }
    const { tree, projectRoot, state } = binding
    if (projectRoot !== workspaceKey) throw refusal('独立目录与当前项目不符')
    if (!tree || state !== 'ready') throw refusal('独立目录尚未就绪或已失效', tree)
    try {
      await this.trees.assertTree(projectRoot, tree)
    } catch {
      throw refusal('独立目录、分支或 Git 登记已失效', tree)
    }
    return { kind: 'bound', cwd: tree.path, tree: { ...tree } }
  }

  private async serial<T>(root: string, task: () => Promise<T>) {
    await this.load()
    return withFeatureLock('session-worktrees:' + root, async () => {
      try {
        await this.scan()
        return await task()
      } catch (error) {
        if (error instanceof DelegationRefusal) throw error
        throw refusal('独立目录操作失败，请检查登记文件和 Git 状态')
      }
    })
  }

  private project(root: string) {
    return [...this.entries.values()].filter(
      (entry): entry is SessionWorktreeBinding => entry?.projectRoot === root,
    )
  }

  private shared(binding: SessionWorktreeBinding) {
    return this.project(binding.projectRoot).some(
      (other) =>
        other.conversationId !== binding.conversationId && other.tree?.path === binding.tree?.path,
    )
  }

  private used(id: string) {
    return !!(
      this.state.hasActiveRuns(id) ||
      this.state.latestRunId(id) ||
      this.state.getSession(id)
    )
  }

  // Only a shared registration may be undone here. Permanent deletion is
  // separate from cancelling an inheritance that was never published.
  async releaseInherited(id: string, root: string) {
    await this.serial(root, async () => {
      if (!this.isBound(id)) return
      const binding = this.entries.get(filename(id))
      if (
        !binding?.tree ||
        binding.projectRoot !== root ||
        !this.shared(binding) ||
        this.state.hasActiveRuns(id)
      )
        throw refusal('不能释放独立目录的最后一个绑定')
      await this.forget(id)
    })
  }

  async inherit(from: string, to: string, root: string) {
    return this.serial(root, async () => {
      if (!ordinaryAgentChat(to) || from === to) throw refusal('目标会话无效')
      const source = await this.resolve(from, root)
      const target = await this.resolve(to, root)
      if (target.kind === 'bound') {
        if (source.kind === 'bound' && target.cwd === source.cwd) return target
        throw refusal('目标会话已有其他绑定')
      }
      if (source.kind === 'unbound') return source
      if (this.used(to)) throw refusal('目标会话已存在')
      await this.state.setWorktree(to, true)
      try {
        await this.write({
          version: 1,
          conversationId: to,
          projectRoot: root,
          state: 'ready',
          tree: source.tree,
          createdAt: Date.now(),
        })
      } catch (error) {
        await this.state.setWorktree(to, false)
        throw error
      }
      return source
    })
  }

  private async removeUnused(binding: SessionWorktreeBinding) {
    const { tree, projectRoot, conversationId } = binding
    if (!tree || this.shared(binding) || this.used(conversationId)) return
    const removed = await this.trees
      .removeIf(projectRoot, tree, (state) => ({
        directory: state.head === tree.base && !this.used(conversationId),
        branch: state.merged,
      }))
      .catch(() => undefined)
    console.info('[SessionDelegation] worktree', {
      directory: removed?.directory ?? false,
      branch: removed?.branch ?? false,
    })
    return removed
  }

  private async recover(root: string) {
    for (const entry of this.project(root)) {
      if (entry.state !== 'preparing' && entry.state !== 'failed') continue
      if (this.used(entry.conversationId)) continue
      // Run history is bounded and native sessions can be cleared on a switch.
      // For an ambiguous open, require both live and saved session checks.
      if (entry.state === 'failed') {
        if (!entry.tree || !(await lstat(entry.tree.path).catch(() => null))?.isDirectory())
          continue
        if (!(await this.options.unused?.(root, entry.conversationId).catch(() => false))) continue
      }
      // Re-read before acting. A missing file or malformed sibling never
      // authorizes removal, even when we remember its former contents.
      const current = await this.read(filename(entry.conversationId)).catch(() => undefined)
      if (!current || current.projectRoot !== root || current.state !== entry.state) continue
      const removed = await this.removeUnused(current)
      // Only preparing proves no open request could have left the process.
      // Timed-out drafts stay fenced even after a successful Git cleanup.
      if (current.state === 'preparing' && (!current.tree || removed?.directory)) {
        await this.forget(current.conversationId)
      }
    }
  }

  async create(input: Creation, open: () => Promise<AgentOpenSessionResult>) {
    const { projectRoot: root, sourceId, requestId, worktree, base, reuseSession } = input
    const id = 'agent-' + requestId
    if (!worktree && base !== undefined) throw refusal('base 必须与 worktree 同用')
    if (typeof worktree !== 'string' || !shortName.test(worktree)) throw refusal('独立目录短名无效')
    if (reuseSession) throw refusal('独立目录不能与 reuseSession 同用')
    if (
      !ordinaryAgentChat(sourceId) ||
      !z.string().uuid().safeParse(requestId).success ||
      !absolutePath.safeParse(root).success ||
      id === sourceId
    )
      throw refusal('会话或项目无效')
    const branch = 'delegate/' + worktree
    return this.serial(root, async () => {
      if (this.isBound(id) || this.used(id)) throw refusal('会话已存在，请勿重复创建')
      const source = await this.resolve(sourceId, root)
      await query(root, 'check-ref-format', '--branch', branch).catch(() => {
        throw refusal('无效的 Git 分支名')
      })
      const head = await query(root, 'rev-parse', '--verify', 'HEAD^{commit}').catch(() => {
        throw refusal('请先在项目根初始化 Git 并提交')
      })
      const revision =
        base ??
        (source.kind === 'bound' ? (await this.trees.inspect(root, source.tree)).head : head.trim())
      await this.recover(root)
      const paths = new Set(
        this.project(root).flatMap((entry) =>
          entry.state !== 'failed' && entry.tree ? [entry.tree.path] : [],
        ),
      )
      if (paths.size >= MAX_TREES) throw refusal('本项目已绑定 8 个独立目录')
      const binding: SessionWorktreeBinding = {
        version: 1,
        conversationId: id,
        projectRoot: root,
        state: 'preparing',
        createdAt: Date.now(),
      }
      await this.state.setWorktree(id, true)
      let tree: Tree
      try {
        await this.write(binding)
        const ref = await this.trees.create(root, { branch, base: revision })
        tree = treeSchema.parse(ref)
      } catch (error) {
        await this.forget(id)
        if (
          error instanceof Error &&
          /^(请|分支已存在|无效的 Git|创建失败，|隔离目录)/.test(error.message)
        )
          throw refusal(error.message)
        throw refusal('独立目录创建失败')
      }
      const ready = { ...binding, state: 'ready' as const, tree }
      try {
        await this.write(ready)
      } catch {
        await this.removeUnused(ready)
        await this.forget(id)
        throw refusal('独立目录登记失败', tree)
      }
      const dirty = await query(
        root,
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=normal',
      ).catch(() => undefined)
      let result: AgentOpenSessionResult
      try {
        result = await open()
      } catch (error) {
        // An exception is not an acknowledgement that no draft was created.
        await this.fail(ready)
        throw error
      }
      if (
        result.requestId !== requestId ||
        ((result.ok || result.sessionId) && result.sessionId !== id)
      ) {
        await this.fail(ready)
        throw refusal('新会话身份不符', tree)
      }
      if (!result.ok && !result.sessionId && !result.mode) {
        if (
          result.code === 'TIMEOUT' ||
          result.code === 'WINDOW_UNAVAILABLE' ||
          !result.code ||
          this.used(id) ||
          this.shared(ready)
        ) {
          await this.fail(ready)
        } else {
          await this.write({ ...ready, state: 'releasing' })
          await this.removeUnused(ready)
          await this.forget(id)
        }
      }
      const warning =
        (dirty === '' ? '' : '未提交的改动不在新目录中。') +
        '未复制 node_modules，需要时请在独立目录中安装依赖。'
      return { result, tree, warning }
    })
  }

  private async fail(binding: SessionWorktreeBinding) {
    try {
      await this.write({ ...binding, state: 'failed' })
    } catch {
      // A full disk can prevent atomic replacement. Leave the durable marker
      // and withdraw the stale ready file before any Git cleanup.
      if (this.state.hasWorktree(binding.conversationId) && (await this.checkDirectory()))
        await unlink(join(this.directory, filename(binding.conversationId)))
      throw refusal('独立目录登记更新失败，已停止回收', binding.tree)
    }
    await this.removeUnused(binding)
  }
}
