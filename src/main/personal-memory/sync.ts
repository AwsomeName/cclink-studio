import { bindKnowledge, syncKnowledge } from './knowledge-sync'
import { knowledgePlan } from '../../shared/personal-memory'
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  address,
  githubVerified,
  gitObjectId,
  remaining,
  sameRepository,
  needsGithubVerification,
  projectMemory,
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
import {
  captureAuthorization,
  type CapturedAuthorization,
  type GithubAuthorization,
} from '../git-backup/git-backup-service'
import { memoryBranch, MemoryBranchError } from '../git/memory-branch'
import {
  snapshot,
  RepositoryPreviews,
  retain,
  applyChange,
  prepareRepository,
  previewChange,
  type RepositoryHost,
} from './repository'
import {
  MemoryStore,
  MemoryError,
  check,
  projection,
  boundRepository,
  reconcileCleanup,
} from './store'

export type Hosts = {
  cloudService?: Pick<CloudService, 'memoryAccount'>
  gitBackupService?: RepositoryHost | null
  gitWorkspaceService: Pick<
    GitWorkspaceService,
    'verifyMemoryBranch' | 'memoryRepository' | 'exportMemory' | 'deleteMemoryBranch'
  > | null
}
export function branch(data: Library) {
  return memoryBranch(data.installation)
}
function reason(e: unknown, target: Target) {
  if (e instanceof CloudError || e instanceof MemoryError || e instanceof MemoryBranchError)
    return e.message
  if (
    e instanceof GitBackupError &&
    [
      'ACCOUNT_NOT_CONFIGURED',
      'AUTHENTICATION_FAILED',
      'REPOSITORY_NOT_PRIVATE',
      'INVALID_REPOSITORY',
    ].includes(e.code)
  )
    return e.message.slice(0, 450)
  return target === 'github'
    ? '请核对私有仓库、写权限、分支是否被改动及网络后重试'
    : '请检查网络、Cloudflare 权限和服务响应后重试'
}
export class MemorySync {
  private readonly previews = new RepositoryPreviews()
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
    this.previews.clear()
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
      if (
        data.knowledge.instance &&
        (knowledgePlan(data).remove.length ||
          data.knowledge.copies.some((c) => c.status === 'queued' || c.status === 'running'))
      )
        this.knowledgeJob()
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
  async preview(
    input: Extract<MemoryRequest, { op: 'githubPreview' }>,
    personalRepositories: () => Promise<PersonalRepositories>,
  ) {
    const backup = this.host.gitBackupService
    check(backup, 'GitHub 账号服务未就绪')
    try {
      return await this.previews.issue(
        backup,
        input,
        personalRepositories,
        () => this.store.read(),
        () => !this.stopped && !this.store.changed(input.revision),
      )
    } catch (error) {
      throw new MemoryError(
        error instanceof GitBackupError || error instanceof MemoryError
          ? error.message
          : '请核对私有仓库、写入权限与网络',
      )
    }
  }
  async changeRepository(
    input: Extract<MemoryRequest, { op: 'githubRepo' | 'githubCleanup' }>,
    current: () => boolean,
    personalRepositories: () => Promise<PersonalRepositories>,
  ) {
    // The timer, manual uploads, migration and cleanup all share the same GitHub slot.
    const job = this.job('github', async () => {
      const remote =
        input.op === 'githubCleanup' ? input.action === 'retry' : input.target || input.deleteBranch
      const captured = captureAuthorization(
        remote
          ? () =>
              snapshot(
                this.host.gitBackupService,
                input.op === 'githubRepo' ? input.target?.account : undefined,
              )
          : undefined,
      )
      const data = await this.store.read()
      const valid = () => !this.stopped && current() && !this.store.changed(input.revision)
      check(valid(), '记忆已变化，请重新预览')
      if (input.op === 'githubCleanup') {
        await this.cleanup(input.repository, input.action, valid, captured)
        return
      }
      const personal = input.target ? await personalRepositories() : {}
      const progress = previewChange(data, input, personal)
      this.githubProgress = progress
      let created = false,
        bound = false
      try {
        let authorization: GithubAuthorization | undefined
        let binding: Awaited<ReturnType<typeof prepareRepository>> | undefined
        if (input.target && progress.target) {
          check(this.host.gitWorkspaceService, 'Git 服务未就绪，无法绑定仓库')
          const backup = this.host.gitBackupService
          check(backup, 'GitHub 账号服务未就绪')
          authorization = captured()
          check(authorization, '请核对 GitHub 账号')
          const preview = this.previews.confirm(input, authorization, data.github.identity)
          binding = await prepareRepository(
            backup,
            input.target,
            progress.target,
            preview,
            authorization,
            valid,
            () => {
              created = true
            },
          )
          const { repositoryId } = binding.identity
          check(
            repositoryId !== data.github.identity?.repositoryId &&
              !data.pendingCleanup?.some((p) => p.identity?.repositoryId === repositoryId),
            '目标与原仓库或待清理仓库的身份相同，请重新核对',
          )
          previewChange(data, input, await personalRepositories())
        }
        progress.stage = 2
        await this.store.update(
          (s) => {
            authorization?.assertCurrent()
            check(valid(), '记忆已变化，请重新预览')
            applyChange(s, input, binding)
          },
          () => {
            authorization?.assertCurrent()
            check(!this.stopped && current(), '记忆视图已关闭')
          },
        )
        bound = true
        this.previews.clear()
        if (binding) {
          await this.syncTarget('github', captured)
          const latest = await this.store.read()
          if (latest.github.destination !== binding.repository || !githubVerified(latest)) return
        }
        if (!input.previous || !input.deleteBranch || !current() || this.stopped) return
        progress.stage = 3
        await this.cleanup(input.previous, 'retry', current, captured).catch(() => {})
      } catch (e) {
        const message =
          e instanceof GitBackupError || e instanceof MemoryError
            ? e.message
            : '请核对私有仓库、写入权限与网络'
        throw new MemoryError(
          (created && !bound
            ? '已新建 ' + progress.target + '，尚未绑定。请核对后选择绑定已有私有仓库。'
            : '') + message,
        )
      } finally {
        this.githubProgress = undefined
      }
    })
    check(job, 'GitHub 正在同步，请稍后重试')
    await job
  }
  async inspect(revision: number) {
    const authorization = snapshot(this.host.gitBackupService)
    const data = await this.store.read()
    const { identity, destination } = data.github
    const backup = this.host.gitBackupService
    check(backup && identity && destination && data.revision === revision, '请重新核对仓库与账号')
    try {
      authorization.expectAccount(identity.account, identity.accountId)
      const repo = await backup.assertPrivateRepository(
        'https://github.com/' + destination + '.git',
        undefined,
        identity.account,
        authorization,
      )
      authorization.assertCurrent()
      check(
        !this.store.changed(revision) &&
          sameRepository(repo.fullName, destination) &&
          repo.repositoryId === identity.repositoryId &&
          repo.accountId === identity.accountId &&
          repo.defaultBranch,
        '无法核实原仓库身份或默认分支',
      )
      return { defaultBranch: repo.defaultBranch === branch(data) }
    } catch (e) {
      throw new MemoryError(reason(e, 'github'))
    }
  }
  private async cleanup(
    repository: string,
    action: 'retry' | 'ignore',
    current: () => boolean,
    captured: CapturedAuthorization,
  ) {
    const data = await this.store.read()
    const pending = data.pendingCleanup?.find((item) => item.repository === repository)
    check(pending, '原仓清理目标已变化')
    const valid = () => !this.stopped && current() && !this.store.changed(data.revision)
    check(valid(), '请重新核对原仓库')
    if (action === 'retry') {
      check(
        !sameRepository(repository, boundRepository(data)) &&
          (!data.github.identity ||
            pending.identity?.repositoryId !== data.github.identity.repositoryId),
        '原仓清理目标已变化',
      )
      check(
        !pending.manual && pending.identity,
        '无法核实原迁移范围或授权身份，请在 GitHub 自行核对',
      )
      check(
        !pending.waitingFor || pending.migration?.head || pending.migration?.absentAt,
        '新仓库同步尚未核实，请先重试同步',
      )
      const git = this.host.gitWorkspaceService
      check(git, 'Git 服务未就绪')
      let checkingDestination = false
      try {
        const identity = pending.identity
        const authorization = captured()
        check(authorization, '请核对 GitHub 账号')
        authorization.expectAccount(identity.account, identity.accountId)
        const dest = pending.migration
        if (dest) {
          check(
            githubVerified({ ...data, github: { ...data.github, error: undefined } }) &&
              data.github.origin === 'independent' &&
              sameRepository(dest.repository, boundRepository(data)) &&
              dest.identity.repositoryId === data.github.identity?.repositoryId &&
              dest.identity.accountId === identity.accountId &&
              (dest.head
                ? dest.head === data.github.head
                : dest.absentAt && dest.absentAt === data.github.absentAt),
            '新仓库同步尚未核实，请先重试同步',
          )
        }
        const beforeDelete =
          dest &&
          (async () => {
            checkingDestination = true
            await git.verifyMemoryBranch({
              repository: dest.repository,
              identity: dest.identity,
              authorization,
              branch: branch(data),
              head: dest.head,
              valid,
            })
            checkingDestination = false
            if (data.github.error)
              await this.store.update((s) => {
                check(valid(), '记忆已变化，原分支已保留')
                s.github.error = undefined
                reconcileCleanup(s)
              })
          })
        authorization.assertCurrent()
        check(valid(), '记忆已变化，原分支已保留')
        await git.deleteMemoryBranch({
          repository,
          identity,
          authorization,
          intent: pending.intent,
          repositoryId: identity.repositoryId,
          installation: data.installation,
          branch: branch(data),
          head: pending.head,
          beforeDelete,
          valid,
        })
      } catch (error) {
        const message = reason(error, 'github')
        await this.store.update((s) => {
          const item = s.pendingCleanup?.find((p) => p.repository === repository)
          if (item) item.error = message
          if (checkingDestination && s.revision === data.revision) {
            s.github.error = message
            reconcileCleanup(s)
          }
        })
        throw new MemoryError(message)
      }
    }
    await this.store.update((s) => {
      if (action === 'ignore') retain(s, repository, pending)
      s.pendingCleanup = s.pendingCleanup?.filter((item) => item.repository !== repository)
      if (!s.pendingCleanup?.length) delete s.pendingCleanup
    })
  }
  private knowledgeJob() {
    const cloud = this.host.cloudService
    if (!cloud) return
    return this.job('knowledge', () =>
      syncKnowledge(
        this.store,
        (account, instance) => cloud.memoryAccount(account).knowledge(instance),
        () => !this.stopped,
      ),
    )
  }
  async knowledge(input: Extract<MemoryRequest, { op: 'knowledge' }>, current: () => boolean) {
    check(this.host.cloudService, '请先配置 Cloudflare 连接')
    check(!this.jobs.has('knowledge'), '知识库正在同步')
    await bindKnowledge(this.store, input, () => current() && !this.stopped)
    this.knowledgeJob()
  }
  sync(only?: Target) {
    if (!only) this.knowledgeJob()
    for (const target of ['github', 'cloudflare'] as const) {
      if (!only || target === only) this.job(target, () => this.syncTarget(target))
    }
  }
  private async syncTarget(target: Target, operation?: CapturedAuthorization) {
    const captured =
      operation ??
      captureAuthorization(
        target === 'github' ? () => snapshot(this.host.gitBackupService) : undefined,
      )
    for (let i = 0; i < 4 && !this.stopped; i++) {
      const data = await this.store.read()
      if (target === 'github' && (hasLegacySelection(data) || data.github.origin === 'diary'))
        return
      const diff = remaining(data, target)
      if (
        !diff.send.length &&
        !diff.remove.length &&
        !(target === 'github' && needsGithubVerification(data))
      )
        return
      try {
        await this.round(data, target, captured())
      } catch (e) {
        if (this.store.changed(data.revision)) continue
        await this.store.update((s) => {
          s[target].error = reason(e, target)
        })
        return
      }
    }
  }
  private async round(data: Library, target: Target, authorization?: GithubAuthorization) {
    const { rows, body } = projection(data, target)
    const dest = data[target].destination
    check(dest && (target !== 'github' || dest === boundRepository(data)), '请先核对目标')
    const valid = () =>
      !this.stopped &&
      !this.store.changed(
        data.revision,
        (s) =>
          target === 'cloudflare' &&
          s.cloudflare.destination === dest &&
          isDeepStrictEqual(s.deploy, data.deploy) &&
          isDeepStrictEqual(projectMemory(s, target), projectMemory(data, target)),
      )
    const identity = data.github.identity
    if (target === 'github') {
      check(
        identity && data.github.origin === 'independent',
        '历史仓库已暂停上传，请重新核对并绑定独立私有仓库',
      )
      check(authorization, '请核对 GitHub 账号')
      authorization.expectAccount(identity.account, identity.accountId)
    }
    await this.store.update((s) => {
      check(valid(), '范围已变化')
      const state = s[target]
      state.pending = [...new Set([...state.pending, ...rows.map((e) => e.id)])]
      if (target !== 'github') state.error = undefined
      return state
    })
    let next: string | null | undefined
    if (target === 'github') {
      const git = this.host.gitWorkspaceService
      check(git, 'Git 服务未就绪')
      check(identity && authorization, '请重新核对 GitHub 身份')
      authorization.assertCurrent()
      const head = data.github.retainedHead ?? data.github.head
      next = await git.exportMemory({
        branch: branch(data),
        repository: dest,
        identity,
        authorization,
        repositoryId: identity.repositoryId,
        body,
        head,
        rebind: !!data.github.retainedHead && !data.github.head,
        intent: data.github.intent,
        recordAttempt: (intent) =>
          this.store.update((s) => {
            authorization.assertCurrent()
            check(valid() && s.github.destination === dest, '同步目标或范围已变化')
            // If the prior reply was lost, prepare() just verified the prior outgoing SHA.
            if (intent.previous && intent.previous === s.github.intent?.commit)
              s.github.retainedHead = intent.previous
            if (!intent.previous) delete s.github.retainedHead
            s.github.intent = intent
          }),
        valid,
      })
      check(
        next === null ? !data.github.head && !rows.length : gitObjectId.safeParse(next).success,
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
        delete s.github.intent
        delete s.github.retainedHead
        if (next === null) s.github.absentAt = Date.now()
        else delete s.github.absentAt
      }
      state.pending = []
      state.attempts = []
      state.error = undefined
      state.copies = rows.map(({ id, version, folder }) => ({
        id,
        version,
        folder,
        at: Date.now(),
      }))
      if (target === 'github') reconcileCleanup(s)
      // A withdrawal and the remaining uploads are separate monotonically ordered snapshots.
      if (target === 'cloudflare' && remaining(s, target).send.length) s.revision++
    })
  }
}
