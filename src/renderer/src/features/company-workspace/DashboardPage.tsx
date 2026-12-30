import { useEffect, useRef, useState } from 'react'
import type { Dashboard, DashboardRef } from '@shared/company-workspace/company-dashboard'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useUIStore } from '../../stores/ui-store'
import { useToastStore } from '../../components/common/Toast'
import { submitBrowserNavigation } from '../browser/submit-browser-navigation'
import { workspaceRefKey } from '@shared/workspace-ref'
import { dashboardScope, probeDashboard, useDashboardProbe } from './dashboard-probe'
import { dashboardMode, runDashboardHint } from './dashboard-navigation'
import './dashboard.css'

interface Check {
  tabId: string
  ref: DashboardRef
  generation: number
  board?: Dashboard
  offline?: boolean
  error?: string
}

export function useDashboardPage(tab?: Tab) {
  const [result, setResult] = useState<Check>()
  const selected = useRef<DashboardRef | null>(null)
  const resumed = useRef<DashboardRef | null>(null)
  const generation = useWorkspaceStore((s) => s.generation)
  const committing = useWorkspaceStore((s) => s.committing)
  const ref = tab?.type === 'browser' ? tab.dashboard : undefined
  const tabId = tab?.id
  const workspaceRef = tab?.workspaceRef
  const check =
    result?.ref === ref && result?.tabId === tabId && result?.generation === generation
      ? result
      : undefined
  const status = useDashboardProbe(
    workspaceRef?.kind === 'local' ? workspaceRef : undefined,
    check?.board,
  )
  const offline = ref?.mode === 'primary' && status?.status === 'offline'
  const state = useBrowserStore((s) => (tabId && ref ? s.tabs[tabId] : undefined))
  const mode =
    check?.board && !offline && state?.ready && state.urlConfirmed && !state.navigation
      ? dashboardMode(check.board, state.url)
      : undefined

  useEffect(() => {
    if (!tabId || !ref || workspaceRef?.kind !== 'local' || committing) {
      setResult(undefined)
      return
    }
    let disposed = false
    const scope = dashboardScope(workspaceRef)
    if (!isWorkspaceTargetCurrent({ ref: workspaceRef, generation })) return
    const api = window.cclinkStudio.companyWorkspace
    const current = () =>
      !disposed &&
      isWorkspaceTargetCurrent({ ref: workspaceRef, generation }) &&
      useTabStore.getState().getActiveTab()?.dashboard === ref &&
      useTabStore.getState().activeTabId === tabId
    async function load(check: Check) {
      const response = await api.listDashboards(scope)
      if (!current()) return
      if (!response.success) throw Error(response.error.message)
      const board = response.data.find((item) => item.id === check.ref.id)
      if (!board) {
        // Deleting a shortcut leaves the ordinary browser session intact.
        useTabStore.getState().setDashboard(check.tabId, undefined)
        return
      }
      const active = useTabStore.getState().getActiveTab()!
      if (board.webAccountId && active.webResourceRef?.accountId !== board.webAccountId)
        throw Error('关联账号已变化，请关闭此标签后重新打开看板')
      if (check.ref.mode === 'other') {
        setResult({ ...check, board })
        return
      }
      const url = check.ref.mode === 'primary' ? board.primaryUrl : board.fallbackUrl
      if (!url) {
        useTabStore.getState().setDashboard(check.tabId, { id: board.id, mode: 'primary' })
        return
      }
      if (check.ref.mode === 'primary' && resumed.current !== check.ref) {
        const probe = await probeDashboard(scope.workspaceRef, board)
        if (!current()) return
        if (probe.error) throw Error(probe.error)
        if (probe.status === 'offline') {
          setResult({ ...check, board, offline: true })
          return
        }
      }
      resumed.current = null
      const browser = useBrowserStore.getState()
      const state = browser.ensureTab(check.tabId, url)
      // A restored renderer may be claiming a live native View. A snapshot URL
      // alone cannot confirm what is displayed or change the retained page.
      const apiBrowser = window.cclinkStudio.browser
      const identity = state.ready ? null : await apiBrowser.getRuntimeIdentity(check.tabId)
      if (!current()) return
      if (
        identity &&
        (identity.tabId !== check.tabId ||
          identity.workspaceKey !== workspaceRefKey(scope.workspaceRef))
      )
        throw Error('网页已切换，请重新打开看板')
      // An address change while this tab was in the background is not a request
      // to leave that page. Only an explicit selection can re-open the same entry.
      const reselect =
        selected.current === check.ref && dashboardMode(board, state.url) !== check.ref.mode
      selected.current = null
      if (active.initialUrl !== url || reselect) {
        if (state.ready || identity) submitBrowserNavigation(check.tabId, url)
        else browser.setUrl(check.tabId, url, { pending: true })
        useTabStore.getState().setDashboard(check.tabId, check.ref, url)
      } else if (identity && !state.urlConfirmed) {
        const actual = await apiBrowser.getCurrentURL(check.tabId)
        if (!current()) return
        if (actual && browser.tabs[check.tabId] === useBrowserStore.getState().tabs[check.tabId])
          browser.setUrl(check.tabId, actual)
      }
      setResult({ ...check, board })
    }
    const check = { tabId, ref, generation }
    void load(check).catch((error) => {
      if (current()) setResult({ ...check, error: String(error) })
    })
    return () => {
      disposed = true
    }
  }, [ref, tabId, workspaceRef, generation, committing])
  useEffect(() => {
    if (
      !check?.board ||
      !ref ||
      !tabId ||
      committing ||
      useTabStore.getState().getActiveTab()?.dashboard !== ref
    )
      return
    if (check.offline && !offline && status?.status === 'reachable') {
      // A sidebar refresh has already verified this exact board. Resume once.
      resumed.current = { ...ref }
      useTabStore.getState().setDashboard(tabId, resumed.current)
    } else if (mode && mode !== ref.mode && !check.offline) {
      const url =
        mode === 'primary'
          ? check.board.primaryUrl
          : mode === 'fallback'
            ? check.board.fallbackUrl
            : undefined
      useTabStore.getState().setDashboard(tabId, { id: ref.id, mode }, url)
    }
  }, [mode, check, ref, tabId, committing, offline, status])
  if (!ref || !tabId) return null
  const select = (mode: DashboardRef['mode']) => {
    selected.current = { id: ref.id, mode }
    useTabStore.getState().setDashboard(tabId, selected.current)
  }
  return {
    tabId,
    mode,
    retry: () => select(ref.mode),
    board: check?.board,
    offline,
    error: check?.error ?? (check?.offline ? status?.error : undefined),
    blocked: !check || offline || !!check.offline || !!check.error,
    select,
  }
}
export type DashboardPage = NonNullable<ReturnType<typeof useDashboardPage>>

export function DashboardBar({ page }: { page: DashboardPage }) {
  const { board, mode, select } = page
  return (
    <div className="dashboard-bar">
      <button aria-pressed={mode === 'primary'} onClick={() => select('primary')}>
        {board?.primaryLabel ?? '本机完整版'}
      </button>
      {board?.fallbackUrl && (
        <button aria-pressed={mode === 'fallback'} onClick={() => select('fallback')}>
          {board.fallbackLabel ?? '云端只读版'}
        </button>
      )}
      <span>
        {mode === 'fallback' ? '云端只读 · 写入请切回主入口，权限由网站控制' : board?.name}
      </span>
      <button onClick={() => useUIStore.getState().showPanel('company-dashboards', 'user')}>
        管理看板
      </button>
    </div>
  )
}

export function DashboardRecovery({ page }: { page: DashboardPage }) {
  const { board, select, tabId, offline, error } = page
  const [busy, setBusy] = useState(false)
  return (
    <div className="dashboard-recovery">
      <div>
        <h2>{offline ? '本机服务未启动或暂不可达' : error ? '看板暂不可用' : '正在检查入口…'}</h2>
        {error && <p role="alert">{error}</p>}
        {offline && board && (
          <p>{new URL(board.primaryUrl).host} 未响应。Studio 不会自动启动进程。</p>
        )}
        {(offline || error) && <button onClick={page.retry}>重新检测</button>}
        {offline && board?.startHint && (
          <button
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void runDashboardHint(tabId, board)
                .catch((e) => useToastStore.getState().show(String(e), 'error'))
                .finally(() => setBusy(false))
            }}
          >
            在内置终端运行 <code>{board.startHint}</code>
          </button>
        )}
        {offline && board?.fallbackUrl && (
          <button onClick={() => select('fallback')}>先看云端只读版</button>
        )}
      </div>
    </div>
  )
}
