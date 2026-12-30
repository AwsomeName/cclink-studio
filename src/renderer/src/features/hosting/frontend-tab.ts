import { isWorkspaceFile } from '@shared/tab-workspace'
import { isHtmlFilePath } from '../../utils/html-files'
import type { Tab } from '../../types'
import { isRegisteredSite } from '@shared/registered-application'
export function frontendTab(tab: Tab, root: string) {
  if (tab.workspaceRef && (tab.workspaceRef.kind !== 'local' || tab.workspaceRef.path !== root))
    return false
  return (
    tab.type === 'frontend-hosting' ||
    tab.type === 'workspace-frontend' ||
    (tab.type === 'browser' && (!!tab.hostingEntryId || isRegisteredSite(tab.initialUrl))) ||
    ((tab.type === 'browser' || tab.type === 'editor') &&
      !tab.localExternal &&
      !!tab.filePath &&
      isWorkspaceFile(tab.filePath, root) &&
      isHtmlFilePath(tab.filePath))
  )
}
