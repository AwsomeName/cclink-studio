import { useEffect } from 'react'
import type { Tab } from '../../types'
import './media-production.css'
import { createQuickVideoProject, NEW_VIDEO } from './video-navigation'
import { VideoCreationWorkspace } from './VideoCreationWorkspace'
import { useTabStore } from '../../stores/tab-store'

function LegacyDraftRedirect({ tabId, root }: { tabId: string; root: string }) {
  useEffect(() => {
    void createQuickVideoProject(root).then((created) => {
      if (created) useTabStore.getState().closeTab(tabId)
    })
  }, [tabId, root])
  return <div className="media-production-state">正在默认目录初始化视频工程…</div>
}

export function MediaProductionTab({ tab }: { tab: Tab }): React.ReactElement {
  if (tab.mediaProject?.projectId === NEW_VIDEO && tab.workspaceRef?.kind === 'local') {
    return <LegacyDraftRedirect key={tab.id} tabId={tab.id} root={tab.workspaceRef.path} />
  }
  return (
    <VideoCreationWorkspace
      key={`${tab.id}:${tab.mediaProject?.projectId}:${tab.mediaProject?.versionId ?? 'current'}`}
      tab={tab}
    />
  )
}
