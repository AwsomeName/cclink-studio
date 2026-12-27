import { randomBytes } from 'node:crypto'
import {
  address,
  remaining,
  sameRepository,
  needsGithubVerification,
  hasLegacySelection,
  type PersonalRepositories,
  type RepositoryProgress,
  type MemoryRequest,
  type Deployment,
  type Target,
  type Library,
} from '../../shared/personal-memory'
import { CloudError } from '../cloud-services/provider'
import type { CloudService } from '../cloud-services/service'
import type { GitWorkspaceService } from '../git/git-workspace-service'
import { GitBackupError } from '../git-backup/git-backup-error'
import { digest, memoryBranch, MemoryBranchError } from '../git/memory-branch'
import { applyChange, prepareRepository, previewChange, type RepositoryHost } from './repository'
import {
  MemoryStore,
  MemoryError,
  check,
  projection,
  boundRepository,
  githubVerified,
  reconcileCleanup,
} from './store'

export type Hosts = {
  cloudService?: Pick<CloudService, 'memoryAccount'>
  gitBackupService?: RepositoryHost | null
  gitWorkspaceService: Pick<
    GitWorkspaceService,
    'memoryRepository' | 'exportMemory' | 'deleteMemoryBranch'
  > | null
}
export function branch(data: Library) {
  return memoryBranch(data.installation)
}
function reason(e: unknown, target: Target) {
  if (e instanceof CloudError || e instanceof MemoryError || e instanceof MemoryBranchError)
    return e.message
  if (e instanceof GitBackupError && e.code === 'AUTHENTICATION_FAILED')
    return 'GitHub 账号或权限校验失败，请核对当前用户名和 Token。'
  return target === 'github'
    ? '请核对私有仓库、写权限、分支是否被改动及网络后重试'
    : '请检查网络、Cloudflare 权限和服务响应后重试'
}
export class MemorySync {
  private jobs = new Map<string, Promise<void>>()
  githubProgress?: RepositoryProgress
  private stopped = false
  private timer?: ReturnType<typeof setInterval>
  private retryAt = 0
  constructor(
    private store: MemoryStore,
    private host: Hosts,
  ) {}
  start() {
    this.timer = setInterval(() => this.resume(), 5000)
    this.timer.unref()
  }
  stop() {
    this.stopped = true
    clearInterval(this.timer)
  }
  get running() {
    return [...this.jobs.keys()]
  }
  private job(key: string, run: () => Promise<void>) {
    if (this.jobs.has(key) || this.stopped) return
    const task = run().finally(() => this.jobs.delete(key))
    this.jobs.set(
      key,
      task.catch(() => {}),
    )
    return task
  }
  async drain() {
    await Promise.all(this.jobs.values())
  }
  private resume() {
    this.job('check', async () => {
      const data = await this.store.read()
      if (data.deploy?.challenge && !data.deploy.error) this.verify()
      if (Date.now() < this.retryAt) return
      this.retryAt = Date.now() + 60000
      this.sync()
    })
  }
  private client(d: Deployment) {
    const cloud = this.host.cloudService
    check(cloud, '请先配置 Cloudflare 连接')
    return cloud.memoryAccount(d.account)
  }
  private starting = false
  async deploy(
    input: Extract<MemoryRequest, { op: 'deploy' | 'retry' }>,
    current: () => boolean = () => true,
  ) {
    check(!this.starting, '部署正在启动')
    this.starting = true
    try {
      await this.beginDeployment(input, current)
    } finally {
      this.starting = false
    }
  }
  private async beginDeployment(
    input: Extract<MemoryRequest, { op: 'deploy' | 'retry' }>,
    current: () => boolean,
  ) {
    check(!this.jobs.has('deploy') && !this.jobs.has('cloudflare'), '已有任务正在运行')
    const d = await this.store.update((data) => {
      check(current() && !this.stopped, '请在记忆管理中发起部署')
      const old = data.deploy
      if (input.op === 'retry') {
        check(old && old.step !== 5, '无需重试')
        old.error = undefined
        old.challenge = undefined
        old.step = 0
        return old
      }
      check(
        !data.cloudflare.pending.length &&
          !data.cloudflare.copies.length &&
          !data.folders.some((f) => f.cloudflare),
        '请先撤回已选文件夹',
      )
      const email = input.email.toLowerCase()
      if (
        old?.account === input.account &&
        old.email === email &&
        (input.existing === old.name || (!old.existing && !input.existing))
      ) {
        check(old.step !== 5, '服务已经就绪')
        old.error = undefined
        old.challenge = undefined
        old.step = 0
        return old
      }
      data.revision++
      data.cloudflare = { copies: [], pending: [], attempts: [] }
      data.deploy = {
        account: input.account,
        email,
        name: input.existing ?? 'studio-memory-' + randomBytes(12).toString('hex'),
        existing: !!input.existing,
        step: 0,
      }
      return data.deploy
    })
    this.job('deploy', async () => {
      const save = () =>
        this.store.update((data) => {
          check(data.deploy?.name === d.name, '目标已更换')
          data.deploy = d
        })
      try {
        await this.client(d).deploy(d, save)
      } catch (e) {
        d.error = reason(e, 'cloudflare')
        await save()
      }
    })
  }
  verify() {
    if (this.starting) return
    this.job('deploy', async () => {
      const d = (await this.store.read()).deploy
      if (!d?.challenge || d.error) return
      try {
        const rev = await this.client(d).confirm(d)
        if (rev === false) return
        await this.store.update((data) => {
          if (data.deploy?.name !== d.name) return
          data.deploy = d
          data.revision = Math.max(data.revision, rev) + 1
          data.cloudflare.destination = address(d)
        })
      } catch (e) {
        await this.store.update((data) => {
          if (data.deploy?.name === d.name) data.deploy.error = reason(e, 'cloudflare')
        })
      }
    })
  }
  async changeRepository(
    input: Extract<MemoryRequest, { op: 'githubRepo' | 'githubCleanup' }>,
    current: () => boolean,
    personalRepositories: () => Promise<PersonalRepositories>,
  ) {
    // The timer, manual uploads, migration and cleanup all share the same GitHub slot.
    const job = this.job('github', async () => {
      const data = await this.store.read()
      const valid = () => !this.stopped && current() && !this.store.changed(input.revision)
      check(valid(), '记忆已变化，请重新预览')
      if (input.op === 'githubCleanup') {
        await this.cleanup(input.repository, input.action, current)
        return
      }
      const progress = previewChange(data, input, await personalRepositories())
      this.githubProgress = progress
      try {
        const repository =
          input.target && progress.target
            ? await prepareRepository(
                this.host.gitBackupService,
                input.target,
                progress.target,
                valid,
              )
            : undefined
        // Recheck both diary URLs and the reviewed source after network I/O.
        if (repository) previewChange(data, input, await personalRepositories())
        progress.stage = 2
        await this.store.update((s) => {
          check(valid(), '记忆已变化，请重新预览')
          applyChange(s, input, repository)
        })
        if (repository) {
          await this.syncTarget('github')
          const latest = await this.store.read()
          if (latest.github.destination !== repository || !githubVerified(latest)) return
        }
        if (!input.previous || !input.deleteBranch || !current() || this.stopped) return
        progress.stage = 3
        // The binding is already durable. Leave the pending record on any cleanup failure.
        await this.cleanup(input.previous, 'retry', current).catch(() => {})
      } finally {
        this.githubProgress = undefined
      }
    })
    check(job, 'GitHub 正在同步，请稍后重试')
    await job
  }
  private async cleanup(repository: string, action: 'retry' | 'ignore', current: () => boolean) {
    const data = await this.store.read()
    const pending = data.pendingCleanup?.find((item) => item.repository === repository)
    check(pending && !sameRepository(repository, boundRepository(data)), '原仓清理目标已变化')
    const valid = () => !this.stopped && current() && !this.store.changed(data.revision)
    check(valid(), '请重新核对原仓库')
    if (action === 'retry') {
      check(!pending.waitingFor, '新仓库同步尚未核实，请先重试同步')
      const git = this.host.gitWorkspaceService
      check(git, 'Git 服务未就绪')
      try {
        await git.deleteMemoryBranch({
          repository,
          installation: data.installation,
          branch: branch(data),
          head: pending.head,
          valid,
        })
      } catch (error) {
        const message =
          error instanceof MemoryBranchError ||
          (error instanceof GitBackupError && error.code === 'AUTHENTICATION_FAILED')
            ? reason(error, 'github')
            : '原仓分支未清理成功，请检查网络、仓库写权限、默认分支及远端改动'
        await this.store.update((s) => {
          const item = s.pendingCleanup?.find((p) => p.repository === repository)
          if (item) item.error = message
        })
        throw new MemoryError(message)
      }
    }
    await this.store.update((s) => {
      s.pendingCleanup = s.pendingCleanup?.filter((item) => item.repository !== repository)
      if (!s.pendingCleanup?.length) delete s.pendingCleanup
    })
  }
  sync(only?: Target) {
    for (const target of ['github', 'cloudflare'] as const) {
      if (!only || target === only) this.job(target, () => this.syncTarget(target))
    }
  }
  private async syncTarget(target: Target) {
    for (let i = 0; i < 4 && !this.stopped; i++) {
      const data = await this.store.read()
      if (target === 'github' && hasLegacySelection(data)) return
      const diff = remaining(data, target)
      if (
        !diff.send.length &&
        !diff.remove.length &&
        !(target === 'github' && needsGithubVerification(data))
      )
        return
      try {
        await this.round(data, target)
      } catch (e) {
        if (this.store.changed(data.revision)) continue
        await this.store.update((s) => {
          s[target].error = reason(e, target)
        })
        return
      }
    }
  }
  private async round(data: Library, target: Target) {
    const { rows, body } = projection(data, target)
    const dest = data[target].destination
    check(dest && (target !== 'github' || dest === boundRepository(data)), '请先核对目标')
    const valid = () => !this.stopped && !this.store.changed(data.revision)
    const { attempts, head } = await this.store.update((s) => {
      check(valid(), '范围已变化')
      const state = s[target]
      state.pending = [...new Set([...state.pending, ...rows.map((e) => e.id)])]
      state.error = undefined
      return state
    })
    let next: string | null | undefined
    if (target === 'github') {
      const git = this.host.gitWorkspaceService
      check(git, 'Git 服务未就绪')
      next = await git.exportMemory({
        branch: branch(data),
        repository: dest,
        body,
        head,
        attempts,
        recordAttempt: () =>
          this.store.update((s) => {
            check(valid() && s.github.destination === dest, '同步目标或范围已变化')
            s.github.attempts = [...new Set([...s.github.attempts, digest(body)])].slice(-64)
          }),
        valid,
      })
      check(
        next === null ? !head && !rows.length : next && /^[a-f0-9]{40}$/.test(next),
        '未核实 GitHub 远端提交，请重试',
      )
    } else {
      check(data.deploy && address(data.deploy) === dest, '请重新核实阅读地址')
      await this.client(data.deploy).publish(data.deploy, data.revision, body, valid)
    }
    await this.store.update((s) => {
      check(s[target].destination === dest, '同步目标发生变化')
      const state = s[target]
      state.head = next ?? undefined
      if (target === 'github') {
        if (next === null) s.github.absentAt = Date.now()
        else delete s.github.absentAt
      }
      state.pending = []
      state.attempts = []
      state.error = undefined
      state.copies = rows.map(({ id, version }) => ({ id, version, at: Date.now() }))
      if (target === 'github') reconcileCleanup(s)
      // A withdrawal and the remaining uploads are separate monotonically ordered snapshots.
      if (target === 'cloudflare' && remaining(s, target).send.length) s.revision++
    })
  }
}
