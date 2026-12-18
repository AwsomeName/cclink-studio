import { useUIStore } from '../../stores/ui-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { openHttpUrlInNewBrowserTab } from '../browser/browser-link-navigation'
export function openResearchBoard() {
  const ui = useUIStore.getState()
  if (!ui.sidebarVisible) ui.toggleSidebar()
  ui.showAgentChat()
  useAppPageStore.getState().openProjectHub()
}

export async function visit(url: string, title: string) {
  const ok = await openHttpUrlInNewBrowserTab({ url, title }).catch(() => false)
  if (ok) useAppPageStore.getState().showWorkbench()
  else useToastStore.getState().show('未能打开链接，请检查工作台浏览器。', 'error')
}
