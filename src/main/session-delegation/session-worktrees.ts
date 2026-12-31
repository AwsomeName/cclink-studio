import { execFile } from 'node:child_process'
import { lstat, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { z } from 'zod'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentOpenSessionResult } from '../../shared/ipc/agent-session-open'
import {
  type AgentRuntimeStateStore,
  writePrivateRuntimeJson,
} from '../agent/agent-runtime-state-store'
import { isEnoent, withFeatureLock } from '../fs/product-fs-guard'
import { hashText, WorkspaceWorktreeService } from '../git/workspace-worktree-service'
import { DelegationRefusal, SESSION_WORKTREE_NAME } from './delegation'

const MAX_TREES = 8
const absolutePath = z
  .string()
  .max(32768)
  .refine((p) => isAbsolute(p) && resolve(p) === p && !/\p{Cc}/u.test(p))
const branchName = z.string().regex(/^delegate\/[a-z0-9][a-z0-9._-]{0,47}$/i)
const treeSchema = z.strictObject({
  path: absolutePath,
  branch: branchName,
  base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
})
const bindingSchema = z.strictObject({
  version: z.literal(1),
  conversationId: z.string().max(512).refine(ordinaryAgentChat),
  projectRoot: absolutePath,
  ownerKey: z.string().min(1).max(512).optional(),
  releaseHead: treeSchema.shape.base.optional(),
  checkout: z
    .strictObject({
      directory: z.string().min(1).max(128),
      creator: z.string().regex(/^[a-f0-9-]{36}@worktree\.invalid$/),
    })
    .optional(),
  state: z.enum(['preparing', 'ready', 'releasing', 'failed']),
  plannedBranch: branchName.optional(),
  sourceId: z.string().max(512).refine(ordinaryAgentChat).optional(),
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
function refusal(message: string, tree?: Partial<Tree>) {
  const hint = [tree?.branch, tree?.path].filter(Boolean).join('，')
  return new DelegationRefusal('worktree', hint ? message + '（' + hint + '）' : message)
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
  // An inherited branch can be ready while the renderer is still copying
  // history. Only a committed deletion can retire a draft opened in this process.
  private readonly opened = new Set<string>()
  private loading?: Promise<void>

  constructor(
    userData: string,
    private readonly state: AgentRuntimeStateStore,
    private readonly options: {
      parent?: string
      owner?: () => string | undefined
      absent?: (root: string, owner: string, id: string) => Promise<boolean>
      busy?: (id: string) => boolean
      removeResumptions?: (id: string) => Promise<void>
      retained?: (tree: Tree, directory: boolean) => void
      unused?: (root: string, id: string, sourceId?: string) => Promise<boolean>
    } = {},
  ) {
    const parent = options.parent ?? join(homedir(), '.cclink-worktrees')
    this.directory = join(userData, 'session-worktrees')
    this.trees = new WorkspaceWorktreeService(
      {
        prefix: 'session-worktree-',
        parent: async (root) => {
          const dir = join(parent, hashText(root).slice(0, 12))
          for (const path of [parent, dir]) {
            const stat = await lstat(path).catch((error) => {
              if (!isEnoent(error)) throw error
            })
            if (stat && (!stat.isDirectory() || (await realpath(path)) !== path))
              throw refusal('隔离目录位置无效')
          }
          return dir
        },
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

  private async read(file: string, released = false) {
    const path = join(this.directory, released ? file + '.released' : file)
    let raw: unknown
    const stat = await lstat(path).catch((error) => {
      if (!isEnoent(error)) throw error
    })
    if (!stat) return
    try {
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024)
        throw refusal('登记文件无效')
      raw = JSON.parse(await readFile(path, 'utf8'))
    } catch {
      throw refusal('独立目录的登记已损坏')
    }
    const parsed = bindingSchema.safeParse(raw)
    if (!parsed.success || filename(parsed.data.conversationId) !== file) {
      const hint = raw as SessionWorktreeBinding | null
      throw refusal('独立目录的登记已损坏', {
        path: absolutePath.safeParse(hint?.tree?.path).data,
        branch: branchName.safeParse(hint?.tree?.branch ?? hint?.plannedBranch).data,
      })
    }
    if (!released) this.entries.set(file, parsed.data)
    return parsed.data
  }

  private async write(binding: SessionWorktreeBinding) {
    const file = filename(binding.conversationId)
    const path = join(this.directory, file)
    await this.checkDirectory()
    await writePrivateRuntimeJson(path, bindingSchema.parse(binding))
    this.entries.set(file, binding)
    if (binding.state === 'ready') this.opened.add(binding.conversationId)
  }

  private async forget(id: string) {
    const file = filename(id)
    if (await this.checkDirectory())
      await unlink(join(this.directory, file)).catch((error) => {
        if (!isEnoent(error)) throw error
      })
    this.entries.delete(file)
    this.opened.delete(id)
    await this.state.setWorktree(id, false)
  }

  isBound(id: string) {
    return this.state.hasWorktree(id) || this.entries.has(filename(id))
  }

  // Inventory is synchronous. Only a validated ready entry can vouch for
  // a split workspace. Every run still re-reads the file and checks Git.
  treeFor(id: string, root: string) {
    const entry = this.entries.get(filename(id))
    if (
      entry?.state === 'ready' &&
      entry.projectRoot === root &&
      entry.tree &&
      entry.tree.path !== root
    )
      return { ...entry.tree }
    return undefined
  }

  matches(id: string, root: string, cwd: string) {
    const turn = this.turns.get(id)
    return this.treeFor(id, root)?.path === cwd && (!turn || turn.tree.path === cwd)
  }

  private readonly turns = new Map<
    string,
    {
      runId: string
      root: string
      tree: Tree
      before?: Map<string, string>
      done?: Promise<void>
      changes?: { changedFiles: string[]; totalChangedFiles?: number; warning?: string }
    }
  >()

  async beginTurn(id: string, runId: string, root: string, tree: Tree) {
    const before = await this.trees.snapshot(root, tree).catch(() => undefined)
    // Follow the runtime's history retention, without keeping retired sessions alive.
    for (const [key, turn] of this.turns)
      if (turn.changes && !this.state.getRun(key, turn.runId)) this.turns.delete(key)
    this.turns.set(id, { runId, root, tree, before })
  }

  finishTurn(id: string, runId: string) {
    const turn = this.turns.get(id)
    if (!turn || turn.runId !== runId) return
    return (turn.done ??= (async () => {
      const after = await this.trees.snapshot(turn.root, turn.tree).catch(() => undefined)
      const before = turn.before
      delete turn.before
      if (!before || !after) {
        turn.changes = { changedFiles: [], warning: '独立目录快照计算失败，已省略文件差异。' }
        return
      }
      const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
        (path) => before.get(path) !== after.get(path),
      )
      turn.changes = {
        changedFiles: changed.slice(0, 200),
        totalChangedFiles: after.size,
        ...(changed.length > 200 ? { warning: '本轮变化超过 200 个路径，已截断。' } : {}),
      }
    })())
  }

  turnFacts(id: string, root: string, runId?: string) {
    const worktree = this.treeFor(id, root)
    if (!worktree) return this.isBound(id) ? { warning: '独立目录登记不可用。' } : {}
    const turn = this.turns.get(id)
    return {
      worktree,
      ...(turn &&
      turn.runId === runId &&
      turn.root === root &&
      isDeepStrictEqual(turn.tree, worktree)
        ? turn.changes
        : runId
          ? { warning: '本轮文件快照不可用。' }
          : {}),
    }
  }

  private async unchanged(binding: SessionWorktreeBinding) {
    return (
      (await this.checkDirectory()) &&
      isDeepStrictEqual(await this.read(filename(binding.conversationId)), binding)
    )
  }

  private async checkTree(root: string, tree: Tree) {
    if (
      (await realpath(root)) !== root ||
      (await query(root, 'rev-parse', '--show-toplevel')).slice(0, -1) !== root ||
      !(await lstat(join(tree.path, '.git'))).isFile()
    )
      throw refusal('独立目录或项目路径已变化', tree)
    await this.trees.assertTree(root, tree)
  }

  async resolve(id: string, workspaceKey: string): Promise<Resolution> {
    this.state.assertLoaded()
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
    const hint = tree ?? { branch: binding.plannedBranch }
    if (projectRoot !== workspaceKey) throw refusal('独立目录与当前项目不符', hint)
    if (!tree || state !== 'ready') throw refusal('独立目录尚未就绪或已失效', hint)
    try {
      await this.checkTree(projectRoot, tree)
      if (!(await this.unchanged(binding))) throw refusal('独立目录登记已变化', tree)
    } catch {
      throw refusal('独立目录、分支或 Git 登记已失效', tree)
    }
    return { kind: 'bound', cwd: tree.path, tree: { ...tree } }
  }

  private async serial<T>(root: string, task: () => Promise<T>) {
    // Even a valid registration cannot exclude a missing sibling without the ledger.
    this.state.assertLoaded()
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
  async rollbackDraft(id: string, root: string, source: string) {
    if (await this.unused(root, id, source)) await this.releaseInherited(id, root)
  }

  async releaseInherited(id: string, root: string) {
    await this.serial(root, async () => {
      if (!this.isBound(id)) return
      const binding = await this.read(filename(id))
      const sibling = this.project(root).find(
        (other) =>
          other.conversationId !== id &&
          other.state === 'ready' &&
          isDeepStrictEqual(other.tree, binding?.tree),
      )
      if (
        !binding?.tree ||
        binding.state !== 'ready' ||
        binding.projectRoot !== root ||
        !sibling ||
        !(await this.unchanged(sibling)) ||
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
      const ownerKey = this.options.owner?.()
      const checkout = this.entries.get(filename(from))?.checkout
      await this.state.setWorktree(to, true)
      try {
        await this.write({
          version: 1,
          conversationId: to,
          projectRoot: root,
          ...(ownerKey ? { ownerKey } : {}),
          ...(checkout ? { checkout } : {}),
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

  private idle(id: string, owner: string) {
    return (
      this.options.owner?.() === owner && !this.state.hasActiveRuns(id) && !this.options.busy?.(id)
    )
  }

  private async absent(root: string, owner: string, id: string) {
    return (
      this.idle(id, owner) &&
      (await this.options.absent?.(root, owner, id)) === true &&
      this.idle(id, owner)
    )
  }

  async conversationDeleted(root: string, owner: string, id: string) {
    if (!ordinaryAgentChat(id) || !absolutePath.safeParse(root).success) return
    await this.serial(root, async () => {
      const binding = await this.read(filename(id))
      if (!binding) {
        if (this.isBound(id)) return
        const session = this.state.getSession(id)
        const latest = this.state.latestRunId(id)
        const run = latest && this.state.getRun(id, latest)
        if ((session && session.workspaceKey !== root) || (run && run.workspaceKey !== root)) return
      }
      await this.release(root, owner, id, binding)
    })
  }

  // A successful deletion is independent of the bounded run history and of
  // native session retention. Neither a historical turn nor clearSession is a lease.
  private async release(root: string, owner: string, id: string, binding?: SessionWorktreeBinding) {
    if (
      this.options.owner?.() !== owner ||
      (binding &&
        (binding.projectRoot !== root || (binding.ownerKey && binding.ownerKey !== owner)))
    )
      return
    this.opened.delete(id)
    if (!(await this.absent(root, owner, id))) return
    await this.options.removeResumptions?.(id)
    if (!binding?.tree || !(await this.unchanged(binding)) || !this.idle(id, owner)) return
    const tree = binding.tree
    const sibling = this.project(root).find(
      (other) => other.conversationId !== id && other.tree?.path === tree.path,
    )
    if (sibling) {
      if (!isDeepStrictEqual(sibling.tree, tree) || !(await this.unchanged(sibling))) return
      if (!binding.ownerKey) {
        binding = { ...binding, ownerKey: owner }
        await this.write(binding)
      }
      await this.retire(binding, owner)
      return
    }

    // Freeze the inspected tip across a crash. A commit made before deletion is
    // legitimate; a move during release is not permission to remove the new tip.
    let releasing = binding
    if (binding.state !== 'releasing') {
      const head = await this.trees.inspect(root, tree).then(
        (state) => state.head,
        () => undefined,
      )
      if (!this.idle(id, owner) || !(await this.unchanged(binding))) return
      releasing = {
        ...binding,
        state: 'releasing',
        ownerKey: owner,
        ...(head ? { releaseHead: head } : {}),
      }
      await this.write(releasing)
    }
    if (!(await this.absent(root, owner, id)) || !(await this.unchanged(releasing))) return
    // An unreadable or missing sibling could also be using this checkout.
    const uncertain =
      [...this.entries.values()].includes(null) ||
      this.state.worktreeIds().some((key) => key !== id && !this.entries.has(filename(key)))
    // Older entries have no proof distinguishing a replacement at the same
    // path and commit. They can retire, but cannot authorize a Git deletion.
    const removed =
      !uncertain && releasing.releaseHead && releasing.checkout
        ? await this.removeChecked(releasing, releasing.releaseHead, () => this.idle(id, owner))
        : undefined
    if (!this.idle(id, owner) || !(await this.unchanged(releasing))) return
    await this.reportRelease(root, tree, removed)
    await this.retire(releasing, owner)
  }

  private async reportRelease(
    root: string,
    tree: Tree,
    removed: Awaited<ReturnType<WorkspaceWorktreeService['removeIf']>> | undefined,
  ) {
    const directory =
      removed?.directory ??
      (await lstat(tree.path).then(
        () => false,
        (error) => isEnoent(error),
      ))
    const branch =
      removed?.branch ??
      (directory &&
        (await query(root, 'show-ref', '--verify', '--quiet', 'refs/heads/' + tree.branch).then(
          () => false,
          (error) => error.code === 1,
        )))
    console.info('[SessionDelegation] worktree', { directory, branch })
    if (branch) return
    try {
      this.options.retained?.(tree, !directory)
    } catch {
      console.warn('[SessionDelegation] 独立目录保留通知失败')
    }
  }

  // Rename rather than unlink so a crash before the marker write still has
  // project/owner evidence. This receipt is never a usable binding or a Git job.
  private async retire(binding: SessionWorktreeBinding, owner: string) {
    const id = binding.conversationId
    if (!(await this.unchanged(binding)) || !this.idle(id, owner)) return
    const file = filename(id)
    const path = join(this.directory, file)
    await rename(path, path + '.released')
    this.entries.delete(file)
    this.opened.delete(id)
    this.turns.delete(id)
    await this.state.setWorktree(id, false)
    await unlink(path + '.released')
  }

  private async recoverMarkers(root: string) {
    if (!(await this.checkDirectory())) return
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json\.released$/.test(name)) continue
      const file = name.slice(0, -'.released'.length)
      const receipt = await this.read(file, true).catch(() => undefined)
      if (!receipt || receipt.projectRoot !== root || this.entries.has(file)) continue
      const { conversationId: id, ownerKey: owner } = receipt
      if (this.state.hasWorktree(id)) {
        if (!owner || !(await this.absent(root, owner, id)) || (await this.read(file))) continue
        await this.state.setWorktree(id, false)
      }
      await unlink(join(this.directory, name))
    }
  }

  private async removeUnused(binding: SessionWorktreeBinding) {
    if (!binding.tree || this.used(binding.conversationId)) return
    const removed = await this.removeChecked(
      binding,
      binding.tree.base,
      () => !this.used(binding.conversationId),
    )
    console.info('[SessionDelegation] worktree', {
      directory: removed?.directory ?? false,
      branch: removed?.branch ?? false,
    })
    return removed
  }

  private async removeChecked(
    binding: SessionWorktreeBinding,
    expected: string,
    idle: () => boolean,
  ) {
    const { tree, projectRoot } = binding
    // After a ledger reset, a ready file can prove its own project, but
    // cannot prove that the checkout has no other users with lost registrations.
    if (!tree || !this.state.hasWorktree(binding.conversationId) || this.shared(binding) || !idle())
      return
    try {
      await this.checkTree(projectRoot, tree)
    } catch {
      return
    }
    return this.trees
      .removeIf(projectRoot, { ...tree, checkout: binding.checkout }, (state) => ({
        current: idle,
        directory: state.head === expected && idle(),
        branch: state.merged,
      }))
      .catch(() => undefined)
  }

  private async unused(root: string, id: string, sourceId?: string) {
    try {
      return (
        !this.used(id) &&
        (await this.options.unused?.(root, id, sourceId)) === true &&
        !this.used(id)
      )
    } catch {
      return false
    }
  }

  private async recover(root: string) {
    await this.recoverMarkers(root).catch(() => {
      console.warn('[SessionDelegation] 会话标记清理未完成')
    })
    for (const entry of this.project(root)) {
      if (entry.state === 'ready' && this.opened.has(entry.conversationId)) continue
      if (entry.state === 'ready' || entry.state === 'releasing') {
        if (entry.ownerKey)
          await this.release(root, entry.ownerKey, entry.conversationId, entry).catch(() => {
            console.warn('[SessionDelegation] 独立目录回收未完成')
          })
        continue
      }
      if (entry.state !== 'preparing' && entry.state !== 'failed') continue
      if (this.used(entry.conversationId)) continue
      // Run history is bounded and native sessions can be cleared on a switch.
      // For an ambiguous open, require both live and saved session checks.
      // Without a complete ref, the planned name alone can never distinguish
      // our checkout from a pre-existing branch. Keep the diagnostic and fence.
      if (!entry.tree || !(await lstat(entry.tree.path).catch(() => null))?.isDirectory()) continue
      if (
        entry.state === 'failed' &&
        !(await this.unused(root, entry.conversationId, entry.sourceId))
      )
        continue
      // Re-read before acting. A missing file or malformed sibling never
      // authorizes removal, even when we remember its former contents.
      if (!(await this.unchanged(entry).catch(() => false))) continue
      const removed = await this.removeUnused(entry)
      // Only preparing proves no open request could have left the process.
      // Timed-out drafts stay fenced even after a successful Git cleanup.
      if (entry.state === 'preparing' && removed?.directory) {
        await this.forget(entry.conversationId)
      }
    }
  }

  async create(input: Creation, open: () => Promise<AgentOpenSessionResult>) {
    const { projectRoot: root, sourceId, requestId, worktree, base, reuseSession } = input
    const id = 'agent-' + requestId
    if (!worktree && base !== undefined) throw refusal('base 必须与 worktree 同用')
    if (typeof worktree !== 'string' || !SESSION_WORKTREE_NAME.test(worktree))
      throw refusal('独立目录短名无效')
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
      const ownerKey = this.options.owner?.()
      const binding: SessionWorktreeBinding = {
        version: 1,
        conversationId: id,
        projectRoot: root,
        ...(ownerKey ? { ownerKey } : {}),
        state: 'preparing',
        createdAt: Date.now(),
      }
      await this.state.setWorktree(id, true)
      let tree: Tree
      let checkout: SessionWorktreeBinding['checkout']
      try {
        await this.write({ ...binding, plannedBranch: branch })
        const ref = await this.trees.create(root, { branch, base: revision })
        tree = treeSchema.parse({ path: ref.path, branch: ref.branch, base: ref.base })
        checkout = ref.checkout
      } catch (error) {
        await this.forget(id)
        if (
          error instanceof Error &&
          /^(请|分支已存在|无效的 Git|创建失败，|隔离目录)/.test(error.message)
        )
          throw refusal(error.message)
        throw refusal('独立目录创建失败')
      }
      const ready = {
        ...binding,
        state: 'ready' as const,
        tree,
        ...(ownerKey && checkout ? { checkout } : {}),
      }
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
      const fail = (cleanup = true) => this.fail(ready, sourceId, cleanup)
      if (!(await this.unchanged(ready))) throw refusal('独立目录登记已变化', tree)
      try {
        result = await open()
      } catch (error) {
        // An exception is not an acknowledgement that no draft was created.
        await fail()
        throw error
      }
      if (
        result.requestId !== requestId ||
        ((result.ok || result.sessionId) && result.sessionId !== id)
      ) {
        await fail()
        throw refusal('新会话身份不符', tree)
      }
      if (!result.ok && (result.code === 'TIMEOUT' || !result.sessionId)) {
        // CREATE_FAILED is also the renderer's catch-all after creating a
        // draft (rename, focus, toast). Require independent absence evidence.
        const absent =
          !result.mode &&
          !result.sessionId &&
          !this.used(id) &&
          !this.shared(ready) &&
          (result.code === 'NO_WORKSPACE' ||
            (result.code === 'CREATE_FAILED' && (await this.unused(root, id, sourceId))))
        if (absent) {
          if (!(await this.unchanged(ready))) throw refusal('独立目录登记已变化', tree)
          const releasing = { ...ready, state: 'releasing' as const, releaseHead: tree.base }
          await this.write(releasing)
          await this.reportRelease(
            root,
            tree,
            await this.removeChecked(ready, tree.base, () => !this.used(id)),
          )
          if (ownerKey) await this.retire(releasing, ownerKey)
          else await this.forget(id)
        } else {
          await fail(result.code !== 'CREATE_FAILED' && !result.sessionId)
        }
      }
      const warning =
        (dirty === '' ? '' : '未提交的改动不在新目录中。') +
        '未复制 node_modules，需要时请在独立目录中安装依赖。'
      return { result, tree, warning }
    })
  }

  private async fail(ready: SessionWorktreeBinding, sourceId: string, cleanup: boolean) {
    if (!(await this.unchanged(ready))) throw refusal('独立目录登记已变化', ready.tree)
    const binding = { ...ready, state: 'failed' as const, sourceId }
    try {
      await this.write(binding)
    } catch {
      // A full disk can prevent atomic replacement. Leave the durable marker
      // and withdraw the stale ready file before any Git cleanup.
      if (this.state.hasWorktree(binding.conversationId) && (await this.checkDirectory()))
        await unlink(join(this.directory, filename(binding.conversationId)))
      throw refusal('独立目录登记更新失败，已停止回收', binding.tree)
    }
    if (
      cleanup &&
      (await this.unused(binding.projectRoot, binding.conversationId, sourceId)) &&
      (await this.unchanged(binding))
    )
      await this.removeUnused(binding)
  }
}
