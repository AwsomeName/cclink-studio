export const WEB_SEARCH_TOOL_NAMES = ['web_search', 'web_fetch'] as const
export const SEARCH_IDS = ['deepseek', 'you', 'tavily', 'exa', 'doubao'] as const
export const DEFAULT_SEARCH_ORDER = ['you', 'exa', 'tavily', 'doubao', 'deepseek'] as const
export type SearchProviderId = (typeof SEARCH_IDS)[number]
export const SEARCH_NAMES = {
  deepseek: 'DeepSeek',
  you: 'You.com',
  tavily: 'Tavily',
  exa: 'Exa',
  doubao: '豆包搜索',
} as const
export const SEARCH_STRATEGIES = {
  single: '仅用一家',
  priority: '按序优先',
  parallel: '并发搜索',
  agent: 'Agent 自选',
} as const
export interface SearchPolicy {
  strategy: keyof typeof SEARCH_STRATEGIES
  single: SearchProviderId
  order: SearchProviderId[]
  concurrency: number
}
export const DEFAULT_POLICY: SearchPolicy = {
  strategy: 'priority',
  single: 'you',
  order: [...DEFAULT_SEARCH_ORDER],
  concurrency: 2,
}
export function searchTier(id: SearchProviderId, keyless: boolean) {
  if (id === 'you') return keyless ? '免费优先' : '账户计费'
  return id === 'deepseek' ? '按量付费' : '含免费额度'
}
export type SearchCooldown = Readonly<{ status: 429 | 402; until: number }>
export interface SearchProviderStatus {
  readonly cooldown?: SearchCooldown
  id: SearchProviderId
  enabled: boolean
  configured: boolean
  keyless: boolean
  verifiedAt?: string
}
export type ProviderAction =
  | { action: 'verify'; id: Exclude<SearchProviderId, 'deepseek'>; key?: string; keyless?: boolean }
  | { action: 'clear'; id: Exclude<SearchProviderId, 'deepseek'> }
  | { action: 'toggle'; id: SearchProviderId; enabled: boolean }
export const SEARCH_CREDENTIAL_PREFIX = 'extension:studio-search:'
export type TaskSearchChoice = {
  strategy?: 'single' | 'priority' | 'parallel'
  providers?: SearchProviderId[]
}

/** Who made a web search call; used for the per-source usage breakdown. */
export type WebSearchSource =
  | 'codex'
  | 'claude-code'
  | 'opencode'
  | 'agy'
  | 'owner'
  | 'decision'
  | 'verify'
  | 'techdaily'
  | 'global-search'

export const WEB_SEARCH_SOURCE_LABELS: Record<WebSearchSource, string> = {
  codex: 'Codex 会话',
  'claude-code': 'Claude Code 会话',
  opencode: 'OpenCode 会话',
  agy: 'agy 会话',
  owner: 'Bot 调研',
  decision: '公司 · 帮我想清楚',
  verify: '设置 · 验证',
  techdaily: '科技日报',
  'global-search': '全局搜索',
}

/** Which agents may see web_search / web_fetch once the service is enabled. */
export interface WebSearchBackendAccess {
  codex: boolean
  claudeCode: boolean
  opencode?: boolean
  agy?: boolean
  owner: boolean
}

export function webSearchBackendEnabled(
  backends: WebSearchBackendAccess,
  key: keyof WebSearchBackendAccess,
) {
  // Keys added later are missing from saved settings and start switched on.
  return backends[key] ?? (key === 'opencode' || key === 'agy')
}

export type WebSearchKeySource = 'agent' | 'own'

export const WEB_SEARCH_OWN_CREDENTIAL_ID = 'extension:deepseek-search:default'
/** DeepSeek list price: $0.75 per 1,000 successful Search or Fetch requests. */
export const WEB_SEARCH_PRICE_PER_CALL_USD = 0.00075
export const WEB_SEARCH_RESULT_COUNTS = [5, 10, 20] as const

export interface WebSearchMonthUsage {
  month: string
  search: number
  fetch: number
  failed: number
  byProvider?: Partial<
    Record<SearchProviderId, { search: number; fetch: number; failed: number; credits?: number }>
  >
  bySourceAndProvider?: Partial<
    Record<WebSearchSource, Partial<Record<SearchProviderId, { search: number; fetch: number }>>>
  >
  bySource: Partial<Record<WebSearchSource, { search: number; fetch: number }>>
}

export type WebSearchState =
  /** Enabled and a service is available. */
  | 'ready'
  /** The user has not enabled web search. */
  | 'disabled'
  /** Enabled, but no verified service is available. */
  | 'missing-key'
  /** Monthly cap reached; calls are refused until next month or a higher cap. */
  | 'limit-reached'
  | 'cooldown'

export interface WebSearchStatus {
  policy: SearchPolicy
  providers: SearchProviderStatus[]
  state: WebSearchState
  reason?: string
  enabled: boolean
  keySource: WebSearchKeySource
  /** A DeepSeek key is saved for Claude Code (provider = deepseek). */
  agentKeyAvailable: boolean
  ownKeyConfigured: boolean
  monthlyLimit: number
  resultCount: number
  backends: WebSearchBackendAccess
  usage: WebSearchMonthUsage
  lastVerifiedAt?: string
}

export interface WebSearchSettingsInput {
  policy?: SearchPolicy
  enabled: boolean
  keySource: WebSearchKeySource
  /** 0 means no cap. */
  monthlyLimit: number
  resultCount: number
  backends: WebSearchBackendAccess
}

export type GlobalSearchQuery =
  | { source: 'web'; query: string; provider?: SearchProviderId; requestId?: number }
  | { source: 'github' | 'arxiv'; query: string }
export type GlobalSearchHit = Pick<WebSearchResultItem, 'title' | 'url' | 'snippet'>

export interface WebSearchResultItem {
  providers?: SearchProviderId[]
  title: string
  url: string
  snippet: string
  summary: string
  content?: string
  siteName: string | null
  date: string | null
}

export interface WebSearchVerifyResult {
  success: boolean
  message: string
  search?: { query: string; resultCount: number; durationMs: number }
  fetch?: { url: string; title: string; characters: number; durationMs: number }
}

export type WebSearchResult<T> = { success: true; data: T } | { success: false; error: string }
