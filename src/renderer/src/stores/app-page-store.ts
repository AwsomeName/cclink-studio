import type { WorkspaceRef } from '@shared/workspace-ref'
import { create } from 'zustand'

/**
 * 独立页面的唯一状态所有者。
 *
 * 工作台、个人微信和 Studio 设置互斥地占据主区域；Owner 在工作台里（侧栏、Tab、Agent 面板）；
 * Studio 设置是全局能力，不再作为项目里的 Tab 存在。项目设置（workspace）仍是项目 Tab。
 */
export type AppPage = 'workbench' | 'settings' | 'project-hub' | 'wechat'

export interface ActiveSettingsSection {
  id: string
  group: string
  label: string
}

interface AppPageState {
  searchAgentOpen?: boolean
  page: AppPage
  /** Current source for commands while the Hub page is mounted. */
  hubSource?: string
  hubSettingsRequested?: boolean
  /** 打开 Studio 设置时要定位的分区；undefined 表示保持当前分区。 */
  settingsSection?: string
  /** 当前在设置页中展示的分组与分区，供右侧统一 Agent 栏展示作用域提示。 */
  settingsActiveSection?: ActiveSettingsSection
  /** 每次请求打开设置时递增，让同一分区的重复请求也能重新定位。 */
  settingsRequest: number
  openWechat: () => void
  hubReturnTarget?: WorkspaceRef
  openProjectHub: (from?: WorkspaceRef) => void
  onCloudVerified?: (account: string) => void
  openSettings: (section?: string, onCloudVerified?: (account: string) => void) => void
  setSettingsActiveSection: (section?: ActiveSettingsSection) => void
  showWorkbench: () => void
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

export const useAppPageStore = create<AppPageState>((set, get) => {
  return {
    page: 'workbench',
    settingsSection: undefined,
    settingsRequest: 0,
    openWechat: () => {
      if (leaveBlocked(() => get().openWechat())) return
      set({ page: 'wechat' })
    },
    openProjectHub: (from) => {
      if (leaveBlocked(() => get().openProjectHub(from))) return
      set({ page: 'project-hub', ...(from && { hubReturnTarget: from }) })
    },
    openSettings: (section, onCloudVerified) =>
      set((state) => {
        // 已在设置中时，普通打开命令不能重放此前的定向请求。
        if (state.page === 'settings' && !section && !onCloudVerified) return state
        return {
          page: 'settings',
          onCloudVerified,
          settingsSection: section,
          settingsRequest: state.settingsRequest + 1,
        }
      }),
    setSettingsActiveSection: (settingsActiveSection) => set({ settingsActiveSection }),
    showWorkbench: () => {
      if (get().page === 'workbench') return
      if (leaveBlocked(() => get().showWorkbench())) return
      set({ page: 'workbench', onCloudVerified: undefined, settingsActiveSection: undefined })
    },
  }
})
