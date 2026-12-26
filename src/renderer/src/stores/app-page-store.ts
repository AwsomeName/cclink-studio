import type { WorkspaceRef } from '@shared/workspace-ref'
import { create } from 'zustand'

/**
 * 独立页面的唯一状态所有者。
 *
 * 工作台、个人微信和 Studio 设置互斥地占据主区域；Owner 在工作台里（侧栏、Tab、Agent 面板）；
 * Studio 设置对应第 5 个固定能力空间 `~/CCLink Studio/设置`（ADR 0094），项目设置仍是项目 Tab。
 */
export type AppPage = 'workbench' | 'settings' | 'project-hub' | 'wechat' | 'memory'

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
  openSettingsWorkspace: () => Promise<boolean>
  restoreReturnWorkspace: (target?: WorkspaceRef) => Promise<boolean>
}

let workspaceDriver: SettingsWorkspaceDriver | null = null
let navigationQueue: Promise<void> = Promise.resolve()

export function registerSettingsWorkspaceDriver(driver: SettingsWorkspaceDriver | null): void {
  workspaceDriver = driver
}

function enqueueSettingsNavigation(step: () => Promise<void>): Promise<void> {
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
  settingsIntent: 'workbench' | 'settings'
  /** Current source for commands while the Hub page is mounted. */
  hubSource?: string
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
  memoryFocusNoteId?: string
  memoryRequest: number
  openMemory: (noteId?: string) => void
  clearMemoryFocusNote: () => void
  hubReturnTarget?: WorkspaceRef
  openProjectHub: (from?: WorkspaceRef) => void
  onCloudVerified?: (account: string) => void
  openSettings: (section?: string, onCloudVerified?: (account: string) => void) => void
  enterRestoredSettingsWorkspace: () => void
  /** 工作空间已切离设置固定空间时强制退出设置页投影，防止设置页与别的项目会话串台。 */
  exitSettingsForWorkspaceSwitch: () => void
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

export function reconcileSettingsWorkspacePage({
  settingsWorkspace,
  wasSettingsWorkspace,
  appPage,
  settingsIntent,
  editingSettingsWorkspaceFile,
}: {
  settingsWorkspace: boolean
  wasSettingsWorkspace: boolean
  appPage: AppPage
  settingsIntent: 'workbench' | 'settings'
  editingSettingsWorkspaceFile: boolean
}): void {
  if (!settingsWorkspace && editingSettingsWorkspaceFile) {
    useAppPageStore.setState({ editingSettingsWorkspaceFile: false })
  }
  // 仅在工作空间首次落入或外部切入设置固定空间时自动恢复设置页，绝不在离开设置切换项目的异步窗口内反跳回设置页。
  if (
    settingsWorkspace &&
    !wasSettingsWorkspace &&
    appPage === 'workbench' &&
    settingsIntent === 'workbench' &&
    !editingSettingsWorkspaceFile
  ) {
    useAppPageStore.getState().enterRestoredSettingsWorkspace()
    return
  }
  // 工作空间已切离设置固定空间时，无论从顶栏、历史下拉还是新建/打开弹窗触发，都必须同步退出设置页，杜绝设置页串入其他项目会话。
  if (
    !settingsWorkspace &&
    wasSettingsWorkspace &&
    (appPage === 'settings' || settingsIntent === 'settings')
  ) {
    useAppPageStore.getState().exitSettingsForWorkspaceSwitch()
  }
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

export const useAppPageStore = create<AppPageState>((set, get) => {
  return {
    page: 'workbench',
    settingsIntent: 'workbench',
    settingsSection: undefined,
    settingsRequest: 0,
    memoryFocusNoteId: undefined,
    memoryRequest: 0,
    openMemory: (noteId) => {
      if (leaveBlocked(() => get().openMemory(noteId))) return
      const driver = workspaceDriver
      const wasInSettings = get().page === 'settings' || get().settingsIntent === 'settings'
      const focusUpdate = noteId
        ? { memoryFocusNoteId: noteId, memoryRequest: get().memoryRequest + 1 }
        : {}
      if (wasInSettings && driver?.canDriveWorkspace()) {
        const target = get().settingsReturnTarget
        set({
          settingsIntent: 'workbench',
          onCloudVerified: undefined,
          settingsActiveSection: undefined,
          ...focusUpdate,
        })
        void enqueueSettingsNavigation(async () => {
          if (get().settingsIntent !== 'workbench') return
          await driver.restoreReturnWorkspace(target)
          if (get().settingsIntent !== 'workbench') return
          set({ page: 'memory', settingsReturnTarget: undefined })
        })
        return
      }
      set({ page: 'memory', settingsIntent: 'workbench', ...focusUpdate })
    },
    clearMemoryFocusNote: () => set({ memoryFocusNoteId: undefined }),
    openWechat: () => {
      if (leaveBlocked(() => get().openWechat())) return
      const driver = workspaceDriver
      const wasInSettings = get().page === 'settings' || get().settingsIntent === 'settings'
      if (wasInSettings && driver?.canDriveWorkspace()) {
        const target = get().settingsReturnTarget
        set({
          settingsIntent: 'workbench',
          onCloudVerified: undefined,
          settingsActiveSection: undefined,
        })
        void enqueueSettingsNavigation(async () => {
          if (get().settingsIntent !== 'workbench') return
          await driver.restoreReturnWorkspace(target)
          if (get().settingsIntent !== 'workbench') return
          set({ page: 'wechat', settingsReturnTarget: undefined })
        })
        return
      }
      set({ page: 'wechat', settingsIntent: 'workbench' })
    },
    openProjectHub: (from) => {
      if (leaveBlocked(() => get().openProjectHub(from))) return
      set({
        page: 'project-hub',
        settingsIntent: 'workbench',
        settingsReturnTarget: undefined,
        ...(from && { hubReturnTarget: from }),
      })
    },
    openSettings: (section, onCloudVerified) => {
      const state = get()
      const alreadyActive = state.page === 'settings' && state.settingsIntent === 'settings'
      // 已在设置中时，普通打开命令不能重放此前的定向请求。
      if (alreadyActive && !section && !onCloudVerified) return

      const driver = workspaceDriver
      if (!driver || !driver.canDriveWorkspace()) {
        set({
          page: 'settings',
          settingsIntent: 'settings',
          editingSettingsWorkspaceFile: false,
          settingsAgentShown: state.page === 'settings' && state.settingsAgentShown,
          onCloudVerified,
          settingsSection: section,
          settingsRequest: state.settingsRequest + 1,
        })
        return
      }

      const returnTarget = driver.captureReturnTarget(state.settingsReturnTarget)
      set({
        settingsIntent: 'settings',
        editingSettingsWorkspaceFile: false,
        settingsReturnTarget: returnTarget,
        settingsAgentShown: state.page === 'settings' && state.settingsAgentShown,
        onCloudVerified,
        settingsSection: section,
        settingsRequest: state.settingsRequest + 1,
      })

      if (alreadyActive) return

      void enqueueSettingsNavigation(async () => {
        if (get().settingsIntent !== 'settings') return
        const opened = await driver.openSettingsWorkspace()
        if (!opened) {
          if (get().settingsIntent === 'settings' && get().page !== 'settings') {
            set({ settingsIntent: 'workbench' })
          }
          return
        }
        if (get().settingsIntent !== 'settings') return
        set({ page: 'settings' })
      })
    },
    enterRestoredSettingsWorkspace: () =>
      set((state) =>
        state.page === 'settings'
          ? state
          : {
              page: 'settings',
              settingsIntent: 'settings',
            },
      ),
    exitSettingsForWorkspaceSwitch: () =>
      set((state) =>
        state.page === 'workbench' &&
        state.settingsIntent === 'workbench' &&
        !state.editingSettingsWorkspaceFile &&
        !state.settingsReturnTarget
          ? state
          : {
              page: 'workbench',
              settingsIntent: 'workbench',
              editingSettingsWorkspaceFile: false,
              settingsReturnTarget: undefined,
              onCloudVerified: undefined,
              settingsActiveSection: undefined,
            },
      ),
    setSettingsActiveSection: (settingsActiveSection) => set({ settingsActiveSection }),
    showWorkbench: (options) => {
      const state = get()
      if (state.page === 'workbench' && state.settingsIntent === 'workbench') return
      if (leaveBlocked(() => get().showWorkbench(options))) return

      const wasInSettings = state.page === 'settings' || state.settingsIntent === 'settings'
      const restoreWorkspace = options?.restoreWorkspace ?? true
      const driver = workspaceDriver
      if (!wasInSettings || !restoreWorkspace || !driver || !driver.canDriveWorkspace()) {
        set({
          page: 'workbench',
          settingsIntent: 'workbench',
          editingSettingsWorkspaceFile: Boolean(options?.keepReturnTarget),
          ...(options?.keepReturnTarget ? {} : { settingsReturnTarget: undefined }),
          onCloudVerified: undefined,
          settingsActiveSection: undefined,
        })
        return
      }

      const target = state.settingsReturnTarget
      set({ settingsIntent: 'workbench', editingSettingsWorkspaceFile: false })
      void enqueueSettingsNavigation(async () => {
        if (get().settingsIntent !== 'workbench') return
        const restored = await driver.restoreReturnWorkspace(target)
        if (get().settingsIntent !== 'workbench') return
        if (!restored) {
          set({ settingsIntent: 'settings' })
          return
        }
        set((current) => ({
          page: current.page === 'project-hub' ? 'project-hub' : 'workbench',
          settingsReturnTarget: undefined,
          onCloudVerified: undefined,
          settingsActiveSection: undefined,
        }))
      })
    },
  }
})
