import { useLayoutEffect, useState } from 'react'
import { HostGlyph, hostPriority, hostTone, isHighUsage } from './remote-host-view'
import type { RemoteHostView } from './remote-hosts'

const BAR_TEXT: Partial<Record<string, string>> = {
  offline: '断联',
  reconnecting: '重连',
  auth: '授权',
  limited: '限流',
  unchecked: '未查',
  checked: '已查',
  checking: '检查',
  qfail: '额度失败',
}

/** Steps: 0 with state words, 1 names only, 2 icon-only overview, then one more host per step in +N. */
const NAMES_STEP = 1
const COMPACT_STEP = 2

export function RemoteHostBar({
  hosts,
  rootRef,
  selectedId,
  overviewOpen,
  onHost,
  onOverview,
}: {
  hosts: RemoteHostView[]
  rootRef: React.RefObject<HTMLDivElement | null>
  selectedId: string | null
  overviewOpen: boolean
  onHost: (id: string) => void
  onOverview: () => void
}): React.ReactElement {
  const [width, setWidth] = useState(0)
  const [fit, setFit] = useState({ key: '', step: 0 })
  // Any change to what is drawn or to the available room restarts from the fullest layout.
  const key = [
    width,
    ...hosts.map((host) =>
      [host.id, host.short, hostTone(host), host.label, isHighUsage(host)].join(':'),
    ),
  ].join('|')
  const step = fit.key === key ? fit.step : 0
  const maxStep = COMPACT_STEP + hosts.length

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const measure = () => setWidth(root.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [rootRef])

  // The step only grows for one key, so measuring after every render cannot oscillate.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root || step >= maxStep) return
    const overflow = root.scrollWidth - root.clientWidth
    if (overflow <= 0) return
    // Jump by an underestimate when many hosts must fold, to keep nested updates bounded.
    const jump = step < COMPACT_STEP ? 1 : Math.max(1, Math.floor(overflow / 120))
    setFit({ key, step: Math.min(maxStep, step + jump) })
  })

  const hiddenCount = Math.max(0, step - COMPACT_STEP)
  const ranked = hiddenCount ? [...hosts].sort((a, b) => hostPriority(a) - hostPriority(b)) : hosts
  const visible = ranked.slice(0, hosts.length - hiddenCount)
  const hidden = ranked.slice(visible.length)
  const hiddenPriority = Math.min(...hidden.map(hostPriority))
  const moreTitle = `查看全部 ${hosts.length} 台远程主机 · 另有 ${hidden.length} 台：${hidden
    .map((host) => `${host.name}（${host.label}）`)
    .join('、')}`
  const networkDown = hosts.length > 0 && hosts.every((host) => host.status === 'network')

  return (
    <div
      className="rq-hosts"
      data-compact={step >= COMPACT_STEP || undefined}
      ref={rootRef}
      aria-label="远程主机"
    >
      {networkDown && step < COMPACT_STEP && (
        <button type="button" className="rq-chip rq-chip-banner" onClick={onOverview}>
          本机断网
        </button>
      )}
      {visible.map((host) => {
        const tone = hostTone(host)
        const high = isHighUsage(host)
        const stateText =
          host.status === 'online' && host.route
            ? host.route
            : tone === 'unchecked' && host.label === '待核实'
              ? host.label
              : BAR_TEXT[tone]
        const title = `${host.name} · ${host.source} · ${host.label}${host.quotaFailed ? ' · 额度查询失败' : ''}${high ? ' · 高用量' : ''} · 最近检查：${host.checked}`
        return (
          <button
            type="button"
            key={host.id}
            className={`rq-chip rq-chip-${tone}${high ? ' rq-chip-high' : ''}`}
            data-host-id={host.id}
            title={title}
            aria-label={title}
            aria-haspopup="dialog"
            aria-expanded={selectedId === host.id}
            onClick={() => onHost(host.id)}
          >
            <HostGlyph host={host} />
            <span className="rq-chip-name">{host.short}</span>
            {high && step < NAMES_STEP && (
              <span className="rq-chip-tag" aria-hidden="true">
                高
              </span>
            )}
            {step < NAMES_STEP && stateText && <span className="rq-chip-state">{stateText}</span>}
          </button>
        )
      })}
      {hidden.length > 0 ? (
        <button
          type="button"
          className={`rq-chip rq-chip-more${
            hiddenPriority <= 1 ? ' rq-chip-offline' : hiddenPriority === 2 ? ' rq-chip-high' : ''
          }`}
          data-host-overview
          title={moreTitle}
          aria-label={moreTitle}
          aria-haspopup="dialog"
          aria-expanded={overviewOpen}
          onClick={onOverview}
        >
          +{hidden.length}
          {hiddenPriority <= 1 ? ' !' : ''}
        </button>
      ) : (
        hosts.length > 0 && (
          <button
            type="button"
            className="rq-chip rq-chip-all"
            data-host-overview
            title={`查看全部 ${hosts.length} 台远程主机`}
            aria-label="全部远程主机"
            aria-haspopup="dialog"
            aria-expanded={overviewOpen}
            onClick={onOverview}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="M2.2 2.2h4.5v4.5H2.2zM9.3 2.2h4.5v4.5H9.3zM2.2 9.3h4.5v4.5H2.2zM9.3 9.3h4.5v4.5H9.3z" />
            </svg>
            {step < COMPACT_STEP && <span>全部</span>}
          </button>
        )
      )}
    </div>
  )
}
