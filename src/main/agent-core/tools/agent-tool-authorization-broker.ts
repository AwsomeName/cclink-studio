import { resolve } from 'node:path'
import { hasFullLocalAccess, canUseTool, directToolTarget } from './run-access'
import { containsCredentials } from './ai-review'
import { automaticAccessRisk } from './automatic-access-policy'
import { commandCard, isWorkspaceCommand } from './workspace-command'
import { sanitizeDiagnosticText } from '../../../shared/diagnostics'
import { sourceDenial } from './space-source-protection'
import { createHash } from 'node:crypto'
import type {
  PermissionMode,
  ToolAnnotations,
  ToolExecutionContext,
  ToolExecutionPolicy,
} from './types.js'
import { productionCommandFor, type ProductionCommand } from './production-host-policy.js'
import { deleteKillReasonFor } from './delete-kill-policy.js'
import { workTaskDenialFor, workspaceAccessDenial } from './work-task-write-policy.js'
import { isOwnerConversationId } from '../../../shared/owner/profile'
import { isOwnerMemoryConversation, OWNER_MEMORY_TOOLS } from '../../mcp/modules/owner-memory'
import { OWNER_AFFAIR_TOOLS } from '../../mcp/modules/owner-affair'
import { deskPathAccess } from '../../owner/owner-desk-files'
import { effectiveOwnerAuthority, ownerToolPlan } from './owner-tool-policy'
import {
  targetPaths,
  ownerWriteHost,
  ownerAffairConflicts,
  pauseOwnerAffair,
} from './owner-affair-write-guard.js'
import { remoteToolConfirmationReason } from './remote-tool-authorization-input.js'

export interface ToolConfirmationInput {
  abortSignal?: AbortSignal
  permissionMode?: PermissionMode
  summary?: ToolExecutionPolicy['summary']
  conversationId?: string
  runId?: string
  toolName: string
  params: Record<string, unknown>
  workspaceRoot?: string
  machineAccess?: boolean
  riskLevel: 'read' | 'write' | 'destructive'
  reason?: string
  allowAlways?: boolean
  /** 静态守卫说明（删除/终止类原因）；可安全展示给用户，不承载工具参数。 */
  guard?: string
}

export interface ToolPermissionController {
  reviews?: import('./ai-review').AiReviews
  needsConfirmation(
    toolName: string,
    annotations: ToolAnnotations | undefined,
    options?: { useRememberedDecision?: boolean; permissionMode?: PermissionMode },
  ): boolean
  requestCommandDecision?(
    request: ToolConfirmationInput,
    signal?: AbortSignal,
  ): Promise<'approved' | 'denied' | 'timeout' | 'cancelled' | 'mode-changed' | 'window-closed'>
  requestConfirmation(request: ToolConfirmationInput): Promise<boolean>
  /** 当前权限模式；真实控制器（PermissionManager）始终提供。缺失时按旧模式语义处理。 */
  getMode?(): PermissionMode
  cancelForRun?(conversationId: string, runId: string): void
}

export interface ToolAuthorizationResult {
  behavior: 'allow' | 'deny'
  reason?: string
  editorAccess?: { root: string; protectedPaths: string[] }
  confirmationGranted?: boolean
}

export interface RemoteToolAuthorizationInput {
  permissionMode?: PermissionMode
  toolName: string
  params: Record<string, unknown>
  workspacePath: string
  toolKind?: string
  requiresExplicitApproval?: boolean
  inputTruncated?: boolean
  riskLevel?: string
}

export interface RemoteToolAuthorizationPlan {
  behavior: 'allow' | 'confirm' | 'deny'
  reason?: string
}

export interface RemoteTurnRequest {
  permissionMode?: PermissionMode
  operation: { workspacePath: string } & (
    | { toolName: 'Bash'; params: Record<string, unknown> }
    | ReturnType<typeof import('./codex-approval').codexPatch>
  )
  conversationId: string
  runId: string
  messages: string[]
  signal: AbortSignal
}

interface InternalToolAuthorizationRequest {
  toolName: string
  params: Record<string, unknown>
  annotations: ToolAnnotations | undefined
  executionPolicy: ToolExecutionPolicy | null | undefined
  context: ToolExecutionContext
  /** The user has just approved exactly this call; do not ask or review it a second time. */
  approvedByUser?: true
}

interface SdkToolAuthorizationRequest {
  toolName: string
  params: Record<string, unknown>
  context: ToolExecutionContext
  reason?: string
  authorizationId?: string
}

interface ClassifiedToolAuthorizationRequest {
  toolName: string
  params: Record<string, unknown>
  riskLevel: 'read' | 'write' | 'destructive'
  context: ToolExecutionContext
  reason?: string
}

interface CachedSdkAuthorization {
  decision: Promise<ToolAuthorizationResult>
  expiresAt: number
}

/** 统一确认决策的输出：allowed 直接放行；否则按确认参数请求用户确认。 */
interface ConfirmationPlan {
  allowed: boolean
  riskLevel: 'read' | 'write' | 'destructive'
  reason?: string
  /** 面向用户展示的静态守卫说明（删除/终止类）。 */
  guard?: string
  allowAlways?: false
}

const SDK_READ_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'WebFetch',
  'WebSearch',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'BashOutput',
  'TodoRead',
  'ToolSearch',
  'LSP',
  'ListMcpResources',
  'ReadMcpResource',
  'ReadMcpResourceDir',
  'AskUserQuestion',
  'EnterPlanMode',
])

const SDK_WRITE_TOOLS = new Set([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Task',
  'Agent',
  'TaskCreate',
  'TaskUpdate',
  'EnterWorktree',
  'Monitor',
  'Workflow',
  'REPL',
  'RefreshMcpTools',
  'ReportFindings',
  'TodoWrite',
  'Skill',
  'ExitPlanMode',
])

const SDK_DESTRUCTIVE_TOOLS = new Set(['KillShell', 'TaskStop', 'ExitWorktree'])

/** Bash 不再全量登记为 destructive（ADR 0020 根因修复）：按命令内容判定删除/终止类。 */
const SDK_COMMAND_TOOLS = new Set(['Bash'])

/**
 * Agent 工具授权的唯一策略 owner。
 * PermissionManager 只负责用户交互和会话内 Always 记忆，不能决定安全下限。
 */
export class AgentToolAuthorizationBroker {
  // Run-scoped evidence only; transport caches and conversation resumes never grant permissions.
  private readonly externalReads = new Set<string>()
  private readonly sdkAuthorizations = new Map<string, CachedSdkAuthorization>()

  constructor(
    private readonly permissionController: ToolPermissionController,
    private readonly checkFileTarget?: (path: string) => Promise<string>,
  ) {}

  // Native file calls do not pass through FileService. Apply its protected-root
  // check even on cached approvals, and again after any asynchronous review.
  private async authorizeNativeWrite(
    request: SdkToolAuthorizationRequest,
    decide: () => Promise<ToolAuthorizationResult>,
  ): Promise<ToolAuthorizationResult> {
    const workspace = request.context.trustedWorkspace
    const check = this.checkFileTarget
    if (!check || workspace?.kind !== 'local' || request.toolName.startsWith('mcp__'))
      return decide()
    const paths = targetPaths(request.toolName, request.params)
    if (!paths.length) return decide()
    const allowed = async () => {
      try {
        for (const path of paths) await check(resolve(workspace.rootPath, path))
        return true
      } catch {
        return false
      }
    }
    const denied = {
      behavior: 'deny' as const,
      reason: '不能修改 Studio 自身数据，或无法核实写入目标',
    }
    if (!(await allowed())) return denied
    const decision = await decide()
    return decision.behavior === 'allow' && !(await allowed()) ? denied : decision
  }
  private async confirm(
    input: ToolConfirmationInput,
    automatic = this.currentMode(input) === 'auto',
    humanOnly = false,
    signal?: AbortSignal,
    messages?: string[],
    workspaceCommand = false,
  ): Promise<ToolAuthorizationResult> {
    const allow = { behavior: 'allow' as const, confirmationGranted: true }
    if (input.conversationId?.startsWith('internal-ai-review-'))
      return { behavior: 'deny', reason: '审核会话不可请求确认' }
    if (this.currentMode(input) === 'full') {
      return humanOnly
        ? { behavior: 'deny', reason: input.reason ?? '此操作需要本人完成，完全访问下不弹出审批' }
        : allow
    }
    if (workspaceCommand) return this.confirmWorkspaceCommand(input, signal)
    if (automatic && !humanOnly) {
      const result = await this.permissionController.reviews?.review(input, signal, messages)
      return result?.decision === 'allow'
        ? messages
          ? { ...allow, reason: result.reason }
          : allow
        : { behavior: 'deny', reason: 'AI 审核拒绝：' + (result?.reason ?? '审核服务不可用') }
    }
    return (await this.permissionController.requestConfirmation(input))
      ? allow
      : { behavior: 'deny', reason: '用户拒绝了操作：' + input.toolName }
  }

  private async confirmWorkspaceCommand(
    input: ToolConfirmationInput,
    signal?: AbortSignal,
    manual = false,
  ): Promise<ToolAuthorizationResult> {
    const deny = (reason: string): ToolAuthorizationResult => ({ behavior: 'deny', reason })
    const allow = (reason: string): ToolAuthorizationResult => ({
      behavior: 'allow',
      confirmationGranted: true,
      reason,
    })
    const mode = this.currentMode(input)
    let review = ''
    if (mode === 'auto' && !manual) {
      const row = await this.permissionController.reviews?.review(
        {
          ...input,
          summary: [
            {
              label: '操作',
              value: input.machineAccess ? '全机 · ' + input.toolName : '工作空间命令',
            },
          ],
        },
        signal,
      )
      if (signal?.aborted || mode !== this.currentMode(input))
        return deny('REQUEST_EXPIRED 审核已取消或权限发生变化，请重新申请')
      if (row?.decision === 'allow') return allow('AI_ALLOWED 独立审核已批准')
      const reason = sanitizeDiagnosticText(row?.reason ?? '审核服务不可用', 240)
      if (row?.failure === 'cancelled' || row?.failure === 'audit' || row?.failure === 'sensitive')
        return deny('REVIEW_BLOCKED ' + reason + '，请检查后重新申请')
      review = (row?.failure === 'timeout' ? 'AI_TIMEOUT' : 'AI_NOT_APPROVED') + ' ' + reason
    }
    const summary = commandCard(
      input.params,
      input.workspaceRoot,
      input.machineAccess,
      input.machineAccess && input.toolName !== 'Bash' && input.toolName !== 'workspace_command',
    )
    if (!summary)
      return deny(review + ' CARD_UNSAFE 操作过长或含敏感信息，请移除敏感参数或拆分后重新申请')
    if (review) summary.push({ label: '审核', value: review })
    if (signal?.aborted || mode !== this.currentMode(input))
      return deny('REQUEST_EXPIRED 运行已停止或权限已变更')
    const decision = await this.permissionController.requestCommandDecision?.(
      {
        ...input,
        summary,
        allowAlways: false,
      },
      signal,
    )
    const prefix = review ? review + ' · ' : ''
    const control = input.toolName === 'workspace_process'
    const file =
      input.machineAccess &&
      input.toolName !== 'Bash' &&
      input.toolName !== 'workspace_command' &&
      !control
    if (signal?.aborted || decision === 'cancelled')
      return deny(prefix + 'RUN_CANCELLED 运行已取消')
    if (mode !== this.currentMode(input) || decision === 'mode-changed')
      return deny(prefix + 'MODE_CHANGED 权限模式已切换，本次操作未执行')
    if (decision === 'approved') return allow(prefix + 'USER_ALLOWED_ONCE 本人允许一次')
    if (decision === 'denied')
      return deny(
        prefix +
          (file
            ? 'USER_DECLINED 本人拒绝了本次操作，不要重试'
            : control
              ? 'USER_DECLINED 本人拒绝了本次进程操作，不要重试'
              : 'USER_DECLINED 本人拒绝了这条命令，不要重试'),
      )
    if (decision === 'timeout')
      return deny(
        prefix +
          (file
            ? 'USER_TIMEOUT 审批已失效，本次操作未执行'
            : control
              ? 'USER_TIMEOUT 审批已失效，本次进程操作未执行'
              : 'USER_TIMEOUT 审批已失效，命令未执行'),
      )
    return deny(prefix + 'WINDOW_CLOSED 确认窗口不可用，本次操作未执行')
  }

  /** 当前权限模式；控制器未提供时按旧三模式语义处理。 */
  private currentMode(source: { permissionMode?: PermissionMode }): PermissionMode | undefined {
    return source.permissionMode ?? this.permissionController.getMode?.()
  }

  /** ADR 0062. Restricted task runs never inherit the interactive user's file grant. */
  hasFullLocalAccess(context: ToolExecutionContext): boolean {
    return hasFullLocalAccess(context, this.currentMode(context))
  }

  /** Remote transport owns the pending request/card; the same broker owns the decision. */
  planRemoteTool(request: RemoteToolAuthorizationInput): RemoteToolAuthorizationPlan {
    const production = productionCommandFor(request.toolName, request.params)
    if (production)
      return {
        behavior: this.currentMode(request) === 'full' ? 'deny' : 'confirm',
        reason: production.reason,
      }
    if (this.currentMode(request) === 'full') return { behavior: 'allow' }
    const androidDenial = androidAccessReason(request.toolName)
    if (androidDenial) return { behavior: 'deny', reason: androidDenial }
    const guard = remoteToolConfirmationReason(request)
    if (guard) return { behavior: 'confirm', reason: guard }
    const annotations = sdkToolAnnotations(
      request.toolName,
      deleteKillReasonFor(request.toolName, request.params),
    )
    // Remote tools cannot use the local loopback MCP exemption or trust an unknown name.
    if (!annotations)
      return { behavior: 'confirm', reason: '远程工具尚未登记安全分类，需要本次确认' }
    if (request.toolName === 'WebFetch') return { behavior: 'allow' }
    const plan = this.planConfirmation({
      permissionMode: request.permissionMode,
      toolName: request.toolName,
      params: request.params,
      annotations,
      executionPolicy: null,
      useRememberedDecision: false,
    })
    return plan.allowed
      ? { behavior: 'allow' }
      : { behavior: 'confirm', reason: plan.reason ?? '当前 Studio 权限模式要求确认此操作' }
  }

  /** The Host owns manual prompts. Never start a second local confirmation for them. */
  async authorizeRemoteTurn(input: RemoteTurnRequest): Promise<RemoteToolAuthorizationPlan> {
    const { operation, signal, messages, conversationId, runId } = input
    const { toolName, params, workspacePath } = operation
    const production = productionCommandFor(toolName, params)
    if (production)
      return {
        behavior: this.currentMode(input) === 'full' ? 'deny' : 'confirm',
        reason: production.reason,
      }
    if (this.currentMode(input) === 'full') return { behavior: 'allow' }
    const guard = remoteToolConfirmationReason({ toolName, params, workspacePath })
    if (guard) return { behavior: 'confirm', reason: guard }
    const deletion = deleteKillReasonFor(toolName, params)
    const risk =
      operation.toolName === 'Codex 文件修改'
        ? operation.riskLevel
        : deletion
          ? 'destructive'
          : 'write'
    const plan = this.planConfirmation({
      permissionMode: input.permissionMode,
      toolName,
      params,
      annotations: sdkToolAnnotations(toolName, deletion) ?? annotationsForRiskLevel(risk),
      executionPolicy:
        toolName === 'Codex 文件修改'
          ? this.classifiedPolicy(risk, deletion, undefined, input.permissionMode)
          : null,
      useRememberedDecision: false,
    })
    if (plan.allowed) return { behavior: 'allow' }
    if (this.currentMode(input) !== 'auto') return { behavior: 'confirm', reason: plan.reason }
    if (!messages.length || signal.aborted)
      return { behavior: 'deny', reason: '审核缺少本轮用户指令或已取消' }
    const decision = await this.confirm(
      {
        toolName,
        params,
        workspaceRoot: workspacePath,
        permissionMode: input.permissionMode,
        conversationId,
        runId,
        riskLevel: plan.riskLevel,
        guard: plan.guard,
        allowAlways: false,
        summary: [{ label: '操作', value: 'CodexHost · ' + toolName }],
      },
      true,
      false,
      signal,
      messages,
    )
    return { behavior: decision.behavior, reason: decision.reason ?? 'AI 审核通过' }
  }

  private readonly personalDecisions = new Map<string, Map<string, 'pending' | 'denied'>>()

  finishRun(conversationId: string, runId: string): void {
    this.personalDecisions.delete(JSON.stringify([conversationId, runId]))
    this.finishToolSessions(conversationId, runId)
  }

  clearPersonalDecisions(): void {
    this.personalDecisions.clear()
  }

  finishToolSessions(conversationId: string, runId: string): void {
    this.permissionController.reviews?.cancel(conversationId, runId)
    this.externalReads.delete(conversationId + '/' + runId)
  }

  cancelForRun(conversationId: string, runId: string): void {
    this.permissionController.reviews?.cancel(conversationId, runId)
    this.permissionController.cancelForRun?.(conversationId, runId)
  }

  async authorizeInternalTool(
    request: InternalToolAuthorizationRequest,
  ): Promise<ToolAuthorizationResult> {
    const boundary = await workspaceAccessDenial(
      request.context,
      request.toolName,
      request.params,
      request.annotations,
    )
    if (boundary) return { behavior: 'deny', reason: boundary }
    const denied = await sourceDenial(request)
    if (denied) return { behavior: 'deny', reason: denied }
    if (
      !canUseTool(
        { ...request.context, permissionMode: this.currentMode(request.context) },
        request.toolName,
      )
    )
      return { behavior: 'deny', reason: '该操作需要本轮完全访问' }
    if (!request.annotations) {
      return {
        behavior: 'deny',
        reason: `工具 ${request.toolName} 没有登记安全分类，已按未知工具拒绝`,
      }
    }

    // 短工作（ADR 0035）：只允许写任务的可写资源，任何权限模式都不能放宽。
    const workTaskDenial = workTaskDenialFor(
      request.context,
      request.toolName,
      request.params,
      request.annotations,
    )
    if (workTaskDenial) return { behavior: 'deny', reason: workTaskDenial }
    const ownerSession = isOwnerConversationId(request.context.conversationId)
    if (!ownerSession && OWNER_AFFAIR_TOOLS.some((name) => name === request.toolName))
      return { behavior: 'deny', reason: '仅负责 Bot 的项目主聊天可使用交办工具' }
    const ownerGate = ownerSession
      ? null
      : await this.ownerAffairGate(request.context, request.toolName, request.params)
    if (ownerGate) return ownerGate

    if (request.context.scheduledTaskPolicy) {
      if (!request.annotations.readOnlyHint || request.annotations.destructiveHint)
        return { behavior: 'deny', reason: '定时任务授权链只允许既有只读工具' }
      if (!ownerSession) return { behavior: 'allow' }
    }

    return this.authorizeLocal(request)
  }

  /**
   * ADR 0037: a command aimed at a production host needs the user, in every permission mode and
   * for every Agent. All other rules still apply after the user agrees.
   */
  private async authorizeLocal(
    request: InternalToolAuthorizationRequest,
    fallbackReason?: string,
  ): Promise<ToolAuthorizationResult> {
    const production = productionCommandFor(request.toolName, request.params)
    if (production) {
      if (this.currentMode(request.context) === 'full')
        return { behavior: 'deny', reason: production.reason + '，完全访问不代替本人确认，未执行' }
      const answer = await this.confirmProduction(request, production)
      return answer.behavior === 'allow'
        ? this.decideLocal({ ...request, approvedByUser: true }, fallbackReason)
        : answer
    }
    if (request.executionPolicy?.confirmEvenInFull && this.currentMode(request.context) === 'full')
      return {
        behavior: 'deny',
        reason: (request.executionPolicy.guard ?? '此操作需要本人确认') + '，未执行',
      }
    if (request.executionPolicy?.singleUse) {
      const { singleUse, confirmEvenInFull } = request.executionPolicy
      const { conversationId, agentRunId } = request.context
      if (!conversationId || !agentRunId || singleUse.signal.aborted)
        return { behavior: 'deny', reason: '本轮申请已失效' }
      if (
        request.executionPolicy.authorizationSatisfied &&
        request.executionPolicy.riskLevel !== 'destructive'
      ) {
        singleUse.grant('once')
        return { behavior: 'allow', confirmationGranted: true }
      }
      const key = JSON.stringify([conversationId, agentRunId])
      const decisions = this.personalDecisions.get(key) ?? new Map<string, 'pending' | 'denied'>()
      const previous = decisions.get(singleUse.target)
      if (previous)
        return {
          behavior: 'deny',
          reason:
            previous === 'pending'
              ? '同一目标已有待确认申请，请等待决定'
              : 'USER_DECLINED 用户已拒绝，本轮不要再次申请',
        }
      if (!confirmEvenInFull && this.hasFullLocalAccess(request.context)) {
        singleUse.grant('full')
        return { behavior: 'allow', confirmationGranted: true }
      }
      if (this.currentMode(request.context) === 'full')
        return { behavior: 'deny', reason: '本轮没有该目标的执行授权' }
      this.personalDecisions.set(key, decisions)
      decisions.set(singleUse.target, 'pending')
      try {
        const summary = await singleUse.describe()
        if (singleUse.signal.aborted) return { behavior: 'deny', reason: '申请已失效' }
        const answer = await this.confirmPersonalTool({
          ...request,
          context: { ...request.context, abortSignal: singleUse.signal },
          executionPolicy: { ...request.executionPolicy, summary },
        })
        if (answer.behavior === 'allow') singleUse.grant('once')
        else if (answer.reason?.startsWith('USER_DECLINED'))
          decisions.set(singleUse.target, 'denied')
        return answer
      } finally {
        if (decisions.get(singleUse.target) === 'pending') decisions.delete(singleUse.target)
        if (!decisions.size && this.personalDecisions.get(key) === decisions)
          this.personalDecisions.delete(key)
      }
    }
    if (request.executionPolicy?.confirmEvenInFull) {
      const answer = await this.confirmPersonalTool(request)
      return answer.behavior === 'allow'
        ? this.decideLocal({ ...request, approvedByUser: true }, fallbackReason)
        : answer
    }
    return this.decideLocal(request, fallbackReason)
  }

  private async confirmPersonalTool({
    context,
    toolName,
    params,
    executionPolicy,
  }: InternalToolAuthorizationRequest): Promise<ToolAuthorizationResult> {
    const deny = (reason: string): ToolAuthorizationResult => ({ behavior: 'deny', reason })
    if (context.conversationId?.startsWith('internal-ai-review-'))
      return deny('审核会话不可请求确认')
    const mode = this.currentMode(context)
    const input: ToolConfirmationInput = {
      permissionMode: context.permissionMode,
      conversationId: context.conversationId,
      runId: context.agentRunId ?? undefined,
      toolName,
      params,
      ...(context.trustedWorkspace?.kind === 'local'
        ? { workspaceRoot: context.trustedWorkspace.rootPath }
        : {}),
      riskLevel: executionPolicy?.riskLevel ?? 'destructive',
      summary: executionPolicy?.summary,
      reason: executionPolicy?.reason ?? '生产主机操作需要本人确认',
      guard: executionPolicy?.guard ?? executionPolicy?.reason,
      allowAlways: false,
      abortSignal: context.abortSignal,
    }
    const controller = this.permissionController
    const decision = controller.requestCommandDecision
      ? await controller.requestCommandDecision(input, context.abortSignal)
      : (await controller.requestConfirmation(input))
        ? 'approved'
        : 'denied'
    if (context.abortSignal?.aborted) return deny('RUN_CANCELLED 运行已取消，操作未执行')
    if (mode !== this.currentMode(context))
      return deny('MODE_CHANGED 权限模式已切换，本次操作未执行')
    if (decision === 'approved') return { behavior: 'allow', confirmationGranted: true }
    return deny(
      decision === 'denied'
        ? 'USER_DECLINED 用户已拒绝本次操作，本轮不要再次申请'
        : '本次操作没有得到本人确认，未执行',
    )
  }

  private async confirmProduction(
    { context, toolName, params }: InternalToolAuthorizationRequest,
    production: ProductionCommand,
  ): Promise<ToolAuthorizationResult> {
    const deny = (reason: string): ToolAuthorizationResult => ({ behavior: 'deny', reason })
    const command = String(params.command)
    if (context.conversationId?.startsWith('internal-ai-review-'))
      return deny('审核会话不可请求确认')
    if (command.length > 12_288 || containsCredentials(command))
      return deny('生产主机命令过长或含明文凭证，无法完整展示给用户确认，请拆分或移除后重试')
    const mode = this.currentMode(context)
    const input: ToolConfirmationInput = {
      permissionMode: context.permissionMode,
      conversationId: context.conversationId,
      runId: context.agentRunId ?? undefined,
      toolName,
      params,
      ...(context.trustedWorkspace?.kind === 'local'
        ? { workspaceRoot: context.trustedWorkspace.rootPath }
        : {}),
      riskLevel: 'destructive',
      summary: [
        { label: '生产主机', value: production.host },
        ...(command.match(/[\s\S]{1,1024}/g) ?? []).map((value, index) => ({
          label: index ? '续' : '命令',
          value,
          monospace: true,
        })),
      ],
      reason: production.reason,
      guard: production.reason,
      allowAlways: false,
      abortSignal: context.abortSignal,
    }
    const controller = this.permissionController
    const decision = controller.requestCommandDecision
      ? await controller.requestCommandDecision(input, context.abortSignal)
      : (await controller.requestConfirmation(input))
        ? 'approved'
        : 'denied'
    if (context.abortSignal?.aborted) return deny('RUN_CANCELLED 运行已取消，命令未执行')
    if (mode !== this.currentMode(context))
      return deny('MODE_CHANGED 权限模式已切换，本次操作未执行')
    if (decision === 'approved') return { behavior: 'allow', confirmationGranted: true }
    return deny(
      decision === 'denied'
        ? 'USER_DECLINED 本人拒绝了对生产主机的这条命令，不要重试'
        : '生产主机命令没有得到本人确认，未执行',
    )
  }

  private async decideLocal(
    request: InternalToolAuthorizationRequest,
    fallbackReason?: string,
  ): Promise<ToolAuthorizationResult> {
    const { context, toolName, params, annotations, executionPolicy } = request
    if (!annotations) return this.authorizeUnavailableTool(toolName)
    const plan = this.planConfirmation({
      permissionMode: context.permissionMode,
      toolName,
      params,
      annotations,
      executionPolicy,
      fallbackReason,
    })
    if (isOwnerConversationId(context.conversationId))
      return this.authorizeOwner(request, annotations, plan)
    if (this.hasFullLocalAccess(context) && !executionPolicy?.humanOnly)
      return { behavior: 'allow', confirmationGranted: true }
    const workspace = context.trustedWorkspace
    if (
      workspace?.kind === 'local' &&
      workspace.machineAccess?.automaticProject &&
      !executionPolicy?.humanOnly &&
      !executionPolicy?.userConfirmation &&
      this.currentMode(context) === 'auto'
    ) {
      const risk = await automaticAccessRisk(
        toolName,
        params,
        workspace.rootPath,
        workspace.machineAccess,
      )
      if (context.abortSignal?.aborted || this.currentMode(context) !== 'auto')
        return { behavior: 'deny', reason: '本轮已取消或权限已变更' }
      if (risk?.decision === 'deny') return { behavior: 'deny', reason: risk.reason }
      if (!request.approvedByUser && (risk || (!plan.allowed && toolName === 'Bash'))) {
        const reason = risk?.reason ?? plan.reason
        return this.confirmWorkspaceCommand(
          {
            permissionMode: context.permissionMode,
            conversationId: context.conversationId,
            runId: context.agentRunId ?? undefined,
            toolName,
            params,
            workspaceRoot: workspace.rootPath,
            machineAccess: true,
            riskLevel: risk?.decision === 'manual' ? 'destructive' : plan.riskLevel,
            reason,
            guard: reason,
            allowAlways: false,
          },
          context.abortSignal,
          risk?.decision === 'manual',
        )
      }
    }
    if (request.approvedByUser) return { behavior: 'allow', confirmationGranted: true }
    if (plan.allowed) return { behavior: 'allow' }
    const outcome = await this.confirm(
      {
        permissionMode: request.context.permissionMode,
        conversationId: request.context.conversationId,
        runId: request.context.agentRunId ?? undefined,
        toolName: request.toolName,
        params: request.params,
        summary: request.executionPolicy?.summary,
        ...(request.context.trustedWorkspace?.kind === 'local'
          ? {
              workspaceRoot: request.context.trustedWorkspace.rootPath,
              ...(request.context.trustedWorkspace.machineAccess ? { machineAccess: true } : {}),
            }
          : {}),
        riskLevel: plan.riskLevel,
        ...(plan.reason ? { reason: plan.reason } : {}),
        ...(plan.guard ? { guard: plan.guard } : {}),
        ...(plan.allowAlways === false ? { allowAlways: false } : {}),
      },
      undefined,
      executionPolicy?.humanOnly || executionPolicy?.userConfirmation,
      context.abortSignal,
      undefined,
      !!context.workspaceCommands && isWorkspaceCommand(toolName),
    )
    if (
      outcome.behavior === 'deny' &&
      (request.toolName === 'editor_move' || request.toolName === 'editor_mkdir')
    ) {
      console.info('[FileRelocation] confirmation', {
        conversationId: request.context.conversationId,
        agentRunId: request.context.agentRunId,
        toolName: request.toolName,
        confirmationRequired: true,
        confirmationOutcome: 'denied',
        movedCount: 0,
      })
    }
    return outcome
  }

  private async authorizeOwner(
    request: InternalToolAuthorizationRequest,
    annotations: ToolAnnotations,
    plan: ConfirmationPlan,
  ): Promise<ToolAuthorizationResult> {
    const { context, toolName, params, executionPolicy } = request
    const host = ownerWriteHost()
    if (!host?.authority) return { behavior: 'deny', reason: 'Bot 授权服务尚未就绪' }
    try {
      const fullLocal = this.hasFullLocalAccess(context)
      const authority = effectiveOwnerAuthority(await host.authority(context), fullLocal)
      const runKey = context.conversationId + '/' + context.agentRunId
      const read = !!annotations.readOnlyHint && !annotations.destructiveHint
      const memoryTool = OWNER_MEMORY_TOOLS.some((name) => name === toolName)
      const affairTool = OWNER_AFFAIR_TOOLS.some((name) => name === toolName)
      if (memoryTool && !(isOwnerMemoryConversation(context) && context.agentRunId))
        return { behavior: 'deny', reason: '只有主聊天和协调会话可以访问 Bot 记忆' }
      if (
        affairTool &&
        !(
          !authority.affairId &&
          !context.ownerExecutionId &&
          context.conversationId === 'owner-desk-' + authority.ownerId &&
          context.agentRunId &&
          authority.deskFiles &&
          deskPathAccess(authority.deskFiles, authority.cwd) === 'write'
        )
      )
        return { behavior: 'deny', reason: '仅负责 Bot 的项目主聊天可使用交办工具' }

      const afterExternalRead = () =>
        authority.confirmAfterExternalRead &&
        !authority.memoryOnly &&
        !read &&
        (context.ownerExternalInput || this.externalReads.has(runKey))
      // Memory and desk proposals still need adoption. A tainted run must also confirm
      // the individual tool call before a proposal can be written.
      if ((memoryTool || affairTool) && !afterExternalRead()) {
        if (read) this.externalReads.add(runKey)
        return { behavior: 'allow' }
      }
      const owner = await ownerToolPlan(authority, toolName, params, read)
      const mayReadExternal = read || owner.mayReadExternal || toolName.startsWith('browser_')
      const fileAccess =
        !read && toolName.startsWith('editor_')
          ? {
              editorAccess: {
                root: owner.editorRoot ?? authority.cwd,
                protectedPaths: authority.protected,
              },
            }
          : {}
      if (owner.deny) return { behavior: 'deny', reason: owner.deny }
      // ADR 0055: a full-access Bot (main chat and workers) ignores the Studio mode and the
      // deletion/script floors for commands. Confirmations a tool declares for its own
      // external effect (for example a site submission) still apply, as do the ADR 0041
      // hard floors handled above and in ownerToolPlan.
      const mode = this.currentMode(context)
      const command = toolName === 'Bash' || toolName === 'owner_command'
      const fullAccess = authority.level === 'full' && !authority.memoryOnly
      const workerAuto =
        fullAccess &&
        (fullLocal || ((command || !executionPolicy?.requireConfirmation) && !owner.confirm))
      const studioAsks = !fullAccess && mode === 'strict'
      const levelAsks =
        authority.level === 'ask' ||
        (authority.level === 'delegate' && !read) ||
        (authority.level === 'edits' && !read)
      const reason =
        (afterExternalRead() ? '本次运行已接触外来内容，后续写入和命令须逐项确认' : undefined) ??
        (fullLocal ? undefined : owner.confirm) ??
        (owner.interpreter && !fullAccess ? '本次会话运行脚本需要逐次确认' : undefined) ??
        (levelAsks ? 'Bot 权限级别要求你逐次确认' : undefined)
      if (executionPolicy?.humanOnly || studioAsks || (!plan.allowed && !workerAuto) || reason) {
        const tainted = !!afterExternalRead()
        const outcome = request.approvedByUser
          ? { behavior: 'allow' as const, reason: undefined }
          : await this.confirm(
              {
                permissionMode: context.permissionMode,
                conversationId: context.conversationId,
                runId: context.agentRunId ?? undefined,
                workspaceRoot: authority.cwd,
                toolName,
                params,
                riskLevel: plan.riskLevel,
                summary: executionPolicy?.summary,
                guard: reason ?? plan.guard,
                reason: reason ?? plan.reason,
                allowAlways: false,
              },
              fullAccess || (authority.level === 'delegate' && !studioAsks),
              !!executionPolicy?.humanOnly ||
                (!fullLocal && !!executionPolicy?.userConfirmation) ||
                tainted,
              context.abortSignal,
            )
        if (outcome.behavior === 'deny') return outcome
        const latest = effectiveOwnerAuthority(
          await host.authority(context),
          this.hasFullLocalAccess(context),
        )
        const check = await ownerToolPlan(latest, toolName, params, read)
        if (
          check.deny ||
          (!tainted && afterExternalRead()) ||
          check.confirm !== owner.confirm ||
          latest.level !== authority.level ||
          latest.confirmAfterExternalRead !== authority.confirmAfterExternalRead ||
          latest.ownerId !== authority.ownerId ||
          latest.cwd !== authority.cwd ||
          check.editorRoot !== owner.editorRoot
        )
          return {
            behavior: 'deny',
            reason: check.deny ?? '等待确认期间 Bot 的授权已变化，请重新操作',
          }
        if (mayReadExternal) this.externalReads.add(runKey)
        return {
          behavior: 'allow',
          confirmationGranted: true,
          ...fileAccess,
        }
      }
      if (!read && authority.level === 'full') {
        const evidence =
          authority.externalEvidence || context.ownerExternalInput || this.externalReads.has(runKey)
            ? '已传入资料或允许读取'
            : '未发现已登记的外来资料'
        const text =
          'owner:' +
          authority.ownerId +
          ' · full · ' +
          (owner.summary ?? toolName) +
          ' · 完全访问自动执行 · 外来内容：' +
          evidence
        if (!host.audit) throw Error('缺少自动放行审计')
        await host.audit(authority, text)
      }
      if (mayReadExternal) this.externalReads.add(runKey)
      return {
        behavior: 'allow',
        ...fileAccess,
        ...(fullLocal ? { confirmationGranted: true } : {}),
      }
    } catch (error) {
      return {
        behavior: 'deny',
        reason: error instanceof Error ? error.message : '无法读取当前 Bot 授权',
      }
    }
  }

  authorizeUnavailableTool(toolName: string): ToolAuthorizationResult {
    const androidDenial = androidAccessReason(toolName)
    if (androidDenial) return { behavior: 'deny', reason: androidDenial }
    return {
      behavior: 'deny',
      reason: `工具 ${toolName} 未登记安全分类，已按未知工具拒绝`,
    }
  }

  private classifiedPolicy(
    riskLevel: ClassifiedToolAuthorizationRequest['riskLevel'],
    deleteKillReason: string | null,
    reason?: string,
    permissionMode?: PermissionMode,
  ): ToolExecutionPolicy {
    const mode = permissionMode ?? this.permissionController.getMode?.()
    return {
      riskLevel,
      requireConfirmation:
        mode !== 'auto' || riskLevel === 'destructive' || deleteKillReason !== null,
      allowAlways: false,
      ...(reason ? { reason } : {}),
      guard: deleteKillReason ?? '工具风险分类：' + riskLevel,
    }
  }

  authorizeClassifiedTool(
    request: ClassifiedToolAuthorizationRequest,
  ): Promise<ToolAuthorizationResult> {
    const { toolName, params, context, riskLevel, reason } = request
    return this.authorizeNativeWrite(request, () =>
      this.authorizeInternalTool({
        toolName,
        params,
        context,
        annotations: annotationsForRiskLevel(riskLevel),
        executionPolicy: this.classifiedPolicy(
          riskLevel,
          deleteKillReasonFor(toolName, params),
          reason,
          context.permissionMode,
        ),
      }),
    )
  }

  authorizeSdkTool(request: SdkToolAuthorizationRequest): Promise<ToolAuthorizationResult> {
    return this.authorizeNativeWrite(request, () => this.sdkDecision(request))
  }

  private sdkDecision(request: SdkToolAuthorizationRequest): Promise<ToolAuthorizationResult> {
    if (!request.authorizationId || request.context.workspaceAccess)
      return this.evaluateSdkTool(request)
    const now = Date.now()
    this.pruneSdkAuthorizations(now)
    const cacheKey = [
      request.context.conversationId ?? '',
      request.context.agentRunId ?? '',
      this.currentMode(request.context) ?? '',
      request.toolName,
      request.authorizationId,
      request.context.nativeMcp ? 'native-mcp' : '',
      ...(isOwnerConversationId(request.context.conversationId) ||
      (request.context.trustedWorkspace?.kind === 'local' &&
        request.context.trustedWorkspace.machineAccess?.automaticProject) ||
      request.toolName.startsWith('mcp__')
        ? [createHash('sha256').update(JSON.stringify(request.params)).digest('hex')]
        : []),
    ].join('\u0000')
    const cached = this.sdkAuthorizations.get(cacheKey)
    if (cached && cached.expiresAt > now) return cached.decision

    const decision = this.evaluateSdkTool(request)
    this.sdkAuthorizations.set(cacheKey, { decision, expiresAt: now + 2 * 60 * 1000 })
    return decision
  }

  private async evaluateSdkTool(
    request: SdkToolAuthorizationRequest,
  ): Promise<ToolAuthorizationResult> {
    const denied = await sourceDenial(request)
    if (denied) return { behavior: 'deny', reason: denied }
    const name = request.toolName.replace(/^mcp__cclink_studio__/, '')
    if (
      !canUseTool({ ...request.context, permissionMode: this.currentMode(request.context) }, name)
    )
      return {
        behavior: 'deny',
        reason: androidAccessReason(request.toolName) ?? '该操作需要本轮完全访问',
      }

    // Internal MCP is classified by its registered annotations in authorizeInternalTool.
    if (!request.toolName.startsWith('mcp__cclink_studio__')) {
      const reason = await workspaceAccessDenial(
        request.context,
        request.toolName,
        request.params,
        sdkToolAnnotations(request.toolName, null),
      )
      if (reason) return { behavior: 'deny', reason }
    }
    const workTaskDenial = workTaskDenialFor(request.context, request.toolName, request.params)
    if (workTaskDenial) return { behavior: 'deny', reason: workTaskDenial }
    const ownerSession = isOwnerConversationId(request.context.conversationId)
    if (!ownerSession && OWNER_AFFAIR_TOOLS.some((name) => name === request.toolName))
      return { behavior: 'deny', reason: '仅负责 Bot 的项目主聊天可使用交办工具' }
    const ownerGate = ownerSession
      ? null
      : await this.ownerAffairGate(request.context, request.toolName, request.params)
    if (ownerGate) return ownerGate

    if (request.toolName.startsWith('mcp__cclink_studio__')) {
      // A CLI server called cclink_studio__other must not masquerade as our transport.
      if (
        request.context.nativeMcp &&
        request.toolName.slice('mcp__cclink_studio__'.length).includes('__')
      )
        return { behavior: 'deny', reason: '外部 MCP 名称与 Studio 保留名称冲突' }
      // Studio 内部 MCP 在 loopback ToolHost 执行前再次经过 authorizeInternalTool。
      return { behavior: 'allow' }
    }
    if (request.toolName.startsWith('mcp__')) {
      const { context, toolName, params } = request
      if (
        !context.nativeMcp ||
        !context.conversationId ||
        !context.agentRunId ||
        ownerSession ||
        (context.trustedWorkspace?.kind !== 'local' &&
          context.trustedWorkspace?.kind !== 'global') ||
        toolName.length > 200 ||
        !/^mcp__[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+$/.test(toolName)
      )
        return { behavior: 'deny', reason: '本轮未授权此外部 MCP 工具' }
      return this.confirm(
        {
          permissionMode: context.permissionMode,
          conversationId: context.conversationId,
          runId: context.agentRunId,
          toolName,
          params,
          riskLevel: 'destructive',
          abortSignal: context.abortSignal,
          guard: '本机外部 MCP，可能访问文件或外部服务，仅授权本次调用',
          allowAlways: false,
        },
        undefined,
        false,
        context.abortSignal,
      )
    }

    // 内置 WebFetch 只读抓取在所有权限模式下直接放行，不按 URL 逐次确认。
    // 仅匹配 SDK 精确工具名；同名外部 MCP 仍需单独授权。
    if (request.toolName === 'WebFetch' && !ownerSession) {
      const workspace = request.context.trustedWorkspace
      if (workspace?.kind === 'local' && workspace.machineAccess?.automaticProject) {
        const risk = await automaticAccessRisk(
          request.toolName,
          request.params,
          workspace.rootPath,
          workspace.machineAccess,
        )
        if (risk) return { behavior: 'deny', reason: risk.reason }
      }
      return { behavior: 'allow' }
    }

    // Bash 按命令内容判定删除/终止类（ADR 0020）：命中才映射为 destructive 注解。
    const deleteKillReason = deleteKillReasonFor(request.toolName, request.params)
    const annotations = sdkToolAnnotations(request.toolName, deleteKillReason)
    if (!annotations) {
      return {
        behavior: 'deny',
        reason: `SDK 工具 ${request.toolName} 没有登记安全分类，已默认拒绝`,
      }
    }
    return this.authorizeLocal({ ...request, annotations, executionPolicy: null }, request.reason)
  }

  /**
   * 先提示暂停（ADR 0039）：普通会话要改 Owner 正在推进的事务里的文件时，先问用户是否暂停该
   * Owner。同意则暂停（停掉在跑的执行）后继续走常规授权；拒绝则本次写入被拒。
   */
  private async ownerAffairGate(
    context: ToolExecutionContext,
    toolName: string,
    params: Record<string, unknown>,
  ): Promise<ToolAuthorizationResult | null> {
    const affairs = await ownerAffairConflicts(context, toolName, params)
    for (const affair of affairs) {
      const outcome = await this.confirm(
        {
          permissionMode: context.permissionMode,
          conversationId: context.conversationId,
          runId: context.agentRunId ?? undefined,
          toolName,
          params,
          riskLevel: 'write',
          reason: `${affair.ownerName} 正在处理「${affair.title}」。暂停它，再让这段会话修改？`,
          workspaceRoot:
            context.trustedWorkspace?.kind === 'local'
              ? context.trustedWorkspace.rootPath
              : undefined,
          guard: `需先暂停正在处理此目标的 Bot：${affair.title}`,
          allowAlways: false,
        },
        undefined,
        false,
        context.abortSignal,
      )
      if (outcome.behavior === 'deny' && outcome.reason?.startsWith('AI')) return outcome
      if (outcome.behavior === 'deny')
        return {
          behavior: 'deny',
          reason: `${affair.ownerName} 正在处理「${affair.title}」，没有暂停，所以没有修改。可以在事务页先暂停它。`,
        }
      await pauseOwnerAffair(affair.id, {
        conversationId: context.conversationId ?? '',
        paths: affair.paths,
      })
    }
    return null
  }

  /**
   * 统一确认决策（ADR 0020）。
   *
   * - 删除/终止类先建立确认计划，完全访问由 authorizeLocal 统一放行。其他档不可「始终允许」、
   *   不可被任务预授权（authorizationSatisfied）豁免。
   */
  private planConfirmation(input: {
    permissionMode?: PermissionMode
    toolName: string
    params: Record<string, unknown>
    annotations: ToolAnnotations
    executionPolicy: ToolExecutionPolicy | null | undefined
    fallbackReason?: string
    useRememberedDecision?: boolean
  }): ConfirmationPlan {
    const deleteKillReason = deleteKillReasonFor(input.toolName, input.params)
    const riskLevel = input.executionPolicy?.riskLevel ?? riskLevelFor(input.annotations)

    const destructiveFloor = deleteKillReason !== null || riskLevel === 'destructive'
    if (input.executionPolicy?.humanOnly)
      return { allowed: false, riskLevel, reason: input.executionPolicy.reason, allowAlways: false }
    if (input.executionPolicy?.authorizationSatisfied === true && !destructiveFloor) {
      return { allowed: true, riskLevel }
    }

    const mandatoryConfirmation =
      destructiveFloor || input.executionPolicy?.requireConfirmation === true
    const modeConfirmation = this.permissionController.needsConfirmation(
      input.toolName,
      input.annotations,
      {
        permissionMode: input.permissionMode,
        useRememberedDecision: input.useRememberedDecision,
      },
    )
    if (!mandatoryConfirmation && !modeConfirmation) {
      return { allowed: true, riskLevel }
    }

    return {
      allowed: false,
      riskLevel: deleteKillReason ? 'destructive' : riskLevel,
      ...((deleteKillReason ?? input.executionPolicy?.reason ?? input.fallbackReason)
        ? {
            reason: deleteKillReason ?? input.executionPolicy?.reason ?? input.fallbackReason,
          }
        : {}),
      guard: deleteKillReason ?? input.executionPolicy?.guard ?? input.executionPolicy?.reason,
      ...(mandatoryConfirmation || input.executionPolicy?.allowAlways === false
        ? { allowAlways: false as const }
        : {}),
    }
  }

  private pruneSdkAuthorizations(now: number): void {
    for (const [key, entry] of this.sdkAuthorizations) {
      if (entry.expiresAt <= now) this.sdkAuthorizations.delete(key)
    }
    while (this.sdkAuthorizations.size >= 2048) {
      const oldest = this.sdkAuthorizations.keys().next().value
      if (oldest === undefined) break
      this.sdkAuthorizations.delete(oldest)
    }
  }
}

function androidAccessReason(toolName: string): string | null {
  if (directToolTarget(toolName) !== 'device') return null
  return 'Android shell 需要本轮完全访问和已连接的自有设备'
}

function sdkToolAnnotations(
  toolName: string,
  deleteKillReason: string | null,
): ToolAnnotations | null {
  if (SDK_READ_TOOLS.has(toolName)) return { readOnlyHint: true, destructiveHint: false }
  if (SDK_WRITE_TOOLS.has(toolName)) return { readOnlyHint: false, destructiveHint: false }
  if (SDK_COMMAND_TOOLS.has(toolName)) {
    // Bash 的风险等级取决于命令内容：删除/终止类 → destructive，否则 write。
    return { readOnlyHint: false, destructiveHint: deleteKillReason !== null }
  }
  if (SDK_DESTRUCTIVE_TOOLS.has(toolName)) {
    return { readOnlyHint: false, destructiveHint: true }
  }
  return null
}

function riskLevelFor(annotations: ToolAnnotations): 'read' | 'write' | 'destructive' {
  if (annotations.destructiveHint) return 'destructive'
  if (annotations.readOnlyHint) return 'read'
  return 'write'
}

function annotationsForRiskLevel(riskLevel: 'read' | 'write' | 'destructive'): ToolAnnotations {
  return {
    readOnlyHint: riskLevel === 'read',
    destructiveHint: riskLevel === 'destructive',
  }
}
