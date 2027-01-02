import { authorizeCloudRequest } from '../agent-core/tools/run-access'
import type { ToolExecutionContext } from '../agent-core/tools/types'
import { MemoryAccount } from '../personal-memory/cloudflare'
import { hostingProvider } from './backend-hosting-provider'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { z } from 'zod'
import {
  bindingSchema,
  deploymentSchema,
  observationSchema,
  pending,
  type CloudAccount,
  type CloudResult,
  type CloudSettingsInput,
  type CloudWorkspaceInput,
  type CloudSnapshot,
  type Review,
  type Deployment,
  type CloudResource,
} from '../../shared/ipc/cloud-services'
import type { CredentialService } from '../credentials/credential-service'
import type { DataAndCloudDeclarativeSettings } from '../../shared/settings-declarative-schema'
import { CloudError, VerificationError, pagesEnvironment, reason } from './provider'
import { workspaceRepo } from './workflow'

const prefix = 'extension:cloudflare:'
const rowSchema = z.strictObject({
  root: z.string(),
  directory: z.string(),
  binding: bindingSchema,
  last: observationSchema.optional(),
  history: z.array(deploymentSchema).max(20),
})
const fileSchema = z.strictObject({ version: z.literal(1), rows: z.array(rowSchema) })
type Row = z.infer<typeof rowSchema>
type Credentials = Pick<
  CredentialService,
  'resolveCredential' | 'listMetadata' | 'setCredential' | 'removeCredential'
>
export type CloudScope = import('../workspace/project-scope').ProjectScope & {
  agent?: { conversation: string; run: string; grant?: ToolExecutionContext }
}
type Ticket = Review & {
  directRun?: string
  directory: string
  root: string
  generation: number
  expires: number
  credentialRevision: string
}
function same(a: CloudResource, b: CloudResource) {
  return a.account === b.account && a.kind === b.kind && a.key === b.key
}
function assertCurrent(scope: CloudScope) {
  if (!scope.current()) throw new CloudError('inactive', '项目已切换，请重新操作')
}

export class CloudService {
  private queue = Promise.resolve()
  private tickets = new Map<string, Ticket>()
  private readonly changeListeners = new Set<(root: string) => void>()
  constructor(
    private file: string,
    private credentials: Credentials,
    private repo = workspaceRepo,
  ) {}

  onDidChange(listener: (root: string) => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(root: string): void {
    for (const listener of this.changeListeners) {
      try {
        listener(root)
      } catch (error) {
        console.warn('[CloudService] 变更监听器异常:', error)
      }
    }
  }
  private async read(): Promise<Row[]> {
    try {
      const rows = fileSchema.parse(JSON.parse(await readFile(this.file, 'utf8'))).rows
      // Older snapshots used the production deployment for every Pages binding.
      for (const row of rows) {
        if (row.binding.kind !== 'Pages') continue
        if (row.last?.pagesEnvironment !== pagesEnvironment(row.binding)) row.last = undefined
      }
      return rows
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new CloudError('storage', '云服务记录无法读取，已停止写入')
    }
  }
  private async persist(rows: Row[], root?: string) {
    const tmp = this.file + '.' + randomUUID()
    try {
      await writeFile(tmp, JSON.stringify(fileSchema.parse({ version: 1, rows })), {
        flag: 'wx',
        mode: 0o600,
      })
      await rename(tmp, this.file)
    } catch {
      await unlink(tmp).catch(() => {})
      throw new CloudError('storage', '云服务记录保存失败，请检查磁盘和权限')
    }
    if (root) this.notifyChanged(root)
  }

  toDeclarativeBindings(): Promise<DataAndCloudDeclarativeSettings['cloudBindings']> {
    const run = this.queue.then(async () => {
      const rows = await this.read()
      return rows.map(({ root, directory, binding }) => ({
        root,
        directory,
        binding: structuredClone(binding),
      }))
    })
    this.queue = run.then(
      () => {},
      () => {},
    )
    return run
  }

  applyDeclarativeBindings(
    next: DataAndCloudDeclarativeSettings['cloudBindings'],
  ): Promise<boolean> {
    const run = this.queue.then(async () => {
      const rows = await this.read()
      const currentDeclarative = rows.map(({ root, directory, binding }) => ({
        root,
        directory,
        binding,
      }))
      if (JSON.stringify(currentDeclarative) === JSON.stringify(next)) {
        return false
      }
      const existingById = new Map(rows.map((row) => [row.binding.id, row]))
      const seenIds = new Set<string>()
      for (const item of next) {
        if (seenIds.has(item.binding.id)) {
          throw new CloudError('duplicate', `云服务绑定 ID "${item.binding.id}" 重复`)
        }
        seenIds.add(item.binding.id)
      }

      for (const oldRow of rows) {
        if (!seenIds.has(oldRow.binding.id)) {
          if (pending(oldRow.history[0])) {
            throw new CloudError(
              'pending',
              `云服务 "${oldRow.binding.alias}" 存在未决部署，请先核验原部署后再解除绑定`,
            )
          }
          for (const [key, ticket] of this.tickets) {
            if (ticket.binding.id === oldRow.binding.id) this.tickets.delete(key)
          }
        }
      }

      const nextRows: Row[] = next.map((entry) => {
        const existing = existingById.get(entry.binding.id)
        if (!existing) {
          throw new CloudError('invalid', '新增云服务绑定必须在项目云服务界面完成')
        }
        const envChanged = existing.binding.environment !== entry.binding.environment
        return {
          root: existing.root,
          directory: existing.directory,
          binding: structuredClone(entry.binding),
          last:
            entry.binding.kind === 'Pages' && envChanged
              ? undefined
              : structuredClone(existing.last),
          history: structuredClone(existing.history),
        }
      })

      await this.persist(nextRows)
      return true
    })
    this.queue = run.then(
      () => {},
      () => {},
    )
    return run
  }
  private transact(fn: (rows: Row[]) => Promise<CloudSnapshot>): Promise<CloudResult> {
    const run = this.queue.then(async () => fn(await this.read()))
    this.queue = run.then(
      () => {},
      () => {},
    )
    return run.then(
      (value) => ({ ok: true as const, value }),
      (e) => ({
        ok: false as const,
        code: e instanceof CloudError ? e.code : 'invalid',
        error: reason(e),
        ...(e instanceof VerificationError ? { checks: e.checks } : {}),
      }),
    )
  }
  private accounts(rows: Row[]): CloudAccount[] {
    const ids = new Set(rows.map((row) => row.binding.account))
    for (const { id } of this.credentials.listMetadata())
      if (id.startsWith(prefix)) ids.add(id.slice(prefix.length))
    return [...ids].map((account) => {
      const fields = this.credentials.resolveCredential(prefix + account)
      return {
        account,
        alias: fields?.alias ?? account,
        verified: fields?.verified,
        configured: !!fields?.token,
        access: fields?.access?.split(',') ?? [],
        projects: new Set(rows.filter((r) => r.binding.account === account).map((r) => r.root))
          .size,
      }
    })
  }
  private token(account: string) {
    const fields = this.credentials.resolveCredential(prefix + account)
    if (!fields?.verified || !fields.token)
      throw new CloudError('disconnected', '请在 Studio 设置中验证 Cloudflare 连接')
    return fields.token
  }
  // Main-only client. Neither API tokens nor arbitrary URLs cross IPC.
  memoryAccount(account: string) {
    return new MemoryAccount(account, () => this.token(account))
  }
  private readonly provider = hostingProvider('cloudflare')
  private githubToken() {
    const token = this.credentials.resolveCredential('git:github')?.token
    if (!token)
      throw new CloudError(
        'github',
        '请先在「Git 备份」中配置 GitHub，部署需目标仓库 Actions 写入和内容读取权限',
      )
    return token
  }
  private revision(account: string) {
    return JSON.stringify(
      this.credentials
        .listMetadata()
        .filter((m) => [prefix + account, 'git:github'].includes(m.id))
        .map((m) => [m.id, m.updatedAt]),
    )
  }
  settings(input: CloudSettingsInput) {
    return this.transact(async (rows) => {
      const warnings: string[] = []
      let checks: CloudSnapshot['checks']
      if (input.action === 'save') {
        const id = prefix + input.account
        const old = this.credentials.resolveCredential(id)
        const token = input.token ?? old?.token
        if (!token || (!input.verify && old?.verified))
          throw new CloudError('token', '请填写 Token，更换已验证的密钥须先验证')
        const fields: Record<string, string> = { alias: input.alias, token }
        if (input.verify) {
          const check = await this.provider.verify(input.account, token)
          checks = check.checks
          fields.verified = new Date(checks?.checkedAt ?? Date.now()).toISOString()
          fields.access = check.access.join(',')
          warnings.push(...check.warnings)
        }
        await this.credentials.setCredential({ id, kind: 'token', fields })
        this.tickets.clear()
      } else if (input.action === 'disconnect') {
        await this.credentials.removeCredential(prefix + input.account)
        this.tickets.clear()
      }
      return { accounts: this.accounts(rows), items: [], warnings, ...(checks ? { checks } : {}) }
    })
  }
  async workspace(scope: CloudScope, input: CloudWorkspaceInput): Promise<CloudResult> {
    if (scope.agent && !authorizeCloudRequest(scope.agent, input, scope.root))
      return { ok: false, code: 'permission', error: '缺少本轮云服务操作授权' }
    if (input.action === 'proposal' || input.action === 'cancel') {
      const value: CloudSnapshot = { items: [], accounts: [] }
      for (const [key, t] of this.tickets) {
        if (t.expires <= Date.now()) {
          this.tickets.delete(key)
          continue
        }
        if (
          t.root !== scope.root ||
          t.generation !== scope.generation ||
          t.directory !== scope.directory ||
          !scope.current()
        )
          continue
        if (input.action === 'cancel') {
          if (key === input.ticket) this.tickets.delete(key)
        } else if (
          !t.directRun &&
          t.proposedBy === input.conversation &&
          t.proposedRun === input.run &&
          this.revision(t.binding.account) === t.credentialRevision
        ) {
          const { ticket, sha, binding, version, rollback, proposedBy, proposedRun } = t
          value.review = { ticket, sha, binding, version, rollback, proposedBy, proposedRun }
        }
      }
      return { ok: true, value }
    }
    return this.transact(async (rows) => {
      assertCurrent(scope)
      const { root, generation, directory } = scope
      if (rows.some((r) => r.root === root && r.directory !== directory))
        throw new CloudError('directory', '原项目目录已被替换，已暂停读取和部署，请恢复原目录。')
      const view = (extra: Partial<CloudSnapshot> = {}): CloudSnapshot => {
        assertCurrent(scope)
        return {
          accounts: this.accounts(rows.filter((r) => r.root === root)),
          items: rows
            .filter((r) => r.root === root)
            .map(({ binding, last, history }) => ({
              ...binding,
              platform: this.provider.descriptor.platform,
              last,
              history,
            })),
          ...extra,
        }
      }
      if (input.action === 'list') return view()
      if (input.action === 'discover') {
        const { resources, warnings } = await this.provider.discover(
          input.account,
          this.token(input.account),
        )
        return view({ resources, warnings })
      }
      if (input.action === 'bind' || input.action === 'pipeline') {
        const target = input.target
        const token = this.token(target.account)
        if (
          rows.some(
            (r) =>
              same(r.binding, target) &&
              (r.root === root || r.binding.environment !== target.environment || target.pipeline),
          )
        )
          throw new CloudError(
            'duplicate',
            '资源已关联，或与已有环境冲突。跨项目只能按原环境只读引用。',
          )
        const repository =
          target.pipeline || input.action === 'pipeline' ? await this.repo(root) : undefined
        if (repository) {
          const { pipeline } = await this.provider.matchRelease(
            repository,
            this.githubToken(),
            target,
          )
          if (input.action === 'pipeline') return view({ pipeline })
        }
        const { observation: last } = await this.provider.inspect(target, token)
        await scope.checkOrigin()
        assertCurrent(scope)
        rows.push({ root, directory, binding: { ...target, id: randomUUID() }, last, history: [] })
        await this.persist(rows, root)
        return view()
      }
      const ticket = input.action === 'deploy' ? this.tickets.get(input.ticket) : undefined
      if (input.action === 'deploy') this.tickets.delete(input.ticket)
      const id = input.action === 'deploy' ? ticket?.binding.id : input.id
      const row = rows.find((r) => r.root === root && r.binding.id === id)
      if (!row) throw new CloudError('stale', '关联或部署确认已失效，请重新选择服务')
      const b = row.binding
      const op = row.history[0]
      if (input.action === 'logs' || input.action === 'usage') {
        const token = this.token(b.account)
        const metrics = await this.provider.observe(b, token, input.action, () =>
          assertCurrent(scope),
        )
        if (this.token(b.account) !== token)
          throw new CloudError('disconnected', '连接已更换，请刷新')
        return view({ metrics })
      }
      if (input.action === 'unbind') {
        if (pending(op)) throw new CloudError('pending', '请先核验原部署')
        for (const [key, t] of this.tickets) if (t.binding.id === b.id) this.tickets.delete(key)
        rows.splice(rows.indexOf(row), 1)
        await this.persist(rows, root)
        return view()
      }
      const token = this.token(b.account)
      if (input.action === 'versions') {
        if (b.kind !== 'Worker') throw new CloudError('kind', '仅 Worker 支持回滚')
        const inspection = await this.provider.inspect(b, token)
        row.last = inspection.observation
        return view({ versions: inspection.versions })
      }
      if (input.action === 'status') {
        const warnings: string[] = []
        const inspection = await this.provider.inspect(b, token, op)
        row.last = inspection.observation
        if (b.pipeline && pending(op)) {
          try {
            await this.provider.follow(this.githubToken(), b.pipeline, op, inspection)
          } catch (e) {
            warnings.push(reason(e))
          }
        }
        await scope.checkOrigin()
        assertCurrent(scope)
        await this.persist(rows, root)
        return view({ warnings })
      }
      if (
        !b.pipeline ||
        b.kind !== 'Worker' ||
        rows.some((r) => same(b, r.binding) && pending(r.history[0]))
      )
        throw new CloudError('blocked', '服务仅查看或已有未决部署，请先核验')
      const revision = this.revision(b.account)
      const repository = await this.repo(root)
      const githubToken = this.githubToken()
      const { sha, supportsRollback } = await this.provider.matchRelease(repository, githubToken, b)
      const { observation: live, versions } = await this.provider.inspect(b, token)
      if (!live.version || live.traffic !== 100)
        throw new CloudError('traffic', '需确认当前 Worker 有唯一的 100% 流量版本')
      const version = live.version
      const rollback = input.action === 'review' ? input.rollback : ticket?.rollback
      if (rollback && !supportsRollback)
        throw new CloudError('unsupported', '请先按新版工作流样例接入 rollback 输入和回滚步骤')
      if (rollback && !versions.some((v) => v.version === rollback))
        throw new CloudError('version', '请选择该 Worker 当前可核对的历史全量版本')
      assertCurrent(scope)
      const now = Date.now()
      for (const [key, t] of this.tickets)
        if (
          t.expires <= now ||
          (input.action === 'review' && !scope.agent && !t.proposedBy && t.binding.id === id)
        )
          this.tickets.delete(key)
      if (input.action === 'review') {
        const review = {
          ticket: randomUUID(),
          binding: b,
          sha,
          version,
          rollback,
          proposedBy: scope.agent?.conversation,
          proposedRun: scope.agent?.run,
        }
        if (scope.agent && !scope.agent.grant)
          for (const [k, t] of this.tickets)
            if (!t.directRun && t.proposedBy === scope.agent.conversation) this.tickets.delete(k)
        this.tickets.set(review.ticket, {
          ...review,
          directRun: scope.agent?.grant?.agentRunId ?? undefined,
          directory,
          root,
          generation,
          expires: now + 300000,
          credentialRevision: revision,
        })
        row.last = live
        return view({ review })
      }
      const valid = () =>
        ticket &&
        ticket.directRun === (scope.agent?.grant?.agentRunId ?? undefined) &&
        (!ticket.directRun || ticket.proposedBy === scope.agent?.conversation) &&
        ticket.root === root &&
        ticket.directory === directory &&
        ticket.generation === generation &&
        ticket.expires > Date.now() &&
        ticket.sha === sha &&
        ticket.version === version &&
        ticket.credentialRevision === this.revision(b.account)
      if (!valid()) throw new CloudError('drift', '项目、密钥或版本已变化，请重新审查')
      for (const [key, t] of this.tickets) if (t.binding.id === id) this.tickets.delete(key)
      const operation: Deployment = {
        operation: randomUUID(),
        sha,
        rollback,
        phase: 'unknown',
        started: now,
      }
      row.history = [operation, ...row.history].slice(0, 20)
      // Journal before sending. A lost response must never cause a second POST.
      await this.persist(rows, root)
      try {
        await scope.checkOrigin()
        assertCurrent(scope)
        if (!valid()) throw new CloudError('expired', '审查已失效')
      } catch (e) {
        operation.phase = 'failed'
        operation.result = '未提交'
        await this.persist(rows, root)
        throw e
      }
      const warnings: string[] = []
      try {
        operation.run = await this.provider.dispatch(githubToken, b.pipeline, operation, version)
        operation.phase = 'queued'
      } catch (e) {
        if (
          e instanceof CloudError &&
          ['http-401', 'http-403', 'http-404', 'http-422', 'http-429'].includes(e.code)
        ) {
          operation.phase = 'failed'
          operation.result = e.code
        }
        warnings.push(reason(e))
      }
      await this.persist(rows, root)
      return view({ warnings })
    })
  }
}
