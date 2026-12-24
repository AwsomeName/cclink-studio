import type { RemoteHostView } from './remote-hosts'

/** Only a currently reachable host may present its readings as live or raise a usage alert. */
export function isLiveHost(host: RemoteHostView): boolean {
  return host.status === 'online' || host.status === 'checked' || host.status === 'checking'
}

export function isHighUsage(host: RemoteHostView): boolean {
  return host.high && !host.stale && isLiveHost(host)
}

/** Lower is more urgent; decides which hosts stay visible when the bar runs out of room. */
export function hostPriority(host: RemoteHostView): number {
  if (host.status === 'offline') return 0
  if (
    host.status === 'auth' ||
    host.status === 'limited' ||
    host.status === 'reconnecting' ||
    host.quotaFailed
  )
    return 1
  return isHighUsage(host) ? 2 : 3
}

export function hostTone(host: RemoteHostView): string {
  if (host.quotaFailed && (host.status === 'online' || host.status === 'checked')) return 'qfail'
  return host.status
}

/**
 * Why this host has no current reading to show; empty when it has. A partial failure
 * (`hasReading`: some runtime still reports a valid value) must not hide the valid ones.
 */
export function hostQuotaState(host: RemoteHostView, hasReading: boolean): string {
  if (host.busy) return '检查中'
  const reachable = host.status === 'online' || host.status === 'checked'
  const failed = host.quotaFailed && (host.stale || !hasReading)
  if (failed && (reachable || host.status === 'unchecked')) return '刷新失败'
  if (!reachable) return host.label
  if (host.stale) return host.runtimes.length ? '已过期' : '未检查'
  return ''
}

/** Shape plus colour, so the state stays readable without colour vision. */
export function HostGlyph({ host }: { host: RemoteHostView }): React.ReactElement {
  const tone = hostTone(host)
  const spinning = tone === 'reconnecting' || tone === 'checking'
  return (
    <svg
      className={`rq-glyph rq-glyph-${tone}${spinning ? ' rq-spin' : ''}`}
      width="8"
      height="8"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {tone === 'online' ? (
        <circle cx="5" cy="5" r="3.8" fill="currentColor" stroke="none" />
      ) : tone === 'offline' ? (
        <path d="M2 2L8 8M8 2L2 8" strokeWidth="2" />
      ) : tone === 'limited' ? (
        <polygon points="5,1 9.2,8.6 .8,8.6" fill="currentColor" stroke="none" />
      ) : tone === 'auth' ? (
        <polygon points="5,1 9,5 5,9 1,5" />
      ) : tone === 'qfail' ? (
        <path d="M5 1.5V6M5 8.6V8.7" strokeWidth="2" />
      ) : spinning ? (
        <path d="M5 1.3a3.7 3.7 0 1 1-3.2 1.9" />
      ) : (
        <circle
          cx="5"
          cy="5"
          r="3.5"
          strokeDasharray={tone === 'unchecked' ? '2 1.4' : undefined}
        />
      )}
    </svg>
  )
}
