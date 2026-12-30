import type { WorkspaceRef } from '@shared/workspace-ref'
import { create } from 'zustand'

/**
 * 独立页面的唯一状态所有者。
 *
 * 工作台、个人微信和 Studio 设置互斥地占据主区域；项目交办与 Bot 在工作台内打开；
 * 设置、记忆与项目管理共用固定空间导航及工作台恢复队列。
 */
export type AppPage = 'workbench' | 'settings' | 'project-hub' | 'wechat' | 'memory'

export type FixedPage = 'settings' | 'memory' | 'project-hub'
type PageIntent = 'workbench' | FixedPage

export interface ActiveSettingsSection {
  id: string
  group: string
  label: string
}

export interface ShowWorkbenchOptions {
  /** 为 false 时仅切换页面投影，交由紧随其后的显式项目打开入口直接切换工作空间。 */
  restoreWorkspace?: boolean
  /** 在设置固定空间内切到工作台编辑器查看声明文件时保留原 settingsReturnTarget，以便后续仍能返回来源项目。 */
  keepReturnTarget?: boolean
}

export interface SettingsWorkspaceDriver {
  canDriveWorkspace: () => boolean
  captureReturnTarget: (current?: WorkspaceRef) => WorkspaceRef | undefined
  openFixedWorkspace: (page: FixedPage) => Promise<boolean>
  workspacePage?: (ref?: WorkspaceRef) => PageIntent
  workspaceLabel?: (ref: WorkspaceRef) => string
  restoreReturnWorkspace: (target?: WorkspaceRef) => Promise<boolean>
}

let workspaceDriver: SettingsWorkspaceDriver | null = null
let navigationQueue: Promise<void> = Promise.resolve()

export function registerSettingsWorkspaceDriver(driver: SettingsWorkspaceDriver | null): void {
  workspaceDriver = driver
}

function enqueuePageNavigation(step: () => Promise<void>): Promise<void> {
  const next = navigationQueue.then(step, step)
  navigationQueue = next.catch(() => undefined)
  return next
}

export function waitForSettingsNavigationIdle(): Promise<void> {
  return navigationQueue
}

/** 若当前处于 Studio 设置页或正在切入设置页，先安全切回原工作空间并等待导航队列完成。 */
export async function ensureWorkbenchFromSettings(): Promise<boolean> {
  const app = useAppPageStore.getState()
  if (app.page !== 'settings' && app.settingsIntent !== 'settings') return true
  app.showWorkbench()
  await waitForSettingsNavigationIdle()
  return useAppPageStore.getState().page !== 'settings'
}

interface AppPageState {
  searchAgentOpen?: boolean
  /** 本次打开设置后，用户是否主动展开过右栏；只影响窄窗口。 */
  settingsAgentShown?: boolean
  page: AppPage
  /** 串行切换期间的目标意图，确保连续快速点击开关键按顺序开关而不竞态。 */
  settingsIntent: PageIntent
  /** Current source for commands while the Hub page is mounted. */
  hubSource?: string
  hubReportTarget?: string
  hubSettingsRequested?: boolean
  /** 打开 Studio 设置时要定位的分区；undefined 表示保持当前分区。 */
  settingsSection?: string
  /** 当前在设置页中展示的分组与分区，供右侧统一 Agent 栏展示作用域提示。 */
  settingsActiveSection?: ActiveSettingsSection
  /** 每次请求打开设置时递增，让同一分区的重复请求也能重新定位。 */
  settingsRequest: number
  /** 进入 Studio 设置前的工作空间，用于「返回工作台」安全切回。 */
  settingsReturnTarget?: WorkspaceRef
  /** 用户在设置空间内主动切到工作台编辑器修正声明文件时为 true，避免布局恢复钩子自动弹回设置表单。 */
  editingSettingsWorkspaceFile?: boolean
  openWechat: () => void
  memoryReturnTarget?: WorkspaceRef
  memoryReturnLabel?: string
  returnToWechat?: boolean
  navigating?: boolean
  openHubWorkspace: () => Promise<void> | undefined
  returnFromHub: () => void
  memoryFocusNoteId?: string
  memoryRequest: number
  openMemory: (noteId?: string) => void
  clearMemoryFocusNote: () => void
  hubReturnTarget?: WorkspaceRef
  openProjectHub: (from?: WorkspaceRef) => void
  onCloudVerified?: (account: string) => void
  openSettings: (section?: string, onCloudVerified?: (account: string) => void) => void
  setSettingsActiveSection: (section?: ActiveSettingsSection) => void
  showWorkbench: (options?: ShowWorkbenchOptions) => void
}

/**
 * 离开 Studio 设置前的未保存草稿守卫。返回 true 表示已拦截，
 * 用户确认后由守卫调用 proceed 重新发起同一次离开。
 */
export type SettingsLeaveGuard = (proceed: () => void) => boolean
let settingsLeaveGuard: SettingsLeaveGuard | null = null

export function registerSettingsLeaveGuard(guard: SettingsLeaveGuard): () => void {
  settingsLeaveGuard = guard
  return () => {
    if (settingsLeaveGuard === guard) settingsLeaveGuard = null
  }
}

/** 只拦截从设置页离开；其他页面之间的切换保持原样。顶栏捕获也共用这一守卫。 */
export function leaveBlocked(retry: () => void): boolean {
  return useAppPageStore.getState().page === 'settings' && (settingsLeaveGuard?.(retry) ?? false)
}

export function closeSearchAgent(): void {
  if (useAppPageStore.getState().searchAgentOpen)
    useAppPageStore.setState({ searchAgentOpen: false })
}

/** 设置表单需要的中栏宽度；窗口放不下左栏、中栏和右栏三者的最小宽度时，右栏先让位。 */
export const SETTINGS_CENTER_WIDTH = 480
export const SETTINGS_THREE_COLUMN_WIDTH = 868

/** 窄窗口打开设置时右栏先收着，用户在设置里主动打开后才显示。不改已保存的布局。 */
export function settingsAgentYields(
  state: Pick<AppPageState, 'page' | 'settingsAgentShown'>,
  viewportWidth: number,
): boolean {
  return (
    state.page === 'settings' &&
    !state.settingsAgentShown &&
    viewportWidth < SETTINGS_THREE_COLUMN_WIDTH
  )
}

/**
 * 打开统一右栏的入口都先调用：收起与它互斥的联网搜索抽屉，并取消窄窗口让位。
 * 返回 true 表示右栏刚才被这两者挡着，开关键此时应直接展开，不能当成再次点击。
 */
export function revealSettingsAgent(): boolean {
  const state = useAppPageStore.getState()
  if (state.page !== 'settings') return false
  const covered = !!state.searchAgentOpen || settingsAgentYields(state, window.innerWidth)
  useAppPageStore.setState({ searchAgentOpen: false, settingsAgentShown: true })
  return covered
}

const clearTargets = {
  settingsReturnTarget: undefined,
  memoryReturnTarget: undefined,
  memoryReturnLabel: undefined,
  hubReturnTarget: undefined,
  returnToWechat: false,
}
const clearSettings = {
  onCloudVerified: undefined,
  settingsActiveSection: undefined,
  editingSettingsWorkspaceFile: false,
}
const intentOf = (page: AppPage): PageIntent => (page === 'wechat' ? 'workbench' : page)

/** Only a committed workspace change can restore a fixed page. A queued switch
 * owns its own projection, including the interval between activation and restore. */
export function reconcileFixedWorkspacePage(current: PageIntent, previous: PageIntent) {
  const state = useAppPageStore.getState()
  if (state.navigating || previous === current) return
  if (current === 'settings' && state.editingSettingsWorkspaceFile) return
  if (state.page === current && !state.editingSettingsWorkspaceFile) return
  useAppPageStore.setState({
    ...clearTargets,
    ...clearSettings,
    page: current,
    settingsIntent: current,
  })
}

export function revealCurrentWorkspaceWorkbench(stayInSettingsWorkspace: boolean): void {
  const state = useAppPageStore.getState()
  if (state.page === 'settings' || state.settingsIntent === 'settings') {
    state.showWorkbench({
      restoreWorkspace: false,
      keepReturnTarget: stayInSettingsWorkspace,
    })
    return
  }
  state.showWorkbench({ restoreWorkspace: false })
}

const targetKeys = {
  memory: 'memoryReturnTarget',
  settings: 'settingsReturnTarget',
  'project-hub': 'hubReturnTarget',
} as const

export const useAppPageStore = create<AppPageState>((set, get) => {
  let request = 0

  function navigate(destination: AppPage, back = false) {
    const state = get()
    const driver = workspaceDriver
    const intent = intentOf(destination)
    const from = intentOf(state.page)
    const fromWechat = state.page === 'wechat'
    const source =
      state.navigating && state.settingsIntent !== 'workbench'
        ? state.settingsIntent
        : fromWechat
          ? (driver?.workspacePage?.() ?? from)
          : from
    const ticket = ++request
    // WeChat covers the current workspace. Opening it must not depend on
    // reactivating a remote project. Leave the fixed-page return chain intact.
    if (destination === 'wechat') {
      const show = () => {
        if (ticket !== request) return
        set({
          ...(state.editingSettingsWorkspaceFile ? {} : clearSettings),
          page: 'wechat',
          settingsIntent: 'workbench',
          navigating: false,
          returnToWechat: false,
        })
      }
      if (state.navigating) return enqueuePageNavigation(async () => show())
      show()
      return
    }
    if (!driver?.canDriveWorkspace() || (intent === 'workbench' && source === 'workbench')) {
      set({
        page: destination,
        settingsIntent: intent,
        navigating: false,
        ...(destination === 'settings' ? {} : clearSettings),
        ...(destination === 'workbench' ? clearTargets : {}),
      })
      return
    }
    if (!back && intent === from && !state.navigating) return
    const pageOf = (ref?: WorkspaceRef) =>
      ref ? (driver.workspacePage?.(ref) ?? 'workbench') : 'workbench'
    // Walk the current chain when reopening an ancestor (e.g. memory → settings →
    // memory). Pop the intervening targets instead of making a return cycle.
    const changes: Partial<AppPageState> = {}
    let ancestor = source
    let target: WorkspaceRef | undefined
    const parents = new Set<FixedPage>()
    while (
      ancestor !== 'workbench' &&
      !parents.has(ancestor) &&
      (back || fromWechat || ancestor !== intent)
    ) {
      parents.add(ancestor)
      target = state[targetKeys[ancestor]]
      ancestor = pageOf(target)
      if (back && !fromWechat) break
    }
    if (back || ancestor === intent) {
      for (const page of parents) changes[targetKeys[page]] = undefined
      if (parents.has('memory')) changes.memoryReturnLabel = undefined
    } else if (intent !== 'workbench') {
      const key = targetKeys[intent]
      // When opening Settings again over a covered fixed page, carry its
      // original workbench through instead of capturing the fixed page itself.
      const origin = fromWechat && parents.size ? target : driver.captureReturnTarget(state[key])
      if (pageOf(origin) !== intent) {
        changes[key] = origin
        if (intent === 'memory')
          changes.memoryReturnLabel = origin && driver.workspaceLabel?.(origin)
      }
      if (from === 'workbench') changes.returnToWechat = state.page === 'wechat'
    }
    // A second click can arrive while the driver is awaiting the first activation.
    // Capture the origin now, but only pop a return target after a successful switch.
    const entering = !back && intent !== 'workbench' && ancestor !== intent
    set({ settingsIntent: intent, navigating: true, ...(entering ? changes : {}) })
    const failed = () => {
      if (ticket !== request) return
      const actual = driver.workspacePage?.() ?? from
      const rollback: Partial<AppPageState> = {}
      if (entering) {
        const key = targetKeys[intent]
        rollback[key] = state[key]
        rollback.memoryReturnLabel = state.memoryReturnLabel
        rollback.returnToWechat = state.returnToWechat
      }
      set({
        navigating: false,
        settingsIntent: actual,
        ...(actual === from
          ? rollback
          : actual === source && source !== 'workbench'
            ? { page: actual, ...rollback, ...(intent === 'settings' ? clearSettings : {}) }
            : { page: actual, ...clearTargets, ...clearSettings }),
      })
    }
    return enqueuePageNavigation(async () => {
      if (ticket !== request) return
      let opened: boolean
      try {
        opened = back
          ? await driver.restoreReturnWorkspace(target)
          : intent !== 'workbench' && (await driver.openFixedWorkspace(intent))
      } catch (error) {
        failed()
        throw error
      }
      if (ticket !== request) return
      if (!opened) return failed()
      const actual = back ? (driver.workspacePage?.() ?? 'workbench') : intent
      const page = actual === 'workbench' && state.returnToWechat ? 'wechat' : actual
      set({
        ...changes,
        ...(actual === 'workbench' ? clearTargets : {}),
        ...(page === 'settings' ? { editingSettingsWorkspaceFile: false } : clearSettings),
        navigating: false,
        page,
        settingsIntent: actual,
      })
    })
  }

  return {
    page: 'workbench',
    settingsIntent: 'workbench',
    settingsRequest: 0,
    memoryRequest: 0,
    openMemory: (noteId) => {
      if (leaveBlocked(() => get().openMemory(noteId))) return
      set({ memoryFocusNoteId: noteId, memoryRequest: get().memoryRequest + 1 })
      navigate('memory')
    },
    clearMemoryFocusNote: () => set({ memoryFocusNoteId: undefined }),
    openWechat: () => {
      if (leaveBlocked(() => get().openWechat())) return
      navigate('wechat')
    },
    openHubWorkspace: () => {
      if (leaveBlocked(() => get().openHubWorkspace())) return
      return navigate('project-hub')
    },
    returnFromHub: () => navigate('workbench', true),
    openProjectHub: (from) => {
      if (leaveBlocked(() => get().openProjectHub(from))) return
      set({
        page: 'project-hub',
        settingsIntent: 'project-hub',
        ...(from && { hubReturnTarget: from }),
      })
    },
    openSettings: (section, onCloudVerified) => {
      const state = get()
      if (
        state.page === 'settings' &&
        state.settingsIntent === 'settings' &&
        !section &&
        !onCloudVerified
      )
        return
      set({
        settingsAgentShown: state.page === 'settings' && state.settingsAgentShown,
        onCloudVerified,
        settingsSection: section,
        settingsRequest: state.settingsRequest + 1,
      })
      navigate('settings')
    },
    setSettingsActiveSection: (settingsActiveSection) => set({ settingsActiveSection }),
    showWorkbench: (options) => {
      const state = get()
      if (state.page === 'workbench' && state.settingsIntent === 'workbench' && !state.navigating)
        return
      if (leaveBlocked(() => get().showWorkbench(options))) return
      // Settings files are already in a workbench. Keep its editor and the
      // original project target when dismissing the inbox over that editor.
      if (
        state.page === 'wechat' &&
        state.editingSettingsWorkspaceFile &&
        !state.navigating &&
        options?.restoreWorkspace !== false
      ) {
        set({ page: 'workbench' })
        return
      }
      const fixed =
        state.page === 'wechat' ||
        state.page === 'settings' ||
        state.page === 'memory' ||
        state.settingsIntent === 'settings' ||
        state.settingsIntent === 'memory'
      if (fixed && options?.restoreWorkspace !== false) {
        navigate('workbench', true)
        return
      }
      request++
      set({
        ...clearSettings,
        ...(options?.keepReturnTarget ? {} : clearTargets),
        page: 'workbench',
        settingsIntent: 'workbench',
        navigating: false,
        editingSettingsWorkspaceFile: Boolean(options?.keepReturnTarget),
      })
    },
  }
})
