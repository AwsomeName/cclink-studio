import type { RemoteProvider } from './remote-protocol'
import type { RemoteWorkspaceRef } from './workspace-ref'
import { resolveRemoteWorkspaceFilePath } from './remote-file-path'
import { ProjectFileError } from './project-file-error'

export async function textDigest(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
}

export function check(signal: AbortSignal) {
  if (signal.aborted)
    throw new ProjectFileError(
      signal.reason?.name === 'TimeoutError' ? 'unavailable' : 'stale',
      signal.reason?.name === 'TimeoutError' ? '读取远程文件超时' : '读取已取消',
    )
}
export function deadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30000)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

// Providers may not implement cancellation. Stop awaiting immediately but retain the
// permit until the underlying request settles, including for late replies.
class ReadPool {
  private running = 0
  private queue = new Set<() => void>()
  run<T>(signal: AbortSignal, read: () => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      check(signal)
      const abort = () => {
        this.queue.delete(start)
        try {
          check(signal)
        } catch (e) {
          reject(e)
        }
      }
      const start = () => {
        this.queue.delete(start)
        this.running++
        void Promise.resolve()
          .then(() => {
            check(signal)
            return read()
          })
          .then(resolve, reject)
          .finally(() => {
            signal.removeEventListener('abort', abort)
            this.running--
            this.queue.values().next().value?.()
          })
      }
      signal.addEventListener('abort', abort, { once: true })
      if (this.running < 4) start()
      else this.queue.add(start)
    })
  }
}

// One pool per provider, including reads made by different features.
const pools = new WeakMap<object, ReadPool>()
export async function remoteRequest<T>(
  provider: object,
  signal: AbortSignal,
  current: () => void,
  work: () => Promise<T>,
) {
  let pool = pools.get(provider)
  if (!pool) pools.set(provider, (pool = new ReadPool()))
  const guard = () => {
    check(signal)
    current()
  }
  guard()
  try {
    return await pool.run(signal, () => {
      guard()
      return work()
    })
  } finally {
    guard()
  }
}

export function checkRelative(path: string) {
  if (
    !path ||
    /[\\\0]/.test(path) ||
    /^[a-z]:/i.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new ProjectFileError('denied', '项目路径无效或越界')
}

export function projectRemotePath(ref: RemoteWorkspaceRef, relative: string) {
  checkRelative(relative)
  const path = resolveRemoteWorkspaceFilePath(ref, relative)
  if (!path || relative.trim() !== relative)
    throw new ProjectFileError('denied', '远程路径无效或越界')
  return path
}

export type RemoteReadApi = Pick<RemoteProvider, 'treeLimit' | 'readFile' | 'listFileTree'>

// Also used through the existing renderer bridge. No Node or filesystem access here.
export function remoteReader(ref: RemoteWorkspaceRef, api: RemoteReadApi, current: () => void) {
  async function list(dir: string, signal: AbortSignal) {
    const path = dir ? projectRemotePath(ref, dir) : ref.path
    const result = await remoteRequest(api, signal, current, () =>
      api.listFileTree({ ref, path, depth: 1 }),
    )
    check(signal)
    current()
    const tree = result.tree
    if (
      !result.success ||
      tree?.type !== 'directory' ||
      tree.path !== path ||
      !Array.isArray(tree.children)
    )
      throw new ProjectFileError(
        'unavailable',
        result.remoteError?.message || result.error || '远端目录读取不完整',
      )
    if (result.workspaceId !== undefined && result.workspaceId !== ref.workspaceId)
      throw new ProjectFileError('stale')
    const limit = api.treeLimit ?? result.treeLimit ?? 500
    if (result.truncated || tree.children.length >= limit)
      throw new ProjectFileError('too-large', '远端目录达到列举上限（' + limit + ' 项）')
    const names = new Set<string>()
    for (const n of tree.children) {
      if (
        !n.name ||
        /[\\/\0]/.test(n.name) ||
        n.name === '.' ||
        n.name === '..' ||
        names.has(n.name) ||
        !['file', 'directory'].includes(n.type) ||
        n.path !== projectRemotePath(ref, dir ? dir + '/' + n.name : n.name)
      )
        throw new ProjectFileError('invalid', '远端目录项无效')
      names.add(n.name)
    }
    return tree.children
  }

  async function text(relative: string, signal: AbortSignal) {
    const path = projectRemotePath(ref, relative)
    const result = await remoteRequest(api, signal, current, () => api.readFile({ ref, path }))
    check(signal)
    current()
    const { file, remoteError } = result
    if (
      !result.success &&
      remoteError?.layer !== 'transport' &&
      remoteError?.code === 'REMOTE_FILE_NOT_FOUND'
    )
      throw new ProjectFileError('not-found')
    if (remoteError?.code === 'REMOTE_FILE_TOO_LARGE') throw new ProjectFileError('too-large')
    if (
      !result.success ||
      file?.complete !== true ||
      file.path !== path ||
      typeof file.content !== 'string'
    )
      throw new ProjectFileError(
        'unavailable',
        remoteError?.layer === 'transport'
          ? '远程连接已断开'
          : remoteError?.message || result.error || '远程文件未读完',
      )
    if (file.content.includes('\0')) throw new ProjectFileError('invalid', '远端文件不是文本')
    if (file.sha256 !== undefined) {
      const digest = await textDigest(file.content)
      check(signal)
      current()
      if (digest !== file.sha256) throw new ProjectFileError('conflict')
    }
    return file.content
  }
  return { list, text }
}
