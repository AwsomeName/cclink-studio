import { useEffect, useState } from 'react'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import { remoteHostFromKey, type RemoteHost } from '../../utils/remote-host-tone'
import { hostPriority, hostTone, isHighUsage } from './remote-host-view'
import type { RemoteHostView } from './remote-hosts'

export interface LocalHostIndicator {
  high: boolean
  failed: boolean
  label: string
  title: string
}

const ALERT_TEXT: Partial<Record<string, string>> = {
  offline: '断联',
  reconnecting: '重连',
  auth: '授权',
  limited: '限流',
  qfail: '额度失败',
}

type OtherEntry =
  | { kind: 'remote'; host: RemoteHostView; priority: number; dotTone: string }
  | { kind: 'local'; priority: number; dotTone: string }

function remoteDotTone(host: RemoteHostView): string {
  const tone = hostTone(host)
  if (tone === 'offline' || tone === 'limited' || tone === 'qfail') return 'offline'
  if (tone === 'auth' || tone === 'reconnecting') return 'warn'
  if (isHighUsage(host)) return 'high'
  if (tone === 'online' || tone === 'checked' || tone === 'checking') return 'online'
  return 'unchecked'
}

function remoteShortAlert(host: RemoteHostView): string | null {
  const tone = hostTone(host)
  if (ALERT_TEXT[tone]) return ALERT_TEXT[tone]!
  if (tone === 'unchecked' && host.label === '待核实') return '待核实'
  return null
}

function entrySummaryText(entry: OtherEntry, localHost: LocalHostIndicator): string {
  if (entry.kind === 'local') return `本机（${localHost.label}）`
  const { host } = entry
  const extra = isHighUsage(host) ? ' · 高载' : ''
  return `${host.name}（${host.label}${extra}）`
}

function isNarrowStatusBar(root: HTMLElement | null): boolean {
  const bar = root?.closest<HTMLElement>('.status-bar')
  if (bar) {
    const fit = bar.dataset.fit ?? ''
    if (fit.includes('small') || fit.includes('tiny') || fit.includes('stacked')) return true
    if (bar.clientWidth > 0 && bar.clientWidth <= 960) return true
  }
  return false
}

const MAX_DOTS = 3

export function RemoteHostBar({
  hosts,
  activeRemote,
  localHost,
  rootRef,
  selectedKind,
  selectedHostId,
  onLocal,
  onHost,
  onMissing,
  onOverview,
}: {
  hosts: RemoteHostView[]
  activeRemote: { id: string; host: RemoteHost; name: string; missingText: string } | null
  localHost: LocalHostIndicator
  rootRef: React.RefObject<HTMLDivElement | null>
  selectedKind: 'local' | 'host' | 'overview' | 'missing' | null
  selectedHostId: string | null
  onLocal: () => void
  onHost: (id: string) => void
  onMissing: () => void
  onOverview: () => void
}): React.ReactElement {
  const [expanded, setExpanded] = useState(false)

  // Reset inline drawer when switching active project host.
  const activeId = activeRemote?.id ?? null
  useEffect(() => {
    setExpanded(false)
  }, [activeId])

  // Collapse inline drawer on outside click or Escape (when no popover is open).
  useEffect(() => {
    if (!expanded) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('.rq-other-drawer') || target.closest('.rq-popover')) return
      setExpanded(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !selectedKind) {
        setExpanded(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [expanded, selectedKind])

  // Single-machine users (local project, no remote hosts) keep the host zone hidden.
  if (!activeRemote && hosts.length === 0) {
    return <div className="rq-hosts" ref={rootRef} aria-label="主机状态" />
  }

  const activeHost = activeRemote ? (hosts.find((h) => h.id === activeRemote.id) ?? null) : null
  const localDotTone = localHost.failed ? 'offline' : localHost.high ? 'high' : 'online'
  const localPriority = localHost.failed ? 1 : localHost.high ? 2 : 3

  const otherEntries: OtherEntry[] = [
    ...hosts
      .filter((host) => host.id !== activeId)
      .map(
        (host): OtherEntry => ({
          kind: 'remote',
          host,
          priority: hostPriority(host),
          dotTone: remoteDotTone(host),
        }),
      ),
    ...(activeRemote
      ? [
          {
            kind: 'local' as const,
            priority: localPriority,
            dotTone: localDotTone,
          },
        ]
      : []),
  ].sort((a, b) => a.priority - b.priority)

  const hasAlertInOthers = otherEntries.some((entry) => entry.priority <= 1)
  const visibleDots = otherEntries.slice(0, MAX_DOTS)
  const extraDotCount = Math.max(0, otherEntries.length - visibleDots.length)
  const othersTooltip = otherEntries.length
    ? `其他 ${otherEntries.length} 台主机：${otherEntries
        .map((e) => entrySummaryText(e, localHost))
        .join('、')} · 点击${expanded ? '收起' : '展开'}`
    : ''

  const handleToggleOthers = () => {
    if (!expanded && isNarrowStatusBar(rootRef.current)) {
      onOverview()
      return
    }
    setExpanded((value) => !value)
  }

  return (
    <div
      className={`rq-hosts${expanded ? ' rq-hosts-expanded' : ''}`}
      ref={rootRef}
      aria-label="主机状态"
    >
      {/* Primary slot: current project's host */}
      {!activeRemote ? (
        <button
          type="button"
          className={`rq-host-primary${localHost.failed ? ' rq-chip-offline' : ''}`}
          data-host-local
          title={localHost.title}
          aria-label={`当前项目主机：本机 · ${localHost.label}`}
          aria-haspopup="dialog"
          aria-expanded={selectedKind === 'local'}
          onClick={onLocal}
        >
          <span className={`rq-dot rq-dot-${localDotTone}`} aria-hidden="true" />
          <span className="rq-chip-name">本机</span>
          {localHost.high && !localHost.failed && (
            <span className="rq-chip-tag" aria-hidden="true">
              高
            </span>
          )}
          {localHost.failed && (
            <span className="rq-chip-tag rq-chip-tag-bad" aria-hidden="true">
              异常
            </span>
          )}
        </button>
      ) : activeHost ? (
        (() => {
          const tone = hostTone(activeHost)
          const high = isHighUsage(activeHost)
          const alertText = remoteShortAlert(activeHost)
          const dotTone = remoteDotTone(activeHost)
          const title = `当前项目主机：${activeHost.name} · ${activeHost.source} · ${activeHost.label}${activeHost.quotaFailed ? ' · 额度查询失败' : ''}${high ? ' · 高用量' : ''} · 最近检查：${activeHost.checked}`
          return (
            <button
              type="button"
              className={`rq-host-primary rq-chip-${tone}${high ? ' rq-chip-high' : ''}`}
              data-host-id={activeHost.id}
              title={title}
              aria-label={title}
              aria-haspopup="dialog"
              aria-expanded={selectedKind === 'host' && selectedHostId === activeHost.id}
              onClick={() => onHost(activeHost.id)}
            >
              <span className={`rq-dot rq-dot-${dotTone}`} aria-hidden="true" />
              <RemoteHostIcon host={activeRemote.host} size={11} />
              <span className="rq-chip-name">{activeHost.short}</span>
              {high && (
                <span className="rq-chip-tag" aria-hidden="true">
                  高
                </span>
              )}
              {alertText && (
                <span
                  className={
                    tone === 'offline' || tone === 'limited'
                      ? 'rq-chip-tag rq-chip-tag-bad'
                      : 'rq-chip-state'
                  }
                >
                  {alertText}
                </span>
              )}
            </button>
          )
        })()
      ) : (
        <button
          type="button"
          className="rq-host-primary rq-chip-unchecked"
          data-host-missing
          title={`当前项目主机：${activeRemote.name} · ${activeRemote.missingText}`}
          aria-label={`当前项目主机：${activeRemote.name} · ${activeRemote.missingText}`}
          aria-haspopup="dialog"
          aria-expanded={selectedKind === 'missing'}
          onClick={onMissing}
        >
          <span className="rq-dot rq-dot-unchecked" aria-hidden="true" />
          <RemoteHostIcon host={activeRemote.host} size={11} />
          <span className="rq-chip-name">{activeRemote.name}</span>
          <span className="rq-chip-state">{activeRemote.missingText}</span>
        </button>
      )}

      {/* Secondary slot: other hosts collapsed as status dots, click to expand inline */}
      {otherEntries.length > 0 &&
        (!expanded ? (
          <button
            type="button"
            className={`rq-other-dots${hasAlertInOthers ? ' rq-other-dots-alert' : ''}`}
            data-other-hosts-toggle
            title={othersTooltip}
            aria-label={othersTooltip}
            aria-expanded={false}
            onClick={handleToggleOthers}
          >
            {visibleDots.map((entry) => (
              <span
                key={entry.kind === 'local' ? 'local' : entry.host.id}
                className={`rq-dot rq-dot-${entry.dotTone}`}
                aria-hidden="true"
              />
            ))}
            {extraDotCount > 0 && <span className="rq-dot-extra">+{extraDotCount}</span>}
          </button>
        ) : (
          <div className="rq-other-drawer" role="group" aria-label="其他主机">
            {otherEntries.map((entry) => {
              if (entry.kind === 'local') {
                return (
                  <button
                    type="button"
                    key="local"
                    className={`rq-other-chip${localHost.failed ? ' rq-chip-offline' : ''}`}
                    data-host-local
                    title={localHost.title}
                    aria-label={`本机 · ${localHost.label}`}
                    aria-haspopup="dialog"
                    aria-expanded={selectedKind === 'local'}
                    onClick={onLocal}
                  >
                    <span className={`rq-dot rq-dot-${entry.dotTone}`} aria-hidden="true" />
                    <span className="rq-chip-name">本机</span>
                    {localHost.high && !localHost.failed && (
                      <span className="rq-chip-tag" aria-hidden="true">
                        高
                      </span>
                    )}
                  </button>
                )
              }
              const { host } = entry
              const identity = remoteHostFromKey(host.id)
              const tone = hostTone(host)
              const high = isHighUsage(host)
              const alertText = remoteShortAlert(host)
              const title = `${host.name} · ${host.source} · ${host.label}${host.quotaFailed ? ' · 额度查询失败' : ''}${high ? ' · 高用量' : ''} · 最近检查：${host.checked}`
              return (
                <button
                  type="button"
                  key={host.id}
                  className={`rq-other-chip rq-chip-${tone}${high ? ' rq-chip-high' : ''}`}
                  data-host-id={host.id}
                  title={title}
                  aria-label={title}
                  aria-haspopup="dialog"
                  aria-expanded={selectedKind === 'host' && selectedHostId === host.id}
                  onClick={() => onHost(host.id)}
                >
                  <span className={`rq-dot rq-dot-${entry.dotTone}`} aria-hidden="true" />
                  {identity && <RemoteHostIcon host={identity} size={11} />}
                  <span className="rq-chip-name">{host.short}</span>
                  {high && (
                    <span className="rq-chip-tag" aria-hidden="true">
                      高
                    </span>
                  )}
                  {alertText && (
                    <span
                      className={
                        tone === 'offline' || tone === 'limited'
                          ? 'rq-chip-tag rq-chip-tag-bad'
                          : 'rq-chip-state'
                      }
                    >
                      {alertText}
                    </span>
                  )}
                </button>
              )
            })}
            {hosts.length > 0 && (
              <button
                type="button"
                className="rq-other-action"
                data-host-overview
                title={`查看全部 ${hosts.length} 台远程主机`}
                aria-label="全部远程主机"
                aria-haspopup="dialog"
                aria-expanded={selectedKind === 'overview'}
                onClick={onOverview}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d="M2.2 2.2h4.5v4.5H2.2zM9.3 2.2h4.5v4.5H9.3zM2.2 9.3h4.5v4.5H2.2zM9.3 9.3h4.5v4.5H9.3z" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="rq-other-action rq-other-collapse"
              data-other-hosts-collapse
              title="收起其他主机"
              aria-label="收起其他主机"
              onClick={() => setExpanded(false)}
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 3.5L5.5 8 10 12.5" />
              </svg>
            </button>
          </div>
        ))}
    </div>
  )
}
