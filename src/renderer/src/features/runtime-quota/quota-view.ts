import type {
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotPeriodType,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
} from '@shared/compute-slots'

import { AGY_MIN_VERSION, versionAtLeast } from '@shared/agent-runtime'
import { agyPoolId, runtimeQuotaStatus } from '@shared/compute-slots'
import {
  isHiddenByDefault,
  isWindowStale,
  missingResetDetails,
} from '../../components/settings/compute-slots/compute-slots-view'

export { isWindowStale }

/**
 * Pure presentation rules for the runtime quota entries (status bar, popover, Agent runtime menu).
 * Values that were not reported stay unknown: nothing here fills in 0 % or 100 %.
 */
export type QuotaLevel = 'unchecked' | 'unknown' | 'ok' | 'high' | 'tight' | 'exhausted'

export function quotaLevel(used: number | null): Exclude<QuotaLevel, 'unchecked'> {
  if (used === null) return 'unknown'
  if (used >= 100) return 'exhausted'
  if (used >= 90) return 'tight'
  if (used >= 80) return 'high'
  return 'ok'
}

const SHORT_PERIOD: Record<ComputeSlotQuotaWindow['periodType'], string> = {
  five_hour: '5h',
  weekly: '周',
  seven_day: '7天',
  monthly: '月',
  unknown: '',
}

/** Short runtime name for the status bar (`Claude Code` → `Claude`). */
export function shortRuntimeName(runtime: ComputeSlotRuntime): string {
  if (runtime.runtimeId === 'antigravity') return 'agy'
  if (runtime.runtimeId === 'claude-code' || runtime.runtimeId === 'claude-local') return 'Claude'
  return runtime.name.replace(/（.*?）|\(.*?\)/g, '').trim()
}

const ROW_PERIOD_ORDER: Record<string, number> = {
  five_hour: 0,
  weekly: 1,
  seven_day: 2,
  monthly: 3,
  unknown: 4,
}

export function compareWindowPeriods(a: ComputeSlotQuotaWindow, b: ComputeSlotQuotaWindow): number {
  return (ROW_PERIOD_ORDER[a.periodType] ?? 9) - (ROW_PERIOD_ORDER[b.periodType] ?? 9)
}

const AGY_POOL_ORDER = { gemini: 0, 'claude-gpt': 1 } as const

/** Keep the same pool and period order in the popover and the full board. */
export function sortedAgyWindows(
  windows: readonly ComputeSlotQuotaWindow[],
): ComputeSlotQuotaWindow[] {
  const order = (window: ComputeSlotQuotaWindow) => {
    const pool = agyPoolId(window)
    return pool ? AGY_POOL_ORDER[pool] : 2
  }
  return windows.slice().sort((a, b) => order(a) - order(b) || compareWindowPeriods(a, b))
}

export interface QuotaBucketDisplay {
  label: string
  title: string | null
}

/**
 * Centralized localization for agy quota bucket names.
 * Unknown bucket names keep their original text; English originals stay in `title`.
 */
export function formatQuotaBucket(raw: string): QuotaBucketDisplay {
  const trimmed = raw.trim()
  if (/^claude and gpt models$/i.test(trimmed)) {
    return {
      label: 'Claude / GPT 共用池',
      title: `agy 订阅中 Claude 与 GPT 模型共用这一份额度，与 Claude 订阅无关（${trimmed}）`,
    }
  }
  if (/^gemini models$/i.test(trimmed)) {
    return {
      label: 'Gemini 模型池',
      title: trimmed,
    }
  }
  return {
    label: raw,
    title: /[A-Za-z]/.test(trimmed) ? trimmed : null,
  }
}

/** Localized window heading (bucket/scope + optional title) for popover cards and board rows. */
export function formatQuotaWindowLabel(window: ComputeSlotQuotaWindow): {
  label: string
  title: string | null
  hasScope: boolean
} {
  if (window.scope) {
    const bucket = formatQuotaBucket(window.scope)
    return {
      label: bucket.label,
      title: bucket.title ?? window.scope,
      hasScope: true,
    }
  }
  const sep = window.label.indexOf(' · ')
  if (sep > 0) {
    const head = window.label.slice(0, sep)
    const rest = window.label.slice(sep + 3)
    const bucket = formatQuotaBucket(head)
    if (bucket.label !== head || bucket.title !== null) {
      return {
        label: `${bucket.label} · ${rest}`,
        title: bucket.title ?? window.label,
        hasScope: false,
      }
    }
  }
  const bucket = formatQuotaBucket(window.label)
  return {
    label: bucket.label,
    title: bucket.title,
    hasScope: false,
  }
}

/** True when a runtime only uses API-key pay-as-you-go billing (no periodic subscription cap). */
export function isPayAsYouGoRuntime(runtime: ComputeSlotRuntime): boolean {
  return (
    runtime.accounts.length > 0 &&
    runtime.accounts.every((account) => account.authState === 'api-key')
  )
}

/**
 * Studio's built-in `local` Claude Code never reads `~/.claude` subscription credentials;
 * it only runs with Studio's pay-as-you-go API key (configured or not).
 */
export function isStudioDirectPaygClaude(
  runtime: ComputeSlotRuntime,
  source: ComputeSlotNode['source'] = 'local',
): boolean {
  if (source !== 'local' || runtime.runtimeId !== 'claude-code') return false
  if (isPayAsYouGoRuntime(runtime)) return true
  return (
    !runtime.accounts.some((account) => account.windows.length > 0) &&
    (runtime.isolationNote !== null ||
      (runtime.executionScope === 'studio-direct' &&
        runtime.status === 'not-logged-in' &&
        runtime.accounts.length === 0))
  )
}

/**
 * Provider name for Studio's built-in API-key Claude runtime (e.g. `deepseek`, `anthropic`),
 * empty string when configured without a provider suffix, or `null` when no API key is configured.
 */
export function localPaygClaudeProvider(board: ComputeSlotBoard | null): string | null {
  const local = board?.nodes.find((node) => node.source === 'local')
  const claude = local?.runtimes.find((runtime) => runtime.runtimeId === 'claude-code')
  const account = claude?.accounts.find((item) => item.authState === 'api-key')
  if (!account) return null
  const label = account.displayLabel.trim()
  const paren = /^API\s*Key\s*[（(](.+)[）)]$/i.exec(label)
  if (paren) return paren[1].trim()
  const dotted = /^API\s*Key\s*[·:]\s*(.+)$/i.exec(label)
  if (dotted) return dotted[1].trim()
  return /^API\s*Key$/i.test(label) ? '' : label
}

/**
 * The subscription a runtime draws on. Studio's own `claude-local` lane and the `claude-code`
 * runtime a CodexHost on this computer reports are the same Claude subscription, so they share
 * one slot and one card; every other runtime is its own subscription.
 */
export function quotaSubscriptionKey(runtimeId: string): string {
  return runtimeId === 'claude-code' || runtimeId === 'claude-local' ? 'claude' : runtimeId
}

const PERIOD_DURATION_MS: Record<ComputeSlotPeriodType, number | null> = {
  five_hour: 5 * 60 * 60_000,
  weekly: 7 * 24 * 60 * 60_000,
  seven_day: 7 * 24 * 60 * 60_000,
  monthly: 30 * 24 * 60 * 60_000,
  unknown: null,
}

const SHORT_PERIOD_RANK: Record<ComputeSlotPeriodType, number> = {
  five_hour: 0,
  weekly: 1,
  seven_day: 1,
  monthly: 2,
  unknown: 3,
}

const LONG_PERIOD_RANK: Record<ComputeSlotPeriodType, number> = {
  monthly: 0,
  weekly: 1,
  seven_day: 1,
  five_hour: 2,
  unknown: 3,
}

const COOLING_OFF_MS = 15 * 60_000
const URGENCY_BASE_WEIGHT = 0.4
const URGENCY_TIME_WEIGHT = 0.6
const SCORE_BUCKET_SIZE = 0.5

const SUBSCRIPTION_ORDER = ['codex', 'antigravity', 'claude']

/** At most this many runtimes sit side by side in the status bar; the rest become `+N`. */
export const MAX_STATUS_SEGMENTS = 3

function windowTimeLeftMs(window: ComputeSlotQuotaWindow, now: number): number | null {
  if (!window.resetsAt) return null
  const resetTime = Date.parse(window.resetsAt)
  if (!Number.isFinite(resetTime) || resetTime <= now) return null
  return resetTime - now
}

interface WindowUrgencyMetrics {
  used: number
  timeLeftMs: number | null
  tier: 1 | 2 | 3
  score: number
}

function windowUrgencyMetrics(window: ComputeSlotQuotaWindow, now: number): WindowUrgencyMetrics {
  const used = window.usedPercent ?? 0
  const timeLeftMs = windowTimeLeftMs(window, now)
  const durationMs = PERIOD_DURATION_MS[window.periodType]
  const r =
    timeLeftMs !== null && durationMs !== null
      ? Math.min(1, Math.max(0, timeLeftMs / durationMs))
      : 0.5
  const coolingOff = timeLeftMs !== null && timeLeftMs <= COOLING_OFF_MS
  const tier: 1 | 2 | 3 = used >= 100 ? 3 : used >= 90 && !coolingOff ? 2 : 1
  const score = used * (URGENCY_BASE_WEIGHT + URGENCY_TIME_WEIGHT * r)
  return { used, timeLeftMs, tier, score }
}

/**
 * Three-tier urgency comparator (< 0 means `a` is more urgent than `b`).
 * Layer 3 (exhausted) prefers longer remaining lockout; Layer 2 (>= 90% and > 15m left) and
 * Layer 1 compete by time-weighted score `used * (0.4 + 0.6 * r)`.
 */
export function compareWindowsByUrgency(
  a: ComputeSlotQuotaWindow,
  b: ComputeSlotQuotaWindow,
  now: number,
): number {
  if (a.usedPercent === null && b.usedPercent === null) return 0
  if (a.usedPercent === null) return 1
  if (b.usedPercent === null) return -1

  const ma = windowUrgencyMetrics(a, now)
  const mb = windowUrgencyMetrics(b, now)
  if (ma.tier !== mb.tier) return mb.tier - ma.tier

  if (ma.tier === 3) {
    if (ma.timeLeftMs !== null && mb.timeLeftMs !== null) {
      return mb.timeLeftMs - ma.timeLeftMs
    }
    if (ma.timeLeftMs !== null && mb.timeLeftMs === null) return -1
    if (ma.timeLeftMs === null && mb.timeLeftMs !== null) return 1
    return LONG_PERIOD_RANK[a.periodType] - LONG_PERIOD_RANK[b.periodType]
  }

  // Pairwise epsilon ties can cycle. Fixed half-point bands define a transitive order.
  const bandDiff =
    Math.floor(mb.score / SCORE_BUCKET_SIZE) - Math.floor(ma.score / SCORE_BUCKET_SIZE)
  if (bandDiff !== 0) return bandDiff
  if (ma.used !== mb.used) return mb.used - ma.used
  const periodDiff = SHORT_PERIOD_RANK[a.periodType] - SHORT_PERIOD_RANK[b.periodType]
  if (periodDiff !== 0) return periodDiff
  if (ma.timeLeftMs !== null && mb.timeLeftMs !== null) return ma.timeLeftMs - mb.timeLeftMs
  if (ma.timeLeftMs !== null) return -1
  if (mb.timeLeftMs !== null) return 1
  return 0
}

/** Picks one window per runtime by three-tier urgency; skips null and stale windows. */
export function representativeWindow(
  runtime: ComputeSlotRuntime,
  now: number,
): ComputeSlotQuotaWindow | null {
  let best: ComputeSlotQuotaWindow | null = null
  for (const account of runtime.accounts) {
    for (const window of account.windows) {
      if (window.usedPercent === null || isWindowStale(window, now)) continue
      if (!best || compareWindowsByUrgency(window, best, now) < 0) best = window
    }
  }
  return best
}

/** Compact countdown for the status bar, e.g. `1h12m`; null when unknown or already passed. */
export function shortCountdown(resetsAt: string | null, now: number): string | null {
  if (!resetsAt) return null
  const time = Date.parse(resetsAt)
  if (!Number.isFinite(time) || time <= now) return null
  const minutes = Math.max(1, Math.round((time - now) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  return days > 0 ? `${days}d${hours}h` : hours > 0 ? `${hours}h${mins}m` : `${mins}m`
}

export interface ResetParts {
  hint?: string
  countdown: string
  clock: string | null
  stale: boolean
}

/* Compact view of the same reset details used by the full board. */
export function formatResetParts(
  resetsAt: string | null,
  now: number,
  usedPercent?: number | null,
  agyWindow?: ComputeSlotQuotaWindow,
): ResetParts | null {
  const time = resetsAt ? Date.parse(resetsAt) : NaN
  if (!Number.isFinite(time)) {
    const details = missingResetDetails(usedPercent, agyWindow)
    if (!details) return null
    return {
      countdown: details.compact ?? details.label,
      hint: details.hint,
      clock: null,
      stale: false,
    }
  }
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, '0')
  const clock = `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (time <= now) {
    return { countdown: '已过重置点 · 待刷新', clock, stale: true }
  }
  return { countdown: `${shortCountdown(resetsAt, now)} 后重置`, clock, stale: false }
}

export interface QuotaSegment {
  runtimeId: string
  shortName: string
  /** `none` when the runtime has no current percentage (signed out, stale, …). */
  level: QuotaLevel | 'none'
  /** Period plus percentage (`周8%`), or a word that is never a number (`未登录`, `待刷新`). */
  text: string
  /** What the icon-only status bar prints: `text`, shortened for non-numeric states (`待刷`, `!`, `—`). */
  short: string
  period: string
  poolLabel?: string | null
  used: number | null
  /** The value came from CodexHost on this computer because Studio itself has none. */
  viaLocalHost: boolean
  /** Countdown shown next to an exhausted value, e.g. `1h12m`. */
  resetShort: string | null
  title: string
}

export interface QuotaStatusSummary {
  mode: 'unchecked' | 'segments' | 'unknown' | 'no-subscription'
  /** Side-by-side local subscription runtimes, in fixed order. */
  segments: QuotaSegment[]
  /** Local subscription runtimes left out of `segments`. */
  overflow: number
  /** The narrow window keeps the most urgent local runtime, even if it overflowed at full width. */
  primary: QuotaSegment | null
  /** Whole-entry label for `aria-label` and the plain fallback text. */
  label: string
  title: string
}

function fallbackText(runtime: ComputeSlotRuntime, now: number): string {
  if (runtime.status === 'not-logged-in') return '未登录'
  if (runtime.status === 'probe-failed') return '失败'
  const hadValue = runtime.accounts.some((account) =>
    account.windows.some((window) => window.usedPercent !== null && isWindowStale(window, now)),
  )
  if (hadValue) return '待刷新'
  if (runtime.observedAt === null) return '未检查'
  return '未知'
}

const SHORT_FALLBACK: Record<string, string> = {
  待刷新: '待刷',
  失败: '!',
  未知: '—',
}

function runtimeOrder(a: ComputeSlotRuntime, b: ComputeSlotRuntime): number {
  const ia = SUBSCRIPTION_ORDER.indexOf(quotaSubscriptionKey(a.runtimeId))
  const ib = SUBSCRIPTION_ORDER.indexOf(quotaSubscriptionKey(b.runtimeId))
  if (ia !== ib) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
  return a.name.localeCompare(b.name)
}

interface BuiltSegment {
  segment: QuotaSegment
  window: ComputeSlotQuotaWindow | null
}

function buildSegment(
  runtime: ComputeSlotRuntime,
  hosts: ComputeSlotNode[],
  now: number,
  fromHostOnly = false,
): BuiltSegment {
  const shortName = shortRuntimeName(runtime)
  let window = fromHostOnly ? null : representativeWindow(runtime, now)
  let via: ComputeSlotNode | null = null
  let fallbackSource = runtime
  if (!window) {
    for (const host of hosts) {
      const key = quotaSubscriptionKey(runtime.runtimeId)
      const same = host.runtimes.find((item) => quotaSubscriptionKey(item.runtimeId) === key)
      if (!same || isPayAsYouGoRuntime(same)) continue
      if (fromHostOnly && fallbackSource === runtime) fallbackSource = same
      const found = representativeWindow(same, now)
      if (found && (!window || compareWindowsByUrgency(found, window, now) < 0)) {
        window = found
        via = host
      }
    }
  }
  if (!window || window.usedPercent === null) {
    const text = fallbackText(fallbackSource, now)
    return {
      window: null,
      segment: {
        runtimeId: runtime.runtimeId,
        shortName,
        level: 'none',
        text,
        short: SHORT_FALLBACK[text] ?? text,
        period: '',
        used: null,
        viaLocalHost: fromHostOnly,
        resetShort: null,
        title: `${runtime.name}：${text}`,
      },
    }
  }
  const used = window.usedPercent
  const level = quotaLevel(used)
  const localizedHeading = formatQuotaWindowLabel(window)
  const periodLabel = SHORT_PERIOD[window.periodType]
  const windowName =
    localizedHeading.hasScope && periodLabel
      ? `${localizedHeading.label} · ${periodLabel}`
      : localizedHeading.label
  const countdown = shortCountdown(window.resetsAt, now)
  const pool =
    runtime.runtimeId === 'antigravity' && level === 'exhausted' ? agyPoolId(window) : null
  const poolLabel = pool === 'gemini' ? 'Gemini' : pool === 'claude-gpt' ? '共用池' : null
  const text = `${poolLabel ? poolLabel + ' ' : ''}${periodLabel}${used}%`
  return {
    window,
    segment: {
      runtimeId: runtime.runtimeId,
      shortName,
      level,
      text,
      short: text,
      period: periodLabel,
      poolLabel,
      used,
      viaLocalHost: via !== null || fromHostOnly,
      resetShort: level === 'exhausted' ? countdown : null,
      title:
        `${runtime.name}：${windowName} 已用 ${used}%` +
        (countdown ? `（${countdown} 后重置）` : '') +
        (via ? `（经${via.name}观测）` : ''),
    },
  }
}

/** Index of the most urgent built segment, or -1 when none has a value. */
function mostUrgent(built: BuiltSegment[], now: number): number {
  let best = -1
  built.forEach((item, index) => {
    if (!item.window) return
    const top = best === -1 ? null : built[best].window
    if (!top || compareWindowsByUrgency(item.window, top, now) < 0) best = index
  })
  return best
}

export function needsRemoteRepair(node: ComputeSlotNode): boolean {
  return ['auth-failed', 'host-key-failed', 'incompatible'].includes(node.status)
}

/** A physical machine includes its direct subscription runtimes and connected loopback hosts. */
export function subscriptionRuntimes(node: ComputeSlotNode): ComputeSlotRuntime[] {
  return node.runtimes.filter(
    (runtime) =>
      !isHiddenByDefault(runtime) &&
      !isPayAsYouGoRuntime(runtime) &&
      !isStudioDirectPaygClaude(runtime, node.source),
  )
}

export function isThisMachineRefreshing(
  board: ComputeSlotBoard | null,
  busy: ReadonlySet<string>,
): boolean {
  return (
    busy.has('this-machine') ||
    !!board?.nodes.some((node) => node.thisMachine && node.status === 'probing')
  )
}

/**
 * Status bar summary: this computer's subscription runtimes side by side in a fixed order, one window each.
 * Pay-as-you-go (`api-key`) runtimes are excluded; when no subscription data exists, a quiet placeholder shows.
 */
export function quotaStatusSummary(
  board: ComputeSlotBoard | null,
  now: number,
): QuotaStatusSummary {
  const nodes = board?.nodes ?? []
  const local = nodes.find((node) => node.source === 'local') ?? null
  const probing = nodes.some((node) => node.thisMachine && node.status === 'probing')
  if (!local || (local.probedAt === null && !local.runtimes.length)) {
    return {
      mode: 'unchecked',
      segments: [],
      overflow: 0,
      primary: null,
      label: probing ? '额度 · 检查中' : '额度 · 未检查',
      title: probing ? '正在检查本机额度' : '还没有检查本机额度',
    }
  }
  const hosts = nodes.filter(
    (node) => node.source === 'codexhost' && node.thisMachine && node.online,
  )
  const localSubscriptions = subscriptionRuntimes(local)
  const localSubKeys = new Set(
    localSubscriptions.map((runtime) => quotaSubscriptionKey(runtime.runtimeId)),
  )
  const hostOnlySubscriptions = new Map<string, ComputeSlotRuntime>()
  for (const host of hosts) {
    for (const runtime of subscriptionRuntimes(host)) {
      const key = quotaSubscriptionKey(runtime.runtimeId)
      if (
        localSubKeys.has(key) ||
        hostOnlySubscriptions.has(key) ||
        !runtime.accounts.some((account) => account.windows.length > 0)
      ) {
        continue
      }
      hostOnlySubscriptions.set(key, runtime)
    }
  }
  const entries = [
    ...localSubscriptions.map((runtime) => ({ runtime, fromHostOnly: false })),
    ...[...hostOnlySubscriptions.values()].map((runtime) => ({ runtime, fromHostOnly: true })),
  ].sort((a, b) => runtimeOrder(a.runtime, b.runtime))

  return summarizeSegments(
    entries.map(({ runtime, fromHostOnly }) => buildSegment(runtime, hosts, now, fromHostOnly)),
    now,
    '订阅额度 · 未接入',
    '本机暂无已接入的订阅额度（点击查看详情或接入 CodexHost）',
  )
}

/** Same summary for one remote host's subscription runtimes; never mixes in another machine. */
export function remoteQuotaSummary(
  runtimes: readonly ComputeSlotRuntime[],
  now: number,
): QuotaStatusSummary {
  return summarizeSegments(
    [...runtimes].sort(runtimeOrder).map((runtime) => buildSegment(runtime, [], now)),
    now,
    '暂无额度',
    '该主机没有可显示的订阅额度',
  )
}

function summarizeSegments(
  built: BuiltSegment[],
  now: number,
  emptyLabel: string,
  emptyTitle: string,
): QuotaStatusSummary {
  const all = built.map((item) => item.segment)
  if (all.length === 0) {
    return {
      mode: 'no-subscription',
      segments: [],
      overflow: 0,
      primary: null,
      label: emptyLabel,
      title: emptyTitle,
    }
  }
  if (all.every((segment) => segment.level === 'none' && segment.text === '未知')) {
    return {
      mode: 'unknown',
      segments: [],
      overflow: 0,
      primary: null,
      label: '额度 · 未知',
      title: '已检查，但没有读到任何额度百分比',
    }
  }
  // Alarms claim slots first, most urgent first; the fixed order fills the rest and the
  // display keeps the fixed order.
  const alarms = built
    .filter(
      (item): item is BuiltSegment & { window: ComputeSlotQuotaWindow } =>
        item.window !== null && windowUrgencyMetrics(item.window, now).tier >= 2,
    )
    .sort((a, b) => compareWindowsByUrgency(a.window, b.window, now))
  const chosen = new Set<BuiltSegment>(alarms.slice(0, MAX_STATUS_SEGMENTS))
  for (const item of built) {
    if (chosen.size >= MAX_STATUS_SEGMENTS) break
    chosen.add(item)
  }
  const primary = built[Math.max(0, mostUrgent(built, now))].segment
  const segments = built
    .filter((item) => chosen.has(item))
    .map(({ segment }) =>
      segment !== primary && segment.resetShort ? { ...segment, resetShort: null } : segment,
    )
  const label = `额度 · ${all.map((segment) => `${segment.shortName} ${segment.text}`).join(' · ')}`
  const lines = all.map((segment) => segment.title)
  return {
    mode: 'segments',
    segments,
    overflow: all.length - segments.length,
    primary,
    label,
    title: lines.join('\n'),
  }
}

/** One line for a runtime from cached data, e.g. `5 小时已用 42%`; null when nothing is known. */
export function runtimeQuotaLine(
  board: ComputeSlotBoard | null,
  runtimeId: string,
  now: number,
): { text: string; level: QuotaLevel } | null {
  const local = board?.nodes.find((node) => node.source === 'local')
  const runtime = local?.runtimes.find((item) => item.runtimeId === runtimeId)
  if (!runtime || runtime.observedAt === null || isPayAsYouGoRuntime(runtime)) return null
  let top: ComputeSlotQuotaWindow | null = null
  for (const account of runtime.accounts) {
    for (const window of account.windows) {
      if (window.usedPercent === null || isWindowStale(window, now)) continue
      if (!top || window.usedPercent > (top.usedPercent ?? -1)) top = window
    }
  }
  if (!top || top.usedPercent === null) return null
  return { text: `${top.label}已用 ${top.usedPercent}%`, level: quotaLevel(top.usedPercent) }
}

export interface AgySlotStatus {
  state: 'checking' | 'ready' | 'exhausted' | 'login' | 'missing' | 'outdated' | 'failed'
  /** Short quota or reason, e.g. `Gemini 剩 45%`; empty when nothing was reported. */
  text: string
  version: string | null
}

/**
 * agy as a chat slot. agy counts per pool and the chat follows agy's own default model, so the
 * figure names its pool, and only exhaustion of every pool makes the slot unavailable.
 */
export function agySlotStatus(
  board: ComputeSlotBoard | null,
  checking: boolean,
  now: number,
): AgySlotStatus {
  const runtime = board?.nodes
    .find((node) => node.source === 'local')
    ?.runtimes.find((item) => item.runtimeId === 'antigravity')
  const version = runtime?.version ?? null
  const result = (state: AgySlotStatus['state'], text = '') => ({ state, text, version })
  if (!runtime || runtime.observedAt === null)
    return result(checking ? 'checking' : 'failed', checking ? '检查中…' : '未检查')
  if (runtime.status === 'not-installed') return result('missing', '未安装')
  if (version && !versionAtLeast(version, AGY_MIN_VERSION))
    return result('outdated', `${version} · 需 ≥ ${AGY_MIN_VERSION}`)
  if (runtime.status === 'not-logged-in') return result('login', '未登录')
  if (runtime.status === 'probe-failed') return result('failed', '额度读取失败')
  const windows = runtime.accounts.flatMap((account) => account.windows)
  if (runtimeQuotaStatus('antigravity', windows, now) === 'exhausted') {
    // A pool returns when its last full window resets; the slot, when the first pool does.
    const pools = new Map<string | null, number>()
    for (const window of windows) {
      if (isWindowStale(window, now) || (window.usedPercent ?? 0) < 100) continue
      const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN
      const pool = agyPoolId(window)
      pools.set(pool, Math.max(pools.get(pool) ?? 0, Number.isFinite(reset) ? reset : Infinity))
    }
    const reset = Math.min(...pools.values())
    const clock = Number.isFinite(reset)
      ? formatResetParts(new Date(reset).toISOString(), now)?.clock
      : null
    return result('exhausted', clock ? `额度耗尽 · ${clock} 恢复` : '额度耗尽')
  }
  // One pool can be spent while the slot still works, and agy's default model may be in that pool.
  const parts = (['gemini', 'claude-gpt'] as const).flatMap((pool) => {
    const used = windows
      .filter((w) => agyPoolId(w) === pool && !isWindowStale(w, now) && w.usedPercent !== null)
      .map((w) => w.usedPercent!)
    if (!used.length) return []
    const left = Math.floor(100 - Math.max(...used))
    const name = pool === 'gemini' ? 'Gemini' : '共用池'
    return [{ spent: left <= 0, text: left <= 0 ? `${name} 已用完` : `${name} 剩 ${left}%` }]
  })
  if (parts.some((part) => part.spent))
    return result('ready', parts.map((part) => part.text).join(' · '))
  if (parts.length) return result('ready', parts[0].text)
  return result('ready')
}

export interface AgyPoolQuotaBadge {
  text: string
  level: 'healthy' | 'warning' | 'critical'
}

export function agyPoolSummary(
  board: ComputeSlotBoard | null,
  now: number,
): { gemini: AgyPoolQuotaBadge | null; claudeGpt: AgyPoolQuotaBadge | null } {
  const runtime = board?.nodes
    .find((node) => node.source === 'local')
    ?.runtimes.find((item) => item.runtimeId === 'antigravity')
  if (!runtime || runtime.observedAt === null) return { gemini: null, claudeGpt: null }
  const windows = runtime.accounts.flatMap((account) => account.windows)
  const summarize = (pool: 'gemini' | 'claude-gpt', label: string): AgyPoolQuotaBadge | null => {
    const used = windows
      .filter((w) => agyPoolId(w) === pool && !isWindowStale(w, now) && w.usedPercent !== null)
      .map((w) => w.usedPercent!)
    if (!used.length) return null
    const left = Math.max(0, Math.floor(100 - Math.max(...used)))
    const level: AgyPoolQuotaBadge['level'] =
      left <= 0 ? 'critical' : left <= 20 ? 'warning' : 'healthy'
    return {
      text: left <= 0 ? `${label} · 已用完` : `${label} · 剩 ${left}%`,
      level,
    }
  }
  return {
    gemini: summarize('gemini', 'Gemini 池'),
    claudeGpt: summarize('claude-gpt', '共用池'),
  }
}

export interface PopoverSections {
  local: ComputeSlotNode | null
  /** Subscription runtimes on `local` (excludes `not-installed` and pay-as-you-go runtimes). */
  localRuntimes: ComputeSlotRuntime[]
  /** True when at least one loopback CodexHost node is configured on this machine. */
  hasLocalHost: boolean
  /**
   * CodexHost on this computer: `unique` runtimes draw on a subscription `localRuntimes` does not
   * show; `duplicates` repeat one it does (same {@link quotaSubscriptionKey}) and stay folded.
   */
  hosts: Array<{
    node: ComputeSlotNode
    unique: ComputeSlotRuntime[]
    duplicates: ComputeSlotRuntime[]
  }>
}

/** Splits the board for the compact popover; the full board keeps every node side by side. */
export function popoverSections(board: ComputeSlotBoard | null): PopoverSections {
  const nodes = board?.nodes ?? []
  const local = nodes.find((node) => node.source === 'local') ?? null
  const localRuntimes = local ? subscriptionRuntimes(local) : []
  const localKeys = new Set(localRuntimes.map((runtime) => quotaSubscriptionKey(runtime.runtimeId)))
  const localHostNodes = nodes.filter((node) => node.source !== 'local' && node.thisMachine)
  const hosts = localHostNodes
    .map((node) => {
      const visible = subscriptionRuntimes(node).filter(
        (runtime) =>
          // A Claude subscription is only shown once CodexHost has observed its windows.
          quotaSubscriptionKey(runtime.runtimeId) !== 'claude' ||
          runtime.accounts.some((account) => account.windows.length > 0),
      )
      const isDuplicate = (runtime: ComputeSlotRuntime) =>
        localKeys.has(quotaSubscriptionKey(runtime.runtimeId))
      const unique = visible.filter((runtime) => !isDuplicate(runtime))
      const duplicates = visible.filter(isDuplicate)
      return { node, unique, duplicates }
    })
    .filter((entry) => entry.unique.length > 0 || entry.duplicates.length > 0)
  return {
    local,
    localRuntimes,
    hasLocalHost: localHostNodes.length > 0,
    hosts,
  }
}
