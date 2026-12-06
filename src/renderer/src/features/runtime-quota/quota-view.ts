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

export interface QuotaHeadline {
  level: QuotaLevel
  /** e.g. `额度 · Codex 42%`, `额度紧张 · Codex 94%`, `额度 · 未检查`. */
  label: string
  title: string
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

export function quotaHeadline(board: ComputeSlotBoard | null, now: number): QuotaHeadline {
  const probed = board?.nodes.some((node) => node.probedAt !== null) ?? false
  const probing = board?.nodes.some((node) => node.status === 'probing') ?? false
  if (!board || !probed) {
    return {
      level: 'unchecked',
      label: probing ? '额度 · 检查中' : '额度 · 未检查',
      title: '运行时额度：还没有检查。点击查看本机 Codex、agy、Claude Code 和 CodexHost 的额度',
    }
  }
  const top = tightestWindow(board, now)
  if (!top) {
    return {
      level: 'unknown',
      label: '额度 · 未知',
      title: '运行时额度：已检查，但没有读到任何额度百分比',
    }
  }
  const level = quotaLevel(top.used)
  const name = shortRuntimeName(top.runtime)
  const period = SHORT_PERIOD[top.window.periodType]
  const subject =
    level === 'exhausted' ? `${name} ${period || top.window.label}` : `${name} ${top.used}%`
  const prefix = level === 'exhausted' ? '额度耗尽' : level === 'tight' ? '额度紧张' : '额度'
  return {
    level,
    label: `${prefix} · ${subject}`,
    title: `运行时额度：最紧的是 ${top.runtime.name} · ${top.window.label}，已用 ${top.used}%（${top.node.name}）`,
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
  remote: { online: number; total: number }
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
    },
  }
}

export interface ClaudeSubscriptionHint {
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
      return { text: '本机 Claude 订阅额度见下方“本机 CodexHost”', action: null }
    }
    if (claude.status === 'not-installed') {
      return {
        text: '本机 CodexHost 没找到独立安装的 claude 命令行（Claude Desktop 自带的不算），暂时读不到订阅额度',
        action: null,
      }
    }
    if (claude.status === 'not-logged-in') {
      return { text: '本机 claude 命令行未登录订阅账号，读不到订阅额度', action: null }
    }
    return {
      text: `本机 CodexHost 暂未报告 Claude 订阅额度${claude.detail ? `：${claude.detail}` : ''}`,
      action: null,
    }
  }
  if (hosts.length > 0) {
    const probed = hosts.some((node) => node.probedAt !== null)
    return {
      text: probed
        ? '本机 CodexHost 没有报告 Claude Code'
        : '刷新本机 CodexHost 后可查看本机 Claude 订阅额度',
      action: null,
    }
  }
  if (candidate && !candidate.existingNodeId) {
    return { text: '检测到本机 CodexHost，接入后可查看本机 Claude 订阅额度', action: 'import' }
  }
  return {
    text: '要查看本机 Claude Pro/Max 订阅额度，请在终端运行 codexhost web 后接入本机 CodexHost',
    action: null,
  }
}
