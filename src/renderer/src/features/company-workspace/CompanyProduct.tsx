import { useEffect, useState } from 'react'
import type { LocalSnapshot } from '@shared/ipc/local-backends'
import {
  backendDraft,
  stateLabels,
  stopProductServices,
  type BackendItem,
} from '@shared/local-backends'
import { companyProductId } from '@shared/backend-hosting'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { openBackendPage } from '../local-backends/open-backend-page'
import { prefillHostingAgent } from '../cloud-services/CloudProposal'
import { LocalBackendLogs } from '../local-backends/LocalBackendLogs'
import { LocalBackendSettings } from '../local-backends/LocalBackendSettings'
import { BackendDraftPicker } from '../local-backends/AddLocalBackend'
import { request, refresh, useBackendList } from '../local-backends/local-backend-store'
import { productState, services, type CompanyProduct } from './ProductDot'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import '../local-backends/local.css'
import '../cloud-services/cloud-services.css'
import '../hosting/hosting-sidebar.css'
import './company-product.css'

export function openProduct(root: string, p: Pick<CompanyProduct, 'id' | 'name'>, pin = false) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || ref.path !== root) return
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  const store = useTabStore.getState()
  const previous = store.activeTabId
  store.openTab({
    type: 'backend-hosting',
    title: p.name,
    icon: '◫',
    workspaceRef: ref,
    hostingTarget: { platform: 'local-service', id: p.id, product: true },
  })
  const tab = useTabStore.getState().getActiveTab()
  if (pin && tab && companyProductId(tab.hostingTarget) === p.id) {
    store.setTabPinned(tab.id, true)
    if (previous) store.activateTab(previous)
  }
}
type Pending = { id: string; command: string; fingerprint: string; open: boolean }
const active = (i: BackendItem) =>
  !!i.pid || ['queued', 'backoff', 'starting', 'stopping'].includes(i.state)
export function ProductCard({
  product: p,
  root,
  items,
  page = false,
}: {
  product: CompanyProduct
  root: string
  items: BackendItem[]
  page?: boolean
}) {
  const group = services(p, items)
  const state = productState(p, items)
  const [issue, report] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, confirm] = useState<Pending>()
  const [panel, select] = useState<'logs' | 'settings' | 'unlink'>()
  const [selected, choose] = useState(p.id)
  const item = group.find((i) => i.id === selected) ?? group[0]
  const destination = group.at(-1)
  const tab = useTabStore((s) =>
    s.tabs.find(
      (t) =>
        companyProductId(t.hostingTarget) === p.id &&
        t.workspaceRef?.kind === 'local' &&
        t.workspaceRef.path === root,
    ),
  )
  const [opening, waitForPage] = useState<string | null>(null)
  const running = group.some(active)
  async function open() {
    if (!destination) return
    return openBackendPage(root, destination.id, p.name + ' · 页面')
  }
  useEffect(() => {
    if (!opening || useTabStore.getState().activeTabId !== opening) return
    if (state === 'running') {
      waitForPage(null)
      void open().catch((e) => report(e.message))
    } else if (['blocked', 'failed', 'unhealthy', 'stopped'].includes(state)) {
      waitForPage(null)
      report('服务尚未就绪，请核对端口和运行日志')
    }
  }, [opening, state])
  async function run(
    action: 'start' | 'stop' | 'unlink' | 'open',
    openAfter = false,
    approval?: Pending,
  ) {
    if (busy) return
    const sourceTab = useTabStore.getState().activeTabId
    report('')
    confirm(undefined)
    setBusy(true)
    waitForPage(null)
    try {
      if (action === 'unlink') {
        await request(root, { action, id: p.id })
        if (tab) useTabStore.getState().closeTab(tab.id)
        return
      }
      if (action === 'open') return await open()
      if (action === 'stop') {
        await stopProductServices(group, (service) =>
          request(root, { action: 'stop', id: service.id }),
        )
        return
      }
      for (const service of group) {
        if (active(service)) continue
        try {
          await request(root, {
            action,
            id: service.id,
            ...(approval?.id === service.id ? { acceptFingerprint: approval.fingerprint } : {}),
          })
        } catch (e) {
          const error = e as Error & Partial<Pending>
          if (error.command && error.fingerprint)
            confirm({
              id: service.id,
              command: error.command,
              fingerprint: error.fingerprint,
              open: openAfter,
            })
          throw e
        }
      }
      await refresh(root)
      if (openAfter) waitForPage(sourceTab)
    } catch (e) {
      report((e as Error).message)
    } finally {
      setBusy(false)
      void refresh(root)
    }
  }
  const label = p.issue ? '关联异常' : state === 'stopped' ? '未启动' : stateLabels[state]
  return (
    <article className="company-product">
      <div className="product-title">
        <button className="product-name" onClick={() => openProduct(root, p)}>
          {p.name}
        </button>
        {tab?.pinned && <small>已固定顶栏</small>}
        <span>
          <i className="hosting-dot" data-state={state} />
          {label}
        </span>
      </div>
      <small title={p.path}>
        来自工程 · {p.path.split('/').at(-1)} · {p.frontendId ? '前后端托管' : 'Node 托管'}
      </small>
      <div className="product-ports">
        {group.map((i) => (
          <div key={i.id}>
            <div>
              {p.frontendId ? (i.id === p.id ? 'Node 后端' : '前端页面') : i.name} ·{' '}
              {stateLabels[i.state]}
            </div>
            <code>
              {i.address ??
                (i.port ? 'http://127.0.0.1:' + i.port + i.open.path : '未配置端口，请修改配置')}
            </code>
            {(!i.pid || page) && (
              <pre>{i.command ?? i.approved?.command ?? '请在配置中核对命令'}</pre>
            )}
            {i.pending && <small>配置已保存，停止后重新启动生效</small>}
            {i.reason && <p role="alert">{i.reason}</p>}
          </div>
        ))}
      </div>
      {((issue && !group.some((i) => i.reason === issue)) || p.issue) && (
        <p role="alert">{issue || p.issue}</p>
      )}
      {pending && (
        <div>
          <pre>{pending.command}</pre>
          <button onClick={() => void run('start', pending.open, pending)}>确认新命令并启动</button>
        </div>
      )}
      <div className="company-actions">
        {state === 'running' ? (
          <button
            className="primary"
            disabled={busy || !destination?.address}
            onClick={() => void run('open')}
          >
            打开页面
          </button>
        ) : (
          !p.issue &&
          group.some((i) => !active(i)) && (
            <>
              <button
                className="primary"
                disabled={busy || !destination?.port}
                onClick={() => void run('start', true)}
              >
                启动并打开
              </button>
              <button disabled={busy} onClick={() => void run('start')}>
                仅启动服务
              </button>
            </>
          )
        )}
        {running && (
          <button disabled={busy} onClick={() => void run('stop')}>
            停止
          </button>
        )}
        <button onClick={() => select(panel === 'logs' ? undefined : 'logs')}>日志</button>
        <button onClick={() => select(panel === 'settings' ? undefined : 'settings')}>配置</button>
        <button
          onClick={() =>
            tab?.pinned
              ? useTabStore.getState().setTabPinned(tab.id, false)
              : openProduct(root, p, true)
          }
        >
          {tab?.pinned ? '取消顶栏固定' : '固定到顶栏'}
        </button>
        <button onClick={() => select(panel === 'unlink' ? undefined : 'unlink')}>取消关联</button>
        {page && (
          <button onClick={() => showWorkspaceHome({ kind: 'local', path: root })}>回总览</button>
        )}
      </div>
      {panel === 'unlink' && (
        <div>
          保留托管配置。
          {root === p.path ? '将停止公司目录中的关联服务。' : '工程未打开时将停止关联服务。'}
          <button disabled={busy} onClick={() => void run('unlink')}>
            确认取消关联
          </button>
        </div>
      )}
      {item && (panel === 'logs' || panel === 'settings') && (
        <div className="studio-cloud local-host">
          {group.length > 1 && (
            <select value={selected} onChange={(e) => choose(e.target.value)}>
              {group.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          )}
          {panel === 'logs' ? (
            <LocalBackendLogs
              key={item.id}
              root={root}
              id={item.id}
              ask={() =>
                prefillHostingAgent(
                  root,
                  '请用 local_backend 查看服务 ' + item.id + ' 的脱敏日志并分析原因，只读。',
                )
              }
            />
          ) : (
            <LocalBackendSettings
              key={item.id + item.revision}
              root={root}
              initial={backendDraft.strip().parse(item)}
              item={item}
            />
          )}
        </div>
      )}
    </article>
  )
}
export function CompanyProductPage({ root, id }: { root: string; id: string }) {
  const { items, products, error } = useBackendList(root)
  const product = products?.find((p) => p.id === id)
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void refresh(root)
    }, 3000)
    return () => clearInterval(timer)
  }, [root])
  return (
    <div className="company-workbench product-page">
      {product ? (
        <ProductCard root={root} product={product} items={items} page />
      ) : (
        <p>{error || (products ? '产品已取消关联，请回总览重新添加' : '正在核对服务…')}</p>
      )}
    </div>
  )
}
export function ProductEditor({
  root,
  close,
  url,
}: {
  root: string
  close: () => void
  url: () => void
}) {
  const [selection, setSelection] = useState<Pick<LocalSnapshot, 'source' | 'drafts' | 'notice'>>()
  const { source, drafts = [], notice } = selection ?? {}
  const counts = (kind: 'frontend' | 'backend') =>
    new Set(drafts.filter((d) => d.kind === kind).map((d) => d.draft.start.cwd)).size
  const frontends = counts('frontend')
  const backends = counts('backend')
  const summary = [frontends && frontends + ' 个前端', backends && backends + ' 个 Node 后端']
    .filter(Boolean)
    .join(' + ')
  const [items, setItems] = useState<BackendItem[]>([])
  const [id, select] = useState('')
  const [frontendId, frontend] = useState('')
  const [name, setName] = useState('')
  const [pin, setPin] = useState(true)
  const [error, report] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, add] = useState(false)
  async function choose(company: boolean) {
    setBusy(true)
    report('')
    try {
      const result = await request(root, { action: 'chooseSource', company })
      if (!result.source) return
      setSelection({ source: result.source, drafts: result.drafts, notice: result.notice })
      setItems(result.items)
      add(!result.items.length)
      select(result.items[0]?.id ?? '')
      frontend('')
      setName(result.items[0]?.name ?? result.source.path.split('/').at(-1) ?? '')
    } catch (e) {
      report((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!source) return
    setBusy(true)
    report('')
    try {
      await request(root, {
        action: 'link',
        token: source.token,
        fields: { id, frontendId: frontendId || undefined, name },
      })
      if (pin) openProduct(root, { id, name }, true)
      void refresh(root)
      close()
    } catch (e) {
      report((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="product-editor">
      <div className="company-actions">
        <button disabled={busy} onClick={() => void choose(false)}>
          选择本地工程
        </button>
        <button disabled={busy} onClick={() => void choose(true)}>
          当前公司空间
        </button>
        <button disabled={busy} onClick={url}>
          仅添加网址看板
        </button>
        <button disabled={busy} onClick={close}>
          取消
        </button>
      </div>
      {source && (
        <>
          <p>来源工程 · {source.path}</p>
          {notice ? (
            <p role="alert">{notice}</p>
          ) : (
            <strong>
              已发现 {summary || drafts.length + ' 个启动脚本'}
              {items.length ? ' · 已登记 ' + items.length + ' 项服务' : ''}
            </strong>
          )}
          {adding ? (
            <div className="studio-cloud local-host">
              {items.length > 0 && <button onClick={() => add(false)}>返回已登记服务</button>}
              <BackendDraftPicker
                key={source.token}
                root={root}
                source={source}
                drafts={drafts}
                preferFrontend={!!id}
                onRegistered={(saved, all) => {
                  setItems(all)
                  if (!id) {
                    select(saved)
                    setName(all.find((i) => i.id === saved)?.name ?? name)
                  } else frontend(saved)
                  add(false)
                }}
              />
            </div>
          ) : (
            <>
              <div className="local-fields">
                <label>
                  产品显示名称
                  <input value={name} maxLength={128} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>
                  托管服务
                  <select
                    value={id}
                    onChange={(e) => {
                      select(e.target.value)
                      frontend('')
                    }}
                  >
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name} · {i.port ?? '未配置端口'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  前端页面
                  <select value={frontendId} onChange={(e) => frontend(e.target.value)}>
                    <option value="">由同一服务提供</option>
                    {items
                      .filter((i) => i.id !== id)
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name} · {i.port}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              <div className="company-actions">
                <button onClick={() => add(true)}>登记另一项服务</button>
                <label>
                  <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />{' '}
                  固定到顶栏
                </label>
                <button
                  disabled={busy || !id || !name.trim()}
                  className="primary"
                  onClick={() => void save()}
                >
                  保存固定入口
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
