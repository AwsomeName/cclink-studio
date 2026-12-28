import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { terminalRuntimeMatchesWorkspace } from '../../shared/terminal'
import type {
  TerminalExecutionErrorInfo,
  TerminalPermissionRisk,
  TerminalStatus,
} from '../../shared/terminal'
import type {
  TerminalSubmitCommandInput,
  TerminalSubmitCommandResult,
} from '../../shared/ipc/terminal'
import { workspaceRefKey, type WorkspaceRef } from '../../shared/workspace-ref'
import type { TerminalAuditStore } from './terminal-audit-store'
import type { TerminalConfirmationService } from './terminal-confirmation-service'
import type { TerminalExecutionAdapter } from './terminal-execution-adapter'
import { evaluateTerminalPermission } from './terminal-permission'
import type { TerminalSessionRegistry } from './terminal-session-registry'
import type { TerminalSessionState } from './terminal-session-state'

import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'

type AgentRun = Pick<AgentRuntimeRunRecord, 'conversationId' | 'runId'>
type CurrentWorkspace = (ref: WorkspaceRef) => boolean
const staleCommand = (): TerminalSubmitCommandResult => ({
  success: false,
  status: 'rejected',
  error: 'Terminal 工作空间或会话已变化，请重新确认命令',
})

export interface TerminalCommandOrchestratorOptions {
  assertWorkspaceOrigin?: (path: string) => Promise<void>
  activeRun?: (
    conversationId: string,
  ) =>
    | Pick<AgentRuntimeRunRecord, 'runId' | 'workspaceKey' | 'permissionMode' | 'status'>
    | null
    | undefined
  sessionRegistry: Pick<TerminalSessionRegistry, 'get' | 'transition'>
  confirmationService: Pick<TerminalConfirmationService, 'requestConfirmation'>
  executionAdapter?: Pick<TerminalExecutionAdapter, 'start' | 'write'>
  auditStore?: Pick<TerminalAuditStore, 'recordEvent'>
  now?: () => number
  idFactory?: () => string
}

const SUBMITTABLE_STATUSES = new Set<TerminalStatus>(['idle', 'running'])

export class TerminalCommandOrchestrator {
  private readonly pendingSubmissions = new Set<string>()
  private readonly sessionRegistry: Pick<TerminalSessionRegistry, 'get' | 'transition'>
  private readonly confirmationService: Pick<TerminalConfirmationService, 'requestConfirmation'>
  private readonly executionAdapter?: Pick<TerminalExecutionAdapter, 'start' | 'write'>
  private readonly auditStore?: Pick<TerminalAuditStore, 'recordEvent'>
  private readonly now: () => number
  private readonly idFactory: () => string

  private readonly assertWorkspaceOrigin?: (path: string) => Promise<void>
  private readonly activeRun?: TerminalCommandOrchestratorOptions['activeRun']

  constructor(options: TerminalCommandOrchestratorOptions) {
    this.assertWorkspaceOrigin = options.assertWorkspaceOrigin
    this.activeRun = options.activeRun
    this.sessionRegistry = options.sessionRegistry
    this.confirmationService = options.confirmationService
    this.executionAdapter = options.executionAdapter
    this.auditStore = options.auditStore
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? randomUUID
  }

  async submitCommand(
    input: TerminalSubmitCommandInput,
    current?: CurrentWorkspace,
    agent?: AgentRun,
  ): Promise<TerminalSubmitCommandResult> {
    if (this.pendingSubmissions.has(input.terminalSessionId)) {
      return { success: false, status: 'rejected', error: '该 Terminal 命令正在提交，请勿重复运行' }
    }
    this.pendingSubmissions.add(input.terminalSessionId)
    try {
      return await this.submitOnce(input, current, agent)
    } finally {
      this.pendingSubmissions.delete(input.terminalSessionId)
    }
  }

  private async submitOnce(
    input: TerminalSubmitCommandInput,
    current?: CurrentWorkspace,
    agent?: AgentRun,
  ): Promise<TerminalSubmitCommandResult> {
    const session = this.sessionRegistry.get(input.terminalSessionId)
    if (!session) {
      return {
        success: false,
        status: 'rejected',
        error: `Terminal session 不存在：${input.terminalSessionId}`,
      }
    }

    const ref = session.runtime.workspaceRef
    const bound = () => this.sessionRegistry.get(session.sessionId)?.runtime === session.runtime
    // The run binding is main-only. Never trust a renderer-supplied actor,
    // permission mode or guessed conversation ID to authorize a command.
    const activeMode = () => {
      if (input.actor !== 'agent' || !agent) return
      const run = this.activeRun?.(agent.conversationId)
      if (
        run &&
        run.status === 'running' &&
        run.runId === agent.runId &&
        run.workspaceKey === workspaceRefKey(ref)
      )
        return run.permissionMode
      return
    }
    const mode = activeMode()
    const valid = () =>
      bound() &&
      (!current || current(ref)) &&
      (input.actor !== 'agent' || (!!mode && activeMode() === mode))
    if (
      !terminalRuntimeMatchesWorkspace(session.runtime) ||
      (input.workspaceKey != null && input.workspaceKey !== workspaceRefKey(ref))
    )
      return staleCommand()

    if (!SUBMITTABLE_STATUSES.has(session.status)) {
      return {
        success: false,
        status: 'rejected',
        error: `Terminal session 当前状态不可提交命令：${session.status}`,
      }
    }

    if (session.status === 'running' && input.actor !== 'user') {
      return {
        success: false,
        status: 'rejected',
        error:
          'Terminal 正在运行交互式进程，无法安全注入自动命令；请等待前台命令结束，或在新 Terminal 中执行',
      }
    }

    if (!valid()) return staleCommand()
    if (session.codeBlockSource) {
      if (input.actor !== 'user' || session.status !== 'idle') {
        return {
          success: false,
          status: 'rejected',
          error: '消息代码块只能由用户启动一次，请查看原终端',
        }
      }
      // 不允许消息入口传入宽权限策略；沿用本地 Terminal 的风险确认边界。
      input = {
        ...input,
        permissionPolicy: {
          mode: ['read-only', 'ask-every-command'].includes(input.permissionPolicy.mode)
            ? input.permissionPolicy.mode
            : 'ask-risky-command',
          requireConfirmationFor: ['write', 'network', 'destructive', 'privileged', 'unknown'],
          denylist: input.permissionPolicy.denylist,
        },
      }
    }
    const decision = evaluateTerminalPermission(input.command, input.permissionPolicy)
    if (decision.action === 'deny') {
      await this.recordCommandAudit('command-denied', input, session, decision.risk, {
        approved: false,
        message: decision.reason,
      })
      return {
        success: false,
        status: 'denied',
        risk: decision.risk,
        error: decision.reason,
      }
    }

    if (decision.action === 'confirm' && mode !== 'full') {
      const previousStatus = session.status
      this.sessionRegistry.transition(input.terminalSessionId, 'blocked', {
        lastCommand: input.command,
        now: this.now(),
      })

      const approved = await this.confirmationService.requestConfirmation({
        terminalSessionId: input.terminalSessionId,
        workspaceKey: workspaceRefKey(session.runtime.workspaceRef),
        command: input.command,
        actor: input.actor,
        risk: decision.risk,
        reason: decision.reason,
        cwd: session.runtime.cwd,
        runtime: session.runtime,
      })

      if (!bound() || this.sessionRegistry.get(session.sessionId)?.status !== 'blocked')
        return staleCommand()
      this.restoreAfterConfirmation(input.terminalSessionId, previousStatus, input.command)

      if (!approved) {
        return {
          success: false,
          status: 'denied',
          risk: decision.risk,
          error: 'Terminal 命令未获确认，真实执行未启动',
        }
      }
    }

    if (!valid()) return staleCommand()
    this.sessionRegistry.transition(input.terminalSessionId, session.status, {
      lastCommand: input.command,
      now: this.now(),
    })
    await this.recordCommandAudit('command-submitted', input, session, decision.risk, {
      approved: true,
      message: 'Terminal 命令已通过权限检查，准备提交到执行后端',
    })
    if (!valid()) return staleCommand()
    const executionStarted = await this.dispatchToExecutionAdapter(input, session, valid)
    if (executionStarted === null) return staleCommand()

    return {
      success: true,
      status: 'accepted',
      risk: decision.risk,
      execution: executionStarted ? 'started' : 'not-started',
      message: executionStarted
        ? 'Terminal 命令已通过权限检查并提交到执行后端'
        : 'Terminal 命令已通过权限检查；真实执行尚未接入',
    }
  }

  private async dispatchToExecutionAdapter(
    input: TerminalSubmitCommandInput,
    session: TerminalSessionState,
    valid: () => boolean,
  ): Promise<boolean | null> {
    if (!this.executionAdapter) return false

    const ref = session.runtime.workspaceRef
    if (ref.kind === 'local' && this.assertWorkspaceOrigin) {
      try {
        await this.assertWorkspaceOrigin(ref.path)
      } catch (error) {
        // Losing the directory while approval is open is an execution failure
        // for the original idle session. Never mark a replacement or live PTY failed.
        if (!valid()) return null
        await this.recordExecutionErrorAudit(input, session, error)
        if (valid() && this.sessionRegistry.get(session.sessionId)?.status === 'idle')
          this.transitionSessionToError(session.sessionId, input.command, error)
        return null
      }
    }
    if (!valid()) return null
    try {
      if (session.status === 'idle') {
        // 用户确认期间目录也可能被移走；禁止降级到宿主进程 cwd。
        if (
          session.codeBlockSource &&
          ref.kind === 'local' &&
          (!session.runtime.cwd || !(await stat(session.runtime.cwd)).isDirectory())
        ) {
          throw new Error('消息所属工作空间目录不存在，未执行命令')
        }
        if (!valid()) return null
        this.sessionRegistry.transition(input.terminalSessionId, 'starting', {
          lastCommand: input.command,
          now: this.now(),
        })
        await this.executionAdapter.start({
          sessionId: input.terminalSessionId,
          runtime: session.runtime,
          ...(session.runtime.workspaceRef.kind === 'local' ? { requireCwd: true } : {}),
        })
      }

      if (!valid()) return null
      await this.executionAdapter.write({
        sessionId: input.terminalSessionId,
        // 多行代码作为一个 shell 输入提交，避免后续行落入前一行 read/sudo 的 stdin。
        data:
          session.codeBlockSource && input.command.includes('\n')
            ? `eval '${input.command.replace(/'/g, "'\\''")}'\n`
            : `${input.command}\n`,
        actor: input.actor,
      })
      return true
    } catch (error) {
      if (!valid()) return null
      await this.recordExecutionErrorAudit(input, session, error)
      if (!valid()) return null
      this.transitionSessionToError(input.terminalSessionId, input.command, error)
      return false
    }
  }

  private restoreAfterConfirmation(
    terminalSessionId: string,
    previousStatus: TerminalStatus,
    command: string,
  ): void {
    if (!SUBMITTABLE_STATUSES.has(previousStatus)) return
    this.sessionRegistry.transition(terminalSessionId, previousStatus, {
      lastCommand: command,
      now: this.now(),
    })
  }

  private async recordCommandAudit(
    kind: 'command-submitted' | 'command-denied',
    input: TerminalSubmitCommandInput,
    session: TerminalSessionState,
    risk: TerminalPermissionRisk,
    options: { approved: boolean; message: string },
  ): Promise<void> {
    if (!this.auditStore) return

    await this.auditStore.recordEvent({
      id: this.idFactory(),
      terminalSessionId: input.terminalSessionId,
      workspaceKey: workspaceRefKey(session.runtime.workspaceRef),
      timestamp: this.now(),
      kind,
      actor: input.actor,
      command: input.command,
      risk,
      approved: options.approved,
      message: options.message,
    })
  }

  private async recordExecutionErrorAudit(
    input: TerminalSubmitCommandInput,
    session: TerminalSessionState,
    error: unknown,
  ): Promise<void> {
    if (!this.auditStore) return

    const executionError = getExecutionErrorFromUnknown(error)
    const message = executionError?.message ?? getErrorMessage(error)

    await this.auditStore.recordEvent({
      id: this.idFactory(),
      terminalSessionId: input.terminalSessionId,
      workspaceKey: workspaceRefKey(session.runtime.workspaceRef),
      timestamp: this.now(),
      kind: 'error',
      actor: input.actor,
      command: input.command,
      message,
      executionError,
    })
  }

  private transitionSessionToError(
    terminalSessionId: string,
    command: string,
    error: unknown,
  ): void {
    const current = this.sessionRegistry.get(terminalSessionId)
    if (!current || current.status === 'exited' || current.status === 'error') return
    this.sessionRegistry.transition(terminalSessionId, 'error', {
      lastCommand: command,
      errorMessage: getErrorMessage(error),
      now: this.now(),
    })
  }
}

function getExecutionErrorFromUnknown(error: unknown): TerminalExecutionErrorInfo | undefined {
  if (!error || typeof error !== 'object' || !('executionError' in error)) return undefined
  const executionError = (error as { executionError?: unknown }).executionError
  if (!executionError || typeof executionError !== 'object') return undefined
  const candidate = executionError as Partial<TerminalExecutionErrorInfo>
  if (
    typeof candidate.layer !== 'string' ||
    typeof candidate.code !== 'string' ||
    typeof candidate.message !== 'string' ||
    typeof candidate.retryable !== 'boolean'
  ) {
    return undefined
  }
  return candidate as TerminalExecutionErrorInfo
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return 'Terminal 执行适配器调用失败'
}
