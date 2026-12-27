import React from 'react'
import { remoteHostColor, type RemoteHost } from '../../utils/remote-host-tone'
import { IconBookmark, IconCloud, IconMonitor } from './Icons'

export function RemoteHostIcon({
  host,
  size,
  pinned,
}: {
  host: RemoteHost
  size: number
  pinned?: boolean
}): React.ReactElement {
  const Icon = pinned ? IconBookmark : host.transport === 'codexhost' ? IconMonitor : IconCloud
  return <Icon className="remote-host-icon" size={size} style={{ color: remoteHostColor(host) }} />
}
