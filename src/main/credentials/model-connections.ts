import { firstWindowsBinding } from '../runtime-components/windows-opencode'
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
  type NewBinding,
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
  private changing: false | 'connections' | 'search' = false
  private held = new Map<string, number>()
  private search?: WebSearchService
  private searchSource?: 'own' | 'agent'
  private readonly changeListeners = new Set<() => void>()
  constructor(
    private readonly credentials: CredentialService,
    private readonly legacy: () => Legacy,
    private readonly openSettings: () => OpenCodeSettings | undefined,
  ) {}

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
        console.warn('[ModelConnections] 变更监听器异常:', error)
      }
    }
  }
  attachSearch(search: WebSearchService) {
    this.search = search
    this.searchSource = search.connectionKeySource
    search.useConnection(() => this.searchKey())
  }
  private entries(): Entry[] {
    const out: Entry[] = []
    const records = this.credentials.listMetadata()
    const migratedIds = new Set(records.map((r) => r.id).filter((id) => id.startsWith(linkPrefix)))
    for (const record of records) {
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
        // Only pre-existing credentials can inherit the old “follow Claude” search setting.
        if (
          provider === 'deepseek' &&
          fields.claudeOnly !== 'true' &&
          !migratedIds.size &&
          this.searchSource === 'agent'
        )
          item.bindings.search = bind('search')
      } else if (source === SEARCH) {
        item = {
          id: migrated('search'),
          rev,
          provider: 'deepseek',
          label: '搜索专用',
          models: [],
          bindings:
            !migratedIds.size && this.searchSource === 'own' ? { search: bind('search') } : {},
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
      // A legacy slot can be filled again while the original key serves other consumers.
      const baseId = item.id,
        baseLabel = item.label
      for (let n = 2; migratedIds.has(item.id); n++) item.id = baseId + '-' + n
      for (
        let n = 2;
        out.some((e) => e.item.provider === item.provider && e.item.label === item.label);
        n++
      )
        item.label = baseLabel + ' ' + n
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
      busy: !!this.changing,
      quotas: Object.fromEntries(
        items.flatMap((i) => (this.quotas.has(i.rev) ? [[i.id, this.quotas.get(i.rev)!]] : [])),
      ),
    }
  }
  private searchKey() {
    if (this.changing === 'search') return null
    const row = this.entries().find((e) => e.item.provider === 'deepseek' && e.item.bindings.search)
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
      !binding ||
      binding.generation !== selection.generation ||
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
    const usage = item.id + '/' + consumer
    this.held.set(usage, (this.held.get(usage) ?? 0) + 1)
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
        const left = (this.held.get(usage) ?? 1) - 1
        if (left) this.held.set(usage, left)
        else this.held.delete(usage)
      },
    }
  }
  get busy() {
    return !!this.changing || this.held.size > 0 || !!this.search?.activeRequests
  }
  private async commit(
    resetSearch: boolean,
    write: () => Promise<unknown>,
    clearAll = false,
    notify = true,
  ) {
    // Recheck after asynchronous provider checks, before touching either store.
    if (this.changing) throw Error('连接正在更新，请稍后重试')
    if (resetSearch && this.search?.activeRequests) throw Error('联网搜索正在使用密钥，请稍后再试')
    this.changing = resetSearch ? 'search' : 'connections'
    try {
      if (resetSearch && this.search) {
        await this.search.disableConnection(clearAll, async () => {
          await write()
          this.searchSource = 'own'
          // The new binding can now be resolved when the search service emits its change.
          this.changing = 'connections'
        })
      } else {
        await write()
        if (resetSearch) this.searchSource = 'own'
      }
    } finally {
      this.changing = false
    }
    if (notify) this.notifyChanged()
  }

  toDeclarativeConnections(): ModelConnection[] {
    return this.entries().map((entry) => structuredClone(entry.item))
  }

  async applyDeclarativeConnections(nextItems: ModelConnection[]): Promise<boolean> {
    const entries = this.entries()
    const currentItems = entries.map((entry) => entry.item)
    if (JSON.stringify(currentItems) === JSON.stringify(nextItems)) {
      return false
    }
    if (this.busy) {
      throw Error('RUNTIME_SWITCH_PENDING: 模型连接或密钥正在使用，请等待当前任务结束后再修改')
    }
    const entryById = new Map(entries.map((entry) => [entry.item.id, entry]))
    if (nextItems.length !== entries.length || nextItems.some((item) => !entryById.has(item.id))) {
      throw Error(
        '添加或删除服务商 API Key 必须在 Studio「服务商与密钥」界面操作；配置文件仅支持修改账户标签、模型与推理绑定',
      )
    }
    const seenIds = new Set<string>()
    const seenLabels = new Set<string>()
    const providerConsumerOwner = new Map<string, string>()
    const preferredConsumerOwner = new Map<Consumer, string>()

    const normalizedItems: ModelConnection[] = nextItems.map((candidate) => {
      if (seenIds.has(candidate.id)) throw Error(`连接 ID "${candidate.id}" 重复`)
      seenIds.add(candidate.id)
      const existing = entryById.get(candidate.id)!
      if (candidate.provider !== existing.item.provider) {
        throw Error(`不能通过配置文件更改连接 "${existing.item.label}" 的服务商类型`)
      }
      if (JSON.stringify(candidate.models) !== JSON.stringify(existing.item.models)) {
        throw Error(
          `连接 "${candidate.label}" 的可用模型列表由在线密钥验证决定，不能通过配置文件手工增改 models`,
        )
      }
      const labelKey = `${candidate.provider}:${candidate.label}`
      if (seenLabels.has(labelKey)) {
        throw Error(`同一服务商下账户名称 "${candidate.label}" 不能重复`)
      }
      seenLabels.add(labelKey)

      const nextBindings: ModelConnection['bindings'] = {}
      for (const consumer of consumers) {
        const binding = candidate.bindings[consumer]
        if (!binding) continue
        if (!providerConsumers[candidate.provider].includes(consumer)) {
          throw Error(`服务商 ${candidate.provider} 不支持 ${consumer} 用途`)
        }
        const expectedModel = consumer === 'search' ? 'search' : binding.model
        if (consumer !== 'search' && !existing.item.models.includes(expectedModel)) {
          throw Error(`模型 "${expectedModel}" 不在账户 "${candidate.label}" 已验证的模型列表中`)
        }
        if (!optionsFor(candidate.provider, consumer).includes(binding.effort)) {
          throw Error(`推理强度 "${binding.effort}" 不适用于 ${candidate.provider} / ${consumer}`)
        }
        const pcKey = `${candidate.provider}:${consumer}`
        if (providerConsumerOwner.has(pcKey)) {
          throw Error(`同一服务商下不能同时将多个账户绑定到同一用途 (${consumer})`)
        }
        providerConsumerOwner.set(pcKey, candidate.id)
        const preferred = consumer === 'search' ? true : binding.preferred
        if (preferred) {
          if (preferredConsumerOwner.has(consumer)) {
            throw Error(`同一用途 (${consumer}) 最多只能有一个首选 (preferred) 连接`)
          }
          preferredConsumerOwner.set(consumer, candidate.id)
        }
        nextBindings[consumer] = {
          model: expectedModel,
          effort: binding.effort,
          preferred,
          generation: existing.item.bindings[consumer]?.generation ?? binding.generation,
        }
      }

      return storedConnection.parse({
        id: existing.item.id,
        rev: existing.item.rev,
        provider: existing.item.provider,
        label: candidate.label,
        models: [...existing.item.models],
        bindings: nextBindings,
      })
    })

    const oldSearchOwner = currentItems.find((item) => item.bindings.search)?.id ?? null
    const newSearchOwner = normalizedItems.find((item) => item.bindings.search)?.id ?? null
    const resetSearch = oldSearchOwner !== newSearchOwner

    await this.commit(
      resetSearch,
      () =>
        this.credentials.updateConnections(
          [...entries.map((e) => e.source), ...normalizedItems.map((i) => i.id)],
          (records) => {
            const secrets = new Map(
              entries.map((e) => [e.item.id, records[e.source]?.fields.apiKey]),
            )
            for (const { source } of entries) delete records[source]
            for (const item of normalizedItems) {
              const key = secrets.get(item.id)
              if (!key) throw Error('密钥已变更')
              records[item.id] = {
                kind: 'api-key',
                fields: { apiKey: key, connection: JSON.stringify(storedConnection.parse(item)) },
                updatedAt: new Date().toISOString(),
              }
            }
          },
        ),
      false,
      false,
    )
    return true
  }
  async resetLegacyClaude() {
    // Settings reset deletes only the legacy slot. Shared provider accounts survive.
    const legacy = this.entries().find((e) => e.source === oldClaude)
    if (legacy) {
      await this.action({ action: 'remove', id: legacy.item.id, version: this.status().version })
    } else {
      await this.credentials.removeCredential(oldClaude)
    }
  }
  async clearAll(write: () => Promise<void>) {
    if (this.busy) throw Error('密钥正在使用，请等待任务完成后再修改')
    await this.commit(true, write, true)
    this.quotas.clear()
  }
  async action(input: ConnectionAction) {
    if (input.action === 'status' || input.action === 'open') return this.status()
    if (this.changing) throw Error('连接正在更新，请稍后重试')
    const entries = this.entries(),
      items = entries.map((e) => e.item)
    if (versionOf(items) !== input.version) throw Error('连接已更新，请刷新后核对')
    const row = 'id' in input ? entries.find((e) => e.item.id === input.id) : undefined
    if (input.action !== 'add' && !row) throw Error('连接不存在')
    if (input.action === 'copy' && row) {
      // Legacy connections can have a different storage id. Only the main process resolves it.
      try {
        this.credentials.copyField(row.source, 'apiKey')
      } catch {
        throw Error('复制密钥失败，请检查剪贴板权限后重试')
      }
      return this.status()
    }
    const original = row?.item
    const oldRev = original?.rev
    const oldKey = row ? this.credentials.resolveCredential(row.source)?.apiKey : undefined
    if (input.action === 'quota') {
      if (original?.provider !== 'opencode-go' || !oldKey) throw Error('请选择 Go 订阅')
      this.quotas.delete(original.rev)
      const usage = await queryGo(oldKey)
      if (this.changing || this.status().version !== input.version)
        throw Error('连接已更新，请刷新后核对')
      this.quotas.set(original.rev, usage)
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
    const consumer = 'consumer' in input ? input.consumer : undefined
    if (consumer && !providerConsumers[target.provider].includes(consumer))
      throw Error('此密钥不支持目标用途')
    const requested = input.action === 'add' ? (input.bindings ?? []) : []
    if (requested.some((b) => !providerConsumers[target.provider].includes(b.consumer)))
      throw Error('此密钥不支持目标用途')
    if (new Set(requested.map((b) => b.consumer)).size !== requested.length)
      throw Error('同一用途不能重复关联')
    // A consumer has one account per provider, so taking it over must not cut off running work.
    const checkOwner = (c: Consumer) => {
      const old = items.find((i) => i.provider === target.provider && i.bindings[c])
      if (old && this.held.has(old.id + '/' + c)) throw Error('原密钥正在使用，请先停止任务')
      return old
    }
    const check = (ownsSearchLock = false) => {
      // The final check runs inside disableConnection's exclusive credential write.
      const searchBusy = !ownsSearchLock && this.search?.activeRequests
      const inUse = (c: Consumer) => this.held.has(target.id + '/' + c)
      if (
        input.action !== 'rename' &&
        (consumer
          ? inUse(consumer)
          : consumers.some(inUse) || (searchBusy && target.bindings.search))
      )
        throw Error('密钥正在使用，请等待任务完成后再修改')
      for (const { consumer: c } of requested) {
        checkOwner(c)
        if (c === 'search' && searchBusy) throw Error('联网搜索正在使用密钥，请稍后再试')
      }
      if (this.status().version !== input.version) throw Error('连接已更新，请重新核对')
    }
    check()
    const inspect =
      input.action === 'add' ||
      input.action === 'replace' ||
      input.action === 'refresh' ||
      (input.action === 'bind' && input.consumer !== 'search' && !target.bindings[input.consumer])
    let verifiedModels = target.models
    let quota: GoUsage | undefined
    if (inspect) {
      const result = await inspectProvider(target.provider, 'key' in input ? input.key : oldKey!)
      if (this.changing) throw Error('连接正在更新，请稍后重试')
      verifiedModels = result.models
      // Adding a consumer must not invalidate models pinned by another session.
      target.models =
        input.action === 'bind'
          ? [...new Set([...target.models, ...verifiedModels])]
          : verifiedModels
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
      quota = result.quota
    }
    check()
    let resetSearch =
      !!target.bindings.search && (input.action === 'replace' || input.action === 'remove')
    if (input.action === 'rename') target.label = input.label
    const assign = (b: NewBinding) => {
      const c = b.consumer
      const old = checkOwner(c)
      if (c === 'search') resetSearch = true
      const model = c === 'search' ? 'search' : (b.model ?? verifiedModels[0])
      const effort = b.effort ?? 'default'
      if (
        !model ||
        (c !== 'search' && !verifiedModels.includes(model)) ||
        !optionsFor(target.provider, c).includes(effort)
      )
        throw Error('模型或推理选项不可用，请重新选择')
      const preferred = b.preferred || c === 'search'
      if (preferred) for (const i of items) if (i.bindings[c]) i.bindings[c]!.preferred = false
      if (old && old !== target) delete old.bindings[c]
      target.bindings[c] = {
        model,
        effort,
        generation: target.bindings[c]?.generation ?? randomUUID(),
        preferred,
      }
    }
    if (input.action === 'add') {
      const first = firstWindowsBinding(items, verifiedModels, randomUUID())
      items.push(target)
      // An explicit list, even an empty one, is the user's choice and replaces the Windows default.
      if (input.bindings)
        for (const b of requested)
          assign(b.consumer === 'opencode' ? { ...b, model: b.model ?? first?.model } : b)
      else if (first && providerConsumers[target.provider].includes('opencode'))
        target.bindings.opencode = first
    }
    if (input.action === 'remove') items.splice(items.indexOf(target), 1)
    if (input.action === 'bind') assign(input)
    if (input.action === 'unlink') {
      const c = input.consumer
      if (!target.bindings[c]) throw Error('该功能未关联这把密钥')
      checkOwner(c)
      if (c === 'search') resetSearch = true
      delete target.bindings[c]
    }
    await this.commit(resetSearch, () =>
      this.credentials.updateConnections(
        [...entries.map((e) => e.source), ...items.map((i) => i.id)],
        (records) => {
          check(resetSearch)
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
        },
      ),
    )
    if (oldRev && (input.action === 'remove' || input.action === 'replace'))
      this.quotas.delete(oldRev)
    if (quota) this.quotas.set(target.rev, quota)
    return this.status()
  }
}
