import {
  linkPrefix,
  storedConnection,
  consumers,
  consumerNames,
  providerNames,
} from '../../shared/model-connections'
import { isDeepStrictEqual } from 'node:util'
import { OPEN_CODE_KEY } from '../../shared/opencode'
import { WEB_SEARCH_OWN_CREDENTIAL_ID } from '../../shared/web-search/web-search-types'
import { app, clipboard, shell } from 'electron'
import { access, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  CredentialMetadata,
  CredentialServiceStatus,
  CredentialStatus,
  SetCredentialInput,
} from '../../shared/ipc/credentials'
import { parseSetCredentialInput } from '../../shared/ipc/credentials-schema'
import {
  CredentialStoreError,
  PlaintextCredentialStore,
  type CredentialFileState,
  type StoredCredentialRecord,
} from './plaintext-credential-store'

const LEGACY_FILES = [
  'settings/secrets.enc',
  'git-backup/secrets.enc',
  'data-source/secrets.enc',
] as const

interface CredentialServiceDependencies {
  copyText?: (value: string) => void
  openPath?: (path: string) => Promise<string>
  now?: () => Date
  userDataPath?: string
}

export class CredentialService {
  connections?: import('./model-connections').ModelConnections
  private records: Record<string, StoredCredentialRecord> = Object.create(null)
  private state: CredentialStatus = 'unavailable'
  private message: string | undefined
  private legacyEncryptedFiles: string[] = []
  private loaded = false
  private readonly listeners = new Set<(ids: string[] | null) => void>()
  onMutation(listener: (ids: string[] | null) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private pendingMutation: Promise<void> = Promise.resolve()
  // null covers changes to the whole store, including a reload of identical bytes.
  private readonly mutations = new Map<string | null, { revision: number; pending: number }>()
  private readonly copyText: (value: string) => void
  private readonly openPath: (path: string) => Promise<string>
  private readonly now: () => Date
  private readonly userDataPath: string

  constructor(
    private readonly store = new PlaintextCredentialStore(),
    dependencies: CredentialServiceDependencies = {},
  ) {
    this.copyText = dependencies.copyText ?? ((value) => clipboard.writeText(value))
    this.openPath = dependencies.openPath ?? ((path) => shell.openPath(path))
    this.now = dependencies.now ?? (() => new Date())
    this.userDataPath = dependencies.userDataPath ?? app.getPath('userData')
  }

  async load(): Promise<void> {
    await this.mutateRecords(null, () => this.loadFromDisk())
  }

  async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load()
  }

  async reload(): Promise<CredentialServiceStatus> {
    await this.load()
    return this.getStatus()
  }

  /** Main-process snapshot for operations that must stop on credential changes. */
  getMutationState(id: string): Readonly<{ revision: number; pending: boolean }> {
    const all = this.mutations.get(null)
    const key = this.mutations.get(id)
    return {
      revision: (all?.revision ?? 0) + (key?.revision ?? 0),
      pending: !!(all?.pending || key?.pending),
    }
  }

  getStatus(): CredentialServiceStatus {
    return {
      status: this.state,
      filePath: this.store.filePath,
      configuredCount: Object.keys(this.records).length,
      ...(this.message ? { message: this.message } : {}),
      legacyEncryptedFiles: [...this.legacyEncryptedFiles],
    }
  }

  /** Commit provider records and the binding changes in one v1 store write. */
  async updateConnections(
    ids: string[],
    change: (records: CredentialFileState['records']) => void,
  ): Promise<CredentialServiceStatus> {
    const allowed = new Set(ids)
    if (
      ids.some(
        (id) =>
          !id.startsWith(linkPrefix) &&
          !['agent:default', OPEN_CODE_KEY, WEB_SEARCH_OWN_CREDENTIAL_ID].includes(id),
      )
    )
      throw Error('模型连接凭证范围无效')
    await this.mutateRecords([...allowed], async () => {
      this.assertWritable()
      const next = cloneRecords(this.records)
      change(next)
      for (const key of new Set([...Object.keys(this.records), ...Object.keys(next)]))
        if (!allowed.has(key) && !isDeepStrictEqual(this.records[key], next[key]))
          throw Error('模型连接不能修改其他凭证')
      await this.save(next)
    })
    return this.getStatus()
  }

  listMetadata(): CredentialMetadata[] {
    return Object.entries(this.records)
      .map(([id, record]) => ({
        id,
        kind: record.kind,
        configured: Object.values(record.fields).some((value) => value.length > 0),
        fieldNames: Object.keys(record.fields).sort(),
        updatedAt: record.updatedAt,
        consumers: id.startsWith('browser-http-auth:')
          ? ['浏览器 HTTP Basic 认证', record.fields.origin ?? '']
          : consumersFor(id, record.fields.connection),
      }))
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  async setCredential(input: SetCredentialInput): Promise<CredentialServiceStatus> {
    const normalized = parseSetCredentialInput(input)
    await this.mutateRecords(normalized.id, async () => {
      this.assertWritable()
      const next = cloneRecords(this.records)
      next[normalized.id] = {
        kind: normalized.kind,
        fields: { ...normalized.fields },
        updatedAt: this.now().toISOString(),
      }
      await this.save(next)
    })
    return this.getStatus()
  }

  async removeCredential(id: string): Promise<CredentialServiceStatus> {
    await this.mutateRecords(id, async () => {
      this.assertWritable()
      if (!this.records[id]) return
      const next = cloneRecords(this.records)
      delete next[id]
      await this.save(next)
    })
    return this.getStatus()
  }

  async clearAll(): Promise<CredentialServiceStatus> {
    await this.mutateRecords(null, async () => {
      this.assertWritable()
      const clear = () => this.save(Object.create(null))
      if (this.connections) await this.connections.clearAll(clear)
      else await clear()
    })
    return this.getStatus()
  }

  async removeLegacyFiles(): Promise<CredentialServiceStatus> {
    await this.enqueueMutation(async () => {
      for (const relativePath of LEGACY_FILES) {
        await rm(join(this.userDataPath, relativePath), { force: true })
      }
      this.legacyEncryptedFiles = await this.detectLegacyFiles()
      if (this.state === 'ready' || this.state === 'conflict') this.message = undefined
    })
    return this.getStatus()
  }

  resolveCredential(id: string): Readonly<Record<string, string>> | null {
    this.assertReadable()
    const record = this.records[id]
    return record ? Object.freeze({ ...record.fields }) : null
  }

  revealField(id: string, field: string): string {
    const record = this.resolveCredential(id)
    const value = record?.[field]
    if (!value) throw new Error('凭证字段不存在')
    return value
  }

  copyField(id: string, field: string): void {
    this.copyText(this.revealField(id, field))
  }

  async openDirectory(): Promise<void> {
    await this.store.ensureDirectory()
    const error = await this.openPath(dirname(this.store.filePath))
    if (error) throw new Error(error)
  }

  private async loadFromDisk(): Promise<void> {
    this.legacyEncryptedFiles = await this.detectLegacyFiles()
    try {
      const snapshot = await this.store.load()
      this.records = cloneRecords(snapshot.records)
      this.state = 'ready'
      this.message =
        this.legacyEncryptedFiles.length > 0
          ? '检测到旧版加密凭证文件，请重新输入对应凭证后手动删除旧文件'
          : undefined
      this.loaded = true
    } catch (error) {
      this.records = Object.create(null)
      this.loaded = true
      if (error instanceof CredentialStoreError) {
        this.state = error.code === 'CONFLICT' ? 'conflict' : 'degraded'
        this.message = error.message
        return
      }
      this.state = 'failed'
      this.message = error instanceof Error ? error.message : String(error)
    }
  }

  private async save(records: Record<string, StoredCredentialRecord>): Promise<void> {
    const state: CredentialFileState = { schemaVersion: 1, records }
    try {
      await this.store.save(state)
      this.records = cloneRecords(records)
      this.state = 'ready'
      this.message =
        this.legacyEncryptedFiles.length > 0
          ? '检测到旧版加密凭证文件，请重新输入对应凭证后手动删除旧文件'
          : undefined
    } catch (error) {
      if (error instanceof CredentialStoreError && error.code === 'CONFLICT') {
        this.state = 'conflict'
        this.message = error.message
      }
      throw error
    }
  }

  private assertReadable(): void {
    if (!this.loaded || this.state === 'unavailable' || this.state === 'failed') {
      throw new Error('本地凭证服务尚未就绪')
    }
    if (this.state === 'degraded') {
      throw new Error(this.message ?? '本地凭证文件不可用')
    }
  }

  private assertWritable(): void {
    this.assertReadable()
    if (this.state === 'conflict') {
      throw new Error(this.message ?? '本地凭证文件存在外部修改冲突')
    }
  }

  private async detectLegacyFiles(): Promise<string[]> {
    const found: string[] = []
    await Promise.all(
      LEGACY_FILES.map(async (relativePath) => {
        const filePath = join(this.userDataPath, relativePath)
        try {
          await access(filePath)
          found.push(filePath)
        } catch {
          // Missing legacy files are the expected steady state.
        }
      }),
    )
    return found.sort()
  }

  private async mutateRecords(
    id: string | null | string[],
    operation: () => Promise<void>,
  ): Promise<void> {
    // Invalidate readers synchronously, even if another write is ahead of this one.
    const states = (Array.isArray(id) ? id : [id]).map((key) => {
      const state = this.mutations.get(key) ?? { revision: 0, pending: 0 }
      this.mutations.set(key, state)
      state.revision++
      state.pending++
      return state
    })
    try {
      await this.enqueueMutation(operation)
    } finally {
      for (const state of states) state.pending--
      for (const listener of this.listeners) {
        try {
          listener(this.state === 'conflict' || id === null ? null : Array.isArray(id) ? id : [id])
        } catch {
          /* Consumers cannot fail a committed mutation. */
        }
      }
    }
  }

  private async enqueueMutation(operation: () => Promise<void>): Promise<void> {
    const next = this.pendingMutation.catch(() => undefined).then(operation)
    this.pendingMutation = next
    await next
  }
}

function cloneRecords(
  records: Record<string, StoredCredentialRecord>,
): Record<string, StoredCredentialRecord> {
  return Object.fromEntries(
    Object.entries(records).map(([id, record]) => [
      id,
      { ...record, fields: { ...record.fields } },
    ]),
  )
}

function consumersFor(id: string, connection?: string): string[] {
  if (id.startsWith('extension:google-drive:')) return ['Google Drive 云存储']
  if (id.startsWith(linkPrefix)) {
    try {
      const item = storedConnection.parse(JSON.parse(connection ?? 'null'))
      return [
        providerNames[item.provider],
        ...consumers.filter((c) => item.bindings[c]).map((c) => consumerNames[c]),
      ]
    } catch {
      return ['模型密钥']
    }
  }
  if (id.startsWith('agent:')) return ['Agent']
  if (id === 'git:github') return ['Git 备份', 'Bot 调研', '项目管理']
  if (id.startsWith('git:')) return ['Git 备份']
  if (id.startsWith('data-source:')) return ['数据源']
  if (id.startsWith('extension:webdav:')) return ['云同步']
  if (id.startsWith('extension:meshy:')) return ['Meshy']
  if (id.startsWith('extension:jimeng:')) return ['即梦图片生成']
  if (id.startsWith('extension:pexels:')) return ['宣发视频素材搜索']
  if (id.startsWith('extension:studio-search:')) return ['联网搜索']
  if (id.startsWith('extension:deepseek-search:')) return ['联网搜索']
  if (id.startsWith('extension:searxng:')) return ['科技日报']
  if (id.startsWith('mcp:')) return ['外部 MCP']
  if (id.startsWith('remote-desktop:')) return ['远程桌面']
  if (id.startsWith('ssh-host:')) return ['主机 SSH']
  if (id.startsWith('extension:')) return ['扩展']
  return []
}
