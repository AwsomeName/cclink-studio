import type {
  CodexHostPrepareOpenResult,
  CodexHostWorkspaceResult,
} from '../../shared/codexhost-workspace'
import type { RemoteGitResult } from '../../shared/git'
import { parseGitHubHttpsRepository } from '../../shared/git/project-sync'
import type { RemoteCloneInput, RemoteCloneOptions } from '../../shared/git/remote-clone'
import { remoteWorkspaceRef, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CodexHostConnection } from './codexhost-connection-store'
import { childPath, normalizeRoot } from './codexhost-path-fence'

/** ADR 0090. No executor is installed by the regular desktop application. */
export interface CloneExecutor {
  supports(connection: CodexHostConnection): boolean
  connected(): boolean
  // The executor must use exclusive directory creation and verify the origin and HEAD.
  run(
    connection: CodexHostConnection,
    input: RemoteCloneInput,
    signal: AbortSignal,
  ): Promise<
    | { kind: 'cloned'; head: string }
    | { kind: 'occupied' | 'authentication' | 'cancelled' | 'unavailable' }
  >
}
interface Dependencies {
  executor(): CloneExecutor | undefined
  connection(machineId: string): CodexHostConnection
  prepare(machineId: string, parent: string): Promise<CodexHostPrepareOpenResult>
  status(ref: RemoteWorkspaceRef, signal: AbortSignal): Promise<RemoteGitResult>
}
const fail = (code: string, message: string) => ({
  success: false as const,
  error: { code, message },
})
const unknown = () => fail('CLONE_UNKNOWN', '无法确认克隆结果，请先检查目标目录，不要重复克隆。')
const unavailable = () => fail('UNAVAILABLE', '当前连接尚不支持安全克隆。')
const cancelled = () => fail('CANCELLED', '已取消克隆。')
const revoked = () => fail('CONNECTION_CHANGED', '主机连接已变化，克隆已中止，请重试。')

interface ActiveClone {
  requestId: string
  machineId: string
  target: string
  controller: AbortController
  /** Stopped because the Host restarted or its connection changed, not by the user. */
  revoked?: boolean
}

export class FirstClone {
  private readonly active = new Map<number, ActiveClone>()
  constructor(private readonly deps: Dependencies) {}

  options(machineId: string): RemoteCloneOptions {
    const connection = this.deps.connection(machineId)
    const executor = this.deps.executor()
    if (!executor || connection.studioPeer || !executor.supports(connection))
      return { enabled: false, connected: false, reason: unavailable().error.message }
    return { enabled: true, connected: executor.connected() }
  }

  reset(machineId?: string) {
    for (const item of this.active.values())
      if (!machineId || machineId === item.machineId) {
        if (!item.controller.signal.aborted) item.revoked = true
        item.controller.abort()
      }
  }
  close(owner: number, requestId?: string) {
    const item = this.active.get(owner)
    if (item && (!requestId || requestId === item.requestId)) item.controller.abort()
  }

  async start(
    owner: number,
    input: RemoteCloneInput,
  ): Promise<CodexHostWorkspaceResult<{ path: string }>> {
    const { machineId, requestId, parent, name } = input
    const target = childPath(parent, name)
    if (
      !target ||
      parent === '/' ||
      parent !== normalizeRoot(parent) ||
      parseGitHubHttpsRepository(input.url)?.url !== input.url
    )
      return fail('INVALID_INPUT', '请检查 GitHub 仓库地址和目标目录。')
    if (
      this.active.has(owner) ||
      [...this.active.values()].some(
        (x) => x.requestId === requestId || (x.machineId === machineId && x.target === target),
      )
    )
      return fail('BUSY', '已有克隆正在进行。')
    const controller = new AbortController()
    const { signal } = controller
    const item: ActiveClone = { requestId, machineId, target, controller }
    this.active.set(owner, item)
    const stopped = () => (item.revoked ? revoked() : cancelled())
    const aborted = new Promise<null>((resolve) =>
      signal.addEventListener('abort', () => resolve(null), { once: true }),
    )
    let started = false
    try {
      const connection = this.deps.connection(machineId)
      const executor = this.deps.executor()
      if (!executor || connection.studioPeer || !executor.supports(connection)) return unavailable()
      const current = () => {
        const now = this.deps.connection(machineId)
        return (
          !signal.aborted &&
          !now.studioPeer &&
          now.origin === connection.origin &&
          now.token === connection.token &&
          this.deps.executor() === executor &&
          executor.supports(now)
        )
      }
      // Nothing was cloned yet, so a cancel need not wait for a slow or unreachable Host.
      const root = await Promise.race([this.deps.prepare(machineId, parent), aborted])
      if (!root || signal.aborted) return stopped()
      if (!current()) return revoked()
      if (!root.ok || !root.filesAvailable || root.path !== parent)
        return fail('INVALID_PATH', '无法确认远端父目录，请重新选择。')
      if (input.auth === 'saved' && !executor.connected())
        return fail('AUTH_FAILED', 'GitHub 连接已变化，请重新确认。')
      started = true
      const result = await executor.run(connection, input, signal)
      if (result.kind === 'cancelled') return stopped()
      if (!current()) return unknown()
      if (result.kind === 'occupied') return fail('OCCUPIED', '目标目录已存在，请更换子目录名。')
      if (result.kind === 'authentication')
        return fail('AUTH_FAILED', 'GitHub 认证失败，请检查仓库权限和凭据。')
      if (result.kind !== 'cloned') return unavailable()
      const ref = remoteWorkspaceRef(
        { endpointId: machineId, workspaceId: target, path: target },
        'codexhost',
      )
      // Git has exited. Stopping readback leaves the outcome unverified, never safe to replay.
      const status = await Promise.race([this.deps.status(ref, signal), aborted])
      if (
        !status ||
        !current() ||
        status.kind !== 'status' ||
        status.snapshot.repositoryRoot !== target ||
        !result.head ||
        status.snapshot.headOid !== result.head
      )
        return unknown()
      return { success: true, value: { path: target } }
    } catch {
      // Never propagate provider errors, terminal output, paths or authentication details.
      if (started) return unknown()
      return signal.aborted ? stopped() : unavailable()
    } finally {
      this.active.delete(owner)
    }
  }
}
