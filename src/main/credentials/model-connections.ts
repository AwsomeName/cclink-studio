import { createHash, randomUUID } from 'node:crypto'
import {
  consumers,
  linkPrefix,
  optionsFor,
  providerConsumers,
  selectionOf,
  storedConnection,
  type ConnectionAction,
  type ConnectionState,
  type Consumer,
  type GoUsage,
  type ModelConnection,
  type ModelSelection,
} from '../../shared/model-connections'
import { OPEN_CODE_KEY, type OpenCodeSettings } from '../../shared/opencode'
import { WEB_SEARCH_OWN_CREDENTIAL_ID as SEARCH } from '../../shared/web-search/web-search-types'
import type { CredentialService } from './credential-service'
import type { WebSearchService } from '../web-search/web-search-service'
import { inspectProvider, queryGo } from './provider-api'

type Legacy = { provider: string; apiBaseUrl: string; modelName: string; apiFormat: string }
type Entry = { item: ModelConnection; source: string }
const oldClaude = 'agent:default'
const migrated = (name: string) => linkPrefix + 'legacy-' + name
const legacyGen = (updated: string) =>
  'v1-' + createHash('sha256').update(updated).digest('hex').slice(0, 24)
const versionOf = (items: ModelConnection[]) =>
  createHash('sha256').update(JSON.stringify(items)).digest('hex')

export class ModelConnections {
  private quotas = new Map<string, GoUsage>()
  private changing = false
  private held = new Map<string, number>()
  private search?: WebSearchService
  private searchSource?: 'own' | 'agent'
  constructor(
    private readonly credentials: CredentialService,
    private readonly legacy: () => Legacy,
    private readonly openSettings: () => OpenCodeSettings | undefined,
  ) {}
  attachSearch(search: WebSearchService) {
    this.search = search
    this.searchSource = search.getStatus().keySource
    search.useConnection(() => this.searchKey())
  }
  private entries(): Entry[] {
    const out: Entry[] = []
    for (const record of this.credentials.listMetadata()) {
      const source = record.id
      if (![oldClaude, OPEN_CODE_KEY, SEARCH].includes(source) && !source.startsWith(linkPrefix))
        continue
      const fields = this.credentials.resolveCredential(source)
      if (!fields?.apiKey) continue
      if (source.startsWith(linkPrefix)) {
        let data: unknown
        try {
          data = JSON.parse(fields.connection ?? 'null')
        } catch {
          throw Error('连接记录异常，请检查本机凭证文件')
        }
        const parsed = storedConnection.safeParse(data)
        if (!parsed.success || parsed.data.id !== source)
          throw Error('连接记录异常，请检查本机凭证文件')
        out.push({ source, item: parsed.data })
        continue
      }
      const rev = legacyGen(record.updatedAt || source)
      const bind = (
        model: string,
        preferred = true,
        effort: ModelSelection['effort'] = 'default',
      ) => ({ model, generation: rev, preferred, effort })
      let item: ModelConnection
      if (source === oldClaude) {
        const { provider, apiBaseUrl, modelName, apiFormat } = this.legacy()
        if (apiFormat !== 'anthropic' || (provider !== 'deepseek' && provider !== 'anthropic'))
          continue
        const base = apiBaseUrl.replace(/\/+$/, '')
        if (
          base !==
          (provider === 'deepseek'
            ? 'https://api.deepseek.com/anthropic'
            : 'https://api.anthropic.com')
        )
          continue
        item = {
          id: migrated('claude'),
          rev,
          provider,
          label: '主账户',
          models: [modelName],
          bindings: { claude: bind(modelName) },
        }
        if (provider === 'deepseek' && this.searchSource === 'agent')
          item.bindings.search = bind('search')
      } else if (source === SEARCH) {
        item = {
          id: migrated('search'),
          rev,
          provider: 'deepseek',
          label: '搜索专用',
          models: [],
          bindings: this.searchSource === 'own' ? { search: bind('search') } : {},
        }
      } else {
        const models = (fields.models ?? '').split(',').filter(Boolean)
        const pref = this.openSettings()
        item = {
          id: migrated('openai'),
          rev,
          provider: 'openai',
          label: 'OpenAI 项目',
          models,
          bindings: { opencode: bind(pref?.model ?? models[0] ?? 'gpt-5.4', true, pref?.effort) },
        }
      }
      const safe = storedConnection.safeParse(item)
      if (safe.success && !out.some((e) => e.item.id === item.id))
        out.push({ item: safe.data, source })
    }
    return out
  }
  status(): ConnectionState {
    const items = this.entries().map((e) => e.item)
    return {
      items,
      version: versionOf(items),
      busy: this.changing,
      quotas: Object.fromEntries(
        items.flatMap((i) => (this.quotas.has(i.rev) ? [[i.id, this.quotas.get(i.rev)!]] : [])),
      ),
    }
  }
  private searchKey() {
    if (this.changing) return null
    const row = this.entries().find((e) => e.item.bindings.search)
    return row ? (this.credentials.resolveCredential(row.source)?.apiKey ?? null) : null
  }
  preferred(consumer: Consumer) {
    const row = this.entries().find((e) => e.item.bindings[consumer]?.preferred)
    return row ? selectionOf(row.item, consumer) : undefined
  }
  resolve(consumer: Consumer, selection: ModelSelection) {
    const row = this.entries().find((e) => e.item.id === selection.id)
    const item = row?.item
    const binding = item?.bindings[consumer]
    if (
      !row ||
      !item ||
      item.provider !== selection.provider ||
      !providerConsumers[item.provider].includes(consumer) ||
      binding?.generation !== selection.generation ||
      !item.models.includes(selection.model) ||
      !optionsFor(item.provider, consumer).includes(selection.effort)
    )
      throw Error('连接已变更或模型不可用，已保留历史，请重新选择并新建会话')
    const key = this.credentials.resolveCredential(row.source)?.apiKey
    if (!key) throw Error('密钥已移除')
    return { item, key, legacy: row.source === oldClaude || row.source === OPEN_CODE_KEY }
  }
  acquire(consumer: Consumer, selection: ModelSelection) {
    if (this.changing) throw Error('连接正在更新，请稍后重试')
    const { item, key } = this.resolve(consumer, selection)
    this.held.set(item.id, (this.held.get(item.id) ?? 0) + 1)
    let done = false
    return {
      item,
      key: () => {
        if (done || this.resolve(consumer, selection).key !== key) throw Error('使用授权已变更')
        return key
      },
      release: () => {
        if (done) return
        done = true
        const left = (this.held.get(item.id) ?? 1) - 1
        if (left) this.held.set(item.id, left)
        else this.held.delete(item.id)
      },
    }
  }
  get busy() {
    return this.changing || this.held.size > 0 || !!this.search?.activeRequests
  }
  async action(input: ConnectionAction) {
    if (input.action === 'status' || input.action === 'open') return this.status()
    if (this.changing) throw Error('连接正在更新，请稍后重试')
    const entries = this.entries(),
      items = entries.map((e) => e.item)
    if (versionOf(items) !== input.version) throw Error('连接已更新，请刷新后核对')
    const row = 'id' in input ? entries.find((e) => e.item.id === input.id) : undefined
    if (input.action !== 'add' && !row) throw Error('连接不存在')
    const original = row?.item
    const oldKey = row ? this.credentials.resolveCredential(row.source)?.apiKey : undefined
    if (input.action === 'quota') {
      if (original?.provider !== 'opencode-go' || !oldKey) throw Error('请选择 Go 订阅')
      this.quotas.delete(original.rev)
      this.quotas.set(original.rev, await queryGo(oldKey))
      return this.status()
    }
    if (
      'label' in input &&
      items.some(
        (i) =>
          i.id !== original?.id &&
          i.provider === (original?.provider ?? ('provider' in input ? input.provider : '')) &&
          i.label === input.label,
      )
    )
      throw Error('请使用不同的账户名称')
    if (
      'key' in input &&
      entries.some(
        (e) =>
          e.item.id !== original?.id &&
          this.credentials.resolveCredential(e.source)?.apiKey === input.key,
      )
    )
      throw Error('已有相同密钥，请直接关联已保存的账户')
    const target =
      original ??
      (input.action === 'add'
        ? ({
            id: linkPrefix + randomUUID(),
            rev: randomUUID(),
            provider: input.provider,
            label: input.label,
            models: [],
            bindings: {},
          } as ModelConnection)
        : null)
    if (!target) throw Error('请选择连接')
    const check = () => {
      if (this.held.has(target.id) || (this.search?.activeRequests && target.bindings.search))
        throw Error('密钥正在使用，请等待任务完成后再修改')
      if (this.status().version !== input.version) throw Error('连接已更新，请重新核对')
    }
    check()
    const inspect =
      input.action === 'add' ||
      input.action === 'replace' ||
      input.action === 'refresh' ||
      (input.action === 'bind' && input.consumer !== 'search' && !target.bindings[input.consumer])
    if (inspect) {
      const result = await inspectProvider(target.provider, 'key' in input ? input.key : oldKey!)
      // Authorizing a second consumer must not invalidate an existing legacy Claude model.
      const existingClaude = target.bindings.claude?.model
      target.models =
        input.action === 'bind' && existingClaude && !result.models.includes(existingClaude)
          ? [...result.models, existingClaude]
          : result.models
      if (input.action === 'replace') {
        if (
          consumers.some(
            (c) =>
              c !== 'search' &&
              target.bindings[c] &&
              !target.models.includes(target.bindings[c]!.model),
          )
        )
          throw Error('新密钥不支持已关联的模型，原密钥已保留')
        target.rev = randomUUID()
        for (const b of Object.values(target.bindings)) if (b) b.generation = randomUUID()
      }
      if (result.quota) this.quotas.set(target.rev, result.quota)
    }
    check()
    let resetSearch =
      !!target.bindings.search && (input.action === 'replace' || input.action === 'remove')
    if (input.action === 'rename') target.label = input.label
    if (input.action === 'add') items.push(target)
    if (input.action === 'remove') items.splice(items.indexOf(target), 1)
    if (input.action === 'bind' || input.action === 'unlink') {
      if (input.action === 'unlink' && !target.bindings[input.consumer])
        throw Error('该功能未关联这把密钥')
      const c = input.consumer
      if (!providerConsumers[target.provider].includes(c)) throw Error('此密钥不支持目标用途')
      const old = items.find((i) => i.provider === target.provider && i.bindings[c])
      if (old && this.held.has(old.id)) throw Error('原密钥正在使用，请先停止任务')
      if (c === 'search') resetSearch = true
      if (input.action === 'unlink') delete target.bindings[c]
      else {
        const model = c === 'search' ? 'search' : (input.model ?? target.models[0])
        const effort = input.effort ?? 'default'
        if (
          !model ||
          (c !== 'search' && !target.models.includes(model)) ||
          !optionsFor(target.provider, c).includes(effort)
        )
          throw Error('模型或推理选项不可用，请重新选择')
        const preferred = input.preferred || !!old?.bindings[c]?.preferred || c === 'search'
        if (preferred) for (const i of items) if (i.bindings[c]) i.bindings[c]!.preferred = false
        if (old && old !== target) delete old.bindings[c]
        target.bindings[c] = {
          model,
          effort,
          generation: target.bindings[c]?.generation ?? randomUUID(),
          preferred,
        }
      }
    }
    if (resetSearch && this.search?.activeRequests) throw Error('联网搜索正在使用密钥，请稍后再试')
    const prior = this.search?.getStatus()
    this.changing = true
    try {
      if (resetSearch && this.search) await this.search.disableConnection()
      await this.credentials.updateConnections((records) => {
        check()
        const secrets = new Map(entries.map((e) => [e.item.id, records[e.source]?.fields.apiKey]))
        for (const { source } of entries) delete records[source]
        for (const item of items) {
          const key = item.id === target.id && 'key' in input ? input.key : secrets.get(item.id)
          if (!key) throw Error('密钥已变更')
          records[item.id] = {
            kind: 'api-key',
            fields: { apiKey: key, connection: JSON.stringify(storedConnection.parse(item)) },
            updatedAt: new Date().toISOString(),
          }
        }
      })
    } catch (err) {
      if (resetSearch && prior) await this.search?.restoreConnection(prior)
      throw err
    } finally {
      this.changing = false
    }
    return this.status()
  }
}
