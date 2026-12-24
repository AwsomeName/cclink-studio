import { useEffect, useState } from 'react'
import { HostGlyph, hostTone, isLiveHost } from './remote-host-view'
import type { RemoteHostView } from './remote-hosts'
import { RefreshGlyph, RuntimeCard } from './RuntimeCard'
import { useRuntimeQuotaStore } from './runtime-quota-store'

function runHostAction(host: RemoteHostView, onClose: () => void): void {
  host.run()
  // Management actions leave for another page; the floating panel must not stay on top of it.
  if (host.manage) onClose()
}

export function CloseButton({ onClose }: { onClose: () => void }): React.ReactElement {
  return (
    <button type="button" title="关闭 (Esc)" aria-label="关闭" onClick={onClose}>
      ×
    </button>
  )
}

/** One remote host: nothing from this machine or any other host is shown here. */
export function RemoteHostPanel({
  host,
  allowRefreshOnOpen = true,
  now,
  onClose,
  onRoutes,
}: {
  host: RemoteHostView
  allowRefreshOnOpen?: boolean
  now: number
  onRoutes?: (id: string) => void
  onClose: () => void
}): React.ReactElement {
  // Only the state at open time decides: a reconnect finishing later must not start a probe.
  const [refreshOnOpen] = useState(
    allowRefreshOnOpen && !host.manage && (host.status === 'online' || host.status === 'checked'),
  )
  useEffect(() => {
    // Never probes unchecked hosts and never reconnects by itself.
    if (refreshOnOpen) useRuntimeQuotaStore.getState().refreshIfStale({ nodeId: host.id })
  }, [host.id, refreshOnOpen])

  const stale = host.stale || !isLiveHost(host)
  return (
    <>
      <header className="rq-head">
        <strong className="rq-host-title" title={host.name}>
          <HostGlyph host={host} />
          <span className="rq-ellipsis">{host.name}</span>
        </strong>
        <span className={`rq-pill rq-conn-${hostTone(host)}`}>{host.label}</span>
        <span className="rq-spacer" />
        <button
          type="button"
          data-host-action
          disabled={host.disabled}
          onClick={() => runHostAction(host, onClose)}
        >
          {host.canRefresh && <RefreshGlyph spinning={host.busy} />} {host.action}
        </button>
        <CloseButton onClose={onClose} />
      </header>
      <div className="rq-body-scroll">
        <div className="rq-meta rq-muted">
          <span>简称：{host.short}</span>
          <span>最近检查：{host.checked}</span>
        </div>
        {host.source === 'CodexHost' && onRoutes && (
          <div className="rq-meta">
            <button type="button" onClick={() => onRoutes(host.id)}>
              ＋ 添加连接地址
            </button>
            <span className="rq-muted">{host.route ?? '离线也可管理地址'}</span>
          </div>
        )}
        {host.detail && <div className="rq-notice">{host.detail}</div>}
        {host.source === 'CodexHost' && (
          <div className={`rq-remote-host${stale ? ' rq-remote-offline' : ''}`}>
            {host.runtimes.length === 0 ? (
              <p className="rq-muted">
                {host.busy
                  ? '正在检查该主机额度…'
                  : host.status === 'unchecked'
                    ? '尚未检查该主机额度'
                    : '没有可显示的额度快照。'}
              </p>
            ) : (
              host.runtimes.map((runtime) => (
                <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now} offline={stale} />
              ))
            )}
          </div>
        )}
      </div>
      <footer className="rq-foot">
        <span className="rq-muted">连接来源：{host.source}</span>
        {host.source === 'CodexHost' && <span className="rq-muted">仅观测快照 · 非计费依据</span>}
      </footer>
    </>
  )
}

/** Connection overview of every remote host; quota readings live in each host's own panel. */
export function RemoteHostList({
  hosts,
  onSelect,
  onClose,
}: {
  hosts: RemoteHostView[]
  onSelect: (id: string) => void
  onClose: () => void
}): React.ReactElement {
  const refreshable = hosts.filter((host) => host.canRefresh && !host.busy)
  const online = hosts.filter((host) => host.status === 'online').length
  return (
    <>
      <header className="rq-head">
        <strong>全部远程主机 ({hosts.length})</strong>
        <span className="rq-pill">
          {online}/{hosts.length} 在线
        </span>
        <span className="rq-spacer" />
        <button
          type="button"
          data-refresh-remote
          disabled={refreshable.length === 0}
          onClick={() => refreshable.forEach((host) => host.run())}
        >
          <RefreshGlyph spinning={false} /> 刷新远程
        </button>
        <CloseButton onClose={onClose} />
      </header>
      <div className="rq-body-scroll">
        <ul className="rq-host-list">
          {hosts.map((host) => (
            <li key={host.id}>
              <button
                type="button"
                className="rq-host-open"
                data-open-host={host.id}
                title={`${host.name} · ${host.label}`}
                onClick={() => onSelect(host.id)}
              >
                <HostGlyph host={host} />
                <span className="rq-host-id">
                  <span className="rq-ellipsis">{host.short}</span>
                  <span className="rq-ellipsis rq-muted">
                    {host.name} · {host.source}
                  </span>
                </span>
                <span className={`rq-host-state rq-conn-${hostTone(host)}`}>{host.label}</span>
                <span className="rq-muted rq-host-checked">{host.checked}</span>
              </button>
              <button
                type="button"
                className="rq-host-act"
                disabled={host.disabled}
                onClick={() => runHostAction(host, onClose)}
              >
                {host.action}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <footer className="rq-foot">
        <span className="rq-muted">点击主机查看详情</span>
        <span className="rq-muted">仅展示远程主机</span>
      </footer>
    </>
  )
}
