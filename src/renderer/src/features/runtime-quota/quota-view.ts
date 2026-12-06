import type {
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
  LocalCodexHostCandidate,
} from '@shared/compute-slots'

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

interface RankedWindow {
  node: ComputeSlotNode
  runtime: ComputeSlotRuntime
  window: ComputeSlotQuotaWindow
  used: number
}

/** The fullest current window across the board, or null when none reported a value. */
export function tightestWindow(board: ComputeSlotBoard, now: number): RankedWindow | null {
  let best: RankedWindow | null = null
  for (const node of board.nodes) {
    for (const runtime of node.runtimes) {
      if (runtime.status === 'node-offline') continue
      for (const account of runtime.accounts) {
        for (const window of account.windows) {
          if (window.usedPercent === null || isWindowStale(window, now)) continue
          if (!best || window.usedPercent > best.used) {
            best = { node, runtime, window, used: window.usedPercent }
          }
        }
      }
    }
  }
  return best
}

const PERIOD_RANK: Record<ComputeSlotQuotaWindow['periodType'], number> = {
  five_hour: 0,
  weekly: 1,
  seven_day: 1,
  monthly: 2,
  unknown: 3,
}

const RUNTIME_ORDER = ['codex', 'antigravity', 'claude-code']

/** At most this many runtimes sit side by side in the status bar; the rest become `+N`. */
export const MAX_STATUS_SEGMENTS = 3

/** Picks one window per runtime: fullest, then shorter period, then the nearer reset. */
export function representativeWindow(
  runtime: ComputeSlotRuntime,
  now: number,
): ComputeSlotQuotaWindow | null {
  let best: ComputeSlotQuotaWindow | null = null
  for (const account of runtime.accounts) {
    for (const window of account.windows) {
      if (window.usedPercent === null || isWindowStale(window, now)) continue
      if (!best || compareWindows(window, best) < 0) best = window
    }
  }
  return best
}

function compareWindows(a: ComputeSlotQuotaWindow, b: ComputeSlotQuotaWindow): number {
  const used = (b.usedPercent ?? -1) - (a.usedPercent ?? -1)
  if (used !== 0) return used
  const period = PERIOD_RANK[a.periodType] - PERIOD_RANK[b.periodType]
  if (period !== 0) return period
  const ta = a.resetsAt ? Date.parse(a.resetsAt) : Number.POSITIVE_INFINITY
  const tb = b.resetsAt ? Date.parse(b.resetsAt) : Number.POSITIVE_INFINITY
  return ta - tb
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
  /** Index in `segments` of the fullest one (kept when the window is narrow), or -1. */
  primary: number
  /** Highest used value among the shown segments, for the gauge icon. */
  gauge: number | null
  remote: { online: number; total: number; issue: boolean }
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

function runtimeOrder(a: ComputeSlotRuntime, b: ComputeSlotRuntime): number {
  const ia = RUNTIME_ORDER.indexOf(a.runtimeId)
  const ib = RUNTIME_ORDER.indexOf(b.runtimeId)
  if (ia !== ib) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
  return a.name.localeCompare(b.name)
}

function buildSegment(
  runtime: ComputeSlotRuntime,
  hosts: ComputeSlotNode[],
  now: number,
): QuotaSegment {
  const shortName = shortRuntimeName(runtime)
  let window = representativeWindow(runtime, now)
  let via: ComputeSlotNode | null = null
  if (!window) {
    for (const host of hosts) {
      const same = host.runtimes.find((item) => item.runtimeId === runtime.runtimeId)
      const found = same ? representativeWindow(same, now) : null
      if (found && (!window || compareWindows(found, window) < 0)) {
        window = found
        via = host
      }
    }
  }
  if (!window || window.usedPercent === null) {
    const text = fallbackText(runtime, now)
    return {
      runtimeId: runtime.runtimeId,
      shortName,
      level: 'none',
      text,
      used: null,
      viaLocalHost: false,
      resetShort: null,
      title: `${runtime.name}：${text === '按量' ? 'API Key 按量计费，没有额度窗口' : text}`,
    }
  }
  const used = window.usedPercent
  const level = quotaLevel(used)
  const scope = window.scope ? `${window.scope} · ` : ''
  return {
    runtimeId: runtime.runtimeId,
    shortName,
    level,
    text: `${SHORT_PERIOD[window.periodType]}${used}%`,
    used,
    viaLocalHost: via !== null,
    resetShort: level === 'exhausted' ? shortCountdown(window.resetsAt, now) : null,
    title:
      `${runtime.name}：${scope}${window.label} 已用 ${used}%` +
      (via ? `（经${via.name}观测）` : ''),
  }
}

/**
 * Status bar summary: this computer's runtimes side by side in a fixed order, one window each.
 * Runtimes at 90 % or more are never hidden behind `+N`.
 */
export function quotaStatusSummary(
  board: ComputeSlotBoard | null,
  now: number,
): QuotaStatusSummary {
  const nodes = board?.nodes ?? []
  const local = nodes.find((node) => node.source === 'local') ?? null
  const remoteNodes = nodes.filter((node) => node.source !== 'local' && !node.thisMachine)
  const remote = {
    online: remoteNodes.filter((node) => node.online).length,
    total: remoteNodes.length,
    issue: remoteNodes.some(
      (node) =>
        !node.online ||
        node.runtimes.some(
          (runtime) => (representativeWindow(runtime, now)?.usedPercent ?? 0) >= 90,
        ),
    ),
  }
  const probing = nodes.some((node) => node.status === 'probing')
  if (!local || local.probedAt === null) {
    return {
      mode: 'unchecked',
      segments: [],
      overflow: 0,
      primary: -1,
      gauge: null,
      remote,
      label: probing ? '额度 · 检查中' : '额度 · 未检查',
      title: '运行时额度：还没有检查。点击查看本机 Codex、agy、Claude Code 和 CodexHost 的额度',
    }
  }
  const hosts = nodes.filter((node) => node.source !== 'local' && node.thisMachine)
  const all = local.runtimes
    .filter((runtime) => runtime.status !== 'not-installed')
    .slice()
    .sort(runtimeOrder)
    .map((runtime) => buildSegment(runtime, hosts, now))
  if (
    all.length === 0 ||
    all.every((segment) => segment.level === 'none' && segment.text === '未知')
  ) {
    return {
      mode: 'unknown',
      segments: [],
      overflow: 0,
      primary: -1,
      gauge: null,
      remote,
      label: '额度 · 未知',
      title: '运行时额度：已检查，但没有读到任何额度百分比',
    }
  }
  // Alarms first claim slots, then the fixed order fills the rest; display keeps fixed order.
  const alarm = (segment: QuotaSegment) => (segment.used ?? 0) >= 90
  const chosen = new Set<QuotaSegment>(all.filter(alarm).slice(0, MAX_STATUS_SEGMENTS))
  for (const segment of all) {
    if (chosen.size >= MAX_STATUS_SEGMENTS) break
    chosen.add(segment)
  }
  const segments = all.filter((segment) => chosen.has(segment))
  let primary = -1
  segments.forEach((segment, index) => {
    if (segment.used === null) return
    if (primary === -1 || segment.used > (segments[primary].used ?? -1)) primary = index
  })
  const gauge = primary === -1 ? null : segments[primary].used
  const label = `额度 · ${segments.map((segment) => `${segment.shortName} ${segment.text}`).join(' · ')}`
  const lines = all.map((segment) => segment.title)
  if (remote.total > 0) lines.push(`远端主机：${remote.online}/${remote.total} 在线（点开查看）`)
  return {
    mode: 'segments',
    segments,
    overflow: all.length - segments.length,
    primary: primary === -1 ? 0 : primary,
    gauge,
    remote,
    label,
    title: `运行时额度（已用比例）\n${lines.join('\n')}`,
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
