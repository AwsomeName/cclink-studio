import { workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { useBackendList } from '../local-backends/local-backend-store'
import { stateLabels } from '@shared/local-backends'
import { backendPlatforms } from '@shared/backend-hosting'
import { useEffect, useState } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCatalog } from '../personal-app/HostingPage'
import { openHosting } from '../personal-app/hosting-navigation'
import { publishCloud, useCloudChanges, useCloudSnapshot } from '../cloud-services/cloud-store'
import { environment } from '../cloud-services/AddService'
import './hosting-sidebar.css'
import { useLocalServices } from './local-services'
import { FrontendPages } from './FrontendPages'
export function FrontendSidebar({ root }: { root: ProjectRef }) {
  const generation = useWorkspaceStore((s) => s.generation)
  return (
    <div className="hosting-sidebar frontend-sidebar">
      <FrontendPages key={workspaceRefKey(root) + ':' + generation} root={root} />
    </div>
  )
}
export function BackendSidebar({ root }: { root: string }) {
  useCloudChanges(root)
  const { items } = useCloudSnapshot(root)
  const { state } = useCatalog(root)
  const local = useLocalServices(root)
  const hosted = useBackendList(root)
  const generation = useWorkspaceStore((s) => s.generation)
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const target = tab?.hostingTarget
  const [filter, setFilter] = useState('all')
  useEffect(() => {
    let live = true
    void window.cclinkStudio.cloudServices
      .workspace(root, { action: 'list' })
      .then((result) => {
        if (live && result.ok) publishCloud(root, generation, result.value)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [root, generation])

  const visible = hosted.items.filter((i) => filter === 'all' || i.environment === filter)
  const filtered = items.filter((i) => filter === 'all' || i.environment === filter)
  const selectedLocal =
    target?.platform === 'local-service' && !target.id && !target.add
      ? (target.service ?? local[0]?.id)
      : undefined
  return (
    <div className="hosting-sidebar">
      <header className="hosting-heading">
        <strong>后端服务</strong>
        <span>{items.length + local.length + hosted.items.length}</span>
        <button onClick={() => openHosting(root, { platform: 'add' })}>＋ 添加</button>
      </header>
      <div className="hosting-filter" role="group" aria-label="筛选环境">
        {(['all', 'staging', 'production'] as const).map((key) => (
          <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {key === 'all' ? '全部' : environment[key]}
          </button>
        ))}
      </div>
      <h3>本地服务 · {local.length + visible.length}</h3>
      {hosted.error && <p role="alert">{hosted.error}</p>}
      {visible.map((i) => (
        <button
          key={i.id}
          className="hosting-item"
          aria-label={i.name}
          aria-pressed={target?.platform === 'local-service' && target.id === i.id}
          onClick={() => openHosting(root, { platform: 'local-service', id: i.id })}
        >
          <span>
            <i className="hosting-dot" data-state={i.state} />
            <strong>{i.name}</strong>
            <em data-env={i.environment}>{environment[i.environment]}</em>
          </span>
          <small>
            随项目 · Node {i.nodeVersion?.slice(1).split('.')[0]}
            {i.port ? ' · :' + i.port : ''}
          </small>
          <small title={i.reason}>
            {stateLabels[i.state]}
            {i.state === 'blocked' ? ' · ' + i.reason : ''}
          </small>
        </button>
      ))}
      {local.map((row) => (
        <button
          className="hosting-item"
          key={row.id}
          aria-label={row.name}
          aria-pressed={selectedLocal === row.id}
          onClick={() => openHosting(root, { platform: 'local-service', service: row.id })}
        >
          <span>
            <i
              className="hosting-dot"
              data-state={row.status === '运行中' ? 'running' : 'unknown'}
            />
            <strong>{row.name}</strong>
          </span>
          <small>{row.status}</small>
        </button>
      ))}
      {state?.siteError && <p role="alert">{state.siteError}</p>}
      {state?.error && <p role="alert">{state.error}</p>}
      <h3>
        {backendPlatforms.cloudflare.label} · {filtered.length}
      </h3>
      {filtered.map((i) => (
        <button
          className="hosting-item"
          key={i.id}
          aria-label={i.alias}
          aria-pressed={
            tab?.type === 'backend-hosting' &&
            (!target || (target.platform === 'cloudflare' && !target.add)) &&
            (target?.id ?? items[0]?.id) === i.id
          }
          onClick={() => openHosting(root, { platform: 'cloudflare', id: i.id })}
        >
          <span>
            <i className="hosting-dot" data-state={i.last ? 'queried' : 'unknown'} />
            <strong>{i.alias}</strong>
            <em data-env={i.environment}>{environment[i.environment]}</em>
          </span>
          <small title={i.last?.summary}>
            {i.kind} · {i.last?.summary ?? '尚未查询'}
          </small>
          {i.last && <small>上次查询 · {new Date(i.last.checked).toLocaleString()}</small>}
        </button>
      ))}
      {filtered.length === 0 && !!items.length && <small>此环境没有关联服务</small>}
      <h3>Google</h3>
      <button
        className="hosting-item"
        aria-label="Google Cloud Run"
        aria-pressed={target?.platform === 'google-cloud-run'}
        onClick={() => openHosting(root, { platform: 'google-cloud-run' })}
      >
        <span>
          <i className="hosting-dot" />
          <strong>{backendPlatforms['google-cloud-run'].label}</strong>
          <em>二期规划</em>
        </span>
      </button>
    </div>
  )
}
