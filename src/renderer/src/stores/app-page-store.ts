import type { WorkspaceRef } from '@shared/workspace-ref'
import { create } from 'zustand'

/**
 * 独立页面的唯一状态所有者。
 *
 * 工作台、个人微信和 Studio 设置互斥地占据主区域；Owner 在工作台里（侧栏、Tab、Agent 面板）；
 * Studio 设置是全局能力，不再作为项目里的 Tab 存在。项目设置（workspace）仍是项目 Tab。
 */
export type AppPage = 'workbench' | 'settings' | 'project-hub' | 'wechat'

interface AppPageState {
  searchAgentOpen?: boolean
  page: AppPage
  /** Current source for commands while the Hub page is mounted. */
  hubSource?: string
  hubSettingsRequested?: boolean
  /** 打开 Studio 设置时要定位的分区；undefined 表示保持当前分区。 */
  settingsSection?: string
  /** 每次请求打开设置时递增，让同一分区的重复请求也能重新定位。 */
  settingsRequest: number
  openWechat: () => void
  hubReturnTarget?: WorkspaceRef
  openProjectHub: (from?: WorkspaceRef) => void
  onCloudVerified?: (account: string) => void
  openSettings: (section?: string, onCloudVerified?: (account: string) => void) => void
  showWorkbench: () => void
}

export const useAppPageStore = create<AppPageState>((set) => ({
  page: 'workbench',
  settingsSection: undefined,
  settingsRequest: 0,
  openWechat: () => set({ page: 'wechat' }),
  openProjectHub: (from) => set({ page: 'project-hub', ...(from && { hubReturnTarget: from }) }),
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
  showWorkbench: () =>
    set((state) =>
      state.page === 'workbench' ? state : { page: 'workbench', onCloudVerified: undefined },
    ),
}))
