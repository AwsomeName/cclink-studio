import { useState } from 'react'
import { IconPlus, IconRefresh, IconSettings } from '../../components/common/Icons'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { filterHostEntries, useHostEntries, type HostEntry, type HostFilter } from './host-entries'
import { useHostTerminalCounts } from './host-terminals'
import { HostTags } from './HostTags'
import { loadHosts, openHostDialog, probeAllHosts, useHostsStore } from './hosts-store'
import { selectHost } from './navigation'
import './hosts.css'

const FILTERS: Array<[HostFilter, string]> = [
  ['all', '全部'],
  ['ssh', 'SSH'],
  ['collab', '远程协作'],
  ['online', '在线'],
]

function refreshAll(): void {
  void loadHosts().then(probeAllHosts)
  useHostsStore.setState((state) => ({ collabRevision: state.collabRevision + 1 }))
  const cclink = useCclinkStore.getState()
  if (cclink.servers.length) void cclink.refreshServers()
}

export function HostsSidebar(): React.ReactElement {
  const entries = useHostEntries()
  const counts = useHostTerminalCounts()
  const selectedId = useHostsStore((s) => s.selectedId)
  const error = useHostsStore((s) => s.error)
  const collabError = useHostsStore((s) => s.collab.error)
  const sshpass = useHostsStore((s) => s.snapshot?.sshpass.available)
  const [filter, setFilter] = useState<HostFilter>('all')
  const [query, setQuery] = useState('')
  const remote = entries.filter((entry) => !entry.local)
  const shown = filterHostEntries(entries, filter, query)

  const group = (label: string, rows: HostEntry[]) =>
    rows.length > 0 && (
      <div role="group" aria-label={label}>
        <div className="hosts-group">
          <span>{label}</span>
          <span>{rows.length}</span>
        </div>
        {rows.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className="hosts-row"
            aria-current={entry.id === selectedId ? 'true' : undefined}
            title={`${entry.name} · ${entry.statusText}`}
            onClick={() => selectHost(entry.id, entry.name)}
          >
            <span className="hosts-row-top">
              <span className={`hosts-dot ${entry.status}`} aria-hidden="true" />
              <span className="hosts-row-name">{entry.name}</span>
              <span className="sr-only">{entry.statusText}</span>
              {counts[entry.id] && (
                <span className="hosts-row-terminals" aria-label={`${counts[entry.id]} 个活跃终端`}>
                  &gt;_ {counts[entry.id]}
                </span>
              )}
            </span>
            <span className="hosts-row-sub">{entry.subtitle}</span>
            <HostTags entry={entry} />
          </button>
        ))}
      </div>
    )

  return (
    <section className="activity-panel hosts-sidebar" aria-label="主机管理">
      <header>
        <strong>主机管理</strong>
        <span className="hosts-muted">
          {remote.filter((entry) => entry.status === 'online').length}/{remote.length} 在线
        </span>
        <button
          type="button"
          className="hosts-icon"
          title="刷新所有主机状态"
          aria-label="刷新所有主机状态"
          onClick={refreshAll}
        >
          <IconRefresh size={14} />
        </button>
      </header>
      <input
        type="search"
        aria-label="筛选主机"
        placeholder="筛选名称、地址或别名…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="hosts-filters" role="group" aria-label="主机类型">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="hosts-actions">
        <button
          type="button"
          className="hosts-btn primary"
          onClick={() => openHostDialog({ kind: 'add' })}
        >
          <IconPlus size={12} /> 添加 SSH
        </button>
        <button
          type="button"
          className="hosts-btn"
          title="只读导入 ~/.ssh/config 中的主机"
          onClick={() => openHostDialog({ kind: 'import' })}
        >
          导入 ssh config
        </button>
      </div>
      {error && (
        <p className="hosts-error" role="alert">
          {error}
          <button type="button" className="hosts-link" onClick={() => void loadHosts()}>
            重试
          </button>
        </p>
      )}
      {collabError && <p className="hosts-muted hosts-note">CodexHost 列表：{collabError}</p>}
      <div className="hosts-list">
        {group(
          '远程与 SSH 主机',
          shown.filter((entry) => !entry.local),
        )}
        {group(
          '本机',
          shown.filter((entry) => entry.local),
        )}
        {!shown.length && <p className="hosts-empty">没有匹配的主机</p>}
        {!remote.length && !query && filter === 'all' && (
          <p className="hosts-empty">还没有主机。添加 SSH 主机，或从 ssh config 导入。</p>
        )}
      </div>
      <footer>
        <button
          type="button"
          className="hosts-link"
          onClick={() => useAppPageStore.getState().openSettings('codexhost')}
        >
          <IconSettings size={14} /> 主机设置
        </button>
        {sshpass !== undefined && (
          <span
            className={sshpass ? 'hosts-ok' : 'hosts-warn'}
            title={
              sshpass
                ? 'PATH 中检测到 sshpass，可用已保存的密码登录'
                : '没有检测到 sshpass。密钥登录不受影响，密码登录需在终端里手动输入'
            }
          >
            sshpass {sshpass ? '就绪' : '未安装'}
          </span>
        )}
      </footer>
    </section>
  )
}
