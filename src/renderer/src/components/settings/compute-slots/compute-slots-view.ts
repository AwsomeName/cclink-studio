import type {
  ComputeSlotNode,
  ComputeSlotNodeStatus,
  ComputeSlotPeriodType,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
  ComputeSlotRuntimeStatus,
  ComputeSlotSource,
} from '@shared/compute-slots'

export const SOURCE_LABEL: Record<ComputeSlotSource, string> = {
  local: '本机',
  cclink: 'CCLink',
  codexhost: 'CodexHost',
  ssh: 'SSH',
}

export type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'info'

/** A window whose reset time has passed shows an old cycle; it no longer counts as current. */
export function isWindowStale(window: ComputeSlotQuotaWindow, now: number): boolean {
  if (!window.resetsAt) return false
  const time = Date.parse(window.resetsAt)
  return Number.isFinite(time) && time <= now
}

/**
 * Studio records the local Claude quota only from conversations it runs; refreshing the board
 * never updates it, so an expired value waits for the next conversation instead of a refresh.
 */
export function isPassiveQuotaRuntime(runtimeId: string): boolean {
  return runtimeId === 'claude-local'
}

/** Text for an expired reset point: passive runtimes update on the next conversation. */
export function staleResetText(runtimeId?: string): string {
  return runtimeId && isPassiveQuotaRuntime(runtimeId) ? '下次对话后更新' : '待刷新'
}

/**
 * Status as of `now`: an `exhausted` runtime whose 100 % windows have all passed their reset
 * point is no longer exhausted. It reads `ready` when a live window remains, otherwise unknown.
 */
export function effectiveRuntimeStatus(
  runtime: ComputeSlotRuntime,
  now: number,
): ComputeSlotRuntimeStatus {
  if (runtime.status !== 'exhausted') return runtime.status
  const windows = runtime.accounts.flatMap((account) => account.windows)
  const live = windows.filter((window) => !isWindowStale(window, now))
  if (live.some((window) => (window.usedPercent ?? 0) >= 100)) return 'exhausted'
  return live.some((window) => window.usedPercent !== null) ? 'ready' : 'quota-unknown'
}

export const NODE_STATUS: Record<ComputeSlotNodeStatus, { label: string; tone: Tone }> = {
  'not-probed': { label: '未探测', tone: 'muted' },
  online: { label: '在线', tone: 'ok' },
  probing: { label: '探测中', tone: 'info' },
  offline: { label: '离线', tone: 'muted' },
  unreachable: { label: '不可达', tone: 'bad' },
  timeout: { label: '超时', tone: 'warn' },
  'not-ready': { label: '启动中', tone: 'info' },
  'auth-failed': { label: '认证失败', tone: 'bad' },
  'host-key-failed': { label: '主机指纹未信任', tone: 'bad' },
  incompatible: { label: '版本不兼容', tone: 'bad' },
  degraded: { label: '部分可用', tone: 'warn' },
}

export const RUNTIME_STATUS: Record<ComputeSlotRuntimeStatus, { label: string; tone: Tone }> = {
  ready: { label: '可用', tone: 'ok' },
  'quota-unknown': { label: '额度未知', tone: 'info' },
  cooldown: { label: '冷却中', tone: 'warn' },
  exhausted: { label: '已耗尽', tone: 'bad' },
  'not-logged-in': { label: '未登录', tone: 'warn' },
  'not-installed': { label: '未安装', tone: 'muted' },
  incompatible: { label: '版本过低', tone: 'muted' },
  unavailable: { label: '不可用', tone: 'muted' },
  'node-offline': { label: '机器离线', tone: 'muted' },
  'probe-failed': { label: '探测失败', tone: 'warn' },
  unknown: { label: '状态未知', tone: 'muted' },
}

export const PERIOD_LABEL: Record<ComputeSlotPeriodType, string> = {
  five_hour: '5 小时',
  weekly: '每周',
  seven_day: '7 天',
  monthly: '每月',
  unknown: '',
}

/** Collapsed by default: agents a host knows about but this machine does not have. */
export function isHiddenByDefault(runtime: ComputeSlotRuntime): boolean {
  return runtime.status === 'not-installed'
}

export function usedTone(used: number | null): Tone {
  if (used === null) return 'muted'
  if (used >= 100) return 'bad'
  if (used >= 90) return 'warn'
  return 'ok'
}

export function formatRelative(timestamp: number | null, now: number): string {
  if (timestamp === null) return '从未'
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000))
  if (seconds < 60) return '刚刚'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

/** Short countdown plus local time, e.g. `4h54m 后（12/04 16:39）`; null when hidden. */
export function formatReset(
  resetsAt: string | null,
  now: number,
  usedPercent?: number | null,
  runtimeId?: string,
): string | null {
  if (!resetsAt) {
    if (usedPercent === 0) return '未使用（首次调用后开始计时）'
    if (typeof usedPercent === 'number' && usedPercent > 0) return null
    return '重置时间未知'
  }
  const time = Date.parse(resetsAt)
  if (!Number.isFinite(time)) {
    if (usedPercent === 0) return '未使用（首次调用后开始计时）'
    if (typeof usedPercent === 'number' && usedPercent > 0) return null
    return '重置时间未知'
  }
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, '0')
  const clock = `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  const minutes = Math.round((time - now) / 60_000)
  if (minutes <= 0) return `${staleResetText(runtimeId)}（${clock}）`
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  const left = days > 0 ? `${days}d${hours}h` : hours > 0 ? `${hours}h${mins}m` : `${mins}m`
  return `${left} 后重置（${clock}）`
}

export function boardSummary(nodes: ComputeSlotNode[]): {
  online: number
  total: number
  ready: number
  tight: number
} {
  let ready = 0
  let tight = 0
  for (const node of nodes) {
    for (const runtime of node.runtimes) {
      if (runtime.status === 'ready') ready += 1
      const windows = runtime.accounts.flatMap((account) => account.windows)
      if (windows.some((window) => (window.usedPercent ?? 0) >= 90)) tight += 1
    }
  }
  return {
    online: nodes.filter((node) => node.online).length,
    total: nodes.length,
    ready,
    tight,
  }
}
