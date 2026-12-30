import { useBrowserStore } from '../../stores/browser-store'
import { useToastStore } from '../../components/common/Toast'
import { useBrowserAddressBarStore } from './browser-address-bar-store'

export function submitBrowserNavigation(activeTabId: string, url: string) {
  const { beginNavigation, completeNavigation, failNavigation } = useBrowserStore.getState()
  beginNavigation(activeTabId, url)
  const submitted = useBrowserStore.getState().tabs[activeTabId]?.navigation
  const current = () =>
    submitted && useBrowserStore.getState().tabs[activeTabId]?.navigation === submitted
  useBrowserAddressBarStore.getState().stopEditing(activeTabId)
  void window.cclinkStudio.browser
    .navigate(activeTabId, url)
    .then(() => {
      if (current()) completeNavigation(activeTabId, url)
    })
    .catch((error) => {
      if (!current()) return
      failNavigation(activeTabId, url, error instanceof Error ? error.message : String(error))
      useToastStore.getState().show('网页打开失败，可在页面中重试', 'error')
    })
}
