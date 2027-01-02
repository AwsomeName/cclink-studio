import { isFixedSpacePath } from '@shared/fixed-spaces'
import { CapabilityHome } from '../custom-capability/CapabilityHome'
import { HostingHomeEntry } from '../personal-app/HostingPage'
import { type ReactNode } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { useHomeRefresh } from './home-refresh'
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
  const { revision } = useHomeRefresh()
  if (ref.kind === 'global' || (ref.kind === 'local' && isFixedSpacePath(fixed, ref.path)))
    return <div style={{ display: visible ? 'contents' : 'none' }}>{children}</div>
  return (
    <div className="workspace-home-frame" style={visible ? undefined : { display: 'none' }}>
      <CapabilityHome visible={visible}>
        {visible && (
          <WorkspaceHomeToolbar
            root={ref.path}
            service={ref.kind === 'local' && <HostingHomeEntry key={revision} root={ref.path} />}
          />
        )}
        {children}
      </CapabilityHome>
    </div>
  )
}
