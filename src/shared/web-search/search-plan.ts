import {
  SEARCH_NAMES,
  type SearchPolicy,
  type SearchProviderId,
  type SearchProviderStatus,
  type TaskSearchChoice,
} from './web-search-types'

export function enabledSearchProviders(policy: SearchPolicy, rows: SearchProviderStatus[]) {
  return policy.order.filter((id) => rows.some((r) => r.id === id && r.enabled && r.verifiedAt))
}

/** This plan is also used in Settings. Only main may execute it. */
export function planSearch(
  policy: SearchPolicy,
  rows: SearchProviderStatus[],
  choice: TaskSearchChoice = {},
) {
  const specified = choice.providers ?? []
  const strategy =
    choice.strategy ??
    (specified.length ? (specified.length === 1 ? 'single' : 'parallel') : policy.strategy)
  const ready = enabledSearchProviders(policy, rows)
  const order =
    strategy === 'single'
      ? [specified[0] ?? policy.single]
      : strategy === 'priority'
        ? [...specified, ...policy.order.filter((id) => !specified.includes(id))]
        : specified.length
          ? specified
          : policy.order
  const providers = order.filter((id) => ready.includes(id))
  const skipped = order
    .filter((id) => !ready.includes(id))
    .map((id) => SEARCH_NAMES[id] + ' 未启用或未验证')
  return { strategy, providers, skipped }
}

export function mergeSearchResults<T extends { url: string; providers?: SearchProviderId[] }>(
  groups: T[][],
  count: number,
) {
  const seen = new Map<string, T>()
  // Interleave ranks, independent of network speed. Preserve all origins for duplicate URLs.
  for (let i = 0; i < Math.max(0, ...groups.map((g) => g.length)); i++) {
    for (const group of groups) {
      const item = group[i]
      if (!item) continue
      const url = new URL(item.url)
      url.hash = ''
      const prior = seen.get(url.href)
      if (prior)
        prior.providers = [...new Set([...(prior.providers ?? []), ...(item.providers ?? [])])]
      else seen.set(url.href, { ...item })
    }
  }
  return [...seen.values()].slice(0, count)
}
