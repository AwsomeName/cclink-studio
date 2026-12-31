import { create } from 'zustand'
import type { BrowserAudioTab } from '@shared/ipc/browser'
import { workspaceRefKey } from '@shared/workspace-ref'
import { revealCurrentWorkspaceWorkbench } from '../../stores/app-page-store'
import { useFsStore } from '../../stores/fs-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { isSettingsWorkspace } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'

/** main 状态的只读投影；静音、播放和归属都由 main 决定。 */
export const useBrowserAudioStore = create<{ tabs: BrowserAudioTab[] }>(() => ({ tabs: [] }))

export function connectBrowserAudio(): () => void {
  let live = true
  const off = window.cclinkStudio.browser.onAudioTabsChanged((tabs) => {
    live = false
    useBrowserAudioStore.setState({ tabs })
  })
  // 界面重载后网页可能仍在播放。初始读取不能覆盖随后到达的事件。
  void window.cclinkStudio.browser
    .listAudioTabs()
    .then((tabs) => {
      if (live) useBrowserAudioStore.setState({ tabs })
    })
    .catch((error) => console.warn('[BrowserAudio] 读取发声网页失败', error))
  return () => {
    live = false
    off()
  }
}

/** 正在播放的网页（含已静音）。其他账号的项目网页不展示。 */
export function playingTabs(tabs: BrowserAudioTab[]): BrowserAudioTab[] {
  const owner = getWorkspaceStateOwnerKey()
  return tabs.filter((tab) => tab.playing && (!tab.projectOwner || tab.projectOwner === owner))
}

export async function setTabsMuted(tabs: { tabId: string }[], muted: boolean): Promise<void> {
  try {
    const results = await Promise.all(
      tabs.map((tab) => window.cclinkStudio.browser.setTabMuted(tab.tabId, muted)),
    )
    if (results.includes(false)) throw Error('网页尚未加载或已关闭')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    useToastStore.getState().show(`${muted ? '静音' : '取消静音'}失败：${reason}`, 'error')
  }
}

/** 切到网页所在项目并激活标签；独立窗口直接聚焦，不改变当前项目。 */
export async function openAudioTab(tab: BrowserAudioTab): Promise<void> {
  try {
    if (tab.detached) {
      const result = await window.cclinkStudio.workbenchWindow.focusTabWindow({
        tabId: tab.tabId,
        workspaceKey: tab.workspaceKey,
      })
      if (!result.success) throw Error(result.error.message)
      return
    }
    const activeKey = () => workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
    if (activeKey() !== tab.workspaceKey) {
      const { openWorkspaceRefs } = useOpenProjectsStore.getState()
      const ref = openWorkspaceRefs.find((item) => workspaceRefKey(item) === tab.workspaceKey)
      if (ref) await openWorkspaceRef(ref)
      else if (tab.workspaceKey === null) await useFsStore.getState().closeWorkspace()
      else if (tab.workspaceKey.startsWith('/'))
        await openWorkspaceRef({ kind: 'local', path: tab.workspaceKey })
      else throw Error('远程项目已关闭，可在这里直接静音')
      if (activeKey() !== tab.workspaceKey) return
    }
    if (!useTabStore.getState().tabs.some((item) => item.id === tab.tabId))
      throw Error('标签页已不存在')
    revealCurrentWorkspaceWorkbench(
      isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef),
    )
    await activateOrFocusTab(tab.tabId, revealTabFromConversation)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    useToastStore.getState().show(`无法打开发声网页：${reason}`, 'error')
  }
}
