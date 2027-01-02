import { sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'
import { isWorkspaceFile } from '@shared/tab-workspace'
import { isHtmlFilePath } from '../../utils/html-files'
import type { Tab } from '../../types'
import { isRegisteredSite } from '@shared/registered-application'
export function frontendTab(tab: Tab, project: string | ProjectRef) {
  const ref = typeof project === 'string' ? { kind: 'local' as const, path: project } : project
  if (tab.workspaceRef ? !sameWorkspaceIdentity(tab.workspaceRef, ref) : ref.kind === 'remote')
    return false
  const root = ref.path
  return (
    tab.type === 'frontend-hosting' ||
    (tab.type === 'browser' && !!tab.hostingEntryId && !isRegisteredSite(tab.initialUrl)) ||
    ((ref.kind === 'remote'
      ? tab.type === 'remote-file' && tab.remoteFile?.path === tab.filePath
      : tab.type === 'browser' || tab.type === 'editor') &&
      !tab.localExternal &&
      !!tab.filePath &&
      isWorkspaceFile(tab.filePath, root) &&
      isHtmlFilePath(tab.filePath))
  )
}
