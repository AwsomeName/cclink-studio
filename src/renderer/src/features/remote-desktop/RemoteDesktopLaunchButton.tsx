import { useCallback, useEffect, useRef, useState } from 'react'
import { remoteHostKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteDesktopDevice } from '@shared/ipc/remote-desktop'
import { IconMonitor } from '../../components/common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { dotState } from './desktop-controls'
import {
  desktopStatusLabel,
  isDesktopSessionLive,
  useDesktopSessionStore,
} from './desktop-session-store'
import { findHostDesktopTab, openHostDesktop } from './open-host-desktop'

export function RemoteDesktopLaunchButton({
  workspace,
  compact,
  onFocusGroup,
}: {
  workspace: RemoteWorkspaceRef
  compact: boolean
  onFocusGroup?: () => void
}): React.ReactElement {
  const key = remoteHostKey(workspace)
  const [device, setDevice] = useState<RemoteDesktopDevice | null>(null)
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const sessions = useDesktopSessionStore((s) => s.sessions)
  const tab = findHostDesktopTab(workspace, tabs, active, sessions, device?.id)
  const view = tab && sessions[tab.id]
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++revision.current
    try {
      const result = await window.cclinkStudio.remoteDesktop.hostTarget(key)
      if (request === revision.current) setDevice(result.device)
    } catch {
      if (request === revision.current) setDevice(null)
    }
  }, [key])
  const connected = view?.phase === 'connected'
  useEffect(() => {
    void refresh()
    return () => {
      revision.current++
    }
  }, [refresh, connected])
  const name = '「' + (workspace.endpointName || workspace.endpointId) + '」远程桌面'
  const hint =
    view && isDesktopSessionLive(view)
      ? '切回' + name + ' · ' + view.endpoint + ' · ' + desktopStatusLabel(view)
      : view?.interrupted
        ? '重新连接' + name + ' · ' + view.endpoint
        : device
          ? '打开' + name + ' · ' + device.host + ':' + device.port
          : '连接' + name + ' · 首次需确认地址'
  const dot = view ? dotState(view) : 'idle'
  return (
    <button
      type="button"
      className={'remote-desktop-launch' + (compact ? ' compact' : '')}
      title={hint}
      aria-label={hint}
      onMouseEnter={() => void refresh()}
      onFocus={() => void refresh()}
      onClick={() => void openHostDesktop(workspace, onFocusGroup, device?.id)}
    >
      <IconMonitor size={15} />
      {!compact && '远程桌面'}
      {dot !== 'idle' && <span className={'remote-desktop-dot ' + dot} aria-hidden="true" />}
    </button>
  )
}
