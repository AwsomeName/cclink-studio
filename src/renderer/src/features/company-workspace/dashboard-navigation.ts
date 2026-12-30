import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { probeDashboard } from './dashboard-probe'
import { activateOrFocusTab, focusTabWindow } from '../../utils/activate-or-focus-tab'
import type { Dashboard, DashboardRef } from '@shared/company-workspace/company-dashboard'
import { sameWorkspaceIdentity, type LocalWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { useToastStore } from '../../components/common/Toast'

export function dashboardMode(board: Dashboard, url: string): DashboardRef['mode'] {
  const actual = URL.parse(url)
  if (!actual || !/^https?:$/.test(actual.protocol)) return 'other'
  const primary = new URL(board.primaryUrl)
  const fallback = board.fallbackUrl ? new URL(board.fallbackUrl) : null
  if (primary.origin === fallback?.origin) {
    if (actual.href === primary.href) return 'primary'
    return actual.href === fallback.href ? 'fallback' : 'other'
  }
  if (actual.origin === primary.origin) return 'primary'
  return actual.origin === fallback?.origin ? 'fallback' : 'other'
}
export function findDashboardTab(ref: LocalWorkspaceRef, id: string) {
  return useTabStore
    .getState()
    .tabs.find(
      (tab) =>
        tab.type === 'browser' &&
        tab.dashboard?.id === id &&
        tab.workspaceRef &&
        sameWorkspaceIdentity(tab.workspaceRef, ref),
    )
}

export async function openDashboard(
  workspaceRef: LocalWorkspaceRef,
  board: Dashboard,
  mode?: DashboardRef['mode'],
) {
  const target = captureActiveWorkspaceTarget()
  if (!sameWorkspaceIdentity(target.ref, workspaceRef)) return
  const tab = findDashboardTab(workspaceRef, board.id)
  const desired = mode ?? tab?.dashboard?.mode ?? 'primary'
  const dashboard: DashboardRef = {
    id: board.id,
    mode: desired === 'fallback' && board.fallbackUrl ? 'fallback' : 'primary',
  }
  try {
    if (tab) {
      const placement = useWorkbenchWindowStore.getState().placements[tab.id]
      if (!isDetachedFromMain(placement)) {
        await activateOrFocusTab(tab.id, () =>
          useTabStore.getState().setDashboard(tab.id, dashboard),
        )
        return
      }
      // Only the owning window receives did-navigate. Confirm the actual page through
      // the existing browser API before updating the main window's reference.
      const current = () =>
        isWorkspaceTargetCurrent(target) &&
        findDashboardTab(workspaceRef, board.id)?.dashboard === tab.dashboard &&
        useWorkbenchWindowStore.getState().placements[tab.id]?.generation ===
          placement.generation &&
        useWorkbenchWindowStore.getState().placements[tab.id]?.windowId === placement.windowId
      await focusTabWindow(tab.id)
      if (!mode || !current()) return
      if (dashboard.mode === 'primary') {
        const result = await probeDashboard(workspaceRef, board)
        if (!current()) return
        if (result.error || result.status === 'offline')
          throw Error(result.error ?? '本机服务未启动或暂不可达')
      }
      const url = dashboard.mode === 'fallback' ? board.fallbackUrl! : board.primaryUrl
      const browser = window.cclinkStudio.browser
      await browser.navigate(tab.id, url)
      if (!current()) return
      const actual = await browser.getCurrentURL(tab.id)
      if (current())
        useTabStore
          .getState()
          .setDashboard(tab.id, { id: board.id, mode: dashboardMode(board, actual) }, url)
      return
    }
    await openDefaultBrowserTab(workspaceRef, {
      dashboard,
      webAccountId: board.webAccountId,
      title: board.name,
      initialUrl: dashboard.mode === 'fallback' ? board.fallbackUrl : board.primaryUrl,
      current: () => isWorkspaceTargetCurrent(target) && !findDashboardTab(workspaceRef, board.id),
    })
  } catch (error) {
    if (isWorkspaceTargetCurrent(target)) useToastStore.getState().show(String(error), 'error')
  }
}

// Never persist a command on the terminal Tab. Wait for this new PTY only and
// make exactly one write while both the project and the user's selection match.
export async function runDashboardHint(tabId: string, board: Dashboard) {
  const target = captureActiveWorkspaceTarget()
  const ref = target.ref
  const hint = board.startHint
  const source = useTabStore.getState().getActiveTab()
  if (
    !hint ||
    ref.kind !== 'local' ||
    source?.id !== tabId ||
    source.dashboard?.id !== board.id ||
    source.dashboard.mode !== 'primary' ||
    source.workspaceRef?.kind !== 'local' ||
    source.workspaceRef.path !== ref.path
  )
    return
  const { newTerminal } = await import('../../bootstrap/commands/terminal-navigation')
  if (
    !isWorkspaceTargetCurrent(target) ||
    useTabStore.getState().getActiveTab()?.dashboard !== source.dashboard
  )
    return
  await newTerminal()
  const terminal = useTabStore.getState().getActiveTab()?.terminal
  if (
    !terminal?.sessionId ||
    terminal.runtime.location !== 'local' ||
    terminal.runtime.cwd !== ref.path
  )
    throw Error('公司终端目录不匹配')
  const current = () => {
    const active = useTabStore.getState().getActiveTab()?.terminal
    return isWorkspaceTargetCurrent(target) &&
      active?.sessionId === terminal.sessionId &&
      findDashboardTab(ref, board.id)?.dashboard === source.dashboard
      ? active
      : undefined
  }
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: string) => {
      unsubscribe()
      clearTimeout(timeout)
      if (error) reject(Error(error))
      else resolve()
    }
    const check = () => {
      const status = current()?.status
      if (status === 'running') finish()
      else if (status !== 'idle' && status !== 'starting') finish('终端未就绪或已切换，未执行命令')
    }
    const timeout = setTimeout(() => finish('等待终端超时，未执行命令'), 10000)
    const unsubscribe = useTabStore.subscribe(check)
    check()
  })
  if (current()?.status !== 'running') return
  const result = await window.cclinkStudio.terminal.writePty({
    terminalSessionId: terminal.sessionId,
    data: hint + '\r',
  })
  if (!result.success) throw Error('终端未接收启动命令，请检查终端状态')
}
