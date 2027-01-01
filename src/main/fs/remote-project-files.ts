import { posix, win32 } from 'node:path'
import { ProjectFileError } from '../../shared/project-file-error'
import {
  check,
  deadline,
  remoteReader,
  remoteRequest,
  projectRemotePath,
  type RemoteReadApi,
} from '../../shared/project-remote-read'
import type { RemoteProvider } from '../../shared/remote-protocol'
import { sameWorkspaceIdentity, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { fileHash, ProjectFileSource, type ProjectFileStat } from './project-file-source'

export type ProjectProvider = RemoteReadApi &
  Pick<RemoteProvider, 'stat' | 'getStatus' | 'readDocumentAsset'>
const pathApi = (root: string) => (root.startsWith('/') ? posix : win32)
function normalized(path: string) {
  const api = pathApi(path)
  const value = api.normalize(path)
  return value === api.parse(value).root ? value : value.replace(/[\\/]+$/, '')
}
export function remoteProjectKey(ref: RemoteWorkspaceRef, accountId?: string) {
  return fileHash(
    JSON.stringify([
      'remote-v1',
      ref.transport,
      ref.endpointId,
      ref.workspaceId,
      normalized(ref.path),
      accountId ?? '',
    ]),
  )
}

export async function readRemoteBinary(
  provider: Pick<RemoteProvider, 'readDocumentAsset'>,
  ref: RemoteWorkspaceRef,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
  current: () => void,
) {
  const read = provider.readDocumentAsset
  if (!read) throw new ProjectFileError('unavailable', '该远程连接不支持读取二进制素材')
  const bytes = await remoteRequest(provider, signal, current, () =>
    read.call(provider, ref, path, maxBytes, signal),
  )
  check(signal)
  current()
  if (bytes === null) throw new ProjectFileError('not-found', '远程素材缺失')
  if (!(bytes instanceof Uint8Array)) throw new ProjectFileError('unavailable', '远程文件未读完')
  if (bytes.byteLength > maxBytes) throw new ProjectFileError('too-large', '远程素材超过读取上限')
  return bytes
}

export class RemoteProjectFiles extends ProjectFileSource {
  readonly project
  protected readonly versioned
  private reader
  private listeners = new Set<(offline?: boolean) => void>()
  private offline = false
  constructor(
    private ref: RemoteWorkspaceRef,
    private provider: ProjectProvider,
    account: () => string | undefined,
    current: () => void,
  ) {
    super()
    const key = remoteProjectKey(ref, account())
    this.project = {
      ref,
      key,
      assertCurrent: () => {
        current()
        if (remoteProjectKey(ref, account()) !== key) throw new ProjectFileError('stale')
      },
    }
    this.versioned = !!provider.stat
    this.reader = remoteReader(ref, provider, this.project.assertCurrent)
  }
  get messageByteLimit() {
    return this.ref.transport === 'cclink' ? 8192 : Infinity
  }
  protected absolute(relative: string) {
    return projectRemotePath(this.ref, relative)
  }
  subscribe(_dir: string, listener: (offline?: boolean) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  refresh(disconnect = false) {
    if (this.lifetime.signal.aborted) return
    if (disconnect) {
      this.lifetime.abort()
      this.lifetime = new AbortController()
    }
    this.offline = disconnect
    for (const listener of this.listeners) listener(disconnect)
  }
  dispose() {
    super.dispose()
    this.listeners.clear()
  }
  async access(input: AbortSignal) {
    const signal = this.scope(deadline(input))
    const { ref, provider } = this
    const status = await remoteRequest(provider, signal, this.project.assertCurrent, () =>
      provider.getStatus(ref),
    )
    this.guard(signal)
    if (!sameWorkspaceIdentity(status.ref, ref)) throw new ProjectFileError('stale')
    const online = status.state === 'online'
    // A failed probe does not establish that a previously granted capability was revoked.
    if (
      online &&
      status.remoteError?.retryable &&
      (status.remoteError.context?.operation === 'capability.probe' ||
        status.remoteError.code === 'REMOTE_CAPABILITY_PROBE_FAILED')
    )
      throw new ProjectFileError('unavailable', '远程能力探测未完成，请重试')
    const { file, agent } = status.capabilities
    if (this.offline === online) this.refresh(!online)
    const canReadBinary = online && file.read && !!provider.readDocumentAsset
    return {
      online,
      canList: online && file.tree,
      canReadText: online && file.read,
      canReadBinary,
      canWrite: online && !!file.write,
      canUseAgent: online && agent.session && agent.stream,
      reason: !online
        ? '远程项目已离线'
        : !file.tree || !file.read
          ? '当前连接不支持列目录或读取文件'
          : !canReadBinary
            ? '当前连接仅支持文本文件'
            : !file.write
              ? '当前连接只支持读取文件'
              : undefined,
    }
  }
  async list(dir: string, input: AbortSignal) {
    const signal = this.scope(deadline(input))
    const entries = await this.reader.list(dir, signal)
    this.guard(signal)
    return [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  // Only a complete parent listing can prove a directory is absent.
  async directory(dir: string, input: AbortSignal) {
    const signal = this.scope(deadline(input))
    if (dir) this.absolute(dir)
    let path = ''
    for (const part of dir.split('/').filter(Boolean)) {
      const entries = await this.list(path, signal)
      this.guard(signal)
      const node = entries.find((n) => n.name === part)
      if (!node) return []
      if (node.type !== 'directory') throw new ProjectFileError('invalid')
      path = posix.join(path, part)
    }
    const result = await this.list(path, signal)
    this.guard(signal)
    return result
  }
  async stat(relative: string, input: AbortSignal): Promise<ProjectFileStat | null> {
    const signal = this.scope(deadline(input))
    const path = this.absolute(relative)
    const { ref, provider } = this
    if (provider.stat) {
      const result = await remoteRequest(provider, signal, this.project.assertCurrent, () =>
        provider.stat!(ref, path),
      )
      this.guard(signal)
      if (
        result !== null &&
        (!result ||
          !Number.isSafeInteger(result.size) ||
          result.size < 0 ||
          typeof result.version !== 'string' ||
          !result.version)
      )
        throw new ProjectFileError('invalid')
      return result
    }
    const dir = posix.dirname(relative)
    const nodes = await this.directory(dir === '.' ? '' : dir, signal)
    this.guard(signal)
    const node = nodes.find((n) => n.name === posix.basename(relative))
    if (!node) return null
    if (node.type !== 'file') throw new ProjectFileError('invalid')
    return { size: node.size, lastModified: node.lastModified }
  }
  async readText(relative: string, input: AbortSignal) {
    const signal = this.scope(deadline(input))
    const text = await this.reader.text(relative, signal)
    this.guard(signal)
    return text
  }
  async readBytes(relative: string, maxBytes: number, input: AbortSignal) {
    const signal = this.scope(deadline(input))
    const { ref, provider } = this
    const path = this.absolute(relative)
    const bytes = provider.readDocumentAsset
      ? await readRemoteBinary(provider, ref, path, maxBytes, signal, this.project.assertCurrent)
      : Buffer.from(await this.reader.text(relative, signal))
    this.guard(signal)
    if (bytes.length > maxBytes) throw new ProjectFileError('too-large')
    return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  }
}
