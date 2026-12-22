import type { Tab } from '../../types'
import './media-production.css'
import { NEW_VIDEO } from './video-navigation'
import { VideoStartPage } from './VideoStartPage'
import { VideoCreationWorkspace } from './VideoCreationWorkspace'

export function MediaProductionTab({ tab }: { tab: Tab }): React.ReactElement {
  if (tab.mediaProject?.projectId === NEW_VIDEO && tab.workspaceRef?.kind === 'local')
    return <VideoStartPage key={tab.id} tabId={tab.id} root={tab.workspaceRef.path} />
  return <VideoCreationWorkspace key={`${tab.id}:${tab.mediaProject?.projectId}`} tab={tab} />
}
