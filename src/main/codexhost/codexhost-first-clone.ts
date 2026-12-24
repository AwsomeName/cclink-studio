import type {
  CodexHostPrepareOpenResult,
  CodexHostWorkspaceResult,
} from '../../shared/codexhost-workspace'
import type { RemoteGitResult } from '../../shared/git'
import {
  cloneTokenSchema,
  parseRemoteCloneRepository,
  type RemoteCloneInput,
  type RemoteCloneOptions,
} from '../../shared/git/remote-clone'
import { remoteWorkspaceRef, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CodexHostConnection } from './codexhost-connection-store'
import { childPath, normalizeRoot } from './codexhost-path-fence'

/** `saved` is chosen only by the main process; the renderer can never request it. */
export type CloneAttempt = Omit<RemoteCloneInput, 'auth' | 'token' | 'challengeId'> &
  ({ auth: 'remote' } | { auth: 'saved' } | { auth: 'temporary'; token: string })

/** ADR 0090. No executor is installed by the regular desktop application. */
export interface CloneExecutor {
  supports(connection: CodexHostConnection): boolean
  connected(): boolean
  // The executor must use exclusive directory creation and verify the origin and HEAD.
  // Before every directory creation it must compare the physical parent with `parent` and answer
  // `invalid-parent` if they differ.
  // `authentication`, `forbidden` and `not-found` promise that the target was never created or was
  // safely removed again. `authentication` needs explicit evidence that credentials were refused or
  // required; a bare 403 or 404 is `forbidden` or `not-found`.
  run(
    connection: CodexHostConnection,
    input: CloneAttempt,
    signal: AbortSignal,
  ): Promise<
    | { kind: 'cloned'; head: string }
    | {
        kind:
          | 'occupied'
          | 'invalid-parent'
          | 'authentication'
          | 'forbidden'
          | 'not-found'
          | 'cancelled'
          | 'unavailable'
          | 'network'
          | 'unknown'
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
function validAuth(
  input: { auth: string; requestId: string; token?: unknown; challengeId?: unknown },
  github: boolean,
): boolean {
  if (input.auth === 'remote') return input.token === undefined && input.challengeId === undefined
  return (
    input.auth === 'temporary' &&
    github &&
    typeof input.challengeId === 'string' &&
    input.challengeId !== input.requestId &&
    cloneTokenSchema.safeParse(input.token).success
  )
}

const sameHost = (a: CodexHostConnection, b: CodexHostConnection) =>
  a.origin === b.origin && a.token === b.token

function accountConnected(executor: CloneExecutor): boolean {
  try {
    return executor.connected()
  } catch {
    // The account is only a fallback; it must not block remote access or a temporary token.
    return false
  }
}

/** Permission to submit one temporary token for exactly the clone that asked for it. */
interface Challenge {
  id: string
  machineId: string
  parent: string
  name: string
  url: string
  connection: CodexHostConnection
  executor: CloneExecutor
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
  /** At most one per window. Never holds the temporary token. */
  private readonly challenges = new Map<number, Challenge>()
  constructor(private readonly deps: Dependencies) {}

  options(machineId: string): RemoteCloneOptions {
    const connection = this.deps.connection(machineId)
    const executor = this.deps.executor()
    if (!executor || connection.studioPeer || !executor.supports(connection))
      return { enabled: false, connected: false, reason: unavailable().error.message }
    return { enabled: true, connected: accountConnected(executor) }
  }

  reset(machineId?: string) {
    for (const [owner, challenge] of this.challenges)
      if (!machineId || machineId === challenge.machineId) this.challenges.delete(owner)
    for (const item of this.active.values())
      if (!machineId || machineId === item.machineId) {
        if (!item.controller.signal.aborted) item.revoked = true
        item.controller.abort()
      }
  }
  close(owner: number, requestId?: string) {
    if (!requestId || requestId === this.challenges.get(owner)?.id) this.challenges.delete(owner)
    const item = this.active.get(owner)
    if (item && (!requestId || requestId === item.requestId)) item.controller.abort()
  }

  async start(
    owner: number,
    input: RemoteCloneInput,
  ): Promise<CodexHostWorkspaceResult<{ path: string }>> {
    const { machineId, requestId, parent, name, url } = input
    // Any new request uses up the pending challenge, whether or not it succeeds.
    const challenge = this.challenges.get(owner)
    this.challenges.delete(owner)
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
      let connection: CodexHostConnection
      try {
        connection = { ...this.deps.connection(machineId) }
      } catch {
        return fail(
          'NOT_CONFIGURED',
          '无法使用这台电脑的连接，请到「设置 → CodexHost」检查后重试。',
        )
      }
      const executor = this.deps.executor()
      if (!executor || connection.studioPeer || !executor.supports(connection)) return unavailable()
      if (
        input.auth === 'temporary' &&
        !(
          challenge &&
          challenge.id === input.challengeId &&
          challenge.machineId === machineId &&
          challenge.parent === parent &&
          challenge.name === name &&
          challenge.url === url &&
          challenge.executor === executor &&
          sameHost(challenge.connection, connection)
        )
      )
        return fail('CHALLENGE_EXPIRED', '本次授权已失效，请重新开始克隆后再填写临时 Token。')
      const current = () => {
        try {
          const now = this.deps.connection(machineId)
          return (
            !signal.aborted &&
            !now.studioPeer &&
            sameHost(now, connection) &&
            this.deps.executor() === executor &&
            executor.supports(now)
          )
        } catch {
          // The connection was removed or is no longer accessible.
          return false
        }
      }
      const prepare = async (): Promise<CodexHostPrepareOpenResult | null> => {
        try {
          return await Promise.race([this.deps.prepare(machineId, parent), aborted])
        } catch {
          return {
            ok: false,
            code: 'REMOTE_ERROR',
            message: '无法检查远端父目录，请确认连接后重试。',
          }
        }
      }
      // Validate after the last await so a reset cannot slip between the check and Git dispatch.
      const checkParent = (root: CodexHostPrepareOpenResult | null) => {
        if (!root || signal.aborted) return stopped()
        if (!current()) return revoked()
        if (!root.ok) {
          // `prepare` returns classified codes with safe messages, never raw Host errors.
          const { code, message, networkCode, retryAfterSec } = root
          return {
            success: false as const,
            error: {
              code,
              message,
              ...(networkCode ? { networkCode } : {}),
              ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
            },
          }
        }
        if (!root.filesAvailable || root.path !== parent)
          return fail('INVALID_PATH', '无法确认远端父目录，请重新选择。')
        return null
      }
      const attempt = async (value: CloneAttempt) => {
        started = true
        const outcome = await executor.run(connection, value, signal)
        // A definite refusal by the Git service left nothing behind.
        if (
          outcome.kind === 'authentication' ||
          outcome.kind === 'forbidden' ||
          outcome.kind === 'not-found'
        )
          started = false
        return outcome
      }
      /** Lets this window answer once with a temporary token for this same clone. */
      const askForToken = (code: 'TOKEN_REQUIRED' | 'ACCESS_UNCERTAIN', message: string) => {
        this.challenges.set(owner, {
          id: requestId,
          machineId,
          parent,
          name,
          url,
          connection,
          executor,
        })
        return fail(code, message)
      }

      const problem = checkParent(await prepare())
      if (problem) return problem
      const base = { machineId, requestId, parent, name, url }
      let result = await attempt(
        input.auth === 'temporary'
          ? { ...base, auth: 'temporary', token: input.token }
          : { ...base, auth: 'remote' },
      )
      let usedSaved = false
      if (
        result.kind === 'authentication' &&
        input.auth === 'remote' &&
        github &&
        current() &&
        accountConnected(executor)
      ) {
        const changed = checkParent(await prepare())
        if (changed) return changed
        // The account may have been disconnected while the parent was checked again.
        if (accountConnected(executor)) {
          usedSaved = true
          result = await attempt({ ...base, auth: 'saved' })
        }
      }
      if (result.kind === 'cancelled') return stopped()
      if (
        result.kind === 'authentication' ||
        result.kind === 'forbidden' ||
        result.kind === 'not-found'
      ) {
        if (signal.aborted) return stopped()
        if (!current()) return revoked()
        if (result.kind !== 'authentication') {
          // No evidence that credentials are the problem: never send any without the user's choice.
          const forbidden = result.kind === 'forbidden'
          const message = forbidden
            ? 'Git 服务拒绝了访问，请检查仓库地址和访问权限。'
            : '找不到这个仓库，请检查仓库地址，并确认有访问权限。'
          return github
            ? askForToken('ACCESS_UNCERTAIN', message + '如果是私有仓库，可以填写临时 Token 核对。')
            : fail(forbidden ? 'REPO_FORBIDDEN' : 'REPO_NOT_FOUND', message)
        }
        if (!github)
          return fail(
            'AUTH_FAILED',
            '远端电脑无法访问这个仓库，请先在远端配置 Git 凭据或 SSH 密钥，再重试。',
          )
        return askForToken(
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
      if (result.kind === 'invalid-parent')
        return fail('INVALID_PATH', '父目录的实际位置与所选路径不一致，请重新选择。')
      if (result.kind === 'network')
        return fail('NETWORK', '远端网络或 Git 服务异常，目标目录可能已创建，请先检查目录再重试。')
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
