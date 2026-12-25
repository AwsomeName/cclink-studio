import { DataSourceAdapterRegistry } from './adapter-registry'
import { DataSourceAuditLog } from './audit-log'
import { DataSourceConfigStore } from './config-store'
import { SavedQueryStore } from './saved-query-store'
import { ElasticsearchAdapter } from './adapters/elasticsearch-adapter'
import { DataSourceError, toDataSourceError } from './errors'
import type {
  ConnectionTestResult,
  CreateDataSourceInput,
  DataCollection,
  DataQuerySnapshot,
  DataSourceConfig,
  DataSourceSecret,
  GetRecordInput,
  NormalizedRecord,
  RunDataQueryInput,
  SaveDataQueryInput,
  SavedDataQuery,
  UpdateDataSourceInput,
} from './types'
import type { CredentialService } from '../credentials/credential-service'
import type { DataAndCloudDeclarativeSettings } from '../../shared/settings-declarative-schema'

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_ROWS = 100
const MAX_TIMEOUT_MS = 60_000
const MAX_ROWS = 500

function nowIso(): string {
  return new Date().toISOString()
}

function newSourceId(): string {
  return `ds_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function newSavedQueryId(): string {
  return `saved-query-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function normalizeTimeoutMs(value: number | undefined): number {
  if (!Number.isFinite(value) || !value) return DEFAULT_TIMEOUT_MS
  return Math.max(1000, Math.min(Math.floor(value), MAX_TIMEOUT_MS))
}

function normalizeMaxRows(value: number | undefined): number {
  if (!Number.isFinite(value) || !value) return DEFAULT_MAX_ROWS
  return Math.max(1, Math.min(Math.floor(value), MAX_ROWS))
}

function sanitizeEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new DataSourceError(
      'DATA_SOURCE_QUERY_INVALID',
      '数据源 endpoint 必须以 http:// 或 https:// 开头',
    )
  }
  return trimmed
}

function publicConfig(config: DataSourceConfig): DataSourceConfig {
  return { ...config }
}

export interface DataSourceServiceOptions {
  configStore?: DataSourceConfigStore
  savedQueryStore?: SavedQueryStore
  auditLog?: DataSourceAuditLog
  adapterRegistry?: DataSourceAdapterRegistry
}

export class DataSourceService {
  private readonly configStore: DataSourceConfigStore
  private readonly savedQueryStore: SavedQueryStore
  private readonly auditLog: DataSourceAuditLog
  private readonly adapterRegistry: DataSourceAdapterRegistry
  private readonly changeListeners = new Set<() => void>()

  constructor(
    private readonly credentialService: CredentialService,
    options: DataSourceServiceOptions = {},
  ) {
    this.configStore = options.configStore ?? new DataSourceConfigStore()
    this.savedQueryStore = options.savedQueryStore ?? new SavedQueryStore()
    this.auditLog = options.auditLog ?? new DataSourceAuditLog()
    this.adapterRegistry = options.adapterRegistry ?? new DataSourceAdapterRegistry()
    if (!options.adapterRegistry) {
      this.adapterRegistry.register(new ElasticsearchAdapter())
    }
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
        console.warn('[DataSourceService] 变更监听器异常:', error)
      }
    }
  }

  async load(): Promise<void> {
    await Promise.all([
      this.configStore.load(),
      this.credentialService.ensureLoaded(),
      this.savedQueryStore.load(),
    ])
  }

  async listSources(): Promise<DataSourceConfig[]> {
    const sources = await this.configStore.list()
    return sources.map(publicConfig)
  }

  async createSource(input: CreateDataSourceInput): Promise<DataSourceConfig> {
    if (input.type !== 'elasticsearch') {
      throw new DataSourceError(
        'DATA_SOURCE_ADAPTER_UNSUPPORTED',
        `不支持的数据源类型: ${input.type}`,
      )
    }
    const timestamp = nowIso()
    const id = newSourceId()
    const config: DataSourceConfig = {
      id,
      type: input.type,
      scope: input.scope ?? 'workspace',
      name: input.name.trim(),
      endpoint: sanitizeEndpoint(input.endpoint),
      defaultCollection: input.defaultCollection?.trim() || undefined,
      authRef: input.secret ? `data-source:${id}` : undefined,
      readOnly: true,
      timeoutMs: normalizeTimeoutMs(input.timeoutMs),
      maxRows: normalizeMaxRows(input.maxRows),
      fieldMapping: input.fieldMapping,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    if (!config.name) {
      throw new DataSourceError('DATA_SOURCE_QUERY_INVALID', '数据源名称不能为空')
    }
    if (input.secret) {
      await this.saveSecret(id, input.secret)
    }
    const created = await this.configStore.upsert(config)
    this.notifyChanged()
    return created
  }

  async updateSource(id: string, patch: UpdateDataSourceInput): Promise<DataSourceConfig> {
    const existing = await this.requireConfig(id)
    const updated: DataSourceConfig = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      endpoint: patch.endpoint !== undefined ? sanitizeEndpoint(patch.endpoint) : existing.endpoint,
      defaultCollection:
        patch.defaultCollection !== undefined
          ? patch.defaultCollection.trim() || undefined
          : existing.defaultCollection,
      timeoutMs:
        patch.timeoutMs !== undefined ? normalizeTimeoutMs(patch.timeoutMs) : existing.timeoutMs,
      maxRows: patch.maxRows !== undefined ? normalizeMaxRows(patch.maxRows) : existing.maxRows,
      fieldMapping: patch.fieldMapping !== undefined ? patch.fieldMapping : existing.fieldMapping,
      authRef: patch.secret ? `data-source:${id}` : existing.authRef,
      updatedAt: nowIso(),
    }
    if (!updated.name) {
      throw new DataSourceError('DATA_SOURCE_QUERY_INVALID', '数据源名称不能为空')
    }
    if (patch.secret) {
      await this.saveSecret(id, patch.secret)
    }
    const saved = await this.configStore.upsert(updated)
    this.notifyChanged()
    return saved
  }

  async deleteSource(id: string): Promise<void> {
    const existing = await this.requireConfig(id)
    await this.configStore.remove(id)
    if (existing.authRef) {
      const stillReferenced = (await this.configStore.list()).some(
        (config) => config.authRef === existing.authRef,
      )
      if (!stillReferenced) await this.credentialService.removeCredential(existing.authRef)
    }
    await this.savedQueryStore.removeBySource(id)
    this.notifyChanged()
  }

  async toDeclarativeSources(): Promise<DataAndCloudDeclarativeSettings['dataSources']> {
    const sources = await this.listSources()
    return sources.map((source) => ({
      id: source.id,
      type: source.type,
      scope: source.scope,
      name: source.name,
      endpoint: source.endpoint,
      ...(source.defaultCollection ? { defaultCollection: source.defaultCollection } : {}),
      ...(source.authRef ? { authRef: source.authRef } : {}),
      readOnly: true,
      ...(source.timeoutMs !== undefined ? { timeoutMs: source.timeoutMs } : {}),
      ...(source.maxRows !== undefined ? { maxRows: source.maxRows } : {}),
      ...(source.fieldMapping ? { fieldMapping: structuredClone(source.fieldMapping) } : {}),
    }))
  }

  async applyDeclarativeSources(
    next: DataAndCloudDeclarativeSettings['dataSources'],
  ): Promise<boolean> {
    const currentDeclarative = await this.toDeclarativeSources()
    if (JSON.stringify(currentDeclarative) === JSON.stringify(next)) {
      return false
    }
    const existingList = await this.configStore.list()
    const existingById = new Map(existingList.map((item) => [item.id, item]))
    const seenIds = new Set<string>()
    const timestamp = nowIso()

    const nextConfigs: DataSourceConfig[] = next.map((item) => {
      if (seenIds.has(item.id)) {
        throw new DataSourceError('DATA_SOURCE_QUERY_INVALID', `数据源 ID "${item.id}" 重复`)
      }
      seenIds.add(item.id)
      if (item.readOnly !== true) {
        throw new DataSourceError(
          'DATA_SOURCE_QUERY_INVALID',
          '数据源必须保持只读 (readOnly: true)',
        )
      }
      const existing = existingById.get(item.id)
      const normalized: DataSourceConfig = {
        id: item.id,
        type: 'elasticsearch',
        scope: item.scope,
        name: item.name.trim(),
        endpoint: sanitizeEndpoint(item.endpoint),
        ...(item.defaultCollection ? { defaultCollection: item.defaultCollection.trim() } : {}),
        ...(item.authRef ? { authRef: item.authRef } : {}),
        readOnly: true,
        timeoutMs: normalizeTimeoutMs(item.timeoutMs),
        maxRows: normalizeMaxRows(item.maxRows),
        ...(item.fieldMapping ? { fieldMapping: structuredClone(item.fieldMapping) } : {}),
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: existing?.updatedAt ?? timestamp,
      }
      if (existing) {
        const { updatedAt: _oldUp, ...oldRest } = existing
        const { updatedAt: _newUp, ...newRest } = normalized
        if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) {
          normalized.updatedAt = timestamp
        }
      }
      return normalized
    })

    const nextAuthRefs = new Set(nextConfigs.flatMap((c) => (c.authRef ? [c.authRef] : [])))
    const nextIds = new Set(nextConfigs.map((c) => c.id))
    await this.configStore.replaceAll(nextConfigs)

    for (const old of existingList) {
      if (old.authRef && !nextAuthRefs.has(old.authRef)) {
        await this.credentialService.removeCredential(old.authRef)
      }
      if (!nextIds.has(old.id)) {
        await this.savedQueryStore.removeBySource(old.id)
      }
    }
    return true
  }

  async testConnection(id: string): Promise<ConnectionTestResult> {
    const start = Date.now()
    try {
      const config = await this.requireConfig(id)
      const result = await this.adapterRegistry
        .get(config.type)
        .test(config, await this.getSecret(config))
      await this.recordAudit({
        caller: 'user',
        sourceId: id,
        action: 'test',
        ok: true,
        durationMs: Date.now() - start,
      })
      return result
    } catch (error) {
      await this.recordAuditError(id, 'test', start, error)
      throw error
    }
  }

  async listCollections(id: string): Promise<DataCollection[]> {
    const start = Date.now()
    try {
      const config = await this.requireConfig(id)
      const collections = await this.adapterRegistry
        .get(config.type)
        .listCollections(config, await this.getSecret(config))
      await this.recordAudit({
        caller: 'user',
        sourceId: id,
        action: 'list-collections',
        ok: true,
        durationMs: Date.now() - start,
        returned: collections.length,
      })
      return collections
    } catch (error) {
      await this.recordAuditError(id, 'list-collections', start, error)
      throw error
    }
  }

  async runQuery(input: RunDataQueryInput): Promise<DataQuerySnapshot> {
    const start = Date.now()
    try {
      const config = await this.requireConfig(input.sourceId)
      const snapshot = await this.adapterRegistry.get(config.type).query(
        {
          ...input,
          maxRows: normalizeMaxRows(input.maxRows ?? config.maxRows),
        },
        config,
        await this.getSecret(config),
      )
      await this.recordAudit({
        caller: input.caller ?? 'user',
        sourceId: input.sourceId,
        collection: snapshot.collection,
        action: 'query',
        ok: true,
        durationMs: Date.now() - start,
        total: snapshot.total,
        returned: snapshot.returned,
      })
      return snapshot
    } catch (error) {
      await this.recordAuditError(input.sourceId, 'query', start, error, input.collection)
      throw error
    }
  }

  async getRecord(input: GetRecordInput): Promise<NormalizedRecord> {
    const start = Date.now()
    try {
      const config = await this.requireConfig(input.sourceId)
      const record = await this.adapterRegistry
        .get(config.type)
        .getRecord(input, config, await this.getSecret(config))
      await this.recordAudit({
        caller: input.caller ?? 'user',
        sourceId: input.sourceId,
        collection: input.collection,
        action: 'get-record',
        ok: true,
        durationMs: Date.now() - start,
        returned: 1,
      })
      return record
    } catch (error) {
      await this.recordAuditError(input.sourceId, 'get-record', start, error, input.collection)
      throw error
    }
  }

  async listSavedQueries(sourceId?: string): Promise<SavedDataQuery[]> {
    return this.savedQueryStore.list(sourceId)
  }

  async saveQuery(input: SaveDataQueryInput): Promise<SavedDataQuery> {
    await this.requireConfig(input.sourceId)
    const name = input.name.trim()
    const collection = input.collection.trim()
    if (!name || !collection) {
      throw new DataSourceError('DATA_SOURCE_QUERY_INVALID', 'Saved Query 名称和 index 不能为空')
    }
    const timestamp = nowIso()
    const existing = input.id
      ? (await this.savedQueryStore.list()).find((query) => query.id === input.id)
      : undefined
    if (input.id && existing?.sourceId && existing.sourceId !== input.sourceId) {
      throw new DataSourceError('DATA_SOURCE_QUERY_INVALID', 'Saved Query 不属于当前数据源')
    }
    const saved: SavedDataQuery = {
      id: input.id ?? newSavedQueryId(),
      sourceId: input.sourceId,
      name,
      collection,
      query: input.query,
      fieldMapping: input.fieldMapping,
      maxRows: input.maxRows !== undefined ? normalizeMaxRows(input.maxRows) : undefined,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    }
    return this.savedQueryStore.upsert(saved)
  }

  private async requireConfig(id: string): Promise<DataSourceConfig> {
    const config = await this.configStore.get(id)
    if (!config) {
      throw new DataSourceError('DATA_SOURCE_NOT_FOUND', `未找到数据源: ${id}`)
    }
    return config
  }

  private async getSecret(config: DataSourceConfig): Promise<DataSourceSecret | null> {
    if (!config.authRef) return null
    await this.credentialService.ensureLoaded()
    const fields = this.credentialService.resolveCredential(config.authRef)
    if (!fields) {
      throw new DataSourceError('DATA_SOURCE_SECRET_MISSING', `数据源缺少凭证: ${config.name}`)
    }
    const authType = fields.authType
    if (
      authType !== 'apiKey' &&
      authType !== 'basic' &&
      authType !== 'bearer' &&
      authType !== 'none'
    ) {
      throw new DataSourceError('DATA_SOURCE_SECRET_MISSING', `数据源凭证格式无效: ${config.name}`)
    }
    return {
      sourceId: config.id,
      authType,
      ...(fields.username ? { username: fields.username } : {}),
      ...(fields.password ? { password: fields.password } : {}),
      ...(fields.apiKey ? { apiKey: fields.apiKey } : {}),
      ...(fields.token ? { token: fields.token } : {}),
    }
  }

  private async saveSecret(
    sourceId: string,
    secret: Omit<DataSourceSecret, 'sourceId'>,
  ): Promise<void> {
    await this.credentialService.ensureLoaded()
    const fields = Object.fromEntries(
      Object.entries(secret).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' && entry[1].trim().length > 0,
      ),
    )
    await this.credentialService.setCredential({
      id: `data-source:${sourceId}`,
      kind:
        secret.authType === 'basic'
          ? 'basic'
          : secret.authType === 'bearer'
            ? 'bearer'
            : secret.authType === 'apiKey'
              ? 'api-key'
              : 'generic',
      fields,
    })
  }

  private async recordAudit(input: Parameters<DataSourceAuditLog['record']>[0]): Promise<void> {
    try {
      await this.auditLog.record(input)
    } catch (error) {
      console.warn('[DataSourceService] 写入审计日志失败:', (error as Error).message)
    }
  }

  private async recordAuditError(
    sourceId: string,
    action: 'test' | 'list-collections' | 'query' | 'get-record',
    start: number,
    error: unknown,
    collection?: string,
  ): Promise<void> {
    const normalized = toDataSourceError(error)
    await this.recordAudit({
      caller: 'user',
      sourceId,
      collection,
      action,
      ok: false,
      durationMs: Date.now() - start,
      errorCode: normalized.code,
    })
  }
}
