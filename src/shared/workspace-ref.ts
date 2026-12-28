/** CCLink Studio 工作空间引用。产品侧称“工作空间”，工程侧继续使用 workspace。 */
export type ProjectRef = LocalWorkspaceRef | RemoteWorkspaceRef
export type WorkspaceRef = ProjectRef | GlobalWorkspaceRef

/** ADR 0009：CCLink；ADR 0045：CodexHost（只读文件 + 外部宿主会话）。 */
export type RemoteWorkspaceTransport = 'cclink' | 'codexhost'

export interface LocalWorkspaceRef {
  kind: 'local'
  path: string
}

export interface RemoteWorkspaceRef {
  kind: 'remote'
  transport: RemoteWorkspaceTransport
  endpointId: string
  workspaceId: string
  path: string
  label?: string
  endpointName?: string
}

export interface GlobalWorkspaceRef {
  kind: 'global'
}

export function localWorkspaceRef(path: string): LocalWorkspaceRef {
  return { kind: 'local', path }
}

export function globalWorkspaceRef(): GlobalWorkspaceRef {
  return { kind: 'global' }
}

export function remoteWorkspaceRef(
  input: Omit<RemoteWorkspaceRef, 'kind' | 'transport'>,
  transport: RemoteWorkspaceTransport = 'cclink',
): RemoteWorkspaceRef {
  return { kind: 'remote', transport, ...input }
}

export function workspaceRefKey(ref: WorkspaceRef): string | null {
  switch (ref.kind) {
    case 'local':
      return ref.path
    case 'remote':
      return `${ref.transport}://${encodeURIComponent(ref.endpointId)}/${encodeURIComponent(ref.workspaceId)}`
    case 'global':
      return null
  }
}

export function workspaceRefLabel(ref: WorkspaceRef): string {
  switch (ref.kind) {
    case 'local':
      return ref.path.split('/').filter(Boolean).at(-1) ?? ref.path
    case 'remote':
      return ref.label || ref.path.split(/[\\/]/u).filter(Boolean).at(-1) || ref.path
    case 'global':
      return '未归档'
  }
}

export function workspaceRefSourceLabel(ref: WorkspaceRef): string {
  switch (ref.kind) {
    case 'local':
      return '本地'
    case 'remote':
      if (ref.transport === 'codexhost') return remoteWorkspaceSubtitle(ref)
      return ref.endpointName ? `远程 · CCLink · ${ref.endpointName}` : '远程 · CCLink'
    case 'global':
      return '系统'
  }
}

/** Project-strip subtitle: 「远程 · <设备>」 for CCLink, 「CodexHost · <机器>」 for CodexHost. */
export function remoteWorkspaceSubtitle(ref: RemoteWorkspaceRef): string {
  return ref.transport === 'codexhost'
    ? `CodexHost · ${ref.endpointName || '未命名电脑'}`
    : `远程 · ${ref.endpointName || 'CCLink'}`
}

/** The same remote id may be rebound to another root. Labels are presentation only. */
export function sameWorkspaceIdentity(a: WorkspaceRef, b: WorkspaceRef): boolean {
  return (
    workspaceRefKey(a) === workspaceRefKey(b) &&
    a.kind === b.kind &&
    (a.kind !== 'remote' || (b.kind === 'remote' && a.path === b.path))
  )
}

export type RemoteHost = Pick<RemoteWorkspaceRef, 'transport' | 'endpointId'>

export function remoteHostKey({ transport, endpointId }: RemoteHost): string {
  return transport + ':' + endpointId
}

/** 主机条使用带通道前缀的键。只解第一层，保留端点本身的大小写和冒号。 */
export function remoteHostFromKey(key: string): RemoteHost | undefined {
  const separator = key.indexOf(':')
  const transport = key.slice(0, separator)
  if (separator < 0 || (transport !== 'codexhost' && transport !== 'cclink')) return
  return { transport, endpointId: key.slice(separator + 1) }
}

export function remoteHostKeyFromWorkspaceKey(key: string | null): string | null {
  const match = key?.match(/^(codexhost|cclink):\/\/([^/]+)\/([^/]+)$/)
  if (!match) return null
  try {
    const endpointId = decodeURIComponent(match[2])
    const workspaceId = decodeURIComponent(match[3])
    if (
      !endpointId.trim() ||
      !workspaceId.trim() ||
      encodeURIComponent(endpointId) !== match[2] ||
      encodeURIComponent(workspaceId) !== match[3]
    )
      return null
    return remoteHostKey({ transport: match[1] as RemoteWorkspaceTransport, endpointId })
  } catch {
    return null
  }
}
