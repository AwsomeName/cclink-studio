import { defineIpcCall } from './contract'
import type {
  GlobalSearchQuery,
  GlobalSearchHit,
  ProviderAction,
  WebSearchMonthUsage,
  WebSearchResult,
  WebSearchSettingsInput,
  WebSearchStatus,
  WebSearchVerifyResult,
} from '../web-search/web-search-types'

export const webSearchIpc = {
  query: defineIpcCall<[GlobalSearchQuery], WebSearchResult<GlobalSearchHit[]>>('web-search:query'),
  cancelQuery: defineIpcCall<[number], WebSearchResult<void>>('web-search:cancel-query'),
  provider: defineIpcCall<[ProviderAction], WebSearchResult<WebSearchStatus>>(
    'web-search:provider',
  ),
  getStatus: defineIpcCall<[], WebSearchResult<WebSearchStatus>>('web-search:get-status'),
  saveSettings: defineIpcCall<[WebSearchSettingsInput], WebSearchResult<WebSearchStatus>>(
    'web-search:save-settings',
  ),
  verify: defineIpcCall<[WebSearchSettingsInput], WebSearchResult<WebSearchVerifyResult>>(
    'web-search:verify',
  ),
  getUsage: defineIpcCall<[string], WebSearchResult<WebSearchMonthUsage>>('web-search:get-usage'),
} as const

export interface WebSearchApiContract {
  query(input: GlobalSearchQuery): Promise<WebSearchResult<GlobalSearchHit[]>>
  cancelQuery(requestId: number): Promise<WebSearchResult<void>>
  provider(input: ProviderAction): Promise<WebSearchResult<WebSearchStatus>>
  getStatus(): Promise<WebSearchResult<WebSearchStatus>>
  saveSettings(input: WebSearchSettingsInput): Promise<WebSearchResult<WebSearchStatus>>
  verify(input: WebSearchSettingsInput): Promise<WebSearchResult<WebSearchVerifyResult>>
  getUsage(month: string): Promise<WebSearchResult<WebSearchMonthUsage>>
}
