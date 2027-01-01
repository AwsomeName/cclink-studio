import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopHostTarget } from '@shared/ipc/remote-desktop'
import { DesktopLaunchButton } from './DesktopLaunchButton'
import { useTabStore } from '../../stores/tab-store'
import { isDesktopSessionLive, useDesktopSessionStore } from './desktop-session-store'
import { findHostDesktopTab, findOtherSession, type DesktopLaunchTarget } from './open-host-desktop'

import { useDesktopKeepAliveStore } from './desktop-keep-alive'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'

export function RemoteDesktopLaunchButton({
  target,
  compact,
  onFocusGroup,
}: {
  target: DesktopLaunchTarget
  compact: boolean
  onFocusGroup?: () => void
}): React.ReactElement {
  const key = target.hostKey
  const [binding, setBinding] = useState<DesktopHostTarget | null>(null)
  const device = binding?.device
  const parked = useDesktopKeepAliveStore((s) => s.parked)
  const hostsPath = useFixedSpacesStore((s) => s.spaces?.hosts?.workspacePath)
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const sessions = useDesktopSessionStore((s) => s.sessions)
  const here = findHostDesktopTab(target, tabs, active, sessions, device?.id)
  const other =
    here && isDesktopSessionLive(sessions[here.id])
      ? undefined
      : findOtherSession(
          target,
          binding?.hostKeys ?? [key],
          device?.id,
          tabs,
          parked,
          sessions,
          hostsPath,
        )
  const tab = other ?? here
  const view = tab && sessions[tab.id]
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++revision.current
    try {
      const result = await window.cclinkStudio.remoteDesktop.hostTarget(key)
      if (request === revision.current) setBinding(result)
    } catch {
      if (request === revision.current) setBinding(null)
    }
  }, [key])
  const connected = view?.phase === 'connected'
  useEffect(() => {
    void refresh()
    return () => {
      revision.current++
    }
  }, [refresh, connected])
  return (
    <DesktopLaunchButton
      entry={{ kind: 'host', target }}
      tab={tab}
      view={view}
      elsewhere={!!other}
      compact={compact}
      device={device}
      refresh={refresh}
      onFocusGroup={onFocusGroup}
    />
  )
}
