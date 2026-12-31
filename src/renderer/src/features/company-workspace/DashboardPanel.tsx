import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import { refresh as refreshServices, useBackendList } from '../local-backends/local-backend-store'
import { ProductCard, ProductEditor, openProduct } from './CompanyProduct'
import { ProductDot } from './ProductDot'
import type { CompanyWebAccountRow } from './use-company-sources'
import { useEffect, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import {
  dashboardFields,
  type Dashboard,
  type DashboardStatus,
} from '@shared/company-workspace/company-dashboard'
import { useBrowserStore } from '../../stores/browser-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'

import { useCompanyWebAccounts } from './use-company-sources'
import { dashboardScope, probeDashboard, useDashboardProbe } from './dashboard-probe'
import { dashboardMode, findDashboardTab, openDashboard } from './dashboard-navigation'

import './dashboard.css'

type Props = { workspaceRef: LocalWorkspaceRef }
function useDashboards(workspaceRef: LocalWorkspaceRef, revision = 0) {
  const [loaded, setLoaded] = useState(false)
  const [boards, setBoards] = useState<Dashboard[]>([])
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const refresh = () => setVersion((v) => v + 1)
  useEffect(() => {
    const api = window.cclinkStudio.companyWorkspace
    const unsubscribe = api.onChanged(refresh)
    return unsubscribe
  }, [])
  useEffect(() => {
    let current = true
    void window.cclinkStudio.companyWorkspace
      .listDashboards(dashboardScope(workspaceRef))
      .then((result) => {
        if (!current) return
        if (!result.success) throw Error(result.error.message)
        setBoards(result.data)
        setLoaded(true)
        setError('')
      })
      .catch((e) => {
        if (current) {
          setError(String(e))
          setBoards([])
          setLoaded(false)
        }
      })
    return () => {
      current = false
    }
  }, [workspaceRef, version, revision])
  return {
    boards,
    loaded,
    error,
    refresh,
    recheck: () => {
      refresh()
      for (const board of boards) if (board.pinned) void probeDashboard(workspaceRef, board)
    },
  }
}

export function CompanyProductShortcuts({ workspaceRef }: Props) {
  const root = workspaceRef.path
  const { products } = useBackendList(root)
  const { boards } = useDashboards(workspaceRef)
  return (
    <div className="company-shortcuts">
      <div>
        <strong>固定产品入口</strong>
        <button onClick={() => showWorkspaceHome(workspaceRef)}>管理</button>
      </div>
      {products?.map((p) => (
        <button key={p.id} title={p.path} onClick={() => openProduct(root, p)}>
          <ProductDot id={p.id} root={root} /> {p.name}
        </button>
      ))}
      {boards
        .filter((b) => b.pinned)
        .map((b) => (
          <BoardShortcut key={b.id} workspaceRef={workspaceRef} board={b} />
        ))}
    </div>
  )
}
function BoardShortcut({ workspaceRef, board }: Props & { board: Dashboard }) {
  const status = useDashboardProbe(workspaceRef, board, true)?.status ?? 'unchecked'
  return (
    <button onClick={() => void openDashboard(workspaceRef, board)}>
      <i
        className="hosting-dot"
        data-state={status === 'reachable' ? 'running' : status}
        title={statusLabel(status, new URL(board.primaryUrl))}
      />{' '}
      {board.name}
    </button>
  )
}

export function DashboardHome({
  workspaceRef,
  adding,
  revision = 0,
  onAdd,
  accounts,
}: Props & {
  revision?: number
  adding?: boolean
  onAdd?: (value: boolean) => void
  accounts?: CompanyWebAccountRow[]
}) {
  const { boards, loaded, error, refresh } = useDashboards(workspaceRef, revision)
  const bound = useFixedSpacesStore((s) => s.spaces?.company?.workspacePath === workspaceRef.path)
  const { products, items, error: problem } = useBackendList(bound ? workspaceRef.path : '')
  useEffect(() => {
    if (bound && revision) void refreshServices(workspaceRef.path)
  }, [bound, workspaceRef.path, revision])
  const [url, setUrl] = useState(false)
  const close = () => {
    onAdd?.(false)
    setUrl(false)
    refresh()
  }
  const pinned = boards.filter((b) => b.pinned)
  const ready = loaded && !problem && (!bound || !!products)
  const count = pinned.length + (products?.length ?? 0)
  const empty = ready && !count && !adding
  return (
    <section className="dashboard-home company-card" data-empty={empty}>
      <div className="company-section-heading">
        <h2>固定产品与托管服务</h2>
        {empty ? (
          <small>
            {bound
              ? '关联本地服务或网址看板，在这里启动和打开产品。'
              : '添加常用网址看板，随时打开。'}
          </small>
        ) : (
          ready && count > 0 && <span className="company-count">{count}</span>
        )}
        <button
          className="company-link"
          onClick={() => useUIStore.getState().showPanel('company-dashboards', 'user')}
        >
          管理看板
        </button>
        <button onClick={() => (adding ? close() : onAdd?.(true))}>
          {adding ? '收起' : '＋ 关联产品 / 看板'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {problem && <p role="alert">{problem}</p>}
      {adding &&
        (url || !bound ? (
          <DashboardEditor workspaceRef={workspaceRef} close={close} />
        ) : (
          <ProductEditor root={workspaceRef.path} close={close} url={() => setUrl(true)} />
        ))}
      {count > 0 && (
        <div className="dashboard-grid">
          {products?.map((p) => (
            <ProductCard key={p.id} root={workspaceRef.path} product={p} items={items} />
          ))}
          {pinned.map((b) => (
            <DashboardCard
              key={b.id}
              board={b}
              revision={revision}
              serviceState={
                items.find((i) => i.port && String(i.port) === new URL(b.primaryUrl).port)?.state
              }
              workspaceRef={workspaceRef}
              account={accounts?.find((a) => a.account.id === b.webAccountId)}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function statusLabel(status: DashboardStatus, url: URL) {
  return status === 'offline'
    ? '未启动'
    : status === 'reachable'
      ? ':' + (url.port || (url.protocol === 'https:' ? '443' : '80'))
      : '未检测'
}
function DashboardCard({
  board: b,
  workspaceRef,
  account,
  revision,
  serviceState,
}: Props & {
  board: Dashboard
  account?: CompanyWebAccountRow
  revision: number
  serviceState?: string
}) {
  // 同端口也可能是用户自己的进程。启停时重新探测网址，不根据托管状态推断可达性。
  useEffect(() => {
    if (serviceState || revision) void probeDashboard(workspaceRef, b)
  }, [workspaceRef, b, revision, serviceState])
  const tab = useTabStore((s) =>
    s.tabs.find(
      (t) =>
        t.dashboard?.id === b.id &&
        t.workspaceRef?.kind === 'local' &&
        t.workspaceRef.path === workspaceRef.path,
    ),
  )
  const login = account?.status === 'not-authenticated'
  async function pin() {
    if (!tab) await openDashboard(workspaceRef, b)
    const target = findDashboardTab(workspaceRef, b.id)
    if (target) useTabStore.getState().setTabPinned(target.id, !target.pinned)
  }
  const status = useDashboardProbe(workspaceRef, b, true)?.status ?? 'unchecked'
  const label = statusLabel(status, new URL(b.primaryUrl))
  return (
    <article className="company-product">
      <div className="product-title">
        <strong>{b.name}</strong>
        <small>仅网址看板</small>
        <span>{login ? '需重新登录' : label}</span>
      </div>
      <small>{b.primaryUrl}</small>
      <div className="company-actions">
        <button onClick={() => void openDashboard(workspaceRef, b, 'primary')}>
          {login ? '重新登录' : b.primaryLabel}
        </button>
        {b.fallbackUrl && (
          <button onClick={() => void openDashboard(workspaceRef, b, 'fallback')}>
            {b.fallbackLabel ?? '云端只读版'}
          </button>
        )}
        <button onClick={() => void pin()}>{tab?.pinned ? '取消顶栏固定' : '固定到顶栏'}</button>
      </div>
    </article>
  )
}

function DashboardEditor({
  workspaceRef,
  board,
  close,
}: { board?: Dashboard; close: () => void } & Props) {
  const { rows, loaded, error: accountError } = useCompanyWebAccounts(workspaceRef)
  const [accountId, setAccountId] = useState(board?.webAccountId ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const fields = [
    ['name', '看板名称', 128],
    ['primaryUrl', '主入口 URL', 2048],
    ['primaryLabel', '主入口标签', 32],
    ['fallbackUrl', '云端只读 URL（可选）', 2048],
    ['fallbackLabel', '备用标签', 32],
    ['startHint', '终端启动命令（可选）', 512],
  ] as const
  const defaults = { primaryLabel: '本机完整版', fallbackLabel: '云端只读版', ...board }
  return (
    <form
      className="dashboard-editor"
      onSubmit={async (event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const raw = Object.fromEntries([...form].filter(([, v]) => !!v))
        if (!raw.fallbackUrl) delete raw.fallbackLabel
        const parsed = dashboardFields.safeParse({ ...raw, pinned: board?.pinned ?? true })
        if (!parsed.success) {
          setError(parsed.error.issues[0].message)
          return
        }
        setBusy(true)
        try {
          const api = window.cclinkStudio.companyWorkspace
          const input = { ...dashboardScope(workspaceRef), fields: parsed.data }
          const result = board
            ? await api.updateDashboard({ ...input, id: board.id })
            : await api.createDashboard(input)
          if (!result.success) throw Error(result.error.message)
          if (board) {
            const tab = findDashboardTab(workspaceRef, board.id)
            if (tab) {
              if (tab.title === board.name)
                useTabStore.getState().updateTabTitle(tab.id, result.data.name)
              useTabStore
                .getState()
                .setDashboard(
                  tab.id,
                  board.webAccountId !== result.data.webAccountId
                    ? undefined
                    : { ...tab.dashboard! },
                )
            }
          }
          close()
        } catch (e) {
          setError(String(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      <strong>{board ? '编辑看板' : '添加看板'}</strong>
      {fields.map(([name, label, max]) => (
        <label key={name}>
          {label}
          <input
            name={name}
            defaultValue={defaults[name]}
            maxLength={max}
            required={['name', 'primaryUrl', 'primaryLabel'].includes(name)}
          />
        </label>
      ))}
      <label>
        网站与账号
        <select
          name="webAccountId"
          value={accountId}
          onChange={(event) => setAccountId(event.target.value)}
        >
          <option value="">使用浏览器默认环境</option>
          {accountId && !rows.some((r) => r.account.id === accountId) && (
            <option value={accountId}>
              {loaded && !accountError
                ? '原关联账号已不存在或不可用（保留关联）'
                : '原关联账号（待核验）'}
            </option>
          )}
          {rows.map(({ account, website }) => (
            <option key={account.id} value={account.id}>
              {website.name} · {account.label}
            </option>
          ))}
        </select>
      </label>
      <small>只在你点击运行时执行命令。请勿填写密码或令牌。</small>
      {accountError && <small>{accountError}</small>}
      {error && <span role="alert">{error}</span>}
      <div>
        <button type="button" disabled={busy} onClick={close}>
          取消
        </button>
        <button disabled={busy}>保存</button>
      </div>
    </form>
  )
}

function DashboardRow({
  workspaceRef,
  board,
  edit,
  refresh,
}: { board: Dashboard; edit: () => void; refresh: () => void } & Props) {
  const status = useDashboardProbe(workspaceRef, board, true)?.status ?? 'unchecked'
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const tab = useTabStore((s) =>
    s.tabs.find(
      (t) =>
        t.dashboard?.id === board.id &&
        t.workspaceRef?.kind === 'local' &&
        t.workspaceRef.path === workspaceRef.path,
    ),
  )
  const detached = useWorkbenchWindowStore((s) => tab && isDetachedFromMain(s.placements[tab.id]))
  const state = useBrowserStore((s) => tab && s.tabs[tab.id])
  const mode =
    !detached && state?.urlConfirmed && !state.navigation
      ? dashboardMode(board, state.url)
      : undefined
  const cloud =
    !(tab?.dashboard?.mode === 'primary' && status === 'offline') &&
    mode === 'fallback' &&
    !!board.fallbackUrl
  const url = new URL(cloud ? board.fallbackUrl! : board.primaryUrl)
  const label = detached
    ? '独立窗口'
    : cloud
      ? '云端只读'
      : mode === 'other'
        ? '其他页面'
        : tab && !mode && status !== 'offline'
          ? '未确认'
          : statusLabel(status, url)
  async function change(remove = false) {
    setBusy(true)
    try {
      const api = window.cclinkStudio.companyWorkspace
      const { id, createdAt: _created, updatedAt: _updated, ...fields } = board
      const input = { ...dashboardScope(workspaceRef), id }
      const result = remove
        ? await api.deleteDashboard(input)
        : await api.updateDashboard({ ...input, fields: { ...fields, pinned: !board.pinned } })
      if (!result.success) throw Error(result.error.message)
      const tab = findDashboardTab(workspaceRef, id)
      if (remove && tab) useTabStore.getState().setDashboard(tab.id, undefined)
      refresh()
      setExpanded(false)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <article className="dashboard-row">
      <div>
        <button className="dashboard-open" onClick={() => void openDashboard(workspaceRef, board)}>
          <strong>
            <i data-status={cloud ? 'unchecked' : status} />
            {board.name}
          </strong>
          <small>
            {label} · {url.host}
            {url.pathname}
          </small>
        </button>
        <button
          aria-label={'管理 ' + board.name}
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded)
            setConfirm(false)
          }}
        >
          ⋯
        </button>
      </div>
      {expanded && (
        <div>
          <button onClick={edit}>编辑</button>
          <button disabled={busy} onClick={() => void change()}>
            {board.pinned ? '取消固定' : '重新固定'}
          </button>
          <button disabled={busy} onClick={() => (confirm ? void change(true) : setConfirm(true))}>
            {confirm ? '确认只删入口' : '删除'}
          </button>
        </div>
      )}
      {error && <span role="alert">{error}</span>}
    </article>
  )
}

export function DashboardPanel({ workspaceRef }: Props) {
  const { boards, error, refresh, recheck } = useDashboards(workspaceRef)
  const [editing, setEditing] = useState<Dashboard | 'new'>()
  const pinned = boards.filter((b) => b.pinned)
  const row = (board: Dashboard) => (
    <DashboardRow
      key={board.id}
      workspaceRef={workspaceRef}
      board={board}
      edit={() => setEditing(board)}
      refresh={refresh}
    />
  )
  return (
    <div className="dashboard-panel">
      {editing ? (
        <DashboardEditor
          workspaceRef={workspaceRef}
          board={editing === 'new' ? undefined : editing}
          close={() => {
            setEditing(undefined)
            refresh()
          }}
        />
      ) : (
        <>
          <div>
            <button onClick={recheck}>刷新</button>
            <button onClick={() => setEditing('new')}>＋ 添加看板</button>
          </div>
          {error && <span role="alert">{error}</span>}
          {!pinned.length && !error && <p>暂无固定看板</p>}
          {pinned.map(row)}
          {boards.length > pinned.length && (
            <details>
              <summary>未固定 · {boards.length - pinned.length}</summary>
              {boards.filter((b) => !b.pinned).map(row)}
            </details>
          )}
        </>
      )}
    </div>
  )
}
