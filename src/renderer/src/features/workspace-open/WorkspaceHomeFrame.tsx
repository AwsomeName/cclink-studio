import { HostingHomeEntry } from '../personal-app/HostingPage'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { briefDrafts, subscribeBriefDraft } from './workspace-brief-draft'
import { HomeRefresh } from './home-refresh'
import { WorkspaceHomeToolbar } from './WorkspaceHomeToolbar'

export function WorkspaceHomeFrame({
  visible,
  children,
}: {
  visible: boolean
  children: ReactNode
}) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const fixed = useFixedSpacesStore((s) => s.spaces)
  const [revision, setRevision] = useState(0)
  const [drafting, setDrafting] = useState(false)
  const briefDirty = useSyncExternalStore(
    subscribeBriefDraft,
    () => !!briefDrafts.get(workspaceRefKey(ref)!)?.dirty,
    () => false,
  )
  if (
    ref.kind !== 'local' ||
    ref.path === fixed?.personal?.workspacePath ||
    ref.path === fixed?.company?.workspacePath
  )
    return <div style={{ display: visible ? 'contents' : 'none' }}>{children}</div>
  return (
    <HomeRefresh.Provider value={{ revision, drafting, setDrafting }}>
      <div className="workspace-home-frame" style={visible ? undefined : { display: 'none' }}>
        {visible && (
          <WorkspaceHomeToolbar
            root={ref.path}
            service={<HostingHomeEntry key={revision} root={ref.path} />}
            dirty={drafting || briefDirty}
            reread={() => setRevision((value) => value + 1)}
          />
        )}
        {children}
      </div>
    </HomeRefresh.Provider>
  )
}
