import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  SEARCH_IDS,
  SEARCH_NAMES,
  webSearchBackendEnabled,
  DEFAULT_POLICY,
  SEARCH_CREDENTIAL_PREFIX,
  WEB_SEARCH_OWN_CREDENTIAL_ID,
  type SearchProviderId,
  type SearchProviderStatus,
  type TaskSearchChoice,
  type ProviderAction,
  type WebSearchBackendAccess,
  type WebSearchKeySource,
  type WebSearchMonthUsage,
  type WebSearchSettingsInput,
  type WebSearchSource,
  type WebSearchStatus,
  type WebSearchVerifyResult,
} from '../../shared/web-search/web-search-types'
import type { WebSearchDeclarativeSettings } from '../../shared/settings-declarative-schema'

import { randomUUID } from 'node:crypto'
import { planSearch, mergeSearchResults } from '../../shared/web-search/search-plan'
import {
  webSearchSettingsInputSchema as webSearchSettingsSchema,
  providerActionSchema,
} from '../../shared/ipc/web-search-contract'
import { callProvider, publicUrl, WebSearchError } from './providers'
export { WebSearchError }
export { webSearchSettingsSchema }
const USAGE_MONTHS_KEPT = 24

const usageSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  search: z.number().int().min(0),
  fetch: z.number().int().min(0),
  failed: z.number().int().min(0),
  byProvider: z
    .record(
      z.string(),
      z.object({
        search: z.number(),
        fetch: z.number(),
        failed: z.number(),
        credits: z.number().optional(),
      }),
    )
    .optional(),
  bySource: z.record(
    z.string(),
    z.object({ search: z.number().int().min(0), fetch: z.number().int().min(0) }),
  ),
})

const stateSchema = z.object({
  version: z.literal(1),
  settings: webSearchSettingsSchema,
  lastVerifiedAt: z.string().optional(),
  deepseekEnabled: z.boolean().optional(),
  connections: z
    .record(
      z.string(),
      z.object({
        enabled: z.boolean(),
        verifiedAt: z.string(),
        revision: z.string(),
        keyless: z.boolean(),
      }),
    )
    .optional(),
  usage: z.array(usageSchema).max(USAGE_MONTHS_KEPT),
})
type State = z.infer<typeof stateSchema>

export const DEFAULT_WEB_SEARCH_SETTINGS: WebSearchSettingsInput = {
  enabled: false,
  keySource: 'agent',
  monthlyLimit: 2000,
  resultCount: 10,
  backends: { codex: true, claudeCode: false, owner: true },
}

export interface WebSearchDependencies {
  statePath: string
  /** DeepSeek key saved for Claude Code, or null when the agent provider is not DeepSeek. */
  resolveAgentKey(): string | null
  resolveOwnKey(): string | null
  credentials?: {
    resolveCredential(id: string): Readonly<Record<string, string>> | null
    setCredential(input: {
      id: string
      kind: 'api-key'
      fields: Record<string, string>
    }): Promise<unknown>
    removeCredential(id: string): Promise<unknown>
  }
  fetch?: typeof fetch
  now?: () => Date
}

type SearchInput = { query: string; count?: number; needContent?: boolean }
export interface WebSearchCallOptions {
  source: WebSearchSource
  signal?: AbortSignal
  choice?: TaskSearchChoice
  access?: import('../mcp/types').ScheduledSearchAccess
}

/**
 * Sole owner of Studio Search/Fetch calls, the monthly cap and the local usage log.
 * Only search terms and URLs leave the machine; keys are read per call and never returned.
 */
export class WebSearchService {
  private state: State = {
    version: 1,
    settings: DEFAULT_WEB_SEARCH_SETTINGS,
    usage: [],
  }
  private sharedKey?: () => string | null
  private inflight = 0
  private waiting: Array<() => void> = []
  private changing = false
  private verifying = false
  private readonly changeListeners = new Set<() => void>()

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
        console.warn('[WebSearchService] 变更监听器异常:', error)
      }
    }
  }

  get activeRequests() {
    return this.inflight + this.waiting.length + Number(this.verifying || this.changing)
  }
  useConnection(resolve: () => string | null) {
    this.sharedKey = resolve
  }
  async disableConnection(clearAll = false) {
    this.state = {
      ...this.state,
      lastVerifiedAt: undefined,
      deepseekEnabled: false,
      connections: clearAll ? {} : this.state.connections,
      settings: {
        ...this.state.settings,
        enabled: !clearAll && !!Object.values(this.state.connections ?? {}).some((c) => c.enabled),
        keySource: 'own',
      },
    }
    await this.persist()
    this.notifyChanged()
  }
  // Recovery must still work when credential metadata cannot be resolved.
  connectionSnapshot() {
    const { enabled, keySource } = this.state.settings
    return {
      enabled,
      keySource,
      lastVerifiedAt: this.state.lastVerifiedAt,
      deepseekEnabled: this.state.deepseekEnabled,
      connections: this.state.connections,
    }
  }
  async restoreConnection(prior: ReturnType<WebSearchService['connectionSnapshot']>) {
    const { enabled, keySource, lastVerifiedAt } = prior
    this.state = {
      ...this.state,
      lastVerifiedAt,
      deepseekEnabled: prior.deepseekEnabled,
      connections: prior.connections,
      settings: { ...this.state.settings, enabled, keySource },
    }
    await this.persist()
    this.notifyChanged()
  }
  private loaded = false
  private writes: Promise<void> = Promise.resolve()
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date

  constructor(private readonly deps: WebSearchDependencies) {
    this.fetchImpl = deps.fetch ?? fetch
    this.now = deps.now ?? (() => new Date())
  }

  async load(): Promise<void> {
    try {
      const parsed = stateSchema.safeParse(JSON.parse(await readFile(this.deps.statePath, 'utf8')))
      if (parsed.success) {
        this.state = parsed.data
        // A v1 enabled account was the only selectable service.
        this.state.deepseekEnabled ??= this.state.settings.enabled
      }
    } catch {
      // Missing or unreadable state keeps the defaults; web search stays disabled.
    }
    this.loaded = true
  }

  private resolveKey(source: WebSearchKeySource) {
    try {
      return this.sharedKey
        ? this.sharedKey()
        : source === 'agent'
          ? this.deps.resolveAgentKey()
          : this.deps.resolveOwnKey()
    } catch {
      return null
    }
  }
  private credential(id: SearchProviderId) {
    try {
      return this.deps.credentials?.resolveCredential(SEARCH_CREDENTIAL_PREFIX + id)
    } catch {
      return null
    }
  }
  private rows(): SearchProviderStatus[] {
    return SEARCH_IDS.map((id) => {
      if (id === 'deepseek') {
        const configured = !!this.resolveKey(this.state.settings.keySource)
        const enabled = this.state.deepseekEnabled === true
        return {
          id,
          enabled,
          configured,
          keyless: false,
          verifiedAt: configured
            ? (this.state.lastVerifiedAt ?? (enabled ? 'legacy' : undefined))
            : undefined,
        }
      }
      const c = this.state.connections?.[id],
        fields = this.credential(id)
      const configured = !!fields?.apiKey
      const valid = c && (c.keyless ? id === 'you' : configured && fields?.revision === c.revision)
      return {
        id,
        enabled: !!c?.enabled && !!valid,
        configured,
        keyless: !!c?.keyless,
        verifiedAt: valid ? c.verifiedAt : undefined,
      }
    })
  }
  getStatus(): WebSearchStatus {
    const settings = this.state.settings,
      usage = this.currentUsage(),
      providers = this.rows()
    let state: WebSearchStatus['state'] = 'ready'
    let reason: string | undefined
    if (!settings.enabled) {
      state = 'disabled'
      reason = '联网搜索未启用'
    } else if (!providers.some((r) => r.enabled && r.verifiedAt)) {
      state = 'missing-key'
      reason = '请在 Studio 设置 → 联网搜索中验证并启用服务'
    } else if (settings.monthlyLimit && usage.search + usage.fetch >= settings.monthlyLimit) {
      state = 'limit-reached'
      reason = '本月已达 ' + settings.monthlyLimit + ' 次上限'
    }
    return {
      ...structuredClone(settings),
      state,
      reason,
      usage,
      providers,
      policy: structuredClone(settings.policy ?? DEFAULT_POLICY),
      agentKeyAvailable: !!this.deps.resolveAgentKey(),
      ownKeyConfigured: !!this.deps.resolveOwnKey(),
      lastVerifiedAt: this.state.lastVerifiedAt,
    }
  }
  getUsage(month: string): WebSearchMonthUsage {
    return structuredClone(
      this.state.usage.find((item) => item.month === month) ?? emptyUsage(month),
    )
  }
  isAvailableFor(agent: keyof WebSearchBackendAccess): boolean {
    const s = this.getStatus()
    return (
      !this.changing &&
      !this.verifying &&
      s.state === 'ready' &&
      webSearchBackendEnabled(s.backends, agent)
    )
  }
  private async commit(next: State, updateCredential?: () => Promise<unknown>, notify = true) {
    // Keep the previous key until the new settings are durable. While changing,
    // no searches can start. Roll back the settings if the credential store fails.
    await this.persist(next)
    if (updateCredential) {
      try {
        await updateCredential()
      } catch (error) {
        await this.persist(this.state)
        throw error
      }
    }
    this.state = next
    if (notify) this.notifyChanged()
  }

  toDeclarativeSettings(): WebSearchDeclarativeSettings {
    const settings = this.state.settings
    const rows = this.rows()
    const rowById = new Map(rows.map((row) => [row.id, row]))
    const deepseekRow = rowById.get('deepseek')!
    const deepseekCredentialId = deepseekRow.configured
      ? settings.keySource === 'agent'
        ? 'agent:default'
        : WEB_SEARCH_OWN_CREDENTIAL_ID
      : null
    const providerRef = (id: Exclude<SearchProviderId, 'deepseek'>) => {
      const row = rowById.get(id)!
      return {
        enabled: row.enabled,
        keyless: row.keyless,
        credentialId: row.configured ? SEARCH_CREDENTIAL_PREFIX + id : null,
      }
    }
    return {
      schemaVersion: 1,
      enabled: settings.enabled,
      keySource: settings.keySource,
      monthlyLimit: settings.monthlyLimit,
      resultCount: (settings.resultCount === 5 || settings.resultCount === 20
        ? settings.resultCount
        : 10) as 5 | 10 | 20,
      backends: { ...settings.backends },
      policy: structuredClone(settings.policy ?? DEFAULT_POLICY),
      deepseekEnabled: deepseekRow.enabled,
      providers: {
        deepseek: {
          enabled: deepseekRow.enabled,
          keyless: false,
          credentialId: deepseekCredentialId,
        },
        you: providerRef('you'),
        tavily: providerRef('tavily'),
        exa: providerRef('exa'),
        doubao: providerRef('doubao'),
      },
    }
  }

  async applyDeclarativeSettings(input: WebSearchDeclarativeSettings): Promise<boolean> {
    const current = this.toDeclarativeSettings()
    if (JSON.stringify(current) === JSON.stringify(input)) {
      return false
    }
    if (this.activeRequests) {
      throw new Error('请等待当前联网搜索或验证任务结束后再修改搜索配置')
    }
    if (input.providers.deepseek.keyless) {
      throw new Error('DeepSeek 联网搜索不支持免密钥模式')
    }
    const currentDeepseek = current.deepseekEnabled
    if (
      input.deepseekEnabled !== currentDeepseek &&
      input.providers.deepseek.enabled !== currentDeepseek &&
      input.deepseekEnabled !== input.providers.deepseek.enabled
    ) {
      throw new Error('deepseekEnabled 与 providers.deepseek.enabled 状态不一致')
    }
    const nextDeepseekEnabled =
      input.providers.deepseek.enabled !== currentDeepseek
        ? input.providers.deepseek.enabled
        : input.deepseekEnabled

    const deepseekConfigured = !!this.resolveKey(input.keySource)
    const deepseekVerified =
      deepseekConfigured &&
      !!(this.state.lastVerifiedAt ?? (this.state.deepseekEnabled ? 'legacy' : undefined))
    if (nextDeepseekEnabled && !deepseekVerified) {
      throw new Error('请先在 Studio 设置 → 联网搜索中关联并验证 DeepSeek 密钥后再启用')
    }

    const nextConnections = { ...(this.state.connections ?? {}) }
    for (const id of ['you', 'tavily', 'exa', 'doubao'] as const) {
      const target = input.providers[id]
      if (target.keyless && id !== 'you') {
        throw new Error(`${SEARCH_NAMES[id]} 不支持免密钥模式`)
      }
      const expectedCredId = this.credential(id)?.apiKey ? SEARCH_CREDENTIAL_PREFIX + id : null
      if (target.credentialId !== null && target.credentialId !== expectedCredId) {
        throw new Error(`不能通过配置文件绑定或更改 ${SEARCH_NAMES[id]} 的凭证 ID`)
      }
      const existing = nextConnections[id]
      const fields = this.credential(id)
      const valid = Boolean(
        existing &&
        existing.verifiedAt &&
        (target.keyless
          ? id === 'you' && existing.keyless
          : !existing.keyless && !!fields?.apiKey && fields.revision === existing.revision),
      )
      if (target.enabled && !valid) {
        throw new Error(`请先在 Studio 设置 → 联网搜索中验证 ${SEARCH_NAMES[id]} 服务后再启用`)
      }
      if (existing) {
        nextConnections[id] = {
          ...existing,
          enabled: target.enabled && valid,
        }
      }
    }

    this.changing = true
    try {
      await this.commit(
        {
          ...this.state,
          connections: nextConnections,
          deepseekEnabled: nextDeepseekEnabled,
          settings: {
            enabled: input.enabled,
            keySource: input.keySource,
            monthlyLimit: input.monthlyLimit,
            resultCount: input.resultCount,
            backends: { ...input.backends },
            policy: structuredClone(input.policy),
          },
        },
        undefined,
        false,
      )
      return true
    } finally {
      this.changing = false
    }
  }
  async saveSettings(input: WebSearchSettingsInput) {
    if (this.activeRequests) throw Error('请等待当前搜索或验证结束')
    const settings = webSearchSettingsSchema.parse(input)
    settings.policy ??= this.state.settings.policy
    if (
      this.sharedKey &&
      settings.enabled &&
      !this.state.settings.enabled &&
      !this.rows().some((r) => r.verifiedAt && r.enabled)
    )
      throw Error('请先验证并启用联网搜索')
    this.changing = true
    try {
      await this.commit({
        ...this.state,
        settings,
        deepseekEnabled: this.sharedKey
          ? !!this.state.deepseekEnabled
          : (this.state.deepseekEnabled ?? settings.enabled),
      })
      return this.getStatus()
    } finally {
      this.changing = false
    }
  }

  async provider(input: ProviderAction) {
    const action = providerActionSchema.parse(input)
    if (this.activeRequests) throw Error('请等待当前搜索或验证结束')
    const id = action.id
    this.changing = true
    try {
      const connections = { ...this.state.connections }
      if (action.action === 'toggle') {
        const row = this.rows().find((r) => r.id === id)!
        if (!row.verifiedAt) throw Error('请先验证密钥')
        if (id !== 'deepseek') connections[id] = { ...connections[id], enabled: action.enabled }
        const enabled = action.enabled || this.rows().some((r) => r.id !== id && r.enabled)
        await this.commit({
          ...this.state,
          connections,
          settings: { ...this.state.settings, enabled },
          deepseekEnabled: id === 'deepseek' ? action.enabled : this.state.deepseekEnabled,
          lastVerifiedAt: id === 'deepseek' ? row.verifiedAt : this.state.lastVerifiedAt,
        })
      } else if (action.action === 'clear') {
        if (!this.deps.credentials) throw Error('凭证服务尚未就绪')
        delete connections[id]
        const enabled = this.rows().some((r) => r.id !== id && r.enabled)
        await this.commit(
          {
            ...this.state,
            connections,
            settings: { ...this.state.settings, enabled },
          },
          () => this.deps.credentials!.removeCredential(SEARCH_CREDENTIAL_PREFIX + id),
        )
      } else {
        const fields = this.credential(id)
        const key = action.keyless ? '' : (action.key ?? fields?.apiKey)
        if (!action.keyless && !key) throw Error('请填写 API Key')
        if (!this.deps.credentials && !action.keyless) throw Error('凭证服务尚未就绪')
        const verified = await this.check(action.id, key ?? '', this.state.settings)
        if (!verified.success) throw Error(verified.message)
        const revision = action.key || action.keyless ? randomUUID() : fields?.revision
        if (!revision) throw Error('请重新填写密钥')
        connections[id] = {
          enabled: true,
          verifiedAt: this.now().toISOString(),
          keyless: !!action.keyless,
          revision,
        }
        await this.commit(
          {
            ...this.state,
            connections,
            settings: { ...this.state.settings, enabled: true },
            deepseekEnabled: !!this.state.deepseekEnabled,
          },
          async () => {
            if (action.key)
              await this.deps.credentials!.setCredential({
                id: SEARCH_CREDENTIAL_PREFIX + id,
                kind: 'api-key',
                fields: { apiKey: action.key, revision },
              })
            else if (action.keyless && fields)
              await this.deps.credentials!.removeCredential(SEARCH_CREDENTIAL_PREFIX + id)
          },
        )
      }
      return this.getStatus()
    } finally {
      this.changing = false
    }
  }

  async verify(input: WebSearchSettingsInput): Promise<WebSearchVerifyResult> {
    if (this.activeRequests) throw Error('请等待当前搜索或验证结束')
    const settings = webSearchSettingsSchema.parse(input)
    settings.policy ??= this.state.settings.policy
    const key = this.resolveKey(settings.keySource)
    if (!key) return { success: false, message: '请在联网搜索中关联 DeepSeek 密钥' }
    this.verifying = true
    try {
      const verified = await this.check('deepseek', key, settings)
      if (verified.success)
        await this.commit({
          ...this.state,
          settings: { ...settings, enabled: true },
          deepseekEnabled: true,
          lastVerifiedAt: this.now().toISOString(),
        })
      return verified
    } finally {
      this.verifying = false
    }
  }
  private async check(
    id: SearchProviderId,
    key: string,
    settings: WebSearchSettingsInput,
  ): Promise<WebSearchVerifyResult> {
    const usage = this.currentUsage()
    if (settings.monthlyLimit && usage.search + usage.fetch + 2 > settings.monthlyLimit)
      return { success: false, message: '验证需要两次调用，本月剩余额度不足' }
    const query = id === 'deepseek' ? 'DeepSeek API 文档' : 'MDN Fetch API'
    const url =
      id === 'deepseek'
        ? 'https://api-docs.deepseek.com/'
        : 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API'
    try {
      let start = Date.now()
      const list = await this.invoke(
        id,
        { query, count: 5, needContent: false },
        { source: 'verify' },
        key,
      )
      if (!Array.isArray(list) || !list.length) throw Error('搜索没有返回有效网址')
      const search = { query, resultCount: list.length, durationMs: Date.now() - start }
      start = Date.now()
      const page = await this.invoke(id, { url }, { source: 'verify' }, key)
      if (Array.isArray(page)) throw Error('未获得正文')
      return {
        success: true,
        message: '联网搜索可用',
        search,
        fetch: {
          url,
          title: page.title,
          characters: page.content.length,
          durationMs: Date.now() - start,
        },
      }
    } catch (error) {
      return {
        success: false,
        message:
          error instanceof WebSearchError
            ? error.message
            : '验证失败，请检查有效搜索结果与本机存储',
      }
    }
  }
  async flush() {
    await this.writes
  }
  private plan(options: WebSearchCallOptions) {
    const { source, signal } = options
    if (signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
    const status = this.getStatus()
    if (this.changing || this.verifying || !status.enabled)
      throw new WebSearchError('DISABLED', '联网搜索未启用或正在更新')
    const backend =
      source === 'claude-code'
        ? 'claudeCode'
        : source === 'codex' || source === 'opencode' || source === 'agy'
          ? source
          : 'owner'
    // These two callers are user-facing surfaces, not agents. Both still obey service and usage limits.
    if (
      source !== 'global-search' &&
      source !== 'techdaily' &&
      !webSearchBackendEnabled(status.backends, backend)
    )
      throw new WebSearchError('DISABLED', '未授权此调用方使用联网搜索')
    if (status.state === 'limit-reached') throw new WebSearchError('LIMIT_REACHED', status.reason!)
    const plan = planSearch(
      status.policy,
      status.providers,
      source === 'techdaily' ? { strategy: 'single', providers: ['deepseek'] } : options.choice,
    )
    if (!plan.providers.length)
      throw new WebSearchError(
        'MISSING_KEY',
        plan.skipped.join('，') + '。请在 Studio 设置 → 联网搜索中检查配置',
      )
    return plan
  }

  async search(input: SearchInput, options: WebSearchCallOptions) {
    return (await this.searchWithReport(input, options)).results
  }
  async searchWithReport(input: SearchInput, options: WebSearchCallOptions) {
    const query = input.query.trim()
    if (!query || [...query].length > 128 || !Number.isFinite(input.count ?? 1))
      throw new WebSearchError('INVALID_INPUT', '搜索词需要 1–128 个字符')
    const count = Math.min(
      50,
      Math.max(1, Math.trunc(input.count ?? this.state.settings.resultCount)),
    )
    const plan = this.plan(options)
    const run = async (id: SearchProviderId) => {
      try {
        const value = await this.invoke(
          id,
          { query, count, needContent: input.needContent === true },
          options,
        )
        if (!Array.isArray(value)) throw Error()
        return { id, items: value }
      } catch (error) {
        if (!(error instanceof WebSearchError) || error.code === 'CANCELLED') throw error
        return { id, error }
      }
    }
    const outcomes: Awaited<ReturnType<typeof run>>[] = []
    if (plan.strategy === 'parallel') {
      outcomes.push(...(await Promise.all(plan.providers.map(run))))
    } else {
      for (const id of plan.providers) {
        const out = await run(id)
        outcomes.push(out)
        if (out.items?.length || out.error?.code === 'LIMIT_REACHED') break
      }
    }
    if (options.signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
    const groups = outcomes.flatMap((o) => (o.items ? [o.items] : []))
    const errors = outcomes.flatMap((o) => (o.error ? [o.error] : []))
    if (errors.length && !groups.some((group) => group.length)) {
      throw new WebSearchError(
        errors[0].code,
        errors.map((error) => error.message).join('，'),
        errors[0].status,
      )
    }
    return {
      strategy: plan.strategy,
      skipped: plan.skipped,
      attempts: outcomes.map((o) => ({
        provider: o.id,
        count: o.items?.length,
        error: o.error?.message,
      })),
      results: mergeSearchResults(groups, count),
    }
  }
  async fetchPage(input: { url: string }, options: WebSearchCallOptions) {
    const url = publicUrl(input.url)
    const id = this.plan(options).providers[0]
    const page = await this.invoke(id, { url }, options)
    if (Array.isArray(page)) throw new WebSearchError('UPSTREAM', '网页内容格式错误')
    return page
  }

  // A single queue also bounds simultaneous calls from different Agent sessions.
  private wait(signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', cancel)
        this.inflight++
        resolve()
      }
      const cancel = () => {
        this.waiting.splice(this.waiting.indexOf(start), 1)
        reject(new WebSearchError('CANCELLED', '已取消'))
      }
      this.waiting.push(start)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  private async invoke(
    id: SearchProviderId,
    input: Parameters<typeof callProvider>[3],
    options: WebSearchCallOptions,
    draft?: string,
  ) {
    const { signal, source } = options
    if (signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
    const settings = this.state.settings
    if (this.inflight >= (settings.policy ?? DEFAULT_POLICY).concurrency) await this.wait(signal)
    else this.inflight++
    let pending: Promise<void> | undefined
    try {
      if (signal?.aborted) throw new WebSearchError('CANCELLED', '已取消')
      if (draft === undefined) {
        const usage = this.currentUsage()
        if (
          settings.monthlyLimit &&
          usage.search + usage.fetch + this.inflight > settings.monthlyLimit
        )
          throw new WebSearchError('LIMIT_REACHED', '本月剩余额度已有请求正在使用或已达上限')
        if (!this.plan(options).providers.includes(id))
          throw new WebSearchError('DISABLED', '该服务已停用')
      }
      const key =
        draft ??
        (id === 'deepseek'
          ? this.resolveKey(settings.keySource)
          : this.state.connections?.[id]?.keyless
            ? ''
            : this.credential(id)?.apiKey)
      if (key == null) throw new WebSearchError('MISSING_KEY', '请重新验证搜索密钥')
      const kind = 'query' in input ? 'search' : 'fetch'
      // A queued request can outlive a change of device permission.
      if (options.access && !options.access.isGranted()) {
        options.access.blocked('revoked')
        throw new WebSearchError('DISABLED', '任务联网授权已失效')
      }
      let response
      options.access?.observe(id, 'used')
      try {
        response = await callProvider(this.fetchImpl, id, key, input, signal)
      } catch (error) {
        options.access?.observe(id, 'failed')
        pending = this.record(id, source, kind, true)
        throw error
      }
      const empty = Array.isArray(response.value) && !response.value.length
      options.access?.observe(id, empty ? 'empty' : 'succeeded')
      pending = this.record(id, source, kind, empty, response.credits)
      return response.value
    } finally {
      this.inflight--
      this.waiting.shift()?.()
      await pending
    }
  }
  private currentUsage(): WebSearchMonthUsage {
    return this.getUsage(monthOf(this.now()))
  }

  private async record(
    id: SearchProviderId,
    source: WebSearchSource,
    kind: 'search' | 'fetch',
    failed: boolean,
    credits?: number,
  ): Promise<void> {
    const month = monthOf(this.now())
    let usage = this.state.usage.find((item) => item.month === month)
    if (!usage) {
      usage = emptyUsage(month)
      this.state.usage = [usage, ...this.state.usage].slice(0, USAGE_MONTHS_KEPT)
    }
    usage.byProvider ??= {
      deepseek: { search: usage.search, fetch: usage.fetch, failed: usage.failed },
    }
    const row = (usage.byProvider[id] ??= { search: 0, fetch: 0, failed: 0 })
    if (credits !== undefined) row.credits = (row.credits ?? 0) + credits
    if (failed) {
      usage.failed++
      row.failed++
    }
    // Unknown charges consume the local cap. Only DeepSeek exempts unsuccessful requests.
    if (!failed || id !== 'deepseek') {
      row[kind]++
      usage[kind]++
      const bucket = (usage.bySource[source] ??= { search: 0, fetch: 0 })
      bucket[kind]++
    }
    await this.persist()
  }

  private persist(state = this.state): Promise<void> {
    if (!this.loaded) return Promise.resolve()
    const snapshot = JSON.stringify(state, null, 2)
    const path = this.deps.statePath
    this.writes = this.writes
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        const temporary = `${path}.${process.pid}.tmp`
        await writeFile(temporary, snapshot, { mode: 0o600 })
        await rename(temporary, path)
      })
    return this.writes
  }
}

function emptyUsage(month: string): WebSearchMonthUsage {
  return { month, search: 0, fetch: 0, failed: 0, bySource: {} }
}

function monthOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}
