import React from 'react'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { identityColorIndex } from '../../utils/identity-color'
import { IconBookmark, IconCloud, IconMonitor } from './Icons'

type RemoteHost = Pick<RemoteWorkspaceRef, 'transport' | 'endpointId'>

const tones = ['blue', 'amber', 'violet', 'mint', 'pink', 'cyan', 'orange', 'lime'] as const

export function remoteHostColor({ transport, endpointId }: RemoteHost): string {
  const index = identityColorIndex(`${transport}:${endpointId}`, tones.length)
  return `var(--remote-host-${tones[index]})`
}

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
  return <Icon size={size} style={{ color: remoteHostColor(host) }} />
}
