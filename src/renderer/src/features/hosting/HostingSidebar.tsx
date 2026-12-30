import { backendPlatforms } from '@shared/backend-hosting'
import { useEffect, useState } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCatalog, useLauncher } from '../personal-app/HostingPage'
import { openHosting } from '../personal-app/hosting-navigation'
import { publishCloud, useCloudChanges, useCloudSnapshot } from '../cloud-services/cloud-store'
import { environment } from '../cloud-services/AddService'
import './hosting-sidebar.css'
import { FrontendPages } from './FrontendPages'
export function FrontendSidebar({ root }: { root: string }) {
  const { state } = useCatalog(root)
  const { entries, launch } = useLauncher(root, state)
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  return (
    <div className="hosting-sidebar">
      <h3>前端页面</h3>
      <FrontendPages root={root} />
      <button
        aria-pressed={tab?.type === 'frontend-hosting'}
        onClick={() => openHosting(root, 'apps')}
      >
        项目应用管理
      </button>
      {entries.map((item) => (
        <button
          key={item.id}
          aria-pressed={tab?.frontendId === item.id}
          onClick={() => launch(item)}
        >
          {item.name}
        </button>
      ))}
      {state?.error && <p role="alert">{state.error}</p>}
    </div>
  )
}
export function BackendSidebar({ root }: { root: string }) {
  useCloudChanges(root)
  const { items } = useCloudSnapshot(root)
  const { state } = useCatalog(root)
  const { site } = useLauncher(root, state)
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
  return (
    <div className="hosting-sidebar">
      <h3>{backendPlatforms.cloudflare.label}</h3>
      <select aria-label="筛选环境" value={filter} onChange={(e) => setFilter(e.target.value)}>
        <option value="all">全部环境</option>
        <option value="production">生产</option>
        <option value="staging">测试</option>
      </select>
      {items
        .filter((i) => filter === 'all' || filter === i.environment)
        .map((i) => (
          <button
            key={i.id}
            aria-pressed={
              tab?.type === 'backend-hosting' &&
              (!target || (target.platform === 'cloudflare' && !target.add)) &&
              (target?.id ?? items[0]?.id) === i.id
            }
            onClick={() => openHosting(root, { platform: 'cloudflare', id: i.id })}
          >
            <strong>{i.alias}</strong> · {environment[i.environment]}
            <small>
              {i.kind} · {i.last?.summary ?? '尚未查询'}{' '}
              {i.last && new Date(i.last.checked).toLocaleString()}
            </small>
          </button>
        ))}
      <button onClick={() => openHosting(root, { platform: 'cloudflare', add: true })}>
        ＋ 添加云服务
      </button>
      <h3>其他平台</h3>
      <button
        aria-pressed={target?.platform === 'google-cloud-run'}
        onClick={() => openHosting(root, { platform: 'google-cloud-run' })}
      >
        {backendPlatforms['google-cloud-run'].label}
        <small>二期规划</small>
      </button>
      <h3>{backendPlatforms['local-service'].label}</h3>
      {state?.managed && (
        <small>
          {state.managed.name} ·{' '}
          {state.managed.running ? '运行中' : state.managed.cached ? '已安装' : '待安装'}
        </small>
      )}
      {site && <small>{site.application.name} · 仅连接</small>}
      {state?.checklistDeclared && <small>发版测试清单 · 打开应用核对</small>}
      <button
        aria-pressed={target?.platform === 'local-service'}
        onClick={() => openHosting(root, 'services')}
      >
        本机后台服务与任务
      </button>
    </div>
  )
}
