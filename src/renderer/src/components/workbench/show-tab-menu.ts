import { useAndroidStore } from '../../stores/android-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useTabStore, useWorkspaceStore } from '../../stores'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'

export async function showTabMenu(
  tabId: string,
  x: number,
  y: number,
  focusReturn: HTMLElement,
): Promise<void> {
  const active = useTabStore.getState().getActiveTab()
  let browserPreviewDataUrl: string | null = null
  if (active?.type === 'browser') {
    try {
      browserPreviewDataUrl = await window.cclinkStudio.browser.capturePage(active.id)
    } catch (error) {
      console.warn('[Workbench] 浏览器右键菜单快照失败:', error)
    }
  }
  const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
  if (!tab) return
  useContextMenuStore.getState().show({
    target: {
      kind: 'tab',
      workspaceKey: workspaceRefKey(
        tab.workspaceRef ?? useWorkspaceStore.getState().activeWorkspaceRef,
      ),
      tabId,
      tabType: tab.type,
      ...(tab.type === 'android' ? { androidSerial: useAndroidStore.getState().activeSerial } : {}),
    },
    x,
    y,
    focusReturn,
    browserPreviewDataUrl,
  })
}
