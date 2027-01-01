import {
  SEARCH_NAMES,
  type SearchCooldown,
  type SearchPolicy,
  type SearchProviderId,
  type SearchProviderStatus,
  type TaskSearchChoice,
} from './web-search-types'

export function cooldownLabel(cooldown: SearchCooldown, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((cooldown.until - now) / 1000))
  return `HTTP ${cooldown.status} ${cooldown.status === 429 ? '限流' : '余额不足'}，冷却剩余 ${Math.floor(seconds / 60)}分${seconds % 60}秒`
}

export function enabledSearchProviders(
  policy: SearchPolicy,
  rows: SearchProviderStatus[],
  now = Date.now(),
) {
  return policy.order.filter((id) =>
    rows.some(
      (r) => r.id === id && r.enabled && r.verifiedAt && (!r.cooldown || r.cooldown.until <= now),
    ),
  )
}

/** The same scope is used for search, page reads and previews, even when a named service is offline. */
export function planSearch(
  policy: SearchPolicy,
  rows: SearchProviderStatus[],
  choice: TaskSearchChoice = {},
  { serial = false, now = Date.now() } = {},
) {
  const specified = choice.providers ?? []
  const selected =
    choice.strategy ??
    (specified.length ? (specified.length === 1 ? 'single' : 'parallel') : policy.strategy)
  const strategy = serial && selected !== 'single' ? 'priority' : selected
  const ready = enabledSearchProviders(policy, rows, now)
  const scope =
    selected === 'single'
      ? [specified[0] ?? policy.single]
      : // A single preference can fall through globally. A named group bounds this turn.
        selected === 'priority' && specified.length < 2
        ? [...specified, ...policy.order.filter((id) => !specified.includes(id))]
        : specified.length
          ? specified
          : policy.order
  const providers = scope.filter((id) => ready.includes(id))
  const cooling = rows.filter(
    (r) =>
      scope.includes(r.id) && r.enabled && r.verifiedAt && r.cooldown && r.cooldown.until > now,
  )
  const skipped = scope
    .filter((id) => !ready.includes(id))
    .map((id) => {
      const cooldown = cooling.find((r) => r.id === id)?.cooldown
      return SEARCH_NAMES[id] + (cooldown ? ' ' + cooldownLabel(cooldown, now) : ' 未启用或未验证')
    })
  return { strategy, providers, skipped, scope, cooling }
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
