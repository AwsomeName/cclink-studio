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
  try {
    await openHttpUrlInNewBrowserTab({ url, title })
  } catch {
    useToastStore.getState().show('未打开网页', 'error')
  }
}
