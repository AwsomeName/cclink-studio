import type {
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotPeriodType,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
  LocalCodexHostCandidate,
} from '@shared/compute-slots'

import {
  NODE_STATUS,
  formatRelative,
} from '../../components/settings/compute-slots/compute-slots-view'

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
  if (runtime.runtimeId === 'claude-code') return 'Claude'
  return runtime.name.replace(/（.*?）|\(.*?\)/g, '').trim()
}

/** A window whose reset time has passed shows an old cycle; it no longer counts as current. */
export function isWindowStale(window: ComputeSlotQuotaWindow, now: number): boolean {
  if (!window.resetsAt) return false
  const time = Date.parse(window.resetsAt)
  return Number.isFinite(time) && time <= now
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

const RUNTIME_ORDER = ['codex', 'antigravity', 'claude-code']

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

/** Countdown and local clock for the popover's two aligned ends. */
export function formatResetParts(
  resetsAt: string | null,
  now: number,
): { countdown: string; clock: string | null; stale: boolean } {
  if (!resetsAt) return { countdown: '重置时间未知', clock: null, stale: false }
  const time = Date.parse(resetsAt)
  if (!Number.isFinite(time)) return { countdown: '重置时间未知', clock: null, stale: false }
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, '0')
  const clock = `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (time <= now) return { countdown: '已过重置点 · 待刷新', clock, stale: true }
  return { countdown: `${shortCountdown(resetsAt, now)} 后重置`, clock, stale: false }
}

export interface QuotaSegment {
  runtimeId: string
  shortName: string
  /** `none` when the runtime has no current percentage (pay as you go, signed out, …). */
  level: QuotaLevel | 'none'
  /** Period plus percentage (`周8%`), or a word that is never a number (`按量`, `未登录`). */
  text: string
  /** What the icon-only status bar prints: `text`, shortened for non-numeric states (`待刷`, `!`, `—`). */
  short: string
  period: string
  used: number | null
  /** The value came from CodexHost on this computer because Studio itself has none. */
  viaLocalHost: boolean
  /** Countdown shown next to an exhausted value, e.g. `1h12m`. */
  resetShort: string | null
  title: string
}

export interface QuotaStatusSummary {
  mode: 'unchecked' | 'segments' | 'unknown'
  /** Side-by-side local runtimes, in fixed order. */
  segments: QuotaSegment[]
  /** Local runtimes left out of `segments`. */
  overflow: number
  /** The narrow window keeps the most urgent local runtime, even if it overflowed at full width. */
  primary: QuotaSegment | null
  remote: ReturnType<typeof remoteQuotaSummary>
  /** Whole-entry label for `aria-label` and the plain fallback text. */
  label: string
  title: string
}

function fallbackText(runtime: ComputeSlotRuntime, now: number): string {
  if (runtime.accounts.some((account) => account.authState === 'api-key')) return '按量'
  if (runtime.status === 'not-logged-in') return '未登录'
  if (runtime.status === 'probe-failed') return '失败'
  const hadValue = runtime.accounts.some((account) =>
    account.windows.some((window) => window.usedPercent !== null && isWindowStale(window, now)),
  )
  if (hadValue) return '待刷新'
  if (runtime.observedAt === null) return '未检查'
  return '未知'
}

const SHORT_FALLBACK: Record<string, string> = { 待刷新: '待刷', 失败: '!', 未知: '—' }

function runtimeOrder(a: ComputeSlotRuntime, b: ComputeSlotRuntime): number {
  const ia = RUNTIME_ORDER.indexOf(a.runtimeId)
  const ib = RUNTIME_ORDER.indexOf(b.runtimeId)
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
): BuiltSegment {
  const shortName = shortRuntimeName(runtime)
  let window = representativeWindow(runtime, now)
  let via: ComputeSlotNode | null = null
  if (!window) {
    for (const host of hosts) {
      const same = host.runtimes.find((item) => item.runtimeId === runtime.runtimeId)
      const found = same ? representativeWindow(same, now) : null
      if (found && (!window || compareWindowsByUrgency(found, window, now) < 0)) {
        window = found
        via = host
      }
    }
  }
  if (!window || window.usedPercent === null) {
    const text = fallbackText(runtime, now)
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
        viaLocalHost: false,
        resetShort: null,
        title: `${runtime.name}：${text === '按量' ? 'API Key 按量计费，没有额度窗口' : text}`,
      },
    }
  }
  const used = window.usedPercent
  const level = quotaLevel(used)
  const scope = window.scope && !window.label.includes(window.scope) ? `${window.scope} · ` : ''
  const countdown = shortCountdown(window.resetsAt, now)
  const text = `${SHORT_PERIOD[window.periodType]}${used}%`
  return {
    window,
    segment: {
      runtimeId: runtime.runtimeId,
      shortName,
      level,
      text,
      short: text,
      period: SHORT_PERIOD[window.periodType],
      used,
      viaLocalHost: via !== null,
      resetShort: level === 'exhausted' ? countdown : null,
      title:
        `${runtime.name}：${scope}${window.label} 已用 ${used}%` +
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

/** A physical machine includes its direct runtimes and connected loopback hosts. */
export function localHostRow(board: ComputeSlotBoard | null, now: number, failed: boolean) {
  const runtimes = (board?.nodes ?? [])
    .filter((node) => node.source === 'local' || (node.thisMachine && node.online))
    .flatMap((node) => node.runtimes)
    .filter((runtime) => runtime.status !== 'not-installed')
  const built = runtimes.map((runtime) => buildSegment(runtime, [], now))
  return {
    segment: built[mostUrgent(built, now)]?.segment,
    warning: hostWarning(runtimes, now, { failed }),
  }
}

/** Highest live percentage that warrants attention, independent of the representative window. */
function hostWarning(
  runtimes: ComputeSlotRuntime[],
  now: number,
  { repair, failed, remote }: { repair?: boolean; failed?: boolean; remote?: boolean },
) {
  const windows = runtimes
    .flatMap((runtime) => runtime.accounts.flatMap((account) => account.windows))
    .filter(
      (window) =>
        window.usedPercent !== null && window.usedPercent >= 90 && !isWindowStale(window, now),
    )
    .sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))
  const top = windows[0]
  if (repair) return { text: '鉴权!', danger: true }
  if (top?.usedPercent === 100) return { text: '100%', danger: true }
  if (failed || runtimes.some((runtime) => runtime.status === 'probe-failed'))
    return { text: '失败', danger: true }
  return top
    ? { text: (remote ? SHORT_PERIOD[top.periodType] : '') + top.usedPercent + '%', danger: false }
    : null
}

export function remoteQuotaSummary(
  nodes: ComputeSlotNode[],
  now: number,
  busy?: ReadonlySet<string>,
) {
  const hosts = nodes
    .filter((node) => !node.thisMachine && node.source !== 'local')
    .map((node) => {
      const runtimes = node.runtimes
        .filter((runtime) => runtime.status !== 'not-installed')
        .sort(runtimeOrder)
      const built = node.online
        ? runtimes.map((runtime) => ({ ...buildSegment(runtime, [], now), runtime }))
        : []
      const windows = node.online
        ? runtimes
            .flatMap((runtime) => runtime.accounts.flatMap((account) => account.windows))
            .filter((window) => window.usedPercent !== null)
        : []
      const best = built[mostUrgent(built, now)]
      const repair = needsRemoteRepair(node)
      const stale = windows.some((window) => isWindowStale(window, now))
      const tight = windows.some(
        (window) =>
          window.usedPercent !== null && window.usedPercent >= 90 && !isWindowStale(window, now),
      )
      const checking = node.status === 'probing' || !!busy?.has(node.nodeId)
      const state = checking
        ? '检查…'
        : repair
          ? '鉴权!'
          : node.probedAt === null
            ? '未查'
            : !node.online
              ? '离线'
              : stale
                ? '待刷'
                : '—'
      const warning = hostWarning(node.online ? runtimes : [], now, { repair, remote: true })
      const rank = tight
        ? 0
        : repair
          ? 1
          : best
            ? 2
            : node.online
              ? 3
              : checking
                ? 4
                : node.probedAt === null
                  ? 6
                  : 5
      return { node, runtimes, built, best, repair, tight, state, checking, warning, rank }
    })
  const sorted = hosts.sort(
    (a, b) =>
      a.rank - b.rank ||
      (a.best?.window && b.best?.window
        ? compareWindowsByUrgency(a.best.window, b.best.window, now)
        : 0),
  )
  const first = sorted[0]
  const segment = first?.best?.segment
  const state = first?.state ?? '未查'
  const online = hosts.filter((host) => host.node.online).length
  const tone =
    segment?.level ??
    (state === '鉴权!' ? 'auth' : state === '离线' || state === '未查' ? 'offline' : 'unknown')
  return {
    online,
    total: hosts.length,
    segment,
    tone,
    text: segment?.text ?? state,
    alert: hosts.some((host) => host.repair || host.tight),
    issue: online < hosts.length,
    hosts: sorted,
    title: sorted
      .map(({ node, built }) => {
        const reason = node.detail ?? NODE_STATUS[node.status].label
        const details = node.online
          ? built.map((item) => item.segment.title).join('、') || '额度未知'
          : reason
        const observed =
          node.observedAt === null ? '' : ` · 上次观测：${formatRelative(node.observedAt, now)}`
        return `${node.name}：${details}${observed}`
      })
      .join('\n'),
  }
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
 * Status bar summary: this computer's runtimes side by side in a fixed order, one window each.
 * Tier 3 and tier 2 alarms claim the available slots before regular windows.
 */
export function quotaStatusSummary(
  board: ComputeSlotBoard | null,
  now: number,
  busy?: ReadonlySet<string>,
): QuotaStatusSummary {
  const nodes = board?.nodes ?? []
  const local = nodes.find((node) => node.source === 'local') ?? null
  const remote = remoteQuotaSummary(nodes, now, busy)
  const probing = nodes.some((node) => node.thisMachine && node.status === 'probing')
  if (!local || local.probedAt === null) {
    return {
      mode: 'unchecked',
      segments: [],
      overflow: 0,
      primary: null,
      remote,
      label: probing ? '额度 · 检查中' : '额度 · 未检查',
      title: probing ? '正在检查本机额度' : '还没有检查本机额度',
    }
  }
  const hosts = nodes.filter(
    (node) => node.source === 'codexhost' && node.thisMachine && node.online,
  )
  const built = local.runtimes
    .filter((runtime) => runtime.status !== 'not-installed')
    .slice()
    .sort(runtimeOrder)
    .map((runtime) => buildSegment(runtime, hosts, now))
  const all = built.map((item) => item.segment)
  if (
    all.length === 0 ||
    all.every((segment) => segment.level === 'none' && segment.text === '未知')
  ) {
    return {
      mode: 'unknown',
      segments: [],
      overflow: 0,
      primary: null,
      remote,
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
  if (remote.total > 0) lines.push(`远端主机：${remote.online}/${remote.total} 在线（点开查看）`)
  return {
    mode: 'segments',
    segments,
    overflow: all.length - segments.length,
    primary,
    remote,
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
  if (!runtime || runtime.observedAt === null) return null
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

export interface PopoverSections {
  local: ComputeSlotNode | null
  /** CodexHost on this computer: runtimes not already shown by the local node come first. */
  hosts: Array<{
    node: ComputeSlotNode
    unique: ComputeSlotRuntime[]
    duplicates: ComputeSlotRuntime[]
  }>
  remote: { online: number; total: number; nodes: ComputeSlotNode[] }
}

/** Splits the board for the compact popover; the full board keeps every node side by side. */
export function popoverSections(board: ComputeSlotBoard | null): PopoverSections {
  const nodes = board?.nodes ?? []
  const local = nodes.find((node) => node.source === 'local') ?? null
  const localIds = new Set(local?.runtimes.map((runtime) => runtime.runtimeId) ?? [])
  const hosts = nodes
    .filter((node) => node.source !== 'local' && node.thisMachine)
    .map((node) => {
      const visible = node.runtimes.filter(
        (runtime) => runtime.status !== 'not-installed' || runtime.runtimeId === 'claude-code',
      )
      const unique = visible
        .filter(
          (runtime) => !localIds.has(runtime.runtimeId) || runtime.runtimeId === 'claude-code',
        )
        .sort(
          (a, b) => Number(b.runtimeId === 'claude-code') - Number(a.runtimeId === 'claude-code'),
        )
      const duplicates = visible.filter(
        (runtime) => localIds.has(runtime.runtimeId) && runtime.runtimeId !== 'claude-code',
      )
      return { node, unique, duplicates }
    })
  const remoteNodes = nodes.filter((node) => node.source !== 'local' && !node.thisMachine)
  return {
    local,
    hosts,
    remote: {
      online: remoteNodes.filter((node) => node.online).length,
      total: remoteNodes.length,
      nodes: remoteNodes,
    },
  }
}

export interface ClaudeSubscriptionHint {
  /** One line for the popover. */
  short: string
  /** Full explanation, shown on hover. */
  text: string
  action: 'import' | null
}

/**
 * Where this computer's Claude subscription quota can be seen. Studio itself only uses its API
 * key and never reads Claude's sign-in, so the subscription is observed through local CodexHost.
 */
export function claudeSubscriptionHint(
  board: ComputeSlotBoard | null,
  candidate: LocalCodexHostCandidate | null,
): ClaudeSubscriptionHint {
  const hosts = (board?.nodes ?? []).filter((node) => node.source !== 'local' && node.thisMachine)
  const claude = hosts
    .flatMap((node) => node.runtimes)
    .find((runtime) => runtime.runtimeId === 'claude-code')
  if (claude) {
    if (claude.accounts.some((account) => account.windows.length > 0)) {
      return {
        short: '本机订阅额度见下方 CodexHost ↓',
        text: '本机 Claude 订阅额度见下方“本机 CodexHost”',
        action: null,
      }
    }
    if (claude.status === 'not-installed') {
      return {
        short: '本机 CodexHost 没找到 claude 命令行',
        text: '本机 CodexHost 没找到独立安装的 claude 命令行（Claude Desktop 自带的不算），暂时读不到订阅额度',
        action: null,
      }
    }
    if (claude.status === 'not-logged-in') {
      return {
        short: '本机 claude 命令行未登录订阅',
        text: '本机 claude 命令行未登录订阅账号，读不到订阅额度',
        action: null,
      }
    }
    return {
      short: '本机 CodexHost 暂未报告订阅额度',
      text: `本机 CodexHost 暂未报告 Claude 订阅额度${claude.detail ? `：${claude.detail}` : ''}`,
      action: null,
    }
  }
  if (hosts.length > 0) {
    const probed = hosts.some((node) => node.probedAt !== null)
    return {
      short: probed ? '本机 CodexHost 没有报告 Claude Code' : '刷新后可看本机订阅额度',
      text: probed
        ? '本机 CodexHost 没有报告 Claude Code'
        : '刷新本机 CodexHost 后可查看本机 Claude 订阅额度',
      action: null,
    }
  }
  if (candidate && !candidate.existingNodeId) {
    return {
      short: '检测到本机 CodexHost，接入后可看订阅额度',
      text: '检测到本机 CodexHost，接入后可查看本机 Claude 订阅额度',
      action: 'import',
    }
  }
  return {
    short: '订阅额度需经本机 CodexHost 查看',
    text: '要查看本机 Claude Pro/Max 订阅额度，请在终端运行 codexhost web 后接入本机 CodexHost',
    action: null,
  }
}
