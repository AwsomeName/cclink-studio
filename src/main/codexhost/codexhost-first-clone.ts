import type {
  CodexHostPrepareOpenResult,
  CodexHostWorkspaceResult,
} from '../../shared/codexhost-workspace'
import type { RemoteGitResult } from '../../shared/git'
import {
  parseRemoteCloneRepository,
  type RemoteCloneInput,
  type RemoteCloneOptions,
} from '../../shared/git/remote-clone'
import { remoteWorkspaceRef, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CodexHostConnection } from './codexhost-connection-store'
import { childPath, normalizeRoot } from './codexhost-path-fence'

/** `saved` is chosen only by the main process; the renderer can never request it. */
export type CloneAttempt =
  | RemoteCloneInput
  | (Omit<RemoteCloneInput, 'auth' | 'token'> & { auth: 'saved' })

/** ADR 0090. No executor is installed by the regular desktop application. */
export interface CloneExecutor {
  supports(connection: CodexHostConnection): boolean
  connected(): boolean
  // The executor must use exclusive directory creation and verify the origin and HEAD.
  // `authentication` promises that the target was never created or was safely removed again.
  run(
    connection: CodexHostConnection,
    input: CloneAttempt,
    signal: AbortSignal,
  ): Promise<
    | { kind: 'cloned'; head: string }
    | {
        kind: 'occupied' | 'authentication' | 'cancelled' | 'unavailable' | 'network' | 'unknown'
      }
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

/** Checked again behind the IPC schema: a token may only ever go to GitHub over HTTPS. */
function validAuth(input: { auth: string; token?: unknown }, github: boolean): boolean {
  if (input.auth === 'remote') return input.token === undefined
  return input.auth === 'temporary' && github && typeof input.token === 'string' && !!input.token
}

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
    const { machineId, requestId, parent, name, url } = input
    const target = childPath(parent, name)
    const repo = parseRemoteCloneRepository(url)
    const github = repo?.kind === 'github-https'
    if (
      !target ||
      parent === '/' ||
      parent !== normalizeRoot(parent) ||
      repo?.url !== url ||
      !validAuth(input, github)
    )
      return fail('INVALID_INPUT', '请检查仓库地址、授权方式和目标目录。')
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
    /** True while a remote attempt may have left something behind. */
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
      // Nothing is cloned at this point, so a cancel need not wait for a slow or unreachable Host.
      const prepare = () => Promise.race([this.deps.prepare(machineId, parent), aborted])
      const checkParent = (root: CodexHostPrepareOpenResult | null) => {
        if (!root || signal.aborted) return stopped()
        if (!current()) return revoked()
        if (!root.ok || !root.filesAvailable || root.path !== parent)
          return fail('INVALID_PATH', '无法确认远端父目录，请重新选择。')
        return null
      }
      const attempt = async (value: CloneAttempt) => {
        started = true
        const outcome = await executor.run(connection, value, signal)
        // A definite authentication failure left nothing behind.
        if (outcome.kind === 'authentication') started = false
        return outcome
      }

      const problem = checkParent(await prepare())
      if (problem) return problem
      let result = await attempt(input)
      let usedSaved = false
      if (
        result.kind === 'authentication' &&
        input.auth === 'remote' &&
        github &&
        current() &&
        executor.connected()
      ) {
        const changed = checkParent(await prepare())
        if (changed) return changed
        // The account may have been disconnected while the parent was checked again.
        if (executor.connected()) {
          usedSaved = true
          result = await attempt({ machineId, requestId, parent, name, url, auth: 'saved' })
        }
      }
      if (result.kind === 'cancelled') return stopped()
      if (result.kind === 'authentication') {
        if (signal.aborted) return stopped()
        if (!current()) return revoked()
        if (!github)
          return fail(
            'AUTH_FAILED',
            '远端电脑无法访问这个仓库，请先在远端配置 Git 凭据或 SSH 密钥，再重试。',
          )
        return fail(
          'TOKEN_REQUIRED',
          input.auth === 'temporary'
            ? '临时 Token 无法访问这个仓库，请检查仓库地址和 Token 权限后重新填写。'
            : usedSaved
              ? 'Studio 已连接的 GitHub 账号无法访问这个仓库，请填写有权限的临时 Token。'
              : '远端电脑没有访问这个仓库的权限，请填写临时 Token。',
        )
      }
      if (!current() || result.kind === 'unknown') return unknown()
      if (result.kind === 'occupied') return fail('OCCUPIED', '目标目录已存在，请更换子目录名。')
      if (result.kind === 'network')
        return fail('NETWORK', '远端电脑无法连接 Git 服务，请检查远端网络后重试。')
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
