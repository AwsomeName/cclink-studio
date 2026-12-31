import { unwrapRemoteIpcErrorMessage } from '../../shared/agent-error'
/**
 * Agent IPC 处理器
 *
 * 管理所有 agent 相关的 IPC 通道：
 * - Claude Code CLI 后端通信（sendMessage / abort / stream 事件）
 * - 旧 Playwright 兼容入口（无项目归属，保留协议但禁用执行）
 */

import type { MachineAccessGrant } from '../agent-core/tools/types'
import { ClaudeRuntimeUnavailableError } from '../agent-core/backends/claude-runtime-unavailable-error'
import type { IpcMainInvokeEvent } from 'electron'
import type { RestartResume, ResumeAttempt } from '../session-delegation/restart-resume'
import { localOwnership } from '../session-delegation/local'
import type { AgentBridge } from '../agent/agent-bridge'
import { AgentMessageImageStore } from '../agent/agent-message-image-store'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import type { BuiltinAgentSkillRegistry } from '../agent/agent-skill-registry'
import { listBuiltinAgentSkills } from '../agent/agent-skill-registry'
import type { PermissionManager } from '../mcp/permission'
import type { SettingsService } from '../settings/settings-service'
import type { McpClientManager } from '../mcp/client-manager'
import { McpDirectory } from '../mcp/directory'
import type {
  AgentCapabilityStatus,
  AgentConversationContinuity,
  AgentSendMessageInput,
  AgentSendMessagePayload,
  AgentToolModuleStatus,
} from '../../shared/ipc/agent'
import type { WorkspaceRef } from '../../shared/workspace-ref'
import { workspaceRefKey } from '../../shared/workspace-ref'
import type { WorkspaceStateResolveResult } from '../../shared/ipc/workspace-state'
import type { ActiveLocalWorkspaceSnapshot } from '../../shared/ipc/workspace-state'
import { registerTrustedIpcContract, type TrustedRendererGuard } from './trusted-renderer-guard'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import {
  agentIpcContracts as agentIpc,
  agentMcpIpcContracts as agentMcpIpc,
} from '../../shared/ipc/agent-contract'

interface AgentIpcDeps {
  resumptions?: RestartResume
  onConversationClosed?: (id: string) => void
  messageImageRoot?: string
  readTransientMessageImage?: (conversationId: string, assetId: string) => string | null | undefined
  trustedRendererGuard: TrustedRendererGuard
  getAgentBridge: () => AgentBridge | null
  getAgentRuntimeStateStore?: () => AgentRuntimeStateStore | null
  getAgentSkillRegistry?: () => BuiltinAgentSkillRegistry | null
  permissionManager: PermissionManager
  resolveSessionView?: (
    response: import('../../shared/ipc/agent-session-view').SessionViewResponse,
  ) => void
  resolveSessionList?: (
    response: import('../../shared/ipc/agent-session-view').SessionListResponse,
  ) => void
  resolveOpenSession?: (
    response: import('../../shared/ipc/agent-session-open').AgentOpenSessionResult,
  ) => void
  /** 用于把权限模式写入持久设置；缺失时 agent:setPermissionMode 只改运行时。 */
  getSettingsService?: () => SettingsService | null
  getMcpClientMgr: () => McpClientManager | null
  getCapabilities?: () => AgentCapabilityStatus[]
  getToolModules?: () => AgentToolModuleStatus[]
  getActiveLocalWorkspace: () => ActiveLocalWorkspaceSnapshot
  /** ADR 0060: decides whether this user message may use the whole machine. */
  issueMachineAccess?: (
    conversationId: string,
    workspace: WorkspaceRef,
  ) => Promise<MachineAccessGrant | undefined>
  resolveLocalWorkspace: (workspacePath: string) => Promise<WorkspaceStateResolveResult>
  setToolModuleEnabled?: (
    moduleId: string,
    enabled: boolean,
  ) => Promise<{
    success: boolean
    error?: string
  }>
}

function normalizeSendMessageInput(input: AgentSendMessageInput): AgentSendMessagePayload {
  if (typeof input === 'string') return { message: input }
  return {
    message: input.message,
    delegationResume: input.delegationResume,
    resendOf: input.resendOf,
    toolAccess: input.toolAccess,
    runtimeBinding: input.runtimeBinding,
    ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
    runId: typeof input.runId === 'string' && input.runId.trim() ? input.runId.trim() : undefined,
    resources: Array.isArray(input.resources) ? input.resources : undefined,
    skills: Array.isArray(input.skills) ? input.skills : undefined,
    images: Array.isArray(input.images) ? input.images : undefined,
    sessionId:
      input.sessionId === null || typeof input.sessionId === 'string' ? input.sessionId : undefined,
    sessionCompatibilityFingerprint:
      input.sessionCompatibilityFingerprint === null ||
      typeof input.sessionCompatibilityFingerprint === 'string'
        ? input.sessionCompatibilityFingerprint
        : undefined,
    configuration: input.configuration,
    workspaceRef: input.workspaceRef,
    continuity: normalizeContinuity(input.continuity),
    reviewContext: input.reviewContext,
  }
}

function normalizeContinuity(value: unknown): AgentConversationContinuity | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as {
    earlierText?: unknown
    recentMessages?: unknown
    tasks?: unknown
  }
  const recentMessages = Array.isArray(candidate.recentMessages)
    ? candidate.recentMessages.slice(-10).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const message = entry as { role?: unknown; text?: unknown }
        if (
          (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'system') ||
          typeof message.text !== 'string' ||
          !message.text.trim()
        ) {
          return []
        }
        return [
          {
            role: message.role,
            text: message.text.trim().slice(0, 1200),
          } as AgentConversationContinuity['recentMessages'][number],
        ]
      })
    : []
  const tasks = Array.isArray(candidate.tasks)
    ? candidate.tasks.slice(0, 12).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const task = entry as { content?: unknown; status?: unknown }
        if (
          typeof task.content !== 'string' ||
          !task.content.trim() ||
          (task.status !== 'pending' &&
            task.status !== 'in_progress' &&
            task.status !== 'completed')
        ) {
          return []
        }
        return [
          {
            content: task.content.trim().slice(0, 300),
            status: task.status,
          } as AgentConversationContinuity['tasks'][number],
        ]
      })
    : []
  const earlierText =
    typeof candidate.earlierText === 'string' ? candidate.earlierText.trim().slice(0, 12000) : ''
  return recentMessages.length > 0 || tasks.length > 0
    ? { recentMessages, tasks, ...(earlierText ? { earlierText } : {}) }
    : undefined
}

async function bindTrustedConversationWorkspace(
  deps: Pick<
    AgentIpcDeps,
    'getActiveLocalWorkspace' | 'resolveLocalWorkspace' | 'getAgentRuntimeStateStore'
  >,
  bindings: Map<string, WorkspaceRef>,
  conversationId: string,
  requested: WorkspaceRef | undefined,
  deferLocalBinding = false,
): Promise<WorkspaceRef> {
  if (conversationId.startsWith('owner-')) throw Error('旧版 Bot 会话已停用')
  const existing = bindings.get(conversationId)
  if (requested?.kind === 'remote') {
    throw new Error('远程工作区不能绑定到本地 Agent 会话')
  }
  if (requested?.kind === 'global') {
    if (existing?.kind === 'local') throw new Error('当前 Agent 会话已绑定其他本地工作空间')
    const globalRef = { kind: 'global' } as const
    bindings.set(conversationId, globalRef)
    return globalRef
  }
  if (!requested && existing?.kind === 'global') return existing

  const requestedPath = requested?.kind === 'local' ? requested.path : null
  const existingPath = existing?.kind === 'local' ? existing.path : null
  const activeAtStart = deps.getActiveLocalWorkspace()
  const currentPath = activeAtStart.workspacePath?.trim() ?? ''
  const candidatePath = requestedPath ?? existingPath ?? currentPath
  if (!candidatePath && !requested && !existing) {
    const globalRef = { kind: 'global' } as const
    bindings.set(conversationId, globalRef)
    return globalRef
  }
  if (!candidatePath || !currentPath) {
    throw new Error('当前 Agent 会话没有可验证的本地工作空间')
  }

  const [candidate, current] = await Promise.all([
    deps.resolveLocalWorkspace(candidatePath),
    deps.resolveLocalWorkspace(currentPath),
  ])
  if (!candidate.valid || !candidate.workspacePath || !current.valid || !current.workspacePath) {
    throw new Error('当前 Agent 工作空间不可用')
  }
  if (candidate.workspacePath !== current.workspacePath) {
    throw new Error('Agent 请求的工作空间与主进程当前工作空间不一致')
  }
  const activeAtCommit = deps.getActiveLocalWorkspace()
  if (
    activeAtCommit.generation !== activeAtStart.generation ||
    activeAtCommit.workspacePath !== current.workspacePath
  ) {
    throw new Error('Agent 绑定期间工作空间已发生变化，请重试')
  }

  const committedBinding = bindings.get(conversationId)
  const committedPath = committedBinding?.kind === 'local' ? committedBinding.path : null
  if (committedPath) {
    const bound = await deps.resolveLocalWorkspace(committedPath)
    // The project was renamed while Studio was running and its ownership has already followed.
    const state = bound.valid ? null : deps.getAgentRuntimeStateStore?.()
    const relocated = !!state && localOwnership(state, conversationId, candidate.workspacePath)
    if (!relocated && bound.workspacePath !== candidate.workspacePath) {
      throw new Error('当前 Agent 会话已绑定其他本地工作空间')
    }
  } else if (committedBinding) {
    throw new Error('当前 Agent 会话已绑定全局上下文，不能切换为本地工作空间')
  }

  const trusted = { kind: 'local' as const, path: candidate.workspacePath }
  if (!deferLocalBinding) bindings.set(conversationId, trusted)
  return trusted
}

/**
 * 注册所有 Agent 相关 IPC 处理器
 */
export function registerAgentIpc(deps: AgentIpcDeps): void {
  const messageImages = deps.messageImageRoot
    ? new AgentMessageImageStore(deps.messageImageRoot)
    : null
  const conversationWorkspaceBindings = new Map<string, WorkspaceRef>()
  const handle = <Args extends unknown[], Result>(
    contract: IpcInvokeContract<Args, Result>,
    handler: (
      event: IpcMainInvokeEvent,
      ...args: NoInfer<Args>
    ) => NoInfer<Result> | Promise<NoInfer<Result>>,
  ): void => registerTrustedIpcContract(contract, deps.trustedRendererGuard, handler)
  const requireAgentBridge = (): AgentBridge | null => deps.getAgentBridge()
  const requireMcpClientMgr = (): McpClientManager | null => deps.getMcpClientMgr()
  const permissionManager = deps.permissionManager
  handle(agentIpc.selectRuntime, async () => {
    const bridge = requireAgentBridge()
    if (!bridge) throw Error('Agent 服务未就绪')
    return (await bridge.selectAgentForNewSession()).binding
  })

  handle(agentIpc.saveMessageImages, async (_event, conversationId, images) => {
    try {
      if (!messageImages) return { success: false as const, error: '图片附件存储不可用' }
      return { success: true as const, assets: await messageImages.save(conversationId, images) }
    } catch {
      return {
        success: false as const,
        error: '图片附件保存失败，当前会话仍可预览，重启后可能无法恢复',
      }
    }
  })
  handle(agentIpc.readMessageImage, async (_event, conversationId, assetId) => {
    try {
      const transient = deps.readTransientMessageImage?.(conversationId, assetId)
      if (transient === null) return { success: false as const, error: '远端图片不可用' }
      if (transient) return { success: true as const, dataUrl: transient }
      if (!messageImages) return { success: false as const, error: '图片附件存储不可用' }
      return { success: true as const, dataUrl: await messageImages.read(conversationId, assetId) }
    } catch {
      return { success: false as const, error: '图片附件不可用或已损坏' }
    }
  })

  // ─── AI 后端通信 ─────────────────────────────────

  function resumeScope(id: string) {
    const { workspacePath: path, generation } = deps.getActiveLocalWorkspace()
    if (!path) throw Error('请返回会话所属项目')
    const checkBinding = () => {
      const binding = conversationWorkspaceBindings.get(id)
      if (binding && (binding.kind !== 'local' || binding.path !== path))
        throw Error('请返回会话所属项目')
    }
    checkBinding()
    return {
      id,
      path,
      check: () => {
        checkBinding()
        const current = deps.getActiveLocalWorkspace()
        if (current.workspacePath !== path || current.generation !== generation)
          throw Error('项目已切换，请重新核对')
      },
    }
  }
  handle(agentIpc.getInterruptedDelegations, (_event, id) => {
    if (!deps.resumptions) throw Error('委派服务尚未就绪')
    return deps.resumptions.query(resumeScope(id))
  })
  handle(agentIpc.dismissInterruptedDelegations, (_event, id, ids) => {
    if (!deps.resumptions) throw Error('委派服务尚未就绪')
    return deps.resumptions.dismiss(resumeScope(id), ids)
  })

  // 发送用户消息给 Claude Agent SDK 后端
  handle(agentIpc.sendMessage, async (_event, ...args) => {
    const agentBridge = requireAgentBridge()
    if (!agentBridge)
      return {
        success: false,
        error: deps.getAgentRuntimeStateStore?.()?.recoveryError ?? 'Agent 后端未就绪',
      }
    const conversationId = args.length === 2 ? args[0] : undefined
    const input = args.length === 2 ? args[1] : args[0]
    const payload = normalizeSendMessageInput(input)
    if (payload.workspaceRef?.kind === 'remote') {
      return {
        success: false,
        error: '远程工作区不能交给本地 Agent IPC 执行；请从该项目的远程会话面板发送。',
      }
    }
    const resume = payload.delegationResume
    if (
      resume &&
      (!conversationId ||
        !payload.runId ||
        !deps.resumptions ||
        payload.workspaceRef?.kind !== 'local' ||
        payload.resendOf ||
        payload.reviewContext ||
        payload.toolAccess ||
        payload.skills?.length ||
        payload.resources?.length ||
        payload.images?.length)
    )
      return { success: false, error: '续接仅接受普通本地会话和委派记录编号' }
    const noTools = payload.toolAccess === 'none'
    if (
      noTools &&
      (!payload.runtimeBinding ||
        (payload.runtimeBinding.kind === 'acp' &&
          payload.runtimeBinding.implementationId !== 'agy') ||
        payload.resources?.length ||
        payload.images?.length ||
        payload.skills?.length)
    ) {
      return {
        success: false,
        error: '纯文本回合需要 Claude Code、Codex 或 Antigravity（agy），并且只能携带文本。',
      }
    }
    const resolvedConversationId =
      typeof conversationId === 'string' ? conversationId : 'agent-default'
    const resources = payload.resources
    let trustedWorkspaceRef: WorkspaceRef
    try {
      trustedWorkspaceRef = await bindTrustedConversationWorkspace(
        deps,
        conversationWorkspaceBindings,
        resolvedConversationId,
        payload.workspaceRef,
        !!resume,
      )
      const stale = resources?.filter((r) => r.kind === 'owner-affair')
      if (stale?.length)
        return {
          success: false,
          error: '旧版交办引用已停用，请移除后重试',
          invalidAffairIds: stale.map((r) => r.ref.affairId!),
        }
    } catch (error) {
      return {
        success: false,
        error: unwrapRemoteIpcErrorMessage(error),
      }
    }
    if (payload.images?.length) {
      console.info(`[AgentIPC] 图片附件已接收: ${formatImageAttachmentDiagnostics(payload.images)}`)
    }
    const submit = async (message: string, resumeAttempt?: ResumeAttempt) => {
      if (resumeAttempt) {
        // Only bind after verifying the parent and claiming its exact records.
        resumeAttempt.check()
        conversationWorkspaceBindings.set(resolvedConversationId, trustedWorkspaceRef)
      }
      const machineAccess = noTools
        ? undefined
        : await deps.issueMachineAccess?.(resolvedConversationId, trustedWorkspaceRef)
      return agentBridge.sendMessage(
        message,
        typeof conversationId === 'string' ? conversationId : undefined,
        {
          ...(noTools ? { allowedTools: [], disableBuiltinTools: true } : {}),
          ...(trustedWorkspaceRef.kind === 'local' || trustedWorkspaceRef.kind === 'global'
            ? { interactiveLocalMessage: true }
            : {}),
          ...(resumeAttempt ? { resumeAttempt } : {}),
          resendOf: payload.resendOf,
          callerHandlesFailure: true,
          runId: payload.runId,
          runtimeBinding: payload.runtimeBinding,
          ...(payload.modelId !== undefined ? { modelId: payload.modelId } : {}),
          resources,
          skills: payload.skills,
          images: payload.images,
          sessionId: payload.sessionId,
          sessionCompatibilityFingerprint: payload.sessionCompatibilityFingerprint,
          configuration: payload.configuration,
          workspaceRef: trustedWorkspaceRef,
          continuity: resumeAttempt ? undefined : payload.continuity,
          ...(payload.reviewContext ? { reviewContext: payload.reviewContext } : {}),
          ...(machineAccess ? { machineAccess } : {}),
        },
      )
    }
    let configurationReceipt: Awaited<ReturnType<typeof agentBridge.sendMessage>>
    try {
      if (resume && deps.resumptions && payload.runId) {
        const scope = resumeScope(resolvedConversationId)
        if (trustedWorkspaceRef.kind !== 'local' || trustedWorkspaceRef.path !== scope.path)
          throw Error('续接项目已变化')
        const result = await deps.resumptions.send(scope, payload.runId, resume, submit)
        return { ...result, resumeOperationId: resume.operationId }
      }
      configurationReceipt = await submit(payload.message)
    } catch (error) {
      return {
        success: false,
        error: unwrapRemoteIpcErrorMessage(error),
        ...(error instanceof ClaudeRuntimeUnavailableError ? { runtimeErrorCode: error.code } : {}),
      }
    }
    return { success: true, configurationReceipt }
  })

  // 中止当前 AI 响应
  handle(agentIpc.abort, async (_event, ...args) => {
    const [conversationId, runId] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return { accepted: false, run: null, error: 'Agent 后端未就绪' }
    return agentBridge.abort(conversationId, runId)
  })

  // 获取 AI 后端状态
  handle(agentIpc.supplement, async (_event, conversationId, input) => {
    const bridge = requireAgentBridge()
    if (!bridge) return { status: 'rejected' as const, error: 'Agent 后端未就绪' }
    return bridge.supplement(conversationId, input)
  })

  // 获取 AI 后端状态
  handle(agentIpc.getStatus, (_event, ...args) => {
    const [conversationId] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) {
      return {
        ...(conversationId
          ? deps.getAgentRuntimeStateStore?.()?.contextProjection(conversationId)
          : {}),
        connected: false,
        busy: false,
        sessionId: null,
        sessionCompatibilityFingerprint: null,
        runtimeProvenance: null,
        ready: false,
      }
    }
    return agentBridge.getStatus(conversationId)
  })

  handle(agentIpc.getRunStatus, (_event, conversationId, runId) => {
    const agentBridge = requireAgentBridge()
    return (
      agentBridge?.getRunStatus(conversationId, runId) ??
      deps.getAgentRuntimeStateStore?.()?.getRun(conversationId, runId) ??
      null
    )
  })

  handle(agentIpc.installSkill, (_event, skillId) => {
    const registry = deps.getAgentSkillRegistry?.()
    if (!registry) throw Error('Skill 注册表未就绪')
    return registry.install(skillId)
  })
  handle(agentIpc.listSkills, () => {
    const agentBridge = requireAgentBridge()
    return (
      agentBridge?.listSkills() ??
      deps.getAgentSkillRegistry?.()?.list() ??
      listBuiltinAgentSkills()
    )
  })

  handle(agentIpc.listCommands, async (_event, ...args) => {
    const [conversationId] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return []
    return agentBridge.listCommands(conversationId)
  })

  handle(agentIpc.listModels, async (_event, ...args) => {
    const [runtimeKey, options] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) {
      return {
        runtimeKey,
        status: 'unavailable' as const,
        models: [],
        error: 'Agent 后端未就绪',
        fetchedAt: Date.now(),
      }
    }
    return agentBridge.listModels(runtimeKey, options)
  })

  handle(agentIpc.getContextUsage, async (_event, ...args) => {
    const [conversationId] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return null
    return agentBridge.getContextUsage(conversationId)
  })

  handle(agentIpc.compactConversation, async (_event, conversationId, input) => {
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return { success: false, error: 'Agent 后端未就绪' }
    if (input.workspaceRef?.kind === 'remote') {
      return {
        success: false,
        error: '远程会话不属于本地 Agent IPC，不能使用本地 Agent 压缩。',
      }
    }
    try {
      const trustedWorkspaceRef = await bindTrustedConversationWorkspace(
        deps,
        conversationWorkspaceBindings,
        conversationId,
        input.workspaceRef,
      )
      await agentBridge.compactConversation(conversationId, {
        sessionId: input.sessionId,
        sessionCompatibilityFingerprint: input.sessionCompatibilityFingerprint,
        configuration: input.configuration,
        runId: input.runId,
        workspaceRef: trustedWorkspaceRef,
        instructions: input.instructions,
      })
      return { success: true }
    } catch (error) {
      if (
        input.runId &&
        agentBridge.getRunStatus(conversationId, input.runId)?.status === 'cancelled'
      )
        return { success: true }
      return { success: false, error: unwrapRemoteIpcErrorMessage(error) }
    }
  })

  // 设置操作作用域（选择 Agent 操作目标 + 工具收窄）
  // 响应进行中切换会被拒绝（agentBridge 内部回传 error 事件）
  handle(agentIpc.setScope, (_event, ...args) => {
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return false
    const conversationId = args.length === 2 ? args[0] : undefined
    const scope = args.length === 2 ? args[1] : args[0]
    return agentBridge.setScope(scope, conversationId)
  })

  // 获取当前操作作用域
  handle(agentIpc.getScope, (_event, ...args) => {
    const [conversationId] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return { kind: 'all' as const }
    return agentBridge.getScope(conversationId)
  })

  handle(
    agentIpc.branchConversation,
    async (_event, id, input): Promise<import('../../shared/ipc/agent').BranchResult> => {
      const bridge = requireAgentBridge()
      if (!bridge || input.workspaceRef.kind !== 'local')
        return { success: false, error: '仅支持本地项目对话' }
      try {
        const ref = await bindTrustedConversationWorkspace(
          deps,
          conversationWorkspaceBindings,
          id,
          input.workspaceRef,
        )
        if (ref.kind !== 'local') return { success: false, error: '此工作空间不支持会话分支' }
        const generation = deps.getActiveLocalWorkspace().generation
        const result = await bridge.branchConversation(
          id,
          { ...input, workspaceRef: ref },
          () => deps.getActiveLocalWorkspace().generation === generation,
        )
        if (result.success) conversationWorkspaceBindings.set(result.conversationId, ref)
        return result
      } catch {
        return { success: false, error: '项目已变化或不可用，请重新打开原会话' }
      }
    },
  )

  // 保留工作空间绑定，显式开始新原生会话段。
  handle(agentIpc.handoff, async (_event, id, input) => {
    const bridge = requireAgentBridge()
    if (!bridge) throw Error('Agent 后端未就绪')
    const workspaceRef = await bindTrustedConversationWorkspace(
      deps,
      conversationWorkspaceBindings,
      id,
      input.workspaceRef,
    )
    const generation = deps.getActiveLocalWorkspace().generation
    return bridge.handoff(
      id,
      { ...input, workspaceRef },
      () => deps.getActiveLocalWorkspace().generation === generation,
    )
  })

  // 清除会话（开始新对话）
  handle(agentIpc.resetSession, (_event, ...args) => {
    const [conversationId] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return
    if (agentBridge.isBusy(conversationId)) throw new Error('请先结束本轮任务')
    agentBridge.resetSession(conversationId)
  })

  // 恢复历史会话的后端 session id
  handle(agentIpc.restoreConversation, async (_event, ...args) => {
    const [
      conversationId,
      sessionId,
      configuration,
      sessionCompatibilityFingerprint,
      skills,
      runtimeBinding,
      workspaceRef,
    ] = args
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return
    const trustedWorkspaceRef = await bindTrustedConversationWorkspace(
      deps,
      conversationWorkspaceBindings,
      conversationId,
      workspaceRef,
    )
    await agentBridge.restoreConversation(
      conversationId,
      sessionId,
      configuration,
      sessionCompatibilityFingerprint,
      skills,
      runtimeBinding,
      workspaceRefKey(trustedWorkspaceRef),
    )
  })

  // 关闭指定会话并释放后端资源
  handle(agentIpc.closeConversation, async (_event, conversationId) => {
    const agentBridge = requireAgentBridge()
    if (!agentBridge) return
    deps.onConversationClosed?.(conversationId)
    await agentBridge.closeConversation(conversationId)
    conversationWorkspaceBindings.delete(conversationId)
  })

  // 获取 Agent 可用能力状态（用于 UI 展示降级原因）
  handle(agentIpc.getCapabilities, () => {
    return deps.getCapabilities?.() ?? []
  })

  handle(agentIpc.requestPromptSuggestion, (event, input) => {
    const ref = conversationWorkspaceBindings.get(input.conversationId)
    const bridge = requireAgentBridge()
    if (
      !bridge ||
      ref?.kind !== 'local' ||
      ref.path !== input.workspaceKey ||
      deps.getActiveLocalWorkspace().workspacePath !== ref.path
    )
      return { status: 'unavailable' as const }
    return bridge.requestPromptSuggestion(input, event.sender.id)
  })
  handle(agentIpc.cancelPromptSuggestion, (event, requestId) => {
    requireAgentBridge()?.cancelPromptSuggestion(requestId, event.sender.id)
  })

  handle(agentIpc.probeRuntime, async () => {
    const agentBridge = requireAgentBridge()
    const started = Date.now()
    if (!agentBridge) return { ok: false, error: 'Agent 后端未就绪', elapsedMs: 0 }
    try {
      const text = await agentBridge.requestInternalText({
        purpose: 'runtime-probe',
        prompt: '这是连通性测试。只回复两个字：可用',
        timeoutMs: 90_000,
      })
      return text.trim()
        ? { ok: true, elapsedMs: Date.now() - started }
        : { ok: false, error: 'AI 没有返回内容', elapsedMs: Date.now() - started }
    } catch (error) {
      return {
        ok: false,
        error: unwrapRemoteIpcErrorMessage(error),
        elapsedMs: Date.now() - started,
      }
    }
  })

  handle(agentIpc.listToolModules, () => deps.getToolModules?.() ?? [])

  handle(agentIpc.setToolModuleEnabled, (_event, moduleId, enabled) => {
    return (
      deps.setToolModuleEnabled?.(moduleId, enabled) ??
      Promise.resolve({ success: false, error: '工具模块管理器未就绪' })
    )
  })

  // ─── 权限管理 ──────────────────────────────────────

  // 渲染进程回传用户确认/拒绝
  handle(agentIpc.resolveToolConfirmation, (_event, ...args) => {
    const [id, approved, alwaysAllow] = args
    permissionManager.resolveConfirmation(id, approved, alwaysAllow)
  })

  // 渲染进程回传「AI 新建会话」执行结果
  handle(agentIpc.resolveSessionView, (_event, response) => deps.resolveSessionView?.(response))
  handle(agentIpc.resolveSessionList, (_event, response) => deps.resolveSessionList?.(response))
  handle(agentIpc.resolveOpenSession, (_event, response) => {
    deps.resolveOpenSession?.(response)
  })

  // 获取当前权限模式
  handle(agentIpc.listReviews, () => permissionManager.reviews?.list() ?? [])
  handle(agentIpc.getPermissionMode, () => {
    return permissionManager.getMode()
  })

  // 设置权限模式（ADR 0020：与 settings:set 一样落盘，避免两个入口状态分叉）
  handle(agentIpc.setPermissionMode, async (_event, mode) => {
    await deps.getSettingsService?.()?.set({ permissionMode: mode })
    permissionManager.setMode(mode)
  })

  // ─── 外部 MCP Server 管理 ──────────────────────────
  const directory = new McpDirectory()
  handle(agentMcpIpc.directory, (_event, input) => directory.query(input))

  // 列出所有外部 server
  handle(agentMcpIpc.listServers, () => {
    const mcpClientMgr = requireMcpClientMgr()
    if (!mcpClientMgr) return []
    return mcpClientMgr.getAllServers()
  })

  // 添加外部 server
  handle(agentMcpIpc.addServer, async (_event, server) => {
    const mcpClientMgr = requireMcpClientMgr()
    if (!mcpClientMgr) return { success: false, error: 'MCP 管理器未就绪' }
    try {
      await mcpClientMgr.addServer(server)
      return { success: true }
    } catch (err) {
      return { success: false, error: unwrapRemoteIpcErrorMessage(err) }
    }
  })

  // 移除外部 server
  handle(agentMcpIpc.removeServer, async (_event, name) => {
    const mcpClientMgr = requireMcpClientMgr()
    if (!mcpClientMgr) return false
    return mcpClientMgr.removeServer(name)
  })

  // 更新外部 server
  handle(agentMcpIpc.updateServer, async (_event, name, updates) => {
    const mcpClientMgr = requireMcpClientMgr()
    if (!mcpClientMgr) return false
    return mcpClientMgr.updateServer(name, updates)
  })

  handle(agentMcpIpc.copyServer, async (_event, name, newName) => {
    const mcpClientMgr = requireMcpClientMgr()
    if (!mcpClientMgr) return false
    return mcpClientMgr.copyServer(name, newName)
  })

  // 重新加载配置文件
  handle(agentMcpIpc.reloadConfig, async () => {
    const mcpClientMgr = requireMcpClientMgr()
    if (!mcpClientMgr) return []
    await mcpClientMgr.loadFromConfig()
    return mcpClientMgr.getAllServers()
  })
}

function formatImageAttachmentDiagnostics(
  images: NonNullable<AgentSendMessagePayload['images']>,
): string {
  return `count=${images.length}, items=${images
    .map((image) => `${image.mediaType}:${image.size}`)
    .join(',')}`
}
