import { randomBytes } from 'node:crypto'
import {
  address,
  remaining,
  type MemoryRequest,
  type Deployment,
  type Target,
  type Library,
} from '../../shared/personal-memory'
import { CloudError } from '../cloud-services/provider'
import type { CloudService } from '../cloud-services/service'
import type { GitWorkspaceService } from '../git/git-workspace-service'
import { digest } from '../git/memory-branch'
import { MemoryStore, MemoryError, check, projection } from './store'

export type Hosts = {
  cloudService?: Pick<CloudService, 'memoryAccount'>
  gitWorkspaceService: Pick<GitWorkspaceService, 'memoryRepository' | 'exportMemory'> | null
}
export function branch(data: Library) {
  return 'studio-memory-' + data.installation.replaceAll('-', '').slice(0, 16)
}
function reason(e: unknown, target: Target) {
  if (e instanceof CloudError || e instanceof MemoryError) return e.message
  return target === 'github'
    ? '请核对私有仓库、写权限、分支是否被改动及网络后重试'
    : '请检查网络、Cloudflare 权限和服务响应后重试'
}
export class MemorySync {
  private jobs = new Map<string, Promise<void>>()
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
    const task = run()
      .catch(() => {})
      .finally(() => this.jobs.delete(key))
    this.jobs.set(key, task)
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
  sync(only?: Target) {
    for (const target of ['github', 'cloudflare'] as const) {
      if (!only || target === only)
        this.job(target, async () => {
          for (let i = 0; i < 4 && !this.stopped; i++) {
            const data = await this.store.read()
            const diff = remaining(data, target)
            if (!diff.send.length && !diff.remove.length) return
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
        })
    }
  }
  private async round(data: Library, target: Target) {
    const { rows, body } = projection(data, target)
    const dest = data[target].destination
    check(dest, '请先核对目标')
    const valid = () => !this.stopped && !this.store.changed(data.revision)
    const { attempts, head } = await this.store.update((s) => {
      check(valid(), '范围已变化')
      const state = s[target]
      state.pending = [...new Set([...state.pending, ...rows.map((e) => e.id)])]
      state.error = undefined
      if (target === 'github')
        state.attempts = [...new Set([...state.attempts, digest(body)])].slice(-64)
      return state
    })
    let next: string | undefined
    if (target === 'github') {
      const git = this.host.gitWorkspaceService
      check(git, 'Git 服务未就绪')
      next = await git.exportMemory({
        branch: branch(data),
        repository: dest,
        customRepository: data.githubRepository,
        body,
        head,
        attempts,
        valid,
      })
    } else {
      check(data.deploy && address(data.deploy) === dest, '请重新核实阅读地址')
      await this.client(data.deploy).publish(data.deploy, data.revision, body, valid)
    }
    await this.store.update((s) => {
      check(s[target].destination === dest, '同步目标发生变化')
      const state = s[target]
      state.head = next
      state.pending = []
      state.attempts = []
      state.error = undefined
      state.copies = rows.map(({ id, version }) => ({ id, version, at: Date.now() }))
      // A withdrawal and the remaining uploads are separate monotonically ordered snapshots.
      if (target === 'cloudflare' && remaining(s, target).send.length) s.revision++
    })
  }
}
