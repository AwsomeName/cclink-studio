import { isRegisteredSite } from '@shared/registered-application'
import { useToastStore } from '../../components/common/Toast'
import type { Tab } from '../../types'

export async function protectManagedDrafts(tabs: Tab[], root?: string) {
  const tab = tabs.find(
    (t) =>
      t.type === 'browser' &&
      isRegisteredSite(t.initialUrl) &&
      t.workspaceRef?.kind === 'local' &&
      (!root || root === t.workspaceRef.path),
  )
  if (!tab || tab.workspaceRef?.kind !== 'local') return
  const result = await window.cclinkStudio.personalApp.frontend({
    action: 'checkSiteLeave',
    workspacePath: tab.workspaceRef.path,
    instance: crypto.randomUUID(),
  })
  if (result.error) {
    useToastStore.getState().show(result.error, 'error')
    throw Error(result.error)
  }
}
