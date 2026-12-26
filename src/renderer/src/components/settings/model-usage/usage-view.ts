import type { UsageGroup, UsagePeriod, UsageTotals } from '@shared/model-usage'
export const DAY = 86400000
export const dateAt = (time: number) => new Date(time + 8 * 3600000).toISOString().slice(0, 10)
export const midnight = (date: string) => Date.parse(`${date}T00:00:00+08:00`)
export const nextDate = (date: string, days = 1) => dateAt(midnight(date) + days * DAY)
export const compact = (n: number | null) =>
  n === null
    ? '未提供'
    : n >= 1e9
      ? `${(n / 1e9).toFixed(2)}B`
      : n >= 1e6
        ? `${(n / 1e6).toFixed(2)}M`
        : n >= 1e3
          ? `${(n / 1e3).toFixed(1)}K`
          : n.toLocaleString()
export const total = (row?: UsageTotals) =>
  row
    ? ['input', 'output', 'cacheRead', 'cacheWrite'].reduce(
        (sum, field) => sum + (row.tokens[field as keyof UsageTotals['tokens']].value ?? 0),
        0,
      )
    : 0
export function dates(from: string, to: string) {
  const result: string[] = []
  for (let at = midnight(from); at <= midnight(to); at += DAY) result.push(dateAt(at))
  return result
}
/** No records is zero only when the complete day was observed on this installation. */
export function dayCoverage(
  date: string,
  periods: UsagePeriod[],
  originId: string,
): 'observed' | 'partial' | 'unrecorded' {
  const from = midnight(date),
    to = from + DAY
  const ranges = periods
    .filter((p) => p.originId === originId && p.state === 'recording')
    .map((p) => [Math.max(from, Date.parse(p.from)), Math.min(to, Date.parse(p.to))])
    .filter(([a, b]) => a < b)
    .sort((a, b) => a[0] - b[0])
  let end = from,
    covered = 0
  for (const [a, b] of ranges) {
    covered += Math.max(0, b - Math.max(a, end))
    end = Math.max(end, b)
  }
  const degraded = periods.some(
    (p) =>
      p.originId === originId &&
      p.state === 'degraded' &&
      Date.parse(p.from) < to &&
      Date.parse(p.to) > from,
  )
  return covered >= DAY && !degraded ? 'observed' : covered > 0 ? 'partial' : 'unrecorded'
}
export function periodKey(date: string, granularity: 'day' | 'week' | 'month') {
  if (granularity === 'month') return date.slice(0, 7)
  if (granularity === 'week') {
    const weekday = new Date(`${date}T12:00:00+08:00`).getUTCDay()
    return nextDate(date, -((weekday + 6) % 7))
  }
  return date
}
export function activityStreak(days: UsageGroup[], endDate: string) {
  const active = new Set(days.filter((day) => day.calls > 0).map((day) => day.name))
  let n = 0
  for (let date = endDate; active.has(date); date = nextDate(date, -1)) n++
  return n
}

/**
 * Share of cache-read tokens out of total input context (`input + cacheRead + cacheWrite`).
 * Returns null when required fields are missing or denominator is zero.
 */
export function cacheReadShare(tokens: UsageTotals['tokens']): number | null {
  const input = tokens.input.value
  const cacheRead = tokens.cacheRead.value
  if (input === null || cacheRead === null) return null
  const cacheWrite = tokens.cacheWrite.value ?? 0
  const denom = input + cacheRead + cacheWrite
  if (denom <= 0) return null
  return (cacheRead / denom) * 100
}

export type DatePreset = 'today' | 'week' | 'month' | '30'

export function presetStartDate(kind: DatePreset, today: string): string {
  if (kind === 'today') return today
  if (kind === 'month') return `${today.slice(0, 7)}-01`
  if (kind === 'week') {
    return nextDate(today, -((new Date(`${today}T12:00:00+08:00`).getUTCDay() + 6) % 7))
  }
  return nextDate(today, -29)
}

export function activeDatePreset(from: string, to: string, today: string): DatePreset | null {
  if (to !== today) return null
  for (const kind of ['today', 'week', 'month', '30'] as const) {
    if (from === presetStartDate(kind, today)) return kind
  }
  return null
}
