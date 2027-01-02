import { MODAL_HOST } from '../../shared/modal-compute'
import { KAGGLE_HOST } from '../../shared/kaggle-compute'
import { COLAB_HOST } from '../../shared/colab-compute'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import {
  isLanAddress,
  LOCAL_HOST_ID,
  MAX_HOSTS,
  type CodexHostPolicy,
  type HostProbeResult,
  type HostsSnapshot,
  type SetupPasswordlessResult,
  type SshConfigScan,
  type SshHost,
} from '../../shared/hosts'
import {
  hostAddressSchema,
  hostAliasSchema,
  hostLinksSchema,
  hostNameSchema,
  hostNoteSchema,
  hostPortSchema,
  hostUserSchema,
  type CreateHostInput,
  type HostFocus,
  type ProbeHostInput,
  type SetCodexHostFlagInput,
  type SetHostFlagInput,
  type SetupPasswordlessInput,
  type UpdateHostInput,
} from '../../shared/ipc/hosts'
import type { CredentialService } from '../credentials/credential-service'
import {
  codexHostPolicySchema,
  type RemoteAndHostsDeclarativeSettings,
} from '../../shared/settings-declarative-schema'
import type { HostAgentExposure, ProductionHosts } from './host-agent-exposure'
import { parseSshConfig, type SshConfig } from './ssh-config-parser'

const recordSchema = z
  .object({
    id: z.uuid(),
    name: hostNameSchema,
    source: z.enum(['manual', 'ssh-config']),
    alias: hostAliasSchema.optional(),
    address: hostAddressSchema,
    port: hostPortSchema,
    user: hostUserSchema.optional(),
    auth: z.enum(['key', 'password']),
    lan: z.boolean(),
    production: z.boolean(),
    allowAi: z.boolean(),
    note: hostNoteSchema,
    links: hostLinksSchema,
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict()
const fileSchema = z.object({
  version: z.literal(1),
  hosts: z.array(recordSchema).max(MAX_HOSTS),
  revoked: z.record(z.uuid(), z.array(z.string().min(1).max(512))).default({}),
  codexHostPolicies: z.record(z.uuid(), codexHostPolicySchema).optional(),
})
type HostRecord = z.infer<typeof recordSchema>

export interface HostTerminalLaunch {
  command: string
  args: string[]
  env: Record<string, string>
  /** Shown in the terminal before connecting. Never contains a password. */
  notice?: string
}

export const hostCredentialId = (hostId: string): string => `ssh-host:${hostId}`

type Credentials = Pick<
  CredentialService,
  'getStatus' | 'resolveCredential' | 'setCredential' | 'removeCredential'
>

export interface HostCommandResult {
  ok: boolean
  stderr: string
  timedOut?: boolean
}

export type HostCommandRunner = (
  file: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number },
) => Promise<HostCommandResult>

export interface HostServiceOptions {
  directory: string
  credentials: () => Credentials | null
  sshConfigPath?: string
  sshDir?: string
  now?: () => number
  findExecutable?: (name: string) => string | null
  probeAddress?: (address: string, port: number) => Promise<HostProbeResult>
  probeAlias?: (ssh: string, alias: string) => Promise<HostProbeResult>
  runCommand?: HostCommandRunner
  /** Read-only projection of paired CodexHost machines (never tokens). */
  codexHostMachines?: () => Array<{ id: string; name: string; originKind?: string }>
  onAccessChanged?: (machineId: string, conversationId?: string) => void
  modal?: () => boolean
  kaggle?: () => boolean
  colab?: () => boolean
  /** Read-only lookup of the currently active Android serial for focus context hints. */
  activeAndroidSerial?: () => string | null
}

/**
 * Single owner of `userData/hosts/hosts.json`: how this computer reaches SSH hosts, and whether
 * a host is handed to AI or marked as production. Passwords live in CredentialService. CodexHost
 * and CCLink devices are only referenced by id; their state stays with their own services.
 */
export class HostService implements HostAgentExposure {
  private hosts: HostRecord[] = []
  private codexHostPolicies: Record<string, CodexHostPolicy> = Object.create(null)
  private revoked: Record<string, string[]> = {}
  private failure: string | null = null
  private loaded = false
  private tail: Promise<unknown> = Promise.resolve()
  private focused: HostFocus = null
  private config: { at: number; value: SshConfig | null } | null = null
  private readonly now: () => number
  private readonly find: (name: string) => string | null
  private readonly changeListeners = new Set<() => void>()

  constructor(private readonly options: HostServiceOptions) {
    this.now = options.now ?? Date.now
    this.find = options.findExecutable ?? findExecutable
  }

  onDidChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(): void {
    for (const listener of this.changeListeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[HostService] 变更监听器异常:', error)
      }
    }
  }

  private get file(): string {
    return join(this.options.directory, 'hosts.json')
  }

  private get configPath(): string {
    return this.options.sshConfigPath ?? join(homedir(), '.ssh', 'config')
  }

  private get sshDir(): string {
    return this.options.sshDir ?? join(homedir(), '.ssh')
  }

  async load(): Promise<void> {
    try {
      const parsed = fileSchema.parse(JSON.parse(await readFile(this.file, 'utf8')))
      this.revoked = parsed.revoked
      this.hosts = parsed.hosts
      this.codexHostPolicies = Object.assign(Object.create(null), parsed.codexHostPolicies ?? {})
      this.failure = null
    } catch (error) {
      this.hosts = []
      this.codexHostPolicies = Object.create(null)
      // Keep an unreadable file untouched, and refuse writes that would replace it.
      this.failure =
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? null
          : '主机列表文件无法读取，原文件已保留：' + this.file
      if (this.failure) console.warn('[Hosts]', this.failure, String(error))
    }
    this.loaded = true
  }

  private assertReady(): void {
    if (!this.loaded) throw new Error('主机服务尚未就绪')
    if (this.failure) throw new Error(this.failure)
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const job = this.tail.then(fn, fn)
    this.tail = job.catch(() => {})
    return job
  }

  private async persist(
    hosts: HostRecord[],
    codexHostPolicies: Record<string, CodexHostPolicy> = this.codexHostPolicies,
    notify = true,
    revoked = this.revoked,
  ): Promise<void> {
    const cleanPolicies: Record<string, CodexHostPolicy> = {}
    for (const [machineId, policy] of Object.entries(codexHostPolicies)) {
      if (policy.blockAi || policy.production || policy.note) {
        cleanPolicies[machineId] = {
          blockAi: Boolean(policy.blockAi),
          production: Boolean(policy.production),
          ...(policy.note ? { note: policy.note } : {}),
        }
      }
    }
    const payload = {
      version: 1 as const,
      revoked,
      hosts,
      ...(Object.keys(cleanPolicies).length ? { codexHostPolicies: cleanPolicies } : {}),
    }
    fileSchema.parse(payload)
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, JSON.stringify(payload, null, 2), { mode: 0o600 })
      await rename(temp, this.file)
    } catch (error) {
      await rm(temp, { force: true })
      throw error
    }
    const targets = new Set([
      ...Object.keys(cleanPolicies),
      ...Object.keys(this.codexHostPolicies),
      ...this.hosts.flatMap((h) => h.links.codexhost ?? []),
      ...hosts.flatMap((h) => h.links.codexhost ?? []),
    ])
    const previous = new Map(
      [...targets].map((id) => [id, JSON.stringify(this.getCodexHostPolicy(id))]),
    )
    this.revoked = revoked
    this.hosts = hosts
    this.codexHostPolicies = Object.assign(Object.create(null), cleanPolicies)
    for (const id of targets) {
      if (previous.get(id) !== JSON.stringify(this.getCodexHostPolicy(id)))
        this.options.onAccessChanged?.(id)
    }
    if (notify) this.notifyChanged()
  }

  toDeclarativeSshHosts(): RemoteAndHostsDeclarativeSettings['sshHosts'] {
    this.assertReady()
    return this.hosts.map((host) => {
      const hasPassword = host.auth === 'password' && this.password(host.id) !== undefined
      return {
        id: host.id,
        name: host.name,
        source: host.source,
        ...(host.alias !== undefined ? { alias: host.alias } : {}),
        address: host.address,
        port: host.port,
        ...(host.user !== undefined ? { user: host.user } : {}),
        auth: host.auth,
        credentialId: hasPassword ? hostCredentialId(host.id) : null,
        lan: host.lan,
        production: this.isProduction(host),
        allowAi: host.allowAi,
        note: host.note,
        links: { ...host.links },
      }
    })
  }

  applyDeclarativeState(input: {
    sshHosts: RemoteAndHostsDeclarativeSettings['sshHosts']
    codexHostPolicies: Record<string, CodexHostPolicy>
  }): Promise<boolean> {
    return this.serial(async () => {
      this.assertReady()
      if (input.sshHosts.length > MAX_HOSTS) {
        throw new Error('主机数量已达上限')
      }
      const seenIds = new Set<string>()
      const seenNames = new Set<string>()
      const existingById = new Map(this.hosts.map((host) => [host.id, host]))
      const timestamp = this.now()

      const nextHosts: HostRecord[] = input.sshHosts.map((item) => {
        if (seenIds.has(item.id)) throw new Error(`SSH 主机 ID "${item.id}" 重复`)
        seenIds.add(item.id)
        if (seenNames.has(item.name)) throw new Error(`已有同名主机：${item.name}`)
        seenNames.add(item.name)
        const existing = existingById.get(item.id)
        const record: HostRecord = {
          id: item.id,
          name: item.name,
          source: existing?.source ?? item.source,
          ...(item.alias !== undefined ? { alias: item.alias } : {}),
          address: item.address,
          port: item.port,
          ...(item.user !== undefined ? { user: item.user } : {}),
          auth: item.auth,
          lan: item.lan,
          production: item.production,
          allowAi: item.allowAi,
          note: item.note,
          links: { ...item.links },
          createdAt: existing?.createdAt ?? timestamp,
          updatedAt: existing?.updatedAt ?? timestamp,
        }
        if (existing) {
          const { updatedAt: _oldUp, ...oldRest } = existing
          const { updatedAt: _newUp, ...newRest } = record
          if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) {
            record.updatedAt = timestamp
          }
        }
        return record
      })

      const currentSshSnapshot = this.toDeclarativeSshHosts()
      const currentPoliciesSnapshot: Record<string, CodexHostPolicy> = {}
      for (const machineId of Object.keys(input.codexHostPolicies)) {
        const current = this.getCodexHostPolicy(machineId)
        const next = input.codexHostPolicies[machineId]
        if ((current.blockAi && !next.blockAi) || (current.production && !next.production))
          throw Error('主机保护已变化，请刷新设置')
        currentPoliciesSnapshot[machineId] = current
      }
      if (
        JSON.stringify(currentSshSnapshot) === JSON.stringify(input.sshHosts) &&
        JSON.stringify(currentPoliciesSnapshot) === JSON.stringify(input.codexHostPolicies)
      ) {
        return false
      }

      const nextIds = new Set(nextHosts.map((host) => host.id))
      for (const oldHost of this.hosts) {
        const replacement = nextHosts.find((host) => host.id === oldHost.id)
        if (
          !nextIds.has(oldHost.id) ||
          (oldHost.auth === 'password' && replacement?.auth === 'key')
        ) {
          await this.removePassword(oldHost.id)
        }
      }

      const mergedPolicies: Record<string, CodexHostPolicy> = {
        ...this.codexHostPolicies,
        ...input.codexHostPolicies,
      }
      await this.persist(nextHosts, mergedPolicies, false)
      return true
    })
  }

  private require(id: string): HostRecord {
    const host = this.hosts.find((item) => item.id === id)
    if (!host) throw new Error('主机不存在或已移除')
    return host
  }

  private password(id: string): string | undefined {
    try {
      return this.options.credentials()?.resolveCredential(hostCredentialId(id))?.password
    } catch {
      return undefined
    }
  }

  private writableCredentials(): Credentials {
    const service = this.options.credentials()
    if (!service || service.getStatus().status !== 'ready')
      throw new Error('本地凭证文件不可用，未保存主机密码。请在设置中检查凭证状态')
    return service
  }

  private async savePassword(id: string, password: string): Promise<void> {
    await this.writableCredentials().setCredential({
      id: hostCredentialId(id),
      kind: 'basic',
      fields: { password },
    })
  }

  private async removePassword(id: string): Promise<void> {
    if (this.password(id) === undefined) {
      // Unreadable is not the same as absent: never leave an orphaned password behind.
      const status = this.options.credentials()?.getStatus().status
      if (status !== 'ready') throw new Error('本地凭证文件不可用，无法清理这台主机的密码')
      return
    }
    await this.writableCredentials().removeCredential(hostCredentialId(id))
  }

  private variable(host: HostRecord): string {
    const base = (item: HostRecord): string =>
      item.name
        .normalize('NFKD')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48)
    const name = base(host)
    const suffix = host.id.slice(0, 8).toUpperCase()
    const unique =
      /^[\x20-\x7e]*$/.test(host.name) &&
      name &&
      !this.hosts.some((item) => item.id !== host.id && base(item) === name)
    return `CCLINK_HOST_${unique ? name : name ? `${name}_${suffix}` : suffix}_PASSWORD`
  }

  /** ssh arguments. A config alias keeps its own user, port, identity and jump host. */
  private sshArgs(host: HostRecord): string[] {
    return [
      ...(host.lan ? ['-o', 'StrictHostKeyChecking=accept-new'] : []),
      ...(host.alias
        ? [host.alias]
        : [
            ...(host.port === 22 ? [] : ['-p', String(host.port)]),
            host.user ? `${host.user}@${host.address}` : host.address,
          ]),
    ]
  }

  private command(host: HostRecord): string {
    const ssh = ['ssh', ...this.sshArgs(host)].join(' ')
    return host.auth === 'password' && this.password(host.id) !== undefined
      ? `SSHPASS="$${this.variable(host)}" sshpass -e ${ssh}`
      : ssh
  }

  /** One machine, one mark: production set on the linked CodexHost also covers its SSH channel. */
  private isProduction(host: Pick<HostRecord, 'production' | 'links'>): boolean {
    const machineId = host.links.codexhost
    return host.production || !!(machineId && this.codexHostPolicies[machineId]?.production)
  }

  /** Policies after the user lifted the shared mark from this host. */
  private withoutProduction(host: HostRecord): Record<string, CodexHostPolicy> {
    const machineId = host.links.codexhost
    const policy = machineId ? this.codexHostPolicies[machineId] : undefined
    return machineId && policy
      ? { ...this.codexHostPolicies, [machineId]: { ...policy, production: false } }
      : this.codexHostPolicies
  }

  private project(host: HostRecord): SshHost {
    const { updatedAt: _updatedAt, ...facts } = host
    const hasPassword = this.password(host.id) !== undefined
    return {
      ...facts,
      production: this.isProduction(host),
      links: { ...host.links },
      hasPassword,
      ...(hasPassword ? { passwordVariable: this.variable(host) } : {}),
      command: this.command(host),
    }
  }

  list(): HostsSnapshot {
    this.assertReady()
    const ids = new Set([
      ...Object.keys(this.codexHostPolicies),
      ...this.hosts.flatMap((host) => host.links.codexhost ?? []),
    ])
    return {
      ...(this.options.modal?.() ? { modal: true } : {}),
      ...(this.options.kaggle?.() ? { kaggle: true } : {}),
      ...(this.options.colab?.() ? { colab: true } : {}),
      hosts: this.hosts.map((host) => this.project(host)),
      sshpass: { available: this.find('sshpass') !== null },
      codexHostPolicies: Object.fromEntries(
        [...ids].map((id) => [id, this.getCodexHostPolicy(id)]),
      ),
    }
  }

  getCodexHostPolicy(machineId: string): CodexHostPolicy {
    const stored = this.codexHostPolicies[machineId]
    const linked = this.hosts.filter((host) => host.links.codexhost === machineId)
    const note = stored?.note || linked.find((host) => host.note)?.note
    return {
      blockAi: Boolean(stored?.blockAi),
      production: Boolean(stored?.production || linked.some((host) => host.production)),
      ...(note ? { note } : {}),
    }
  }

  isCodexHostRevoked(machineId: string, conversationId: string): boolean {
    this.assertReady()
    return !!this.revoked[machineId]?.includes(conversationId)
  }

  revokeCodexHost(machineId: string, conversationId: string): Promise<void> {
    return this.serial(async () => {
      if (!this.isCodexHostRevoked(machineId, conversationId)) {
        const ids = [...(this.revoked[machineId] ?? []), conversationId]
        await this.persist(this.hosts, this.codexHostPolicies, false, {
          ...this.revoked,
          [machineId]: ids,
        })
      }
      this.options.onAccessChanged?.(machineId, conversationId)
    })
  }

  linkedAliasesForCodexHost(machineId: string): string[] {
    return this.hosts
      .filter((host) => host.links.codexhost === machineId)
      .flatMap((host) =>
        host.alias && host.alias !== host.name ? [host.name, host.alias] : [host.name],
      )
  }

  setCodexHostFlag(input: SetCodexHostFlagInput): Promise<CodexHostPolicy> {
    return this.serial(async () => {
      this.assertReady()
      const current = this.codexHostPolicies[input.machineId] ?? {
        blockAi: false,
        production: false,
      }
      const next: CodexHostPolicy =
        input.flag === 'note'
          ? { ...current, ...(input.value ? { note: input.value } : { note: undefined }) }
          : { ...current, [input.flag]: input.value }
      const nextPolicies = { ...this.codexHostPolicies, [input.machineId]: next }
      await this.persist(this.hosts, nextPolicies)
      return this.getCodexHostPolicy(input.machineId)
    })
  }

  removeCodexHostPolicy(machineId: string): Promise<void> {
    return this.serial(async () => {
      if (!this.loaded || this.failure || !(machineId in this.codexHostPolicies)) return
      const nextPolicies = { ...this.codexHostPolicies }
      delete nextPolicies[machineId]
      // Unpairing CodexHost must not silently lift production protection from the SSH channel.
      const hosts = this.hosts.map((host) =>
        host.links.codexhost === machineId && this.isProduction(host)
          ? { ...host, production: true }
          : host,
      )
      await this.persist(hosts, nextPolicies)
    })
  }

  create(input: CreateHostInput): Promise<SshHost> {
    return this.serial(async () => {
      this.assertReady()
      this.assertName(input.name)
      const { password, ...facts } = input
      const at = this.now()
      const host: HostRecord = {
        ...facts,
        id: randomUUID(),
        source: 'manual',
        // All newly created hosts start closed to AI; the user explicitly confirms in Hosts overview.
        allowAi: false,
        createdAt: at,
        updatedAt: at,
      }
      if (host.auth === 'password' && password) await this.savePassword(host.id, password)
      try {
        await this.persist([...this.hosts, host])
      } catch (error) {
        await this.removePassword(host.id).catch(() => {})
        throw error
      }
      return this.project(host)
    })
  }

  update(input: UpdateHostInput): Promise<SshHost> {
    return this.serial(async () => {
      this.assertReady()
      const current = this.require(input.id)
      this.assertName(input.name, input.id)
      const { password, id: _id, ...facts } = input
      // An imported host is defined by ~/.ssh/config, which Studio never edits.
      const target = current.alias
        ? { address: current.address, port: current.port, user: current.user }
        : { address: facts.address, port: facts.port, user: facts.user }
      const next: HostRecord = { ...current, ...facts, ...target, updatedAt: this.now() }
      // The earlier hand-over covered another machine. Always require re-confirmation when the address changes.
      if (target.address !== current.address) next.allowAi = false
      // The form showed the shared mark. Clearing it there clears it for the whole machine.
      const cleared =
        next.links.codexhost === current.links.codexhost &&
        this.isProduction(current) &&
        !next.production
      await this.persist(
        this.hosts.map((host) => (host.id === next.id ? next : host)),
        cleared ? this.withoutProduction(next) : this.codexHostPolicies,
      )
      if (next.auth === 'key' || password === null) await this.removePassword(next.id)
      else if (password) await this.savePassword(next.id, password)
      return this.project(next)
    })
  }

  remove(id: string): Promise<void> {
    return this.serial(async () => {
      this.assertReady()
      this.require(id)
      await this.removePassword(id)
      await this.persist(this.hosts.filter((host) => host.id !== id))
    })
  }

  setFlag(input: SetHostFlagInput): Promise<SshHost> {
    return this.serial(async () => {
      this.assertReady()
      const current = this.require(input.id)
      if (input.flag === 'allowAi' && input.value && !input.riskAccepted)
        throw new Error('交给 AI 前需要先确认风险')
      const next = { ...current, [input.flag]: input.value, updatedAt: this.now() }
      await this.persist(
        this.hosts.map((host) => (host.id === next.id ? next : host)),
        input.flag === 'production' && !input.value
          ? this.withoutProduction(next)
          : this.codexHostPolicies,
      )
      return this.project(next)
    })
  }

  private assertName(name: string, except?: string): void {
    if (this.hosts.some((host) => host.id !== except && host.name === name))
      throw new Error('已有同名主机：' + name)
    if (!except && this.hosts.length >= MAX_HOSTS) throw new Error('主机数量已达上限')
  }

  async scanSshConfig(): Promise<SshConfigScan> {
    this.assertReady()
    let text: string
    try {
      text = await readFile(this.configPath, 'utf8')
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      return { state: missing ? 'missing' : 'unreadable', candidates: [], warnings: [] }
    }
    const config = parseSshConfig(text)
    const imported = new Set(this.hosts.flatMap((host) => host.alias ?? []))
    const warnings = [...config.warnings]
    const candidates = config.hosts.flatMap(({ alias, address, port, user }) => {
      if (
        !hostAliasSchema.safeParse(alias).success ||
        !hostAddressSchema.safeParse(address).success ||
        (user !== undefined && !hostUserSchema.safeParse(user).success)
      ) {
        warnings.push(`${alias.slice(0, 80)} 的地址或用户名格式不支持，已跳过`)
        return []
      }
      return [
        {
          alias,
          address,
          port,
          ...(user ? { user } : {}),
          lan: isLanAddress(address),
          imported: imported.has(alias),
        },
      ]
    })
    return { state: 'ready', candidates, warnings: warnings.slice(0, 20) }
  }

  importSshConfig(aliases: string[]): Promise<SshHost[]> {
    return this.serial(async () => {
      const { candidates } = await this.scanSshConfig()
      const names = new Set(this.hosts.map((host) => host.name))
      const at = this.now()
      const added = [...new Set(aliases)].flatMap((alias): HostRecord[] => {
        const found = candidates.find((item) => item.alias === alias)
        if (!found) throw new Error('~/.ssh/config 中已没有主机 ' + alias + '，请重新扫描')
        if (found.imported) return []
        const base = alias.slice(0, 70)
        let name = base
        for (let index = 2; names.has(name); index++) name = `${base} (${index})`
        names.add(name)
        return [
          {
            id: randomUUID(),
            name,
            source: 'ssh-config',
            alias,
            address: found.address,
            port: found.port,
            ...(found.user ? { user: found.user } : {}),
            auth: 'key',
            lan: found.lan,
            production: false,
            allowAi: false,
            note: '',
            links: {},
            createdAt: at,
            updatedAt: at,
          },
        ]
      })
      if (this.hosts.length + added.length > MAX_HOSTS) throw new Error('主机数量已达上限')
      if (added.length) await this.persist([...this.hosts, ...added])
      return added.map((host) => this.project(host))
    })
  }

  async probe(input: ProbeHostInput): Promise<HostProbeResult> {
    const direct = this.options.probeAddress ?? probeSshBanner
    if (!('id' in input)) return direct(input.address, input.port)
    this.assertReady()
    const host = this.require(input.id)
    if (!host.alias) return direct(host.address, host.port)
    const target = this.sshConfig()?.resolve(host.alias) ?? { ...host, proxied: false }
    if (!target.proxied) return direct(target.address, target.port)
    const ssh = this.find('ssh')
    if (!ssh) return failed('没有找到 ssh 命令', this.now())
    return (this.options.probeAlias ?? probeThroughSsh)(ssh, host.alias)
  }

  transferLaunch(id: string) {
    this.assertReady()
    const host = this.require(id)
    const command = this.find('ssh')
    if (!command) throw new Error('没有找到系统 SSH')
    return {
      command,
      args: [
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'ServerAliveInterval=10',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'ClearAllForwardings=yes',
        '-o',
        'ForwardAgent=no',
        ...this.sshArgs(host),
      ],
    }
  }

  /** Command for a Studio terminal the user opens. The renderer only ever names the host. */
  terminalLaunch(id: string): HostTerminalLaunch {
    this.assertReady()
    const host = this.require(id)
    const ssh = this.find('ssh')
    if (!ssh) throw new Error('没有找到 ssh 命令，请先安装 OpenSSH 客户端')
    const args = this.sshArgs(host)
    const password = host.auth === 'password' ? this.password(host.id) : undefined
    if (password === undefined) return { command: ssh, args, env: {} }
    const sshpass = this.find('sshpass')
    if (!sshpass)
      return {
        command: ssh,
        args,
        env: {},
        notice: '未安装 sshpass，无法自动填写已保存的密码，请在下方手动输入。',
      }
    return { command: sshpass, args: ['-e', ssh, ...args], env: { SSHPASS: password } }
  }

  /**
   * Installs a local SSH public key on the remote host, verifies key-based login, then switches
   * the host to key auth and removes any saved password. One-time passwords are never persisted.
   */
  setupPasswordless(input: SetupPasswordlessInput): Promise<SetupPasswordlessResult> {
    return this.serial(async () => {
      this.assertReady()
      const host = this.require(input.id)
      const ssh = this.find('ssh')
      if (!ssh) throw new Error('没有找到 ssh 命令，请先安装 OpenSSH 客户端')
      const runner = this.options.runCommand ?? runProcess

      const args = this.sshArgs(host)
      const verifyKeyLogin = () =>
        runner(
          ssh,
          ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', ...FRESH_CONNECTION, ...args, 'true'],
          { timeoutMs: 12_000 },
        )

      let alreadyAuthorized = false
      let keyPath: string | undefined
      let createdKey = false
      const initial = await verifyKeyLogin()
      if (initial.ok) {
        alreadyAuthorized = true
      } else {
        if (/Host key verification failed/i.test(initial.stderr)) {
          throw new Error('主机指纹尚未确认，请先点击「打开 SSH 终端」确认一次指纹后再配置免密')
        }
        // sshpass answers the first password prompt, which would be the jump host's.
        if (/UNKNOWN port 65535/i.test(initial.stderr))
          throw new Error(
            '无法通过跳板机连接。请先确认本机能免密登录跳板机，再为这台主机配置免密（未发送密码）',
          )
        const unreachable = connectionProblem(initial)
        if (unreachable) throw new Error(unreachable)
        const secret =
          input.password ?? (host.auth === 'password' ? this.password(host.id) : undefined)
        if (!secret) {
          throw new Error('请填写一次登录密码以写入公钥（该密码仅本次使用，不会保存）')
        }
        const sshpass = this.find('sshpass')
        if (!sshpass) {
          throw new Error(
            '本机未安装 sshpass，无法自动推送公钥。请先安装（如 brew install sshpass），或在终端手动执行 ssh-copy-id',
          )
        }
        const ensured = await this.ensureLocalPublicKey(runner, input.createKeyIfMissing ?? true)
        keyPath = ensured.keyPath
        createdKey = ensured.createdKey
        const install = await runner(
          sshpass,
          [
            '-e',
            ssh,
            '-o',
            'ConnectTimeout=10',
            '-o',
            'NumberOfPasswordPrompts=1',
            '-o',
            'PubkeyAuthentication=no',
            '-o',
            'PreferredAuthentications=password,keyboard-interactive',
            ...FRESH_CONNECTION,
            ...args,
            REMOTE_INSTALL_KEY_CMD,
          ],
          {
            env: { ...process.env, SSHPASS: secret },
            input: `${ensured.publicKey}\n`,
            timeoutMs: 20_000,
          },
        )
        if (!install.ok) throw new Error(classifyPasswordlessError(install))

        const verified = await verifyKeyLogin()
        if (!verified.ok) {
          throw new Error(
            `公钥 ${ensured.keyPath} 已写入，但免密登录验证未通过。请检查远端是否开启 PubkeyAuthentication、~/.ssh 目录权限，以及本机私钥是否有口令或被 ~/.ssh/config 的 IdentityFile 换成了别的密钥（本机登录方式和已保存密码未改动）`,
          )
        }
      }

      const hadPassword = this.password(host.id) !== undefined
      let next = host
      if (host.auth !== 'key') {
        next = { ...host, auth: 'key', updatedAt: this.now() }
        await this.persist(this.hosts.map((item) => (item.id === host.id ? next : item)))
      }
      if (hadPassword) await this.removePassword(host.id)

      return {
        host: this.project(next),
        ...(keyPath ? { publicKeyPath: keyPath } : {}),
        createdKey,
        passwordCleared: hadPassword,
        alreadyAuthorized,
      }
    })
  }

  private async ensureLocalPublicKey(
    runner: HostCommandRunner,
    createKeyIfMissing: boolean,
  ): Promise<{ keyPath: string; publicKey: string; createdKey: boolean }> {
    const candidates = ['id_ed25519.pub', 'id_rsa.pub', 'id_ecdsa.pub']
    for (const filename of candidates) {
      const candidatePath = join(this.sshDir, filename)
      const content = await readSingleLinePublicKey(candidatePath)
      if (content) return { keyPath: candidatePath, publicKey: content, createdKey: false }
    }
    if (!createKeyIfMissing) {
      throw new Error('本机 ~/.ssh 下尚未找到公钥文件，请先生成密钥或允许自动生成 id_ed25519')
    }
    const sshKeygen = this.find('ssh-keygen')
    if (!sshKeygen) throw new Error('没有找到 ssh-keygen 命令，无法自动生成 SSH 密钥')
    await mkdir(this.sshDir, { recursive: true, mode: 0o700 })
    const privatePath = join(this.sshDir, 'id_ed25519')
    const publicPath = `${privatePath}.pub`
    if (existsSync(privatePath))
      throw new Error(
        '本机已有私钥 ~/.ssh/id_ed25519，但缺少可用的公钥文件。请在终端执行 ssh-keygen -y -f ~/.ssh/id_ed25519 > ~/.ssh/id_ed25519.pub 后重试',
      )
    const generated = await runner(
      sshKeygen,
      ['-t', 'ed25519', '-N', '', '-C', 'cclink-studio', '-f', privatePath],
      { timeoutMs: 15_000 },
    )
    if (!generated.ok) throw new Error('自动生成本机 SSH 密钥失败，请检查 ~/.ssh 目录权限')
    const content = await readSingleLinePublicKey(publicPath)
    if (!content) throw new Error('已生成密钥，但无法读取 ~/.ssh/id_ed25519.pub')
    return { keyPath: publicPath, publicKey: content, createdKey: true }
  }

  setFocus(focus: HostFocus): void {
    this.focused = focus
  }

  listAuthorizedSshHosts(query?: string): {
    available: boolean
    sshpassAvailable: boolean
    hosts: Array<{
      name: string
      address: string
      command: string
      note?: string
      passwordVariable?: string
      limitation?: string
      production: boolean
      productionNotice?: string
    }>
  } {
    if (!this.loaded || this.failure) {
      return { available: false, sshpassAvailable: false, hosts: [] }
    }
    const sshpassAvailable = this.find('sshpass') !== null
    const needle = query?.trim().toLowerCase()
    const shared = this.hosts.filter((host) => {
      if (!host.allowAi) return false
      if (!needle) return true
      return [host.name, host.alias ?? '', host.address, host.note].some((field) =>
        field.toLowerCase().includes(needle),
      )
    })
    const hosts = shared.map((host) => {
      const password = host.auth === 'password' && this.password(host.id) !== undefined
      const production = this.isProduction(host)
      return {
        name: host.name,
        ...(host.note ? { note: host.note } : {}),
        address: host.address,
        command:
          password && !sshpassAvailable
            ? ['ssh', ...this.sshArgs(host)].join(' ')
            : this.command(host),
        ...(password && sshpassAvailable ? { passwordVariable: this.variable(host) } : {}),
        ...(password && !sshpassAvailable
          ? { limitation: '本机未安装 sshpass，无法用已保存的密码登录，请告知用户' }
          : {}),
        production,
        ...(production ? { productionNotice: '每条远程命令都由 Studio 请用户本人确认' } : {}),
      }
    })
    return { available: true, sshpassAvailable, hosts }
  }

  focusContext(workspacePath?: string): string {
    if (!this.loaded || this.failure) return ''
    if (!this.focused || !workspacePath || this.focused.workspacePath !== workspacePath) return ''
    return this.focusLine(this.focused.hostId)
  }

  private focusLine(hostId: string): string {
    if (hostId === MODAL_HOST && this.options.modal?.())
      return '用户正在查看 Modal GPU。请在目标项目对话中先用 modal_status 核对工作区。仅询价用 modal_estimate。'
    if (hostId === KAGGLE_HOST && this.options.kaggle?.())
      return '用户正在查看 Kaggle GPU。用 kaggle_status 核对账号和配额，在本地项目中提交离线任务。取消请到 Kaggle 任务页操作。'
    if (hostId === COLAB_HOST && this.options.colab?.())
      return '用户正在主机页查看 Google Colab GPU，可按本轮授权使用 colab_* 工具。'
    if (hostId === LOCAL_HOST_ID) return '用户当前在「主机」页查看的是本机。'
    if (hostId.startsWith('android:')) {
      const serial = hostId.slice('android:'.length)
      const activeSerial = this.options.activeAndroidSerial?.() ?? null
      if (activeSerial && activeSerial === serial) {
        return (
          '用户当前在「主机」页查看的 Android 真机：' +
          JSON.stringify(serial) +
          '（已设为当前全局活跃设备，可按 Studio 统一权限调用 android_* / agent_device_* 工具协同操作）'
        )
      }
      return (
        '用户当前在「主机」页查看的 Android 真机：' +
        JSON.stringify(serial) +
        '（尚未设为当前活跃设备；如需操控屏幕或执行设备工具，请先提示用户在设备概览页点击「设为活跃」或「连接并打开投屏」）'
      )
    }
    if (hostId.startsWith('android-known:')) {
      return '用户当前在「主机」页查看的是一台已记忆但当前离线的 Wi-Fi Android 手机，请先提示用户在概览页重连后再操作。'
    }
    if (hostId.startsWith('codexhost:')) {
      const machineId = hostId.slice('codexhost:'.length)
      const machine = this.options.codexHostMachines?.().find((item) => item.id === machineId)
      return (
        '用户当前在「主机」页查看的 CodexHost 主机：' +
        JSON.stringify(machine?.name ?? '未连接') +
        (this.getCodexHostPolicy(machineId).blockAi
          ? '（已禁止 AI 申请）'
          : '（通过 codexhost_hosts_list 选择主机，按任务申请，用户拒绝后本轮不再申请）')
      )
    }
    const host = this.hosts.find((item) => item.id === hostId)
    const sshAllowed = Boolean(host?.allowAi)
    const codexAllowed = Boolean(
      host?.links.codexhost && !this.getCodexHostPolicy(host.links.codexhost).blockAi,
    )
    if (host && sshAllowed && codexAllowed) {
      return (
        '用户当前在「主机」页查看的主机：' +
        JSON.stringify(host.name) +
        '（可按需调用 ssh_hosts_list 或 codexhost_hosts_list / codexhost_delegate_* 工具）'
      )
    }
    if (host && sshAllowed) {
      return (
        '用户当前在「主机」页查看的 SSH 主机：' +
        JSON.stringify(host.name) +
        '（可按需调用 ssh_hosts_list 工具获取连接用法）'
      )
    }
    if (host && codexAllowed) {
      return (
        '用户当前在「主机」页查看的 CodexHost 主机：' +
        JSON.stringify(host.name) +
        '（可按需调用 codexhost_hosts_list / codexhost_delegate_* 工具协作）'
      )
    }
    return '用户当前在「主机」页查看的主机没有交给 AI。需要操作时，请用户在该主机概览页打开「交给 AI 使用」。'
  }

  environment(): Record<string, string> {
    if (!this.loaded || this.failure || this.find('sshpass') === null) return {}
    return Object.fromEntries(
      this.hosts.flatMap((host) => {
        if (!host.allowAi || host.auth !== 'password') return []
        const password = this.password(host.id)
        return password === undefined ? [] : [[this.variable(host), password]]
      }),
    )
  }

  production(): ProductionHosts {
    if (!this.loaded || this.failure) return { known: false, any: true, match: () => null }
    const hosts = this.hosts.filter((host) => this.isProduction(host))
    if (!hosts.length) return { known: true, any: false, match: () => null }
    const config = this.sshConfig()
    const names = new Map<string, string>()
    for (const host of hosts) {
      names.set(normalize(host.address), host.name)
      if (!host.alias) continue
      names.set(normalize(host.alias), host.name)
      // The alias may have been pointed at another machine since the import.
      if (config) names.set(normalize(config.resolve(host.alias).address), host.name)
    }
    return {
      known: true,
      any: true,
      match: (target) => {
        const direct = names.get(normalize(target))
        if (direct || !config) return direct ?? null
        return names.get(normalize(config.resolve(target).address)) ?? null
      },
    }
  }

  private sshConfig(): SshConfig | null {
    const at = this.now()
    if (this.config && at - this.config.at < 2000) return this.config.value
    let value: SshConfig | null = null
    try {
      value = parseSshConfig(readFileSync(this.configPath, 'utf8'))
    } catch {
      /* no config: aliases simply resolve to themselves */
    }
    this.config = { at, value }
    return value
  }
}

function normalize(target: string): string {
  return target
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
}

/** PATH lookup only. Finder-launched apps miss the Homebrew directories, so add those two. */
export function findExecutable(name: string): string | null {
  const directories = new Set([
    ...(process.env.PATH ?? '').split(delimiter),
    '/usr/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ])
  for (const directory of directories) {
    if (!isAbsolute(directory)) continue
    const path = join(directory, name)
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {
      /* next directory */
    }
  }
  return null
}

const PROBE_TIMEOUT_MS = 5000
/** A shared ControlMaster connection succeeds without logging in, so it proves nothing about keys. */
const FRESH_CONNECTION = ['-o', 'ControlMaster=no', '-o', 'ControlPath=none']
/** Also ends an unterminated last line, which would otherwise swallow the new key and its own. */
export const REMOTE_INSTALL_KEY_CMD =
  'sh -c \'umask 077 && mkdir -p ~/.ssh && chmod 700 ~/.ssh && key=$(cat) && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF -- "$key" ~/.ssh/authorized_keys || { [ -z "$(tail -c 1 ~/.ssh/authorized_keys)" ] || echo >> ~/.ssh/authorized_keys; printf "%s\\n" "$key" >> ~/.ssh/authorized_keys; })\''

async function readSingleLinePublicKey(path: string): Promise<string | null> {
  try {
    const raw = (await readFile(path, 'utf8')).trim()
    if (!raw || /[\r\n\0]/.test(raw)) return null
    return raw
  } catch {
    return null
  }
}

/** Failures no password can fix. Null when the host answered and only the login was refused. */
function connectionProblem({ timedOut, stderr: text }: HostCommandResult): string | null {
  if (timedOut || /timed out/i.test(text)) return '连接超时，请检查网络或主机是否开机'
  if (/Connection refused/i.test(text)) return '主机拒绝连接，请检查端口和 SSH 服务'
  if (/Could not resolve hostname/i.test(text)) return '找不到这个主机名，请检查地址和网络'
  if (/No route to host|Network is unreachable/i.test(text))
    return '主机不可达，请检查网络或主机是否开机'
  return null
}

function classifyPasswordlessError(result: HostCommandResult): string {
  const text = result.stderr
  if (/Host key verification failed/i.test(text))
    return '主机指纹尚未确认，请先点击「打开 SSH 终端」确认一次指纹后再配置免密'
  if (/Permission denied|Authentication failed/i.test(text))
    return 'SSH 密码不正确，或远端主机未开启密码登录'
  return connectionProblem(result) ?? '写入公钥失败，请打开 SSH 终端查看详细原因'
}

function runProcess(
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {},
): Promise<HostCommandResult> {
  return new Promise((settle) => {
    const child = execFile(
      file,
      args,
      {
        env: options.env,
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: 64 * 1024,
      },
      (error, _stdout, stderr) => {
        if (!error) return settle({ ok: true, stderr })
        const timedOut = Boolean((error as NodeJS.ErrnoException & { killed?: boolean }).killed)
        settle({ ok: false, stderr: stderr || error.message, timedOut })
      },
    )
    // ssh may exit before reading: an unhandled EPIPE here would take down the main process.
    child.stdin?.on('error', () => {})
    child.stdin?.end(options.input)
  })
}

function failed(message: string, checkedAt = Date.now()): HostProbeResult {
  return { reachable: false, message, checkedAt }
}

const networkErrors: Record<string, string> = {
  ENOTFOUND: '找不到这个主机名',
  EAI_AGAIN: '域名解析失败，请检查网络',
  ECONNREFUSED: '主机拒绝连接，请检查端口和 SSH 服务',
  EHOSTUNREACH: '主机不可达，请检查网络或主机是否开机',
  EHOSTDOWN: '主机不可达，请检查网络或主机是否开机',
  ENETUNREACH: '网络不可达',
  ETIMEDOUT: '连接超时',
}

/** Waits for the SSH greeting. It proves an SSH server answers, not that login works. */
export function probeSshBanner(
  address: string,
  port: number,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<HostProbeResult> {
  return new Promise((settle) => {
    const started = Date.now()
    let latencyMs: number | undefined
    let received = ''
    const socket = connect({ host: address, port })
    const finish = (result: HostProbeResult): void => {
      clearTimeout(timer)
      socket.removeAllListeners()
      socket.on('error', () => {})
      socket.destroy()
      settle(result)
    }
    const timer = setTimeout(
      () => finish(failed(latencyMs === undefined ? '连接超时' : '端口已连通，但没有 SSH 响应')),
      timeoutMs,
    )
    socket.on('connect', () => {
      latencyMs = Date.now() - started
    })
    socket.on('data', (chunk: Buffer) => {
      received = (received + chunk.toString('latin1')).slice(0, 4096)
      if (/^SSH-/m.test(received))
        finish({
          reachable: true,
          latencyMs,
          message: 'SSH 服务有响应，尚未验证登录',
          checkedAt: Date.now(),
        })
    })
    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish(failed(networkErrors[error.code ?? ''] ?? '连接失败')),
    )
    socket.on('close', () => finish(failed('端口已连通，但没有 SSH 响应')))
  })
}

/** Hosts behind a jump host cannot be probed directly. BatchMode never prompts. */
function probeThroughSsh(ssh: string, alias: string): Promise<HostProbeResult> {
  return new Promise((settle) => {
    const started = Date.now()
    execFile(
      ssh,
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', alias, 'true'],
      { timeout: 12_000, maxBuffer: 64 * 1024 },
      (error, _stdout, stderr) => {
        const checkedAt = Date.now()
        const latencyMs = checkedAt - started
        if (!error)
          return settle({ reachable: true, latencyMs, message: '经跳板机登录成功', checkedAt })
        if (/Permission denied|Host key verification failed/i.test(stderr))
          return settle({
            reachable: true,
            latencyMs,
            message: '经跳板机可达，登录或主机指纹还需在终端里处理',
            checkedAt,
          })
        settle(failed('经跳板机连接失败，请在终端里查看详细原因', checkedAt))
      },
    )
  })
}
