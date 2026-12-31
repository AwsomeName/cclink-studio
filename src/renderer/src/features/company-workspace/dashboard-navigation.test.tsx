// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkbenchWindowEvents } from '../../bootstrap/use-workbench-window-events'
import { useBrowserEvents } from '../../components/workbench/use-browser-events'
import type { WorkbenchPlacementChanged } from '@shared/ipc/workbench-window'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { localWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import type { Dashboard } from '@shared/company-workspace/company-dashboard'
import { useTabStore, normalizePersistedTab } from '../../stores/tab-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { buildTerminalTabDraft } from '../../utils/terminal-tab'
import { openDashboard, findDashboardTab } from './dashboard-navigation'
import { DashboardPanel, DashboardHome } from './DashboardPanel'
import { DashboardBar, DashboardRecovery, useDashboardPage } from './DashboardPage'

const workspaceRef = localWorkspaceRef('/company/a')
const board: Dashboard = {
  id: crypto.randomUUID(),
  name: '服务',
  primaryLabel: '本机完整版',
  primaryUrl: 'http://127.0.0.1:8080/',
  fallbackUrl: 'https://example.org/',
  pinned: true,
  startHint: 'pnpm dev',
  createdAt: 'now',
  updatedAt: 'now',
}
const probe = vi.fn(),
  navigate = vi.fn(),
  writePty = vi.fn(),
  list = vi.fn(),
  resolveLaunch = vi.fn()
const newTerminal = vi.hoisted(() => vi.fn())
vi.mock('../../bootstrap/commands/terminal-navigation', () => ({ newTerminal }))
const accounts = { loaded: false, rows: [] as unknown[] }
vi.mock('./use-company-sources', () => ({ useCompanyWebAccounts: () => accounts }))
let host: HTMLElement
let root: ReturnType<typeof createRoot>
function Harness() {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const page = useDashboardPage(tab)
  return page ? (
    <>
      <DashboardBar page={page} />
      {page.blocked ? <DashboardRecovery page={page} /> : <span>原生网页</span>}
    </>
  ) : null
}
function button(label: string) {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(label))
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useBrowserStore.setState({ tabs: {} })
  accounts.rows = []
  accounts.loaded = false
  useWorkbenchWindowStore.setState({ placements: {} })
  vi.clearAllMocks()
  list.mockResolvedValue({ success: true, data: [board] })
  probe.mockResolvedValue({ success: true, data: 'offline' })
  navigate.mockResolvedValue(undefined)
  writePty.mockResolvedValue({ success: true })
  resolveLaunch.mockResolvedValue({
    success: true,
    data: { browserProfileId: 'profile', webResourceRef: { accountId: 'account' } },
  })
  Object.assign(window, {
    cclinkStudio: {
      webResources: {
        resolveLaunch,
        resolveSiteLogin: vi.fn().mockResolvedValue({
          success: true,
          data: { kind: 'draft', draftId: 'd', browserProfileId: 'p' },
        }),
      },
      companyWorkspace: { onChanged: () => () => {}, listDashboards: list, probeDashboard: probe },
      workspaceState: {
        inspectCompanyGit: async () => null,
        setSection: vi.fn().mockResolvedValue({ success: true }),
      },
      browser: { navigate, getRuntimeIdentity: vi.fn().mockResolvedValue(null) },
      terminal: { writePty },
    },
  })
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})
it('reuses the saved Profile and dashboard reference after workspace hydration', async () => {
  const saved = { ...board, webAccountId: 'account' }
  await Promise.all([openDashboard(workspaceRef, saved), openDashboard(workspaceRef, saved)])
  expect(useTabStore.getState().tabs).toHaveLength(1)
  const tab = normalizePersistedTab(useTabStore.getState().getActiveTab()!)
  expect(tab).toMatchObject({
    browserProfile: 'profile',
    webResourceRef: { accountId: 'account' },
    dashboard: { id: board.id, mode: 'primary' },
  })
  expect(JSON.stringify(tab)).not.toContain(board.startHint!)
  useTabStore.setState({ tabs: [], activeTabId: null })
  useTabStore
    .getState()
    .hydrateFromWorkspaceState(JSON.parse(JSON.stringify({ tabs: [tab], activeTabId: tab.id })))
  await openDashboard(workspaceRef, saved, 'fallback')
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(findDashboardTab(workspaceRef, board.id)).toMatchObject({
    id: tab.id,
    dashboard: { id: board.id, mode: 'fallback' },
  })
  expect(findDashboardTab(localWorkspaceRef('/company/b'), board.id)).toBeUndefined()
})
it('gates the native view, retries and switches modes in one live browser', async () => {
  await openDashboard(workspaceRef, board)
  const id = useTabStore.getState().activeTabId!
  useBrowserStore.getState().ensureTab(id, board.primaryUrl)
  useBrowserStore.getState().setReady(id)
  await act(async () => root.render(<Harness />))
  expect(host.textContent).toContain('未启动')
  expect(newTerminal).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  await act(async () => button('先看云端')!.click())
  expect(navigate).toHaveBeenCalledWith(id, board.fallbackUrl)
  await act(async () => useBrowserStore.getState().setUrl(id, board.fallbackUrl!))
  expect(host.textContent).toContain('写入请切回')
  await act(async () => button('本机完整版')!.click())
  expect(host.textContent).not.toContain('原生网页')
  probe.mockResolvedValue({ success: true, data: 'reachable' })
  await act(async () => button('重新检测')!.click())
  expect(navigate).toHaveBeenLastCalledWith(id, board.primaryUrl)
  expect(host.textContent).toContain('原生网页')
  expect(useTabStore.getState().tabs).toHaveLength(1)
})
it('only sends the displayed command to the selected new local terminal once it is running', async () => {
  await openDashboard(workspaceRef, board)
  const draft = buildTerminalTabDraft(workspaceRef)
  newTerminal.mockImplementation(async () => useTabStore.getState().openTab(draft))
  await act(async () => root.render(<Harness />))
  await act(async () => button('在内置终端运行')!.click())
  expect(writePty).not.toHaveBeenCalled()
  const tab = useTabStore.getState().getActiveTab()!
  expect(tab.terminal?.runtime.cwd).toBe(workspaceRef.path)
  await act(async () =>
    useTabStore.getState().updateTabTerminal(tab.id, { ...tab.terminal!, status: 'running' }),
  )
  expect(writePty).toHaveBeenCalledExactlyOnceWith({
    terminalSessionId: draft.terminal.sessionId,
    data: 'pnpm dev\r',
  })
})
it('omits unavailable recovery actions', async () => {
  list.mockResolvedValue({
    success: true,
    data: [{ ...board, startHint: undefined, fallbackUrl: undefined }],
  })
  await openDashboard(workspaceRef, board)
  await act(async () => root.render(<Harness />))
  expect(button('重新检测')).toBeDefined()
  expect(button('在内置终端')).toBeUndefined()
  expect(button('云端')).toBeUndefined()
})
it.each(['close', 'switch'])('drops a late probe after %s', async (action) => {
  let finish!: (result: unknown) => void
  probe.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await openDashboard(workspaceRef, board, 'fallback')
  const tab = useTabStore.getState().getActiveTab()!
  useBrowserStore.getState().ensureTab(tab.id, board.fallbackUrl)
  useBrowserStore.getState().setReady(tab.id)
  await act(async () => root.render(<Harness />))
  await act(async () => button('本机完整版')!.click())
  expect(probe).toHaveBeenCalledOnce()
  await act(async () => {
    if (action === 'close') useTabStore.setState({ tabs: [], activeTabId: null })
    else useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/company/b'))
    finish({ success: true, data: 'reachable' })
  })
  expect(navigate).not.toHaveBeenCalled()
})

it('adds an unchecked external dashboard, unpins, finds it again and deletes only the shortcut', async () => {
  let items: Dashboard[] = []
  list.mockImplementation(async () => ({ success: true, data: items }))
  const save = vi.fn(async ({ fields }: { fields: Partial<Dashboard> }) => {
    const data = { ...board, ...fields }
    items = [data]
    return { success: true, data }
  })
  const remove = vi.fn(async () => {
    items = []
    return { success: true }
  })
  Object.assign(window.cclinkStudio.companyWorkspace, {
    onChanged: () => () => {},
    createDashboard: save,
    updateDashboard: save,
    deleteDashboard: remove,
  })
  await act(async () => root.render(<DashboardPanel workspaceRef={workspaceRef} />))
  await act(async () => button('添加看板')!.click())
  const form = host.querySelector('form')!
  form.querySelector<HTMLInputElement>('[name=name]')!.value = '示例看板'
  form.querySelector<HTMLInputElement>('[name=primaryUrl]')!.value = 'https://example.org/'
  await act(async () =>
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
  expect(host.textContent).toContain('未检测')
  expect(probe).not.toHaveBeenCalled()
  for (const name of ['取消固定', '重新固定', '删除']) {
    await act(async () => button('⋯')!.click())
    await act(async () => button(name)!.click())
    if (name === '取消固定')
      expect(host.querySelector('details')?.textContent).toContain('示例看板')
  }
  expect(remove).not.toHaveBeenCalled()
  await act(async () => button('确认只删入口')!.click())
  expect(remove).toHaveBeenCalledOnce()
  expect(host.textContent).toContain('暂无固定看板')
})

it.each([true, false])(
  'R1 preserves a saved account after catalog load (exists=%s)',
  async (exists) => {
    const saved = { ...board, webAccountId: 'saved' }
    list.mockResolvedValue({ success: true, data: [saved] })
    const updateDashboard = vi.fn().mockResolvedValue({ success: true, data: saved })
    Object.assign(window.cclinkStudio.companyWorkspace, { updateDashboard })
    const render = () =>
      act(async () => root.render(<DashboardPanel workspaceRef={workspaceRef} />))
    await render()
    await act(async () => button('⋯')!.click())
    await act(async () => button('编辑')!.click())
    accounts.loaded = true
    if (exists)
      accounts.rows = [{ account: { id: 'saved', label: 'A' }, website: { name: 'site' } }]
    await render()
    if (!exists) expect(host.textContent).toContain('原关联账号已不存在或不可用')
    const form = host.querySelector('form')!
    form.querySelector<HTMLInputElement>('[name=name]')!.value = '改名'
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(updateDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({ webAccountId: 'saved', name: '改名' }),
      }),
    )
  },
)

it('R1 navigates a retained native view on the first switch after hydration', async () => {
  await openDashboard(workspaceRef, board)
  const id = useTabStore.getState().activeTabId!
  useBrowserStore
    .getState()
    .hydrateFromWorkspaceState({ tabs: { [id]: { url: board.primaryUrl } } })
  vi.mocked(window.cclinkStudio.browser.getRuntimeIdentity).mockResolvedValue({
    tabId: id,
    workspaceKey: workspaceRefKey(workspaceRef),
    runtimeGeneration: 1,
  })
  await openDashboard(workspaceRef, board, 'fallback')
  await act(async () => root.render(<Harness />))
  expect(navigate).toHaveBeenCalledWith(id, board.fallbackUrl)
  expect(host.textContent).not.toContain('写入请切回')
})

it('R1 follows actual history and withdraws read-only claims outside known origins', async () => {
  probe.mockResolvedValue({ success: true, data: 'reachable' })
  await openDashboard(workspaceRef, board)
  const id = useTabStore.getState().activeTabId!
  const browser = useBrowserStore.getState()
  browser.ensureTab(id, board.primaryUrl)
  browser.setReady(id)
  await act(async () => root.render(<Harness />))
  await act(async () => button('云端只读版')!.click())
  await act(async () => browser.setUrl(id, board.fallbackUrl + 'orders'))
  expect(host.textContent).toContain('写入请切回')
  await act(async () => browser.setUrl(id, board.primaryUrl + 'edit'))
  expect(host.textContent).not.toContain('写入请切回')
  expect(button('本机完整版')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => browser.setUrl(id, board.fallbackUrl!))
  expect(host.textContent).toContain('写入请切回')
  await act(async () => browser.setUrl(id, 'https://elsewhere.example/'))
  expect(host.querySelector('[aria-pressed=true]')).toBeNull()
  expect(host.textContent).not.toContain('写入请切回')
  await act(async () => button('云端只读版')!.click())
  expect(navigate).toHaveBeenCalledTimes(2)
})

it('R1 shares retry results across the sidebar, home and recovery card', async () => {
  await openDashboard(workspaceRef, board)
  await act(async () =>
    root.render(
      <>
        <DashboardPanel workspaceRef={workspaceRef} />
        <DashboardHome workspaceRef={workspaceRef} />
        <Harness />
      </>,
    ),
  )
  expect(probe).toHaveBeenCalledOnce()
  expect(host.querySelector('.dashboard-home')?.textContent).toContain('未启动')
  probe.mockResolvedValue({ success: true, data: 'reachable' })
  await act(async () => button('重新检测')!.click())
  expect(host.textContent).not.toContain('未启动')
  expect(host.querySelector('.dashboard-row')?.textContent).toContain(':8080')
  probe.mockResolvedValue({ success: true, data: 'offline' })
  await act(async () => button('刷新')!.click())
  expect(button('重新检测')).toBeDefined()
  probe.mockResolvedValue({ success: true, data: 'reachable' })
  await act(async () => button('刷新')!.click())
  expect(button('重新检测')).toBeUndefined()
  expect(probe).toHaveBeenCalledTimes(4)
})

it.each([true, false])(
  'R1 switches an owned detached dashboard only after navigation succeeds (success=%s)',
  async (success) => {
    await openDashboard(workspaceRef, board)
    const tab = useTabStore.getState().getActiveTab()!
    const tabId = tab.id
    useWorkbenchWindowStore.getState().applyPlacement({
      tabId,
      workspaceKey: workspaceRef.path,
      windowId: 'aux',
      generation: 2,
      state: 'attached',
      active: true,
    })
    const focusTabWindow = vi.fn().mockResolvedValue({ success: true })
    Object.assign(window.cclinkStudio, { workbenchWindow: { focusTabWindow } })
    Object.assign(window.cclinkStudio.browser, {
      getCurrentURL: vi.fn().mockResolvedValue(board.fallbackUrl),
    })
    if (!success) navigate.mockRejectedValueOnce(Error('failed'))
    await openDashboard(workspaceRef, board, 'fallback')
    expect(focusTabWindow).toHaveBeenCalledWith({ tabId, workspaceKey: workspaceRef.path })
    expect(navigate).toHaveBeenCalledWith(tabId, board.fallbackUrl)
    expect(findDashboardTab(workspaceRef, board.id)?.dashboard?.mode).toBe(
      success ? 'fallback' : 'primary',
    )
  },
)

it('R1 drops a detached switch if the owning placement changes during focus', async () => {
  await openDashboard(workspaceRef, board)
  const tabId = useTabStore.getState().activeTabId!
  const placement = {
    tabId,
    workspaceKey: workspaceRef.path,
    windowId: 'aux',
    generation: 2,
    state: 'attached' as const,
    active: true,
  }
  const windows = useWorkbenchWindowStore.getState()
  windows.applyPlacement(placement)
  Object.assign(window.cclinkStudio, {
    workbenchWindow: {
      focusTabWindow: async () => {
        windows.applyPlacement({ ...placement, windowId: 'main', generation: 3 })
        return { success: true }
      },
    },
  })
  await openDashboard(workspaceRef, board, 'fallback')
  expect(navigate).not.toHaveBeenCalled()
  expect(findDashboardTab(workspaceRef, board.id)?.dashboard?.mode).toBe('primary')
})
it('R1 never asserts read-only on a failed navigation or an unconfirmed initial URL', async () => {
  await openDashboard(workspaceRef, board, 'fallback')
  const id = useTabStore.getState().activeTabId!
  const browser = useBrowserStore.getState()
  browser.ensureTab(id, board.fallbackUrl)
  browser.setReady(id)
  await act(async () => root.render(<Harness />))
  expect(host.textContent).not.toContain('写入请切回')
  await act(async () => browser.setUrl(id, board.fallbackUrl!))
  expect(host.textContent).toContain('写入请切回')
  await act(async () => {
    browser.beginNavigation(id, board.primaryUrl)
    browser.failNavigation(id, board.primaryUrl, 'failed')
  })
  expect(host.textContent).not.toContain('写入请切回')
})

function WindowHarness() {
  useWorkbenchWindowEvents()
  useBrowserEvents()
  return (
    <>
      <DashboardPanel workspaceRef={workspaceRef} />
      <Harness />
    </>
  )
}

async function dashboardWithHome() {
  probe.mockResolvedValue({ success: true, data: 'reachable' })
  await openDashboard(workspaceRef, board)
  const tabId = useTabStore.getState().activeTabId!
  const browser = useBrowserStore.getState()
  browser.ensureTab(tabId, board.primaryUrl)
  browser.setReady(tabId)
  useTabStore.setState((s) => ({
    tabs: [
      ...s.tabs,
      { id: 'home', type: 'workspace-home', workspaceRef, title: '首页', icon: '' },
    ],
  }))
  let place!: (event: WorkbenchPlacementChanged) => void
  let receive!: (event: { tabId: string; url: string }) => void
  let actual = board.primaryUrl
  Object.assign(window.cclinkStudio, {
    workbenchWindow: {
      onPlacementChanged: (handler: typeof place) => {
        place = handler
        return () => {}
      },
      getProjection: async () => ({ placements: [] }),
    },
  })
  const getCurrentURL = vi.fn(async () => actual)
  Object.assign(window.cclinkStudio.browser, {
    getCurrentURL,
    onUrlChanged: (handler: typeof receive) => {
      receive = handler
      return () => {}
    },
    onPageMetaChanged: () => () => {},
    onViewStateChanged: () => () => {},
    onAudioTabsChanged: () => () => {},
    listAudioTabs: async () => [],
  })
  await act(async () => root.render(<WindowHarness />))
  const navigateInOwner = (url: string) =>
    act(async () => {
      actual = url
      // BrowserManager publishes the event to the owning renderer only.
      const owner = useWorkbenchWindowStore.getState().placements[tabId]?.windowId ?? 'main'
      if (owner === 'main') receive({ tabId, url })
    })
  await navigateInOwner(board.primaryUrl)
  return {
    tabId,
    getCurrentURL,
    navigateInOwner,
    transfer: (windowId: string, generation: number) =>
      act(async () =>
        place({
          tabId,
          workspaceKey: workspaceRef.path,
          windowId,
          generation,
          state: 'attached',
          active: true,
        }),
      ),
  }
}

it('R2 rechecks the returned dashboard URL after an auxiliary window navigates locally', async () => {
  const { tabId, getCurrentURL, navigateInOwner, transfer } = await dashboardWithHome()
  await act(async () => button('云端只读版')!.click())
  await navigateInOwner(board.fallbackUrl!)
  expect(host.textContent).toContain('写入请切回')
  await transfer('aux', 2)
  expect(useTabStore.getState().activeTabId).toBe('home')
  await navigateInOwner(board.primaryUrl + 'edit')
  expect.soft(host.querySelector('.dashboard-row')?.textContent).not.toContain('云端只读')
  await transfer('main', 4)
  expect(useTabStore.getState().activeTabId).toBe(tabId)
  expect.soft(getCurrentURL).toHaveBeenCalledWith(tabId)
  expect.soft(host.textContent).not.toContain('写入请切回')
  expect.soft(button('本机完整版')?.getAttribute('aria-pressed')).toBe('true')
  expect.soft(useBrowserStore.getState().tabs[tabId].url).toBe(board.primaryUrl + 'edit')
  await act(async () => button('云端只读版')!.click())
  expect(navigate.mock.calls).toEqual([
    [tabId, board.fallbackUrl],
    [tabId, board.fallbackUrl],
  ])
})

it('R2 preserves a completed background login on ordinary tab activation', async () => {
  const { tabId, navigateInOwner } = await dashboardWithHome()
  await act(async () => useTabStore.getState().activateTab('home'))
  const login = 'https://elsewhere.example/login'
  await navigateInOwner(login)
  expect(useBrowserStore.getState().tabs[tabId].url).toBe(login)
  await act(async () => useTabStore.getState().activateTab(tabId))
  expect(navigate).not.toHaveBeenCalled()
  expect(host.querySelector('.dashboard-bar [aria-pressed=true]')).toBeNull()
  expect(host.textContent).not.toContain('写入请切回')
  await act(async () => button('本机完整版')!.click())
  expect(navigate).toHaveBeenCalledExactlyOnceWith(tabId, board.primaryUrl)
})
