import { stripVTControlCharacters } from 'node:util'
import { colabEndpoint } from '../../shared/colab-compute'
import { workspaceRefKey } from '../../shared/workspace-ref'
import {
  sameTerminalRuntime,
  terminalExecutionPatch,
  terminalRuntimeMatchesWorkspace,
} from '../../shared/terminal'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type {
  TerminalAuditListFilter,
  TerminalLifecycleAuditInput,
  TerminalLifecycleAuditKind,
  TerminalSessionSnapshot,
  TerminalSubmitCommandInput,
} from '../../shared/ipc/terminal'
import { terminalIpcEvents } from '../../shared/ipc/terminal'
import { terminalIpcContracts as terminalIpc } from '../../shared/ipc/terminal-contract'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import {
  isTerminalFinalStatus,
  terminalCodeBlockSourceKey,
  type TerminalCommandActor,
  type TerminalExecutionEvent,
  type TerminalPermissionMode,
  type TerminalPermissionPolicy,
  type TerminalPermissionRisk,
  type TerminalRuntimeRef,
} from '../../shared/terminal'
import type { HostTerminalLaunch } from '../hosts/host-service'
import {
  readTerminalHistory,
  resolveResumeSource,
  resumeDirectory,
  sessionSummaries,
} from '../terminal/terminal-history'
import { integrationShell } from '../terminal/terminal-shell-integration'
import { sanitizeCommand } from '../terminal/terminal-session-store'
import { inspectTerminalActivities } from '../terminal/terminal-activity'
import type { TerminalAuditStore } from '../terminal/terminal-audit-store'
import type { TerminalCommandOrchestrator } from '../terminal/terminal-command-orchestrator'
import type { TerminalConfirmationService } from '../terminal/terminal-confirmation-service'
import type { TerminalExecutionAdapter } from '../terminal/terminal-execution-adapter'
import type { TerminalSessionRegistry } from '../terminal/terminal-session-registry'
import type {
  TerminalSessionRecord,
  TerminalSessionStore,
} from '../terminal/terminal-session-store'
import type { TerminalSessionState } from '../terminal/terminal-session-state'
import { canTransitionTerminalStatus } from '../terminal/terminal-session-state'
import type { TrustedRendererGuard } from './trusted-renderer-guard'
import { captureForegroundWorkspace, registerTrustedIpcContract } from './trusted-renderer-guard'

export function registerTerminalIpc(
  terminalConfirmationService: TerminalConfirmationService | null | undefined,
  trustedRendererGuard: TrustedRendererGuard,
  terminalAuditStore?: TerminalAuditStore,
  terminalSessionRegistry?: TerminalSessionRegistry,
  terminalCommandOrchestrator?: TerminalCommandOrchestrator,
  terminalExecutionAdapter?: TerminalExecutionAdapter,
  webContents?: WebContents,
  terminalSessionStore?: TerminalSessionStore,
  hostLaunch?: (hostId: string) => HostTerminalLaunch | Promise<HostTerminalLaunch>,
  hostActivity?: (hostId?: string, source?: 'output') => void,
  hostExit?: (hostId: string) => void,
): () => void {
  const handle = <Args extends unknown[], Result>(
    contract: IpcInvokeContract<Args, Result>,
    handler: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
  ): void => registerTrustedIpcContract(contract, trustedRendererGuard, handler)

  const matchesForeground = (event: IpcMainInvokeEvent, sessionId: string) => {
    const session = terminalSessionRegistry?.get(sessionId)
    return (
      !!session &&
      terminalRuntimeMatchesWorkspace(session.runtime) &&
      captureForegroundWorkspace(trustedRendererGuard, event)(session.runtime.workspaceRef)
    )
  }

  handle(terminalIpc.access, async (event, input) => {
    if (!terminalSessionRegistry) throw Error('终端服务不可用')
    const { mounts } = terminalSessionRegistry
    if (input.action === 'revoke') {
      await mounts.revoke(input.mount)
      return ''
    }
    const session = terminalSessionRegistry.get(input.sessionId)
    if (
      !session ||
      !captureForegroundWorkspace(trustedRendererGuard, event)(session.runtime.workspaceRef)
    ) {
      if (input.action === 'clear') mounts.close(input.sessionId)
      throw Error('终端与工作空间不匹配')
    }
    if (input.action === 'clear') {
      mounts.clear(input.sessionId, terminalSessionStore?.outputBoundary(input.sessionId))
      return ''
    }
    return mounts.mount(input.sessionId, input.tabId, input.conversationId, input.label)
  })

  handle(terminalIpc.resolveCommandConfirmation, (_event, id, approved) => {
    if (!terminalConfirmationService) {
      return { success: false, error: 'Terminal 确认服务未就绪' }
    }
    return {
      success: terminalConfirmationService.resolveConfirmation(id, approved),
    }
  })

  handle(terminalIpc.recordLifecycleEvent, async (_event, input) => {
    if (!terminalAuditStore) return { success: false, error: 'Terminal 审计存储未就绪' }
    const normalized = normalizeLifecycleAuditInput(input)
    if (!normalized) {
      return { success: false, error: 'Terminal 生命周期审计事件无效' }
    }
    if (
      input.kind === 'terminated' &&
      terminalSessionRegistry?.get(input.terminalSessionId) &&
      terminalExecutionAdapter &&
      !matchesForeground(_event, input.terminalSessionId)
    )
      return { success: false, error: '当前工作空间无法关闭该 Terminal' }
    const registryResult = await syncTerminalSessionRegistry(
      input,
      terminalSessionRegistry,
      terminalExecutionAdapter,
      terminalSessionStore,
    )
    if (!registryResult.success) return registryResult
    if (input.kind === 'closed' || input.kind === 'terminated')
      terminalSessionRegistry?.mounts.close(input.terminalSessionId)
    await terminalAuditStore.recordEvent(normalized)
    return { success: true }
  })

  handle(terminalIpc.listAuditEvents, async (_event, filter?: TerminalAuditListFilter) => {
    if (!terminalAuditStore) return []
    return terminalAuditStore.listEvents(normalizeAuditFilter(filter))
  })

  handle(terminalIpc.inspectActivity, async (_event, terminalSessionId) => {
    const session = terminalSessionRegistry?.get(terminalSessionId)
    if (!session) return { state: 'idle' }
    const activities = await inspectTerminalActivities([session])
    return activities.get(terminalSessionId) ?? { state: 'idle' }
  })

  handle(terminalIpc.listSessions, async () => {
    return (await mergedSessions(terminalSessionRegistry, terminalSessionStore)).map(
      toTerminalSessionSnapshot,
    )
  })

  handle(terminalIpc.listSessionSummaries, async (event) => {
    const current = captureForegroundWorkspace(trustedRendererGuard, event)
    const sessions = await mergedSessions(terminalSessionRegistry, terminalSessionStore)
    return sessionSummaries(sessions.filter((s) => current(s.runtime.workspaceRef)))
  })

  const readSession = async (event: IpcMainInvokeEvent, id: string) => {
    const current = captureForegroundWorkspace(trustedRendererGuard, event)
    const record = await terminalSessionStore?.getSession(id)
    const live = terminalSessionRegistry?.get(id)
    const session = live
      ? mergeLiveSession(
          record && sameTerminalRuntime(record.runtime, live.runtime) ? record : undefined,
          live,
        )
      : record
    if (!session) return null
    if (
      !current(session.runtime.workspaceRef) ||
      !terminalRuntimeMatchesWorkspace(session.runtime) ||
      (session.workspaceKey != null &&
        session.workspaceKey !== workspaceRefKey(session.runtime.workspaceRef))
    )
      throw Error('终端与工作空间不匹配')
    return session
  }
  handle(terminalIpc.readSession, async (event, { sessionId }) => {
    const session = await readSession(event, sessionId)
    return session && toTerminalSessionSnapshot(session)
  })
  handle(terminalIpc.readHistory, async (event, { sessionId }) => {
    const current = captureForegroundWorkspace(trustedRendererGuard, event)
    const root = await readSession(event, sessionId)
    if (!root) return { segments: [], truncated: false }
    const history = await readTerminalHistory(
      root,
      (id) => terminalSessionStore?.currentSession(id) ?? null,
    )
    if (!current(root.runtime.workspaceRef)) throw Error('终端与工作空间不匹配')
    return history
  })

  handle(terminalIpc.submitCommand, async (_event, input) => {
    if (!terminalCommandOrchestrator) {
      return {
        success: false,
        status: 'rejected',
        error: 'Terminal 命令编排器未就绪',
      }
    }
    const normalized = normalizeSubmitCommandInput(input)
    if (!normalized) {
      return {
        success: false,
        status: 'rejected',
        error: 'Terminal 命令提交参数无效',
      }
    }
    const current = captureForegroundWorkspace(trustedRendererGuard, _event)
    const result = await terminalCommandOrchestrator.submitCommand(normalized, current)
    if (result.success && result.status === 'accepted') {
      hostActivity?.(terminalSessionRegistry?.get(normalized.terminalSessionId)?.runtime.hostId)
      if (result.execution === 'started')
        await terminalSessionStore?.markInput(normalized.terminalSessionId)
      await terminalSessionStore?.appendCommand(
        normalized.terminalSessionId,
        normalized.command,
        normalized.actor,
      )
    }
    return result
  })

  handle(terminalIpc.startPty, async (_event, input) => {
    if (!terminalExecutionAdapter || !terminalSessionRegistry) {
      return { success: false, error: 'Terminal PTY 执行后端未就绪' }
    }
    const current = captureForegroundWorkspace(trustedRendererGuard, _event)
    const persisted = await terminalSessionStore?.getSession(input.terminalSessionId)
    const registered = terminalSessionRegistry.get(input.terminalSessionId)
    if (
      !terminalRuntimeMatchesWorkspace(input.runtime) ||
      !current(input.runtime.workspaceRef) ||
      (persisted?.runtime && !sameTerminalRuntime(persisted.runtime, input.runtime)) ||
      (registered?.runtime && !sameTerminalRuntime(registered.runtime, input.runtime))
    )
      return { success: false, error: 'Terminal 与工作空间或原运行环境不匹配' }
    // 消息命令只由 submitCommand 启动；视图挂载只能 attach 已启动的同一进程。
    if (registered?.codeBlockSource && !registered.processId) {
      return { success: false, error: '消息命令尚未获准启动，请返回消息查看执行状态' }
    }
    if (registered?.codeBlockSource) input = { ...input, runtime: registered.runtime }
    if (
      (registered && isTerminalFinalStatus(registered.status)) ||
      (persisted && isTerminalFinalStatus(persisted.status))
    ) {
      return {
        success: false,
        error: 'Terminal session 已结束；请创建新的 Terminal session',
      }
    }
    let resumedFromSessionId: string | undefined
    if (input.resumedFromSessionId) {
      if (
        input.runtime.transport === 'codexhost' ||
        registered?.codeBlockSource ||
        persisted?.codeBlockSource
      )
        return { success: false, error: '该终端不支持关联历史' }
      try {
        resumedFromSessionId = resolveResumeSource(
          (id) => {
            const live = terminalSessionRegistry.get(id)
            if (
              live &&
              (!isTerminalFinalStatus(live.status) ||
                !sameTerminalRuntime(live.runtime, input.runtime))
            )
              throw Error('来源终端尚未结束或运行环境不匹配')
            return terminalSessionStore?.currentSession(id) ?? null
          },
          input.terminalSessionId,
          input.resumedFromSessionId,
          input.runtime,
        )
        if (
          (persisted?.resumedFromSessionId || registered?.processId) &&
          resumedFromSessionId &&
          persisted?.resumedFromSessionId !== resumedFromSessionId
        )
          throw Error('终端已绑定其他来源')
      } catch (error) {
        return { success: false, error: (error as Error).message }
      }
    }
    if (!registered) {
      terminalSessionRegistry.register({
        sessionId: input.terminalSessionId,
        runtime: input.runtime,
      })
    }
    const startingSession = terminalSessionRegistry.get(input.terminalSessionId)

    await terminalSessionStore?.upsertSession({
      sessionId: input.terminalSessionId,
      runtime: input.runtime,
      status: startingSession?.status ?? 'idle',
      resumedFromSessionId,
      attachable: persisted?.attachable ?? false,
    })
    // A second view may have attached, or the PTY may have exited, while storage was pending.
    const live = terminalSessionRegistry.get(input.terminalSessionId)
    if (
      !current(input.runtime.workspaceRef) ||
      !live ||
      live.runtime !== startingSession?.runtime ||
      isTerminalFinalStatus(live.status)
    )
      return { success: false, error: '工作空间或 Terminal 已变化，请重试' }
    if (live.status === 'idle')
      terminalSessionRegistry.transition(input.terminalSessionId, 'starting')

    try {
      const { hostId } = input.runtime
      if (hostId && !hostLaunch) throw new Error('主机服务未就绪，无法打开远程终端')
      const host = hostId ? await hostLaunch?.(hostId) : undefined
      const shellIntegration =
        !host &&
        !live.codeBlockSource &&
        !persisted?.codeBlockSource &&
        !!integrationShell(input.runtime)
      // Consult the original tip before L1 compresses unused links. It can have a newer prompt.
      const sourceId = resumedFromSessionId
        ? input.resumedFromSessionId
        : persisted?.resumedFromSessionId
      const source =
        shellIntegration && sourceId ? terminalSessionStore?.currentSession(sourceId) : undefined
      const directory =
        source && sameTerminalRuntime(source.runtime, input.runtime)
          ? await resumeDirectory(source, (id) => terminalSessionStore?.currentSession(id) ?? null)
          : undefined
      const startCwd = directory?.lastCwdExists ? directory.lastCwd : undefined
      if (hostId || source) {
        // A directory check or host probe may outlive the Tab that requested it.
        const session = terminalSessionRegistry.get(input.terminalSessionId)
        if (
          !session ||
          session.runtime !== live.runtime ||
          isTerminalFinalStatus(session.status) ||
          !current(input.runtime.workspaceRef)
        )
          return { success: false, error: '工作空间或 Terminal 已变化，请重试' }
      }
      const result = await terminalExecutionAdapter.start({
        sessionId: input.terminalSessionId,
        runtime: input.runtime,
        size: input.size,
        ...(shellIntegration ? { shellIntegration: true } : {}),
        ...(startCwd ? { startCwd } : {}),
        ...(host
          ? {
              env: host.env,
              launch: {
                command: host.command,
                args: host.args,
                ...(host.notice ? { notice: host.notice } : {}),
              },
            }
          : {}),
        ...(input.runtime.workspaceRef.kind === 'local' ? { requireCwd: true } : {}),
        ...(persisted?.attachable && persisted.processId
          ? { resume: { processId: persisted.processId } }
          : {}),
      })
      if (
        input.tabId &&
        terminalSessionRegistry.get(input.terminalSessionId)?.runtime === startingSession?.runtime
      )
        terminalSessionRegistry.mounts.attach(input.terminalSessionId, input.tabId)
      return {
        success: true,
        processId: result.processId,
        ...(input.resumedFromSessionId && result.launchCwd ? { launchCwd: result.launchCwd } : {}),
        ...(directory?.lastCwdExists === false || result.cwdMissing ? { cwdMissing: true } : {}),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failedSession = terminalSessionRegistry.get(input.terminalSessionId)
      // 首次启动期间视图可能已卸载，收不到返回值；用事件送达终态，避免 Tab 停在启动中。
      if (
        (input.runtime.transport === 'codexhost' || input.resumedFromSessionId) &&
        failedSession?.status === 'starting' &&
        failedSession.runtime === startingSession?.runtime &&
        !persisted?.attachable
      ) {
        await publishExecutionEvent({
          kind: 'error',
          sessionId: input.terminalSessionId,
          message,
          timestamp: Date.now(),
        })
        return { success: false, error: message }
      }
      if (failedSession && canTransitionTerminalStatus(failedSession.status, 'error')) {
        terminalSessionRegistry.transition(input.terminalSessionId, 'error', {
          errorMessage: message,
        })
      }
      await terminalSessionStore?.patchSession({
        sessionId: input.terminalSessionId,
        status: 'error',
        attachable: false,
        errorMessage: message,
      })
      return {
        success: false,
        error: message,
      }
    }
  })

  handle(terminalIpc.writePty, async (_event, input) => {
    if (!terminalExecutionAdapter) return { success: false, error: 'Terminal PTY 执行后端未就绪' }
    try {
      if (!matchesForeground(_event, input.terminalSessionId))
        return { success: false, error: '当前工作空间无法向该 Terminal 输入' }
      await terminalExecutionAdapter.write({
        sessionId: input.terminalSessionId,
        data: input.data,
        actor: 'user',
      })
      if (input.data) await terminalSessionStore?.markInput(input.terminalSessionId)
      if (input.data)
        hostActivity?.(terminalSessionRegistry?.get(input.terminalSessionId)?.runtime.hostId)
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })

  handle(terminalIpc.resizePty, async (_event, input) => {
    if (!terminalExecutionAdapter) return { success: false, error: 'Terminal PTY 执行后端未就绪' }
    try {
      if (!matchesForeground(_event, input.terminalSessionId))
        return { success: false, error: '当前工作空间无法调整该 Terminal 的尺寸' }
      await terminalExecutionAdapter.resize(input.terminalSessionId, input.size)
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })

  handle(terminalIpc.terminatePty, async (_event, input) => {
    const terminalSessionId = typeof input === 'string' ? input : input.terminalSessionId
    const detach = typeof input !== 'string'
    if (!terminalExecutionAdapter) return { success: false, error: 'Terminal PTY 执行后端未就绪' }
    try {
      if (!matchesForeground(_event, terminalSessionId))
        return { success: false, error: '当前工作空间无法关闭该 Terminal' }
      await terminalExecutionAdapter.terminate(terminalSessionId, detach ? 'detach' : 'terminate')
      if (detach) {
        terminalSessionRegistry?.remove(terminalSessionId)
        // This Studio session is final. No remote exit or termination was observed.
        await terminalSessionStore?.patchSession({
          sessionId: terminalSessionId,
          status: 'exited',
          detached: true,
          attachable: false,
        })
        return { success: true }
      }
      const session = terminalSessionRegistry?.get(terminalSessionId)
      if (session && canTransitionTerminalStatus(session.status, 'exited')) {
        terminalSessionRegistry?.transition(terminalSessionId, 'exited', {
          errorMessage: 'Terminal PTY 已请求终止',
        })
      }
      terminalSessionRegistry?.remove(terminalSessionId)
      await terminalSessionStore?.patchSession({
        sessionId: terminalSessionId,
        status: 'exited',
        attachable: false,
        errorMessage: 'Terminal PTY 已请求终止',
        exitedAt: Date.now(),
      })
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })

  handle(terminalIpc.clearAuditSession, async (_event, terminalSessionId) => {
    if (!terminalAuditStore) return { success: false, error: 'Terminal 审计存储未就绪' }
    if (!terminalSessionId || typeof terminalSessionId !== 'string') {
      return { success: false, error: 'terminalSessionId 不能为空' }
    }
    terminalSessionRegistry?.mounts.close(terminalSessionId)
    await terminalAuditStore.clearSession(terminalSessionId)
    await terminalSessionStore?.clearSession(terminalSessionId)
    return { success: true }
  })

  handle(terminalIpc.clearAuditEvents, async () => {
    if (!terminalAuditStore) return { success: false, error: 'Terminal 审计存储未就绪' }
    terminalSessionRegistry?.mounts.dispose()
    await terminalAuditStore.clearAll()
    await terminalSessionStore?.clearAll()
    return { success: true }
  })

  // Limit activity reports per PTY without a timer or retaining any output.
  const lastOutput = new WeakMap<TerminalRuntimeRef, number>()
  function publishExecutionEvent(event: TerminalExecutionEvent) {
    if (event.kind === 'output' && event.data && hostActivity) {
      const runtime = terminalSessionRegistry?.get(event.sessionId)?.runtime
      if (runtime && colabEndpoint(runtime.hostId)) {
        const now = performance.now()
        const last = lastOutput.get(runtime)
        if (
          (last === undefined || now - last >= 1000) &&
          /[^\s\p{Cc}]/u.test(stripVTControlCharacters(event.data))
        ) {
          lastOutput.set(runtime, now)
          hostActivity(runtime.hostId, 'output')
        }
      }
    } else if (event.kind === 'started' || event.kind === 'exit' || event.kind === 'error') {
      const hostId = terminalSessionRegistry?.get(event.sessionId)?.runtime?.hostId
      if (hostId) {
        if (event.kind === 'started') hostActivity?.(hostId)
        else hostExit?.(hostId)
      }
    }
    const synced = syncTerminalExecutionEvent(
      event,
      terminalSessionRegistry,
      terminalAuditStore,
      terminalSessionStore,
    )
    if (event.kind === 'shell' && event.command)
      event = { ...event, command: sanitizeCommand(event.command) }
    if (!webContents?.isDestroyed?.()) webContents?.send(terminalIpcEvents.executionEvent, event)
    return synced
  }
  const unsubscribe = terminalExecutionAdapter?.onEvent(publishExecutionEvent)
  return createIdempotentDisposer(unsubscribe)
}

function createIdempotentDisposer(dispose?: () => void): () => void {
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    dispose?.()
  }
}

function normalizeAuditFilter(filter?: TerminalAuditListFilter): TerminalAuditListFilter {
  if (!filter || typeof filter !== 'object') return {}
  const normalized: TerminalAuditListFilter = {}
  if (typeof filter.terminalSessionId === 'string' && filter.terminalSessionId) {
    normalized.terminalSessionId = filter.terminalSessionId
  }
  if ('workspaceKey' in filter) {
    normalized.workspaceKey = typeof filter.workspaceKey === 'string' ? filter.workspaceKey : null
  }
  if (typeof filter.limit === 'number' && Number.isFinite(filter.limit)) {
    normalized.limit = Math.max(0, Math.floor(filter.limit))
  }
  return normalized
}

const TERMINAL_LIFECYCLE_KINDS = new Set<TerminalLifecycleAuditKind>([
  'created',
  'closed',
  'terminated',
])

const TERMINAL_ACTORS = new Set<TerminalCommandActor>(['user', 'agent', 'system'])
const TERMINAL_PERMISSION_MODES = new Set<TerminalPermissionMode>([
  'read-only',
  'ask-every-command',
  'ask-risky-command',
  'trusted-session',
])
const TERMINAL_PERMISSION_RISKS = new Set<TerminalPermissionRisk>([
  'read',
  'write',
  'network',
  'destructive',
  'privileged',
  'unknown',
])

function normalizeLifecycleAuditInput(
  input?: TerminalLifecycleAuditInput,
): TerminalLifecycleAuditInput | null {
  if (!input || typeof input !== 'object') return null
  if (typeof input.terminalSessionId !== 'string' || !input.terminalSessionId) return null
  if (!TERMINAL_LIFECYCLE_KINDS.has(input.kind)) return null

  return {
    terminalSessionId: input.terminalSessionId,
    workspaceKey: typeof input.workspaceKey === 'string' ? input.workspaceKey : null,
    kind: input.kind,
    message: typeof input.message === 'string' ? input.message.slice(0, 500) : undefined,
  }
}

function normalizeSubmitCommandInput(
  input?: TerminalSubmitCommandInput,
): TerminalSubmitCommandInput | null {
  if (!input || typeof input !== 'object') return null
  if (typeof input.terminalSessionId !== 'string' || !input.terminalSessionId.trim()) return null
  if (typeof input.command !== 'string' || !input.command.trim()) return null
  // 不截断后执行：截断可能改变引号、管道或条件命令的含义。
  if (input.command.trim().length > 4000 || /[\x00-\x08\x0b-\x1f\x7f]/u.test(input.command))
    return null
  if (!TERMINAL_ACTORS.has(input.actor)) return null

  const permissionPolicy = normalizePermissionPolicy(input.permissionPolicy)
  if (!permissionPolicy) return null

  return {
    terminalSessionId: input.terminalSessionId.trim(),
    command: input.command.trim(),
    actor: input.actor,
    permissionPolicy,
    workspaceKey: typeof input.workspaceKey === 'string' ? input.workspaceKey : null,
  }
}

function normalizePermissionPolicy(
  policy?: TerminalPermissionPolicy,
): TerminalPermissionPolicy | null {
  if (!policy || typeof policy !== 'object') return null
  if (!TERMINAL_PERMISSION_MODES.has(policy.mode)) return null

  return {
    mode: policy.mode,
    requireConfirmationFor: normalizeRisks(policy.requireConfirmationFor),
    allowlist: normalizeStringRules(policy.allowlist),
    denylist: normalizeStringRules(policy.denylist),
  }
}

function normalizeRisks(risks?: TerminalPermissionRisk[]): TerminalPermissionRisk[] {
  if (!Array.isArray(risks)) return []
  return [...new Set(risks.filter((risk) => TERMINAL_PERMISSION_RISKS.has(risk)))].slice(0, 16)
}

function normalizeStringRules(rules?: string[]): string[] | undefined {
  if (!Array.isArray(rules)) return undefined
  const normalized = rules
    .filter((rule): rule is string => typeof rule === 'string')
    .map((rule) => rule.trim().replace(/\s+/g, ' ').slice(0, 300))
    .filter(Boolean)
  return normalized.length > 0 ? [...new Set(normalized)].slice(0, 50) : undefined
}

async function syncTerminalSessionRegistry(
  input: TerminalLifecycleAuditInput | undefined,
  terminalSessionRegistry?: TerminalSessionRegistry,
  terminalExecutionAdapter?: TerminalExecutionAdapter,
  terminalSessionStore?: TerminalSessionStore,
): Promise<{ success: true } | { success: false; error: string }> {
  if (!terminalSessionRegistry || !input) return { success: true }

  try {
    const bound = terminalSessionRegistry.get(input.terminalSessionId)
    if (
      bound &&
      ((input.runtime && !sameTerminalRuntime(bound.runtime, input.runtime)) ||
        (typeof input.workspaceKey === 'string' &&
          input.workspaceKey !== workspaceRefKey(bound.runtime.workspaceRef)))
    )
      return { success: false, error: 'Terminal 来源或工作空间不匹配' }
    if (input.kind === 'created') {
      if (!isTerminalRuntimeRef(input.runtime)) return { success: true }
      if (!terminalRuntimeMatchesWorkspace(input.runtime))
        return { success: false, error: 'Terminal 工作目录与工作空间不匹配' }
      const saved = await terminalSessionStore?.getSession?.(input.terminalSessionId)
      if (saved && isTerminalFinalStatus(saved.status))
        return { success: false, error: 'Terminal session 已结束，请新建终端' }
      if (
        (saved?.runtime && !sameTerminalRuntime(saved.runtime, input.runtime)) ||
        (typeof input.workspaceKey === 'string' &&
          input.workspaceKey !== workspaceRefKey(input.runtime.workspaceRef))
      )
        return { success: false, error: 'Terminal 来源或工作空间不匹配' }
      if (input.codeBlockSource) {
        const runtime = input.runtime
        // terminalRuntimeMatchesWorkspace checked transport, backend and endpoint above.
        // The remote adapter validates the exact root against the host's PTY open receipt.
        const ref = runtime.workspaceRef
        if (
          ref.kind === 'global' ||
          !runtime.cwd ||
          runtime.cwd !== ref.path ||
          input.workspaceKey !== workspaceRefKey(ref) ||
          (ref.kind === 'local' &&
            (!isAbsolute(runtime.cwd) || !(await stat(runtime.cwd)).isDirectory()))
        ) {
          return { success: false, error: '消息命令需要有效的工作空间目录' }
        }
        const sourceKey = terminalCodeBlockSourceKey(
          input.codeBlockSource,
          workspaceRefKey(runtime.workspaceRef),
          runtime.workspaceRef,
        )
        const existing = terminalSessionRegistry
          .list()
          .find(
            (item) =>
              item.codeBlockSource &&
              terminalCodeBlockSourceKey(
                item.codeBlockSource,
                workspaceRefKey(item.runtime.workspaceRef),
                item.runtime.workspaceRef,
              ) === sourceKey,
          )
        if (existing && existing.sessionId !== input.terminalSessionId) {
          return { success: false, error: '该代码块已有 Terminal，请查看原终端' }
        }
        const registered = terminalSessionRegistry.get(input.terminalSessionId)
        if (registered) {
          if (
            !registered.codeBlockSource ||
            terminalCodeBlockSourceKey(
              registered.codeBlockSource,
              workspaceRefKey(registered.runtime.workspaceRef),
              registered.runtime.workspaceRef,
            ) !== sourceKey ||
            !sameTerminalRuntime(registered.runtime, input.runtime)
          ) {
            return { success: false, error: 'Terminal 来源或工作空间不匹配' }
          }
          return { success: true }
        }
      }
      const live = terminalSessionRegistry.get(input.terminalSessionId)
      if (live && !sameTerminalRuntime(live.runtime, input.runtime))
        return { success: false, error: 'Terminal 来源或工作空间不匹配' }
      if (!live) {
        terminalSessionRegistry.register({
          sessionId: input.terminalSessionId,
          runtime: input.runtime,
          codeBlockSource: input.codeBlockSource,
        })
      }
      await terminalSessionStore?.upsertSession({
        sessionId: input.terminalSessionId,
        runtime: input.runtime,
        status: live?.status ?? saved?.status ?? 'idle',
        permissionPolicy: input.permissionPolicy,
        closePolicy: input.closePolicy,
        codeBlockSource: live?.codeBlockSource ?? saved?.codeBlockSource ?? input.codeBlockSource,
        attachable: live
          ? ['starting', 'running', 'blocked'].includes(live.status)
          : (saved?.attachable ?? false),
      })
      return { success: true }
    }

    if (input.kind === 'closed') {
      const session = terminalSessionRegistry.get(input.terminalSessionId)
      if (
        !session ||
        session.status === 'idle' ||
        session.status === 'exited' ||
        session.status === 'error'
      ) {
        terminalSessionRegistry.remove(input.terminalSessionId)
      }
      await terminalSessionStore?.patchSession({
        sessionId: input.terminalSessionId,
        attachable: Boolean(session && ['starting', 'running', 'blocked'].includes(session.status)),
      })
      return { success: true }
    }

    if (input.kind === 'terminated') {
      // A successful terminatePty has already removed the session. Only the audit remains.
      if (!bound) return { success: true }
      await terminalExecutionAdapter?.terminate(input.terminalSessionId, 'terminate')
      const session = terminalSessionRegistry.get(input.terminalSessionId)
      if (session && canTransitionTerminalStatus(session.status, 'exited')) {
        terminalSessionRegistry.transition(input.terminalSessionId, 'exited', {
          exitCode: undefined,
          errorMessage: 'Terminal 关闭时请求结束进程',
        })
      }
      terminalSessionRegistry.remove(input.terminalSessionId)
      await terminalSessionStore?.patchSession({
        sessionId: input.terminalSessionId,
        status: 'exited',
        attachable: false,
        errorMessage: 'Terminal 关闭时请求结束进程',
        exitedAt: Date.now(),
      })
      return { success: true }
    }

    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: `Terminal session 生命周期同步失败：${(error as Error).message}`,
    }
  }
}

async function syncTerminalExecutionEvent(
  event: TerminalExecutionEvent,
  terminalSessionRegistry?: TerminalSessionRegistry,
  terminalAuditStore?: TerminalAuditStore,
  terminalSessionStore?: TerminalSessionStore,
): Promise<void> {
  try {
    syncTerminalExecutionRegistry(event, terminalSessionRegistry)
    await terminalSessionStore?.appendExecutionEvent(event)
    await recordTerminalExecutionAudit(event, terminalAuditStore)
  } catch (error) {
    console.warn('[TerminalIPC] 执行事件同步失败:', (error as Error).message)
  }
}

function syncTerminalExecutionRegistry(
  event: TerminalExecutionEvent,
  terminalSessionRegistry?: TerminalSessionRegistry,
): void {
  if (!terminalSessionRegistry) return
  const session = terminalSessionRegistry.get(event.sessionId)
  if (!session) return

  const patch = terminalExecutionPatch(event)
  if (!patch) return
  if (
    patch.status === 'running' &&
    session.status === 'idle' &&
    canTransitionTerminalStatus('idle', 'starting')
  ) {
    terminalSessionRegistry.transition(event.sessionId, 'starting', { now: patch.updatedAt })
  }
  const current = terminalSessionRegistry.get(event.sessionId)
  if (current && canTransitionTerminalStatus(current.status, patch.status)) {
    terminalSessionRegistry.transition(event.sessionId, patch.status, {
      now: patch.updatedAt,
      ...(patch.status === 'running'
        ? { processId: patch.processId }
        : { errorMessage: patch.errorMessage }),
      ...(patch.status === 'exited' ? { exitCode: patch.exitCode } : {}),
    })
  }
}

async function recordTerminalExecutionAudit(
  event: TerminalExecutionEvent,
  terminalAuditStore?: TerminalAuditStore,
): Promise<void> {
  if (!terminalAuditStore || event.kind === 'shell') return
  if (event.kind === 'started') {
    await terminalAuditStore.recordEvent({
      terminalSessionId: event.sessionId,
      timestamp: event.timestamp,
      kind: 'output',
      message: `Terminal 进程已启动${event.processId ? `：${event.processId}` : ''}`,
    })
    return
  }
  if (event.kind === 'output') {
    await terminalAuditStore.recordEvent({
      terminalSessionId: event.sessionId,
      timestamp: event.timestamp,
      kind: 'output',
      message: event.data.slice(0, 4000),
    })
    return
  }
  if (event.kind === 'exit') {
    await terminalAuditStore.recordEvent({
      terminalSessionId: event.sessionId,
      timestamp: event.timestamp,
      kind: 'exit',
      exitCode: event.exitCode,
      message: event.signal ? `Terminal 进程退出：${event.signal}` : 'Terminal 进程已退出',
    })
    return
  }
  if (event.kind === 'error') {
    await terminalAuditStore.recordEvent({
      terminalSessionId: event.sessionId,
      timestamp: event.timestamp,
      kind: 'error',
      message: event.message,
      executionError: event.executionError,
    })
  }
}

function isTerminalRuntimeRef(runtime: unknown): runtime is TerminalRuntimeRef {
  if (!runtime || typeof runtime !== 'object') return false
  const candidate = runtime as TerminalRuntimeRef
  if (candidate.location !== 'local' && candidate.location !== 'remote') return false
  if (!candidate.transport || typeof candidate.transport !== 'string') return false
  if (!candidate.backend || typeof candidate.backend !== 'string') return false
  if (!candidate.workspaceRef || typeof candidate.workspaceRef !== 'object') return false
  return true
}

function toTerminalSessionSnapshot(session: TerminalSessionSnapshot): TerminalSessionSnapshot {
  return {
    resumedFromSessionId: session.resumedFromSessionId,
    endedByApp: session.endedByApp,
    hasInput: session.hasInput,
    lastCwd: session.lastCwd,
    codeBlockSource: session.codeBlockSource,
    sessionId: session.sessionId,
    runtime: session.runtime,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    processId: session.processId,
    exitCode: session.exitCode,
    signal: session.signal,
    exitedAt: session.exitedAt,
    detached: session.detached,
    errorMessage: session.errorMessage,
    lastCommand: session.lastCommand,
    workspaceKey: session.workspaceKey,
    permissionPolicy: session.permissionPolicy,
    closePolicy: session.closePolicy,
    attachable: session.attachable,
    outputBuffer: session.outputBuffer,
    commandHistory: session.commandHistory,
  }
}

async function mergedSessions(
  terminalSessionRegistry?: TerminalSessionRegistry,
  terminalSessionStore?: TerminalSessionStore,
): Promise<TerminalSessionRecord[]> {
  const persisted = terminalSessionStore ? await terminalSessionStore.listSessions() : []
  const byId = new Map<string, TerminalSessionRecord>()
  persisted.forEach((session) => byId.set(session.sessionId, session))

  for (const liveSession of terminalSessionRegistry?.list() ?? []) {
    const existing = byId.get(liveSession.sessionId)
    // Never attach another workspace's replay buffer or history by id alone.
    const history =
      existing && sameTerminalRuntime(existing.runtime, liveSession.runtime) ? existing : undefined
    byId.set(liveSession.sessionId, mergeLiveSession(history, liveSession))
  }

  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

function mergeLiveSession(
  persisted: TerminalSessionRecord | undefined,
  live: TerminalSessionState,
): TerminalSessionRecord {
  return {
    ...(persisted ?? {
      outputBuffer: [],
      commandHistory: [],
      createdAt: live.createdAt,
      updatedAt: live.updatedAt,
      workspaceKey: null,
      attachable: false,
    }),
    sessionId: live.sessionId,
    codeBlockSource: live.codeBlockSource ?? persisted?.codeBlockSource,
    runtime: live.runtime,
    status: live.status,
    createdAt: persisted?.createdAt ?? live.createdAt,
    updatedAt: Math.max(persisted?.updatedAt ?? 0, live.updatedAt),
    processId: live.processId ?? persisted?.processId,
    exitCode: live.exitCode ?? persisted?.exitCode,
    errorMessage: live.errorMessage ?? persisted?.errorMessage,
    lastCommand:
      persisted?.lastCommand ?? (live.lastCommand ? sanitizeCommand(live.lastCommand) : undefined),
    workspaceKey: workspaceRefKey(live.runtime.workspaceRef),
    permissionPolicy: persisted?.permissionPolicy,
    closePolicy: persisted?.closePolicy,
    attachable: ['starting', 'running', 'blocked'].includes(live.status),
  }
}
