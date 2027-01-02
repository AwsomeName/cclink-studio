import { prepareConversationRun, type ConversationRunBinding } from './conversation-run-binding'
import { isDeepStrictEqual } from 'node:util'
import type {
  SessionWorktreeRegistry,
  SessionWorktreeBinding,
} from '../session-delegation/session-worktrees'
import { DelegationRefusal } from '../session-delegation/delegation'
import { TurnSources, type TurnSource } from './turn-source'
import { DELEGATED_TURN_GUIDANCE } from '../agent-core/runtime/local-delegation-guidance'
import { sanitizedAgentError, unwrapRemoteIpcErrorMessage } from '../../shared/agent-error'
import { reportedModel, runText, type TextRequest } from './text-runtime'
import { AGY_PROFILE, probeAcpRuntime } from '../agent-core/backends/local-acp-backend'
import { probeLocalAgy } from '../compute-slots/local-slot-adapter'
import {
  ordinaryAgentChat,
  handoffBinding,
  handoffKindOf,
  handoffLabels,
  openCodeApproved,
  type HandoffRequest,
  type HandoffResult,
} from '../../shared/agent-handoff'
import {
  decisionId,
  workerId,
  type BotManagedSession,
  type SupervisorRef,
} from '../../shared/bot-supervisor/bot-supervisor-types'
import { forkNativeConversation } from './conversation-branch'
import type { BranchRequest, BranchResult } from '../../shared/ipc/agent'
import { requestsBoardDesign } from '../eda/board-design'
import { retainMachineAccess } from './personal-space-access'
import { detectLocalClaudeForOwnLogin } from './claude-code-detector'
import { tmpdir } from 'node:os'
import {
  classifyClaudeNativeCommand,
  normalizeCommandName,
  parseLeadingSlashCommand,
  toPassthroughClaudeCommands,
  type AgentCommandSummary,
} from '../../shared/agent-command'
import { join } from 'node:path'
/**
 * AgentBridge — AI 后端协调层
 *
 * 职责：
 * 1. 持有 IAgentBackend 实例（可插拔）
 * 2. 接收 IPC 请求，委托给后端
 * 3. 转发后端事件到渲染进程
 */

import type { BrowserWindow } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import type { PermissionManager } from '../mcp/permission'
import type { ResumeAttempt } from '../session-delegation/restart-resume'
import type { IAgentBackend, BackendConfig, AgentSendOptions } from './backend/types'
import {
  AgentRuntime,
  DEFAULT_CONVERSATION_ID,
  type AgentRuntimeEvent,
} from '../agent-core/runtime/agent-runtime'
import type { ScheduledSearchAccess } from '../mcp/types'
import type { McpToolHost } from '../mcp/tool-host'
import type { McpClientManager } from '../mcp/client-manager'
import type { PlaywrightBridge } from '../playwright/playwright-bridge'
import type { AdbBridge } from '../android/adb-bridge'
import type { BrowserManager } from '../browser/browser-manager'
import type { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import type { BrowserTaskRun } from '../browser/browser-task-types'
import { DEFAULT_SETTINGS, type AppSettings } from '../settings/types'
import type { AgentScope } from './scope'
import { browserTaskGoal } from '../browser/browser-task-goal'
import { browserEvidenceSatisfied, browserRequirement } from '../browser/browser-task-completion'
import {
  buildAgentMessageWithContext,
  resolveProductMessageResources,
  type AgentSendMessageContext,
} from './message-context'
import { buildAgentResourceContext } from './resource-context'
import {
  continuityFor,
  hasExternalInput,
  hasOnlyImageAttachments,
  isInteractiveChat,
  isInteractiveRequest,
  isTextOnlyTurn,
  planPdfMounts,
  planPersonalMemory,
  planScheduledTaskTools,
  planSendOptions,
  planTerminalMounts,
  promptSuggestionWorkspaceKey,
  reviewContextFor,
  syncAddressPath,
  usesAutomaticMessageContext,
  usesOrdinaryLocalTools,
} from './agent-run-plan'
import { isOwnerConversationId } from '../../shared/legacy-owner'
import { workspaceRefKey } from '../../shared/workspace-ref'
import type {
  AgentPromptSuggestion,
  AgentAbortResult,
  AgentCompactConversationPayload,
  AgentContextUsageSnapshot,
  AgentRuntimeRunRecord,
} from '../../shared/agent-protocol'
import { agentIpcEvents, type AgentExternalRunEvent } from '../../shared/ipc/agent'
import { SessionDiagnosticReferenceStore } from './session-diagnostic-reference-store'
import type { ClaudeRuntimeErrorCode, ClaudeRuntimeProvenance } from '../../shared/claude-runtime'
import {
  supportsManualCompaction,
  supportsLocalPromptSuggestion,
  promptSuggestionRuntimeKey,
  DEFAULT_AGENT_RUNTIME_BINDING,
  NEW_LOCAL_AGENT_RUNTIME_BINDING,
  RETIRED_ACP_MESSAGE,
  isAgy,
  isInteractiveAcp,
  isOpenCode,
  isRetiredRuntimeBinding,
  agentRuntimeBindingsEqual,
  normalizeAgentRuntimeBinding,
  type AgentRuntimeBinding,
} from '../../shared/agent-runtime'
import type { UsageLedgerService } from '../usage/usage-ledger-service'
import { codexHomeDirectory } from '../usage/model-usage-codex-import'
import type { CclinkAgentService, CclinkAgentEndpoint } from './cclink-agent-service'
import { AgentRuntimeStateStore, type TrustedAgentSessionRecord } from './agent-runtime-state-store'
import type { AgentSkillRef } from '../../shared/agent-skill'
import { BuiltinAgentSkillRegistry, type BuiltinAgentSkill } from './agent-skill-registry'
import type { AgentSkillSummary } from '../../shared/agent-skill'
import { CLAUDE_NATIVE_SCHEDULING_POLICY_STATUS } from '../agent-core/backends/claude-native-scheduling-policy'
import {
  createDefaultAgentConversationConfiguration,
  type AgentConversationConfiguration,
  type AgentRunConfigurationReceipt,
} from '../../shared/agent-conversation'
import { SUPPORTED_AGENT_API_FORMATS } from '../../shared/settings-constants'
import type {
  PromptSuggestionRequest,
  PromptSuggestionResult,
} from '../../shared/prompt-suggestion'
import {
  manualSuggestionPrompt,
  parseManualSuggestion,
} from '../agent-core/backends/prompt-suggestion'
import { selectAutomaticTaskAgent, type LocalTaskRuntime } from './automatic-agent-selection'
import { RuntimeModelCatalogService } from './runtime-model-catalog'
import {
  localModelRuntimeKeyOf,
  resolveEffectiveRuntimeModel,
  type AgentRuntimeModelCatalog,
  type LocalModelRuntimeKey,
} from '../../shared/agent-model'

const predictionTimeoutMs = 20_000
class EmptyInternalText extends Error {}

interface ManualPrediction {
  input: PromptSuggestionRequest
  sender: number
  controller: AbortController
  done: Promise<PromptSuggestionResult>
}
type ExecutionTree = NonNullable<SessionWorktreeBinding['tree']>

interface AgentRunPreparation {
  runId: string
  controller: AbortController
  done: Promise<void>
  finish: () => void
}

// Only detach reads or registrations with a matching late cleanup. Desk and memory must drain.
function racePreparationAbort<T>(signal: AbortSignal, pending: Promise<T> | T): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(pending).then(
      (value) => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

export interface BotSessionTakeoverGuard {
  getManagedSession(
    id: string,
  ): (BotManagedSession & { rootPath: string; enabled: boolean }) | undefined
  assertDispatchable(id: string): void
  pauseOnUserTakeover(id: string): void
}
interface BotDispatch {
  supervisorRef: SupervisorRef
  generation: number
}
type StudioRun = {
  conversationId: string
  title: string
  text: string
  context?: AgentSendMessageContext
} & (
  | {
      origin: 'session-delegation'
      parentId?: string
      delegationLinks?: string[]
      source: Exclude<TurnSource, { kind: 'user' | 'automation' }>
    }
  | ({ origin: 'bot-supervisor' } & Partial<BotDispatch>)
)

export interface AgentBridgeOptions {
  /** Observes every run status the renderer sees (e.g. to refresh quotas after a run ends). */
  onRunStatus?: (run: AgentRuntimeRunRecord) => void
  onUserMessage?: (id: string) => void
  reserveReplay?: (
    id: string,
    turn: string,
    path: string,
    source: Exclude<TurnSource, { kind: 'user' | 'automation' }>,
  ) => { confirm(): void; release(): void }
  agentEngine?: 'local-claude-code'
  backendType?: 'claude-code' | 'http-api'
  /** 主进程 ClaudeRuntimeManager 已探测的 Claude Code executable 绝对路径。 */
  claudeCodePath?: string
  claudeRuntimeError?: string
  claudeRuntimeErrorCode?: ClaudeRuntimeErrorCode
  botDataRoot?: string
  claudeConfigDir?: string
  /** Claude Code 运行时与 provider/model 组合的会话兼容指纹。 */
  sessionCompatibilityFingerprint?: string
  /** 已解析运行时的安全诊断投影，不包含绝对路径。 */
  runtimeProvenance?: ClaudeRuntimeProvenance
  /** Parent folder for text-only ACP runtimes' own empty workspaces (ADR 0030). */
  acpWorkspaceRoot?: string
  openCode?: import('../runtime-components/opencode-manager').OpenCodeManager
  /** API 格式（当前本地 Agent 路径使用 Anthropic-compatible 配置） */
  apiFormat?: 'anthropic' | 'openai'
  /** API 基础地址（Anthropic 格式时注入为 ANTHROPIC_BASE_URL） */
  apiBaseUrl?: string
  /** API 密钥 */
  apiKey?: string
  /** 模型名称 */
  modelName?: string
  /** 旧调用方的工作区回退；正常发送优先使用会话自身 workspaceRef。 */
  getWorkspacePath?: () => string
  personalMemory?: import('../personal-memory/agent').MemoryAgent
  syncAddressContext?: (path: string) => Promise<string | undefined>
  /** 获取当前设置快照，用于构建 Agent 资源事实包。 */
  getSettingsSnapshot?: () => AppSettings
  /** agent-device 语义层是否可用（透传给后端，用于工具上下文 prompt） */
  agentDeviceAvailable?: () => boolean
  /**
   * 浏览器管理器（可选，晚绑定）。
   * browser scope 切换时用它把目标 Tab 拉到前台（setActive），对齐「操作过程可视化」。
   * BrowserManager 在 createWindow 阶段先于 AgentBridge 构造，可通过 setter 注入。
   */
  browserManager?: BrowserManager
  /** 浏览器任务运行时：browser scope 下自动创建/收束 BrowserTaskRun。 */
  browserTaskRuntime?: BrowserTaskRuntime
  /** 关联网页事务的临时运行结束后，通知持久状态 owner 收敛 Attempt。 */
  onCorrelatedBrowserTaskEnded?: (input: {
    workspacePath: string
    affairId: string
    attemptId: string
    browserTaskRunId: string
    executionGeneration: number
    launchOperationId: string
    tabId: string
    browserViewRuntimeGeneration: number
    webContentsId: number
    playwrightConnectionGeneration: number
    playwrightPageBindingGeneration: number
    reason: string
  }) => Promise<void> | void
  /** 只记录、不控制调用的统一用量账本。 */
  onLocalClaudeRateLimit?: (info: unknown) => void
  usageLedgerService?: UsageLedgerService
  /** 主进程近期 run 与可信 Runtime Session 的持久状态仓库。 */
  runtimeStateStore?: AgentRuntimeStateStore
  sessionWorktrees?: SessionWorktreeRegistry
  /** 显式实验开关启动的本机 chatcc HTTP/SSE 服务；不参与默认 Claude 路径。 */
  experimentalCclinkAgent?: CclinkAgentEndpoint & { service: CclinkAgentService }
}

export interface AgentBridgeDestroyOptions {
  /** App 退出时只持久化所有权状态并发出停止信号，不等待不可控的在途工作。 */
  waitForActiveRuns?: boolean
}

export class AgentBridge {
  private mainWindow: BrowserWindow | null
  private readonly runtime: AgentRuntime
  private readonly permissionManager: PermissionManager
  private readonly unbindRunMode?: () => void
  private readonly activeBrowserTaskIds = new Map<string, string>()
  private readonly sessionDiagnosticRefs = new SessionDiagnosticReferenceStore()
  private readonly skillRegistry = new BuiltinAgentSkillRegistry()
  private readonly conversationConfigurations = new Map<string, AgentConversationConfiguration>()
  private readonly conversationSkills = new Map<string, BuiltinAgentSkill[]>()
  private readonly conversationRuntimeBindings = new Map<string, AgentRuntimeBinding>()
  /** 主进程观察并验证过的 Claude session 缓存；持久信任由 runtimeStateStore 提供。 */
  private readonly trustedClaudeSessions = new Map<string, TrustedAgentSessionRecord>()
  private readonly deps: {
    personalMemory?: AgentBridgeOptions['personalMemory']
    syncAddressContext?: AgentBridgeOptions['syncAddressContext']
    openCode?: AgentBridgeOptions['openCode']
    playwrightBridge: PlaywrightBridge | null
    toolHost: McpToolHost
    mcpClientMgr: McpClientManager
    adbBridge: AdbBridge | null
    agentDeviceAvailable?: () => boolean
    browserManager?: BrowserManager
    browserTaskRuntime?: BrowserTaskRuntime
    onCorrelatedBrowserTaskEnded?: AgentBridgeOptions['onCorrelatedBrowserTaskEnded']
    getSettingsSnapshot?: () => AppSettings
    onLocalClaudeRateLimit?: (info: unknown) => void
    usageLedgerService?: UsageLedgerService
  }
  private readonly getWorkspacePath?: () => string
  private readonly turnSources = new TurnSources()
  private readonly reserveReplay?: AgentBridgeOptions['reserveReplay']
  private readonly onUserMessage?: AgentBridgeOptions['onUserMessage']
  private readonly onRunStatus?: (run: AgentRuntimeRunRecord) => void
  private readonly botDataRoot?: string
  private readonly decisionEnds = new Map<string, () => void>()
  private readonly claudeConfigDir: string
  private readonly acpWorkspaceRoot: string
  private configurationChangePending = false
  private localClaudeStatus?: Awaited<ReturnType<typeof detectLocalClaudeForOwnLogin>>
  private localClaudeProbe?: Promise<void>
  private sessionCompatibilityFingerprint: string | null
  private runtimeProvenance: ClaudeRuntimeProvenance | null
  private defaultAgentConfig: BackendConfig
  /** 最近一次读取的 Claude Code 命令目录；目录中未审阅的内置命令同样不透传。 */
  private readonly claudeNativeCommandNames = new Map<string, ReadonlySet<string>>()
  private readonly cclinkAgentService: CclinkAgentService | null
  private readonly resumeDispatches = new Map<string, ResumeAttempt>()
  private readonly runtimeListeners = new Set<(event: AgentRuntimeEvent) => void>()
  private manualPrediction?: ManualPrediction
  private predictionConversationId?: string
  private readonly onSuggestionWindowClosed = () => this.invalidatePromptSuggestions()
  private readonly rendererSuppressedConversationIds = new Set<string>()
  private readonly runtimeStateStore: AgentRuntimeStateStore
  private readonly worktrees?: SessionWorktreeRegistry
  private readonly inheritedBranches = new Map<string, { root: string; source: string }>()

  private async executionTree(
    id: string,
    root?: string | null,
    runId?: string,
    expected?: ExecutionTree | null,
  ) {
    if (!ordinaryAgentChat(id)) return
    if (!this.worktrees) {
      if (this.runtimeStateStore.hasWorktree(id))
        throw new DelegationRefusal('worktree', '独立目录登记服务不可用')
      return
    }
    const result = await this.worktrees.resolve(id, root ?? '')
    if (
      expected !== undefined &&
      !isDeepStrictEqual(expected, result.kind === 'bound' ? result.tree : null)
    )
      throw new DelegationRefusal('worktree', '启动期间独立目录登记已变化，已停止运行')
    if (result.kind === 'bound') {
      if (runId) await this.worktrees.beginTurn(id, runId, root!, result.tree)
      return result.tree
    }
    return
  }

  private async finishLocalRun(...args: Parameters<AgentRuntimeStateStore['finishRun']>) {
    const snapshot = this.worktrees?.finishTurn(args[0], args[1])
    if (snapshot) await snapshot
    return this.runtimeStateStore.finishRun(...args)
  }
  private readonly conversationWorkspaceKeys = new Map<string, string | null>()
  private readonly conversationFileScopes = new Map<string, 'machine' | 'workspace'>()
  private readonly runsWithVisibleOutput = new Set<string>()
  private readonly runCleanups = new Map<
    string,
    (failed: boolean, message?: string) => Promise<void> | undefined
  >()
  private readonly cancellingRuns = new Map<string, Promise<void>>()
  /** Probe resources only; execution status remains owned by runtimeStateStore. */
  private readonly preparingRuns = new Map<string, AgentRunPreparation>()
  private readonly runtimeEpoch = Date.now()
  private readonly modelCatalog: RuntimeModelCatalogService
  constructor(
    mainWindow: BrowserWindow,
    playwrightBridge: PlaywrightBridge | null,
    toolHost: McpToolHost,
    permissionManager: PermissionManager,
    mcpClientMgr: McpClientManager,
    adbBridge: AdbBridge | null,
    options?: AgentBridgeOptions,
  ) {
    this.worktrees = options?.sessionWorktrees
    this.runtimeStateStore = options?.runtimeStateStore ?? new AgentRuntimeStateStore()
    this.mainWindow = mainWindow
    mainWindow.once?.('closed', this.onSuggestionWindowClosed)
    this.permissionManager = permissionManager
    this.unbindRunMode = permissionManager.bindRunMode?.((id, runId) =>
      runId ? this.runtimeStateStore.getRun(id, runId) : this.runtimeStateStore.getActiveRun(id),
    )
    this.deps = {
      personalMemory: options?.personalMemory,
      syncAddressContext: options?.syncAddressContext,
      openCode: options?.openCode,
      playwrightBridge,
      toolHost,
      mcpClientMgr,
      adbBridge,
      agentDeviceAvailable: options?.agentDeviceAvailable,
      browserManager: options?.browserManager,
      browserTaskRuntime: options?.browserTaskRuntime,
      onCorrelatedBrowserTaskEnded: options?.onCorrelatedBrowserTaskEnded,
      getSettingsSnapshot: options?.getSettingsSnapshot,
      onLocalClaudeRateLimit: options?.onLocalClaudeRateLimit,
      usageLedgerService: options?.usageLedgerService,
    }
    this.getWorkspacePath = options?.getWorkspacePath
    this.onUserMessage = options?.onUserMessage
    this.reserveReplay = options?.reserveReplay
    this.onRunStatus = options?.onRunStatus
    this.botDataRoot = options?.botDataRoot
    this.claudeConfigDir = options?.claudeConfigDir ?? ''
    this.acpWorkspaceRoot = options?.acpWorkspaceRoot ?? join(tmpdir(), 'cclink-acp-workspaces')
    this.sessionCompatibilityFingerprint = options?.sessionCompatibilityFingerprint ?? null
    this.runtimeProvenance = options?.runtimeProvenance ?? null
    this.defaultAgentConfig = this.buildBackendConfig(options)
    this.modelCatalog = new RuntimeModelCatalogService({
      getClaudeConfig: () => {
        const snapshot = this.deps.getSettingsSnapshot?.()
        const claude =
          this.defaultAgentConfig.type === 'local-claude-code'
            ? this.defaultAgentConfig.claudeCode
            : undefined
        return {
          claudeCodePath: claude?.claudeCodePath,
          claudeConfigDir: claude?.claudeConfigDir ?? this.claudeConfigDir,
          apiBaseUrl: claude?.apiBaseUrl ?? snapshot?.apiBaseUrl,
          apiKey: claude?.apiKey,
          modelName: claude?.modelName ?? snapshot?.modelName,
          provider: snapshot?.provider,
        }
      },
    })
    this.cclinkAgentService = options?.experimentalCclinkAgent?.service ?? null

    this.runtime = new AgentRuntime({
      config: this.defaultAgentConfig,
      deps: {
        playwrightBridge: playwrightBridge ?? { getPage: () => null },
        toolHost,
        mcpClientMgr,
        adbBridge: adbBridge ?? { getDeviceId: () => null, isConnected: () => false },
        agentDeviceAvailable: options?.agentDeviceAvailable,
      },
      onEvent: (event) => this.handleRuntimeEvent(event),
    })
  }

  /**
   * 根据选项构建 BackendConfig
   *
   * M9 开源底座只创建本机 Claude Code 后端。
   * provider/apiFormat/apiKey 字段暂保留旧设置兼容，但不再决定后端能力。
   */
  private buildBackendConfig(options?: AgentBridgeOptions): BackendConfig {
    if (
      options?.apiFormat &&
      !SUPPORTED_AGENT_API_FORMATS.includes(
        options.apiFormat as (typeof SUPPORTED_AGENT_API_FORMATS)[number],
      )
    ) {
      throw new Error('OpenAI Compatible Agent 后端尚未实现')
    }
    if (options?.experimentalCclinkAgent) {
      return {
        type: 'cclink-agent',
        cclinkAgent: {
          baseUrl: options.experimentalCclinkAgent.baseUrl,
          token: options.experimentalCclinkAgent.token,
          runtimeId: options.experimentalCclinkAgent.runtimeId,
          getWorkspacePath: this.getWorkspacePath,
        },
      }
    }
    return {
      type: 'local-claude-code',
      claudeCode: {
        createUsageObserver: this.deps.usageLedgerService?.startModelRun,
        claudeCodePath: options?.claudeCodePath,
        runtimeError: options?.claudeRuntimeError,
        runtimeErrorCode: options?.claudeRuntimeError ? options.claudeRuntimeErrorCode : undefined,
        claudeConfigDir: this.claudeConfigDir,
        apiBaseUrl: options?.apiBaseUrl,
        apiKey: options?.apiKey,
        modelName: options?.modelName,
        getWorkspacePath: this.getWorkspacePath,
        hostContext: {
          hostName: 'CCLink Studio',
          mcpServerName: 'cclink_studio',
          androidControllerName: 'CCLink Studio',
        },
      },
    }
  }

  /** 发送用户消息 */
  private runObserver: {
    beforeRun(input: {
      conversationId: string
      runId: string
      workspacePath?: string
    }): Promise<void>
    afterRun(input: { runId: string }): Promise<unknown>
  } | null = null

  /** Observes user conversation runs (not scheduled tasks), e.g. diary change reports. */
  setRunObserver(observer: AgentBridge['runObserver']): void {
    this.runObserver = observer
  }

  private runBindings: readonly ConversationRunBinding[] = []
  setRunBindings(providers: readonly ConversationRunBinding[]) {
    this.runBindings = providers
  }

  private botGuard?: BotSessionTakeoverGuard
  private readonly botRuns = new Map<string, string>()

  setBotSessionTakeoverGuard(guard: BotSessionTakeoverGuard | undefined): void {
    this.botGuard = guard
  }

  private managedWorker(id: string) {
    if (!id.startsWith('bot-worker-') || !workerId.safeParse(id).success) return
    const session = this.botGuard?.getManagedSession(id)
    return session?.managedBy === 'bot' ? session : undefined
  }

  private requireBotWorker(id: string, dispatch: Partial<BotDispatch>) {
    const session = this.managedWorker(id)
    const ref = dispatch.supervisorRef
    if (
      !session?.enabled ||
      session.pausedAt ||
      !ref ||
      session.scope !== ref.scope ||
      session.taskId !== ref.taskId ||
      session.stepId !== ref.stepId ||
      session.generation !== dispatch.generation
    )
      throw Error('托管会话归属或代次不匹配')
    this.botGuard!.assertDispatchable(id)
    return session
  }

  async abortBotRun(
    conversationId: string,
    runId: string,
    dispatch: BotDispatch,
  ): Promise<AgentAbortResult> {
    this.requireBotWorker(conversationId, dispatch)
    if (this.botRuns.get(conversationId) !== runId) throw Error('目标运行不属于 Bot')
    return this.abort(conversationId, runId)
  }

  /**
   * Starts a delegated or supervised session from the main process.
   * The renderer is told first so it can create the conversation record and show the request;
   * it then adopts the run through the normal run-status and stream events. Conversation records
   * stay renderer-owned: nothing here stores message content.
   */
  async startStudioRun(
    input: StudioRun,
  ): Promise<{ runId: string; receipt: AgentRunConfigurationReceipt }> {
    const runId = input.context?.runId?.trim() || `run-${randomUUID()}`
    const id = input.conversationId
    let dispatch: BotDispatch | undefined
    if (input.origin === 'bot-supervisor') {
      if (id.startsWith('bot-decide-')) {
        if (
          !decisionId.safeParse(id).success ||
          this.rendererSuppressedConversationIds.has(id) ||
          this.runtimeStateStore.latestRunId(id) ||
          this.runtimeStateStore.getSession(id) ||
          this.runtime.getConversationIds().includes(id)
        )
          throw Error('决策轮次必须使用新的临时会话')
        this.rendererSuppressedConversationIds.add(id)
        const terminal = new Promise<void>((resolve) => this.decisionEnds.set(id, resolve))
        const off = this.onRuntimeEvent((e) => {
          if (
            e.conversationId === id &&
            e.runId === runId &&
            (e.type === 'complete' || e.type === 'error')
          )
            this.decisionEnds.get(id)?.()
        })
        try {
          const receipt = await this.sendLocalMessage(
            input.text,
            id,
            {
              runId,
              runtimeBinding: input.context?.runtimeBinding,
              modelId: input.context?.modelId,
              sessionId: null,
              disableBuiltinTools: true,
              allowedTools: [],
            },
            'decision',
          )
          await terminal
          return { runId, receipt }
        } finally {
          off()
          this.decisionEnds.delete(id)
          await this.closeConversation(id).catch(() => undefined)
          this.rendererSuppressedConversationIds.delete(id)
        }
      }
      const session = this.requireBotWorker(id, input)
      dispatch = {
        supervisorRef: { scope: session.scope, taskId: session.taskId, stepId: session.stepId },
        generation: session.generation,
      }
      const ref = input.context?.workspaceRef
      if (ref?.kind !== 'local' || ref.path !== session.rootPath)
        throw Error('托管会话不属于该项目')
    } else if (input.origin === 'session-delegation') {
      const ref = input.context?.workspaceRef
      if (!ordinaryAgentChat(id) || ref?.kind !== 'local' || !ref.path || this.managedWorker(id))
        throw Error('仅可启动同一项目的普通用户会话，禁止向 Bot 或专用会话派发')
      const latest = this.runtimeStateStore.latestRunId(id)
      const previous = latest && this.runtimeStateStore.getRun(id, latest)
      const stored = this.runtimeStateStore.getSession(id)
      if (
        (previous && previous.workspaceKey !== ref.path) ||
        (stored && stored.workspaceKey !== ref.path) ||
        (this.conversationWorkspaceKeys.has(id) &&
          this.conversationWorkspaceKeys.get(id) !== ref.path)
      )
        throw Error('会话已绑定其他工作空间')
      if (this.runtimeStateStore.hasActiveRuns(id) || this.isBusy(id)) throw Error('目标会话正忙')
    } else throw Error('不支持的派工来源')
    const announce = (failed?: string): void => {
      if (!this.mainWindow || this.mainWindow.isDestroyed()) return
      const event: AgentExternalRunEvent = {
        conversationId: input.conversationId,
        runId,
        origin: input.origin,
        ...(input.origin === 'session-delegation' && input.context?.workspaceRef?.kind === 'local'
          ? {
              managedBy: 'user' as const,
              workspacePath: input.context.workspaceRef.path,
              parentId: input.parentId,
              delegationLinks: input.delegationLinks,
              ...(announced ? { worktree: announced.branch } : {}),
            }
          : {}),
        ...(dispatch && input.context?.workspaceRef?.kind === 'local'
          ? ({
              managedBy: 'bot',
              supervisorRef: dispatch.supervisorRef,
              workspacePath: input.context.workspaceRef.path,
            } as const)
          : {}),
        title: input.title,
        text: input.text,
        ...(failed ? { failed } : {}),
      }
      this.mainWindow.webContents.send(agentIpcEvents.externalRun, event)
    }
    let announced: ExecutionTree | null | undefined
    if (input.origin === 'session-delegation') {
      const tree = await this.executionTree(
        id,
        input.context?.workspaceRef?.kind === 'local' ? input.context.workspaceRef.path : null,
      )
      announced = tree ?? null
      input.context?.assertSessionSource?.()
      if (this.runtimeStateStore.hasActiveRuns(id) || this.isBusy(id)) throw Error('目标会话正忙')
    }
    announce()
    // After a restart the runtime holds no session for this conversation; resume the one this
    // process last verified for it instead of silently starting a fresh one.
    try {
      const live = this.runtime.getStatus(input.conversationId).sessionId
      const stored =
        input.context?.sessionId === undefined &&
        !live &&
        (!input.context?.workspaceRef || dispatch || input.origin === 'session-delegation')
          ? this.runtimeStateStore.getSession(input.conversationId)
          : null
      const trusted =
        stored &&
        // Delegated local runs bind their runtime and configuration inside sendLocalMessage,
        // which validates this exact stored id and fingerprint after binding, including cold starts.
        (input.origin === 'session-delegation' ||
          this.resolveRestorableSessionId(
            input.conversationId,
            stored.sessionId,
            stored.compatibilityFingerprint,
            input.context?.workspaceRef ? workspaceRefKey(input.context.workspaceRef) : null,
          ))
          ? stored
          : null
      const receipt = await this.sendLocalMessage(
        input.text,
        input.conversationId,
        {
          ...input.context,
          callerHandlesFailure: true,
          ...(trusted
            ? {
                sessionId: trusted.sessionId,
                sessionCompatibilityFingerprint: trusted.compatibilityFingerprint,
              }
            : {}),
          runId,
        },
        dispatch,
        input.origin === 'session-delegation' ? input.source : { kind: 'automation' },
        announced,
      )
      return { runId, receipt }
    } catch (error) {
      if (this.getRunStatus(id, runId)?.status !== 'cancelled')
        announce(unwrapRemoteIpcErrorMessage(error).slice(0, 4000) || '运行启动失败')
      throw sanitizedAgentError(error)
    }
  }

  async sendMessage(
    message: string,
    conversationId = DEFAULT_CONVERSATION_ID,
    context?: AgentSendMessageContext & { resumeAttempt?: ResumeAttempt },
  ): Promise<AgentRunConfigurationReceipt> {
    return this.sendLocalMessage(message, conversationId, context)
  }

  private async sendLocalMessage(
    message: string,
    conversationId: string,
    context?: AgentSendMessageContext & { resumeAttempt?: ResumeAttempt },
    bot?: BotDispatch | 'decision',
    source: TurnSource = context?.interactiveLocalMessage
      ? { kind: 'user' }
      : { kind: 'automation' },
    announced?: ExecutionTree | null,
  ): Promise<AgentRunConfigurationReceipt> {
    if (conversationId.startsWith('bot-decide-') && bot !== 'decision')
      throw Error('内部决策会话不接受用户消息')
    const dispatch = bot !== 'decision' ? bot : undefined
    const worker = this.managedWorker(conversationId)
    if (context?.resendOf !== undefined && !ordinaryAgentChat(conversationId))
      throw Error('现场已变化，请核对后手动继续')
    if (conversationId.startsWith('bot-worker-')) {
      if (
        !worker ||
        context?.workspaceRef?.kind !== 'local' ||
        context.workspaceRef.path !== worker.rootPath
      )
        throw Error('未核实托管会话或项目')
      if (!dispatch) {
        if (!context.interactiveLocalMessage) throw Error('托管会话需要本人发送或督导派发')
        this.botGuard!.pauseOnUserTakeover(conversationId)
        const active = this.runtimeStateStore.getActiveRun(conversationId)
        if (active && this.botRuns.get(conversationId) === active.runId)
          await this.abort(conversationId, active.runId, true)
      } else {
        // Only main-verified workers enter the ordinary local backend/tool path.
        context = { ...context, interactiveLocalMessage: true, automaticRuntime: false }
      }
    }
    if (this.switching.has(conversationId)) throw Error('正在切换算力位，请稍候')
    const prediction = this.predictionConversationId === conversationId
    if (this.manualPrediction?.input.conversationId === conversationId)
      this.manualPrediction.controller.abort()
    const requestedRuntime =
      context?.automaticRuntime && !prediction
        ? this.automaticTaskBinding(conversationId)
        : context?.runtimeBinding
    const effectiveRuntime = normalizeAgentRuntimeBinding(
      requestedRuntime ??
        (bot
          ? this.automaticTaskBinding(conversationId)
          : this.conversationRuntimeBindings.get(conversationId)),
    )
    if (
      bot &&
      effectiveRuntime.kind === 'claude-code' &&
      this.defaultAgentConfig.type === 'cclink-agent'
    )
      throw Error('项目 Bot 需要本地算力位')
    if (effectiveRuntime.kind === 'claude-local') await this.prepareLocalClaude()
    context?.textSignal?.throwIfAborted()
    if (prediction) context?.predictionSignal?.throwIfAborted()
    if (this.switching.has(conversationId)) throw Error('正在切换算力位，请稍候')
    if (isOwnerConversationId(conversationId)) throw Error('旧版 Bot 会话已停用')
    if (this.configurationChangePending) {
      throw new Error('Agent 配置正在切换，请稍后重试')
    }
    if (dispatch) this.requireBotWorker(conversationId, dispatch)
    const ordinary = !!worker || ordinaryAgentChat(conversationId)
    // beginRun reserves ownership before its persistence await. Check that owner
    // before touching bindings: a rejected duplicate must not change the first run.
    const activeRun = this.runtimeStateStore.getActiveRun(conversationId)
    if (activeRun) {
      throw new Error(`Agent 当前 Thread 已有活动任务: ${activeRun.runId}`)
    }
    if (isRetiredRuntimeBinding(effectiveRuntime)) throw new Error(RETIRED_ACP_MESSAGE)
    if (
      isAgy(effectiveRuntime) &&
      (ordinary
        ? !context?.interactiveLocalMessage || context.automaticRuntime
        : !(context?.disableBuiltinTools && context.allowedTools?.length === 0))
    )
      throw new Error('本机 agy 仅用于普通本地会话和 Bot 的纯文本步骤')
    if (
      isOpenCode(effectiveRuntime) &&
      (!context?.interactiveLocalMessage ||
        context.automaticRuntime ||
        !ordinary ||
        context.workspaceRef?.kind !== 'local')
    )
      throw Error('OpenCode 仅用于普通本地项目会话')
    const workspaceKey = context?.workspaceRef ? workspaceRefKey(context.workspaceRef) : null
    const replay =
      !context?.resumeAttempt && (source.kind === 'user' || context?.resendOf !== undefined)
        ? this.turnSources.resolve(
            conversationId,
            workspaceKey,
            this.runtimeStateStore.latestRunId(conversationId),
            message,
            context?.resendOf,
          )
        : undefined
    // Handoff and replay are separate IPC calls. Never replay on a substituted paid connection.
    if (replay && isOpenCode(effectiveRuntime)) {
      const preferred = this.deps.openCode?.connections?.preferred('opencode')
      if (context?.images?.length) throw Error('带图消息不能自动交给 OpenCode')
      if (
        !openCodeApproved(conversationId, replay.openCode, effectiveRuntime.selection) ||
        !openCodeApproved(conversationId, replay.openCode, preferred)
      )
        throw Error('OpenCode 连接已变化，请重新授权')
    }
    if (replay) source = replay.source
    const newUserMessage = source.kind === 'user' && !replay
    context?.assertSessionSource?.()
    const reviews = this.permissionManager.reviews
    let basis = replay?.basis
    if (!replay && (source.kind === 'delegation' || source.kind === 'new-session')) {
      const parent = this.runtimeStateStore.getActiveRun(source.from)
      if (!parent || parent.workspaceKey !== workspaceKey || parent.status !== 'running')
        throw Error('发起会话或本轮项目授权已变化')
      basis = reviews?.inherit(source.from, parent.runId, conversationId)
    }
    this.assertNativeCommandAllowed(message, effectiveRuntime)
    const bound = this.bindConversationRuntime(conversationId, effectiveRuntime)
    if (prediction && !agentRuntimeBindingsEqual(bound, effectiveRuntime))
      throw new Error('原会话模型连接已变化')
    const configuration = this.bindConversationConfiguration(conversationId, context?.configuration)
    const resolvedSkills = this.bindConversationSkills(conversationId, context?.skills ?? [])
    const runId = context?.runId?.trim() || `run-${randomUUID()}`
    const interactiveChat = isInteractiveChat(conversationId, context, !!worker)
    const ordinaryLocalTools = usesOrdinaryLocalTools(conversationId, context, !!worker)
    const boardDesign = !!(
      ordinaryLocalTools &&
      this.runtime.getScope(conversationId).kind === 'all' &&
      !this.getMountedBrowserTabId(context, workspaceKey) &&
      requestsBoardDesign(
        message,
        context?.resources?.some((r) => /\.kicad_pcb$/i.test(r.ref.path ?? '')),
      )
    )
    const pdfMounts =
      ordinaryLocalTools && this.runtime.getScope(conversationId).kind === 'all' && workspaceKey
        ? planPdfMounts(context?.resources, workspaceKey)?.filter(() =>
            this.deps.toolHost.isModuleEnabled('pdf'),
          )
        : undefined
    this.conversationWorkspaceKeys.set(conversationId, workspaceKey)
    let runtimeSessionMode: AgentRunConfigurationReceipt['runtimeSessionMode'] = 'new'
    const receipt = (): AgentRunConfigurationReceipt => ({
      conversationId,
      runId,
      configurationRevision: configuration.revision,
      configurationFingerprint: this.getConversationCompatibilityFingerprint(conversationId),
      runtimeSessionMode,
      skills: resolvedSkills.map((skill) => ({
        ref: { skillId: skill.skillId, version: skill.version },
        contentHash: skill.contentHash,
      })),
    })
    const attempt = context?.resumeAttempt
    // Only the verified replay can re-enter outside the session coordinator.
    const replaySlot =
      replay && workspaceKey && source.kind !== 'user' && source.kind !== 'automation'
        ? this.reserveReplay?.(conversationId, runId, workspaceKey, source)
        : undefined
    const runKey = conversationId + '\0' + runId
    const observer = this.runObserver
    let observed = false
    let binding: Awaited<ReturnType<typeof prepareConversationRun>> = null
    const preparation = this.createRunPreparation(conversationId, runId)
    const { signal } = preparation.controller
    const wait = <T>(pending: Promise<T> | T) => racePreparationAbort(signal, pending)
    const finishObserver = () =>
      void observer
        ?.afterRun({ runId })
        .catch((error) =>
          console.warn('[AgentBridge] 运行后改动报告失败:', this.extractErrorMessage(error)),
        )
    try {
      attempt?.check()
      if (dispatch) this.botRuns.set(conversationId, runId)
      const startedRun = await this.runtimeStateStore.beginRun(
        {
          permissionMode: this.permissionManager.getMode(),
          conversationId,
          runId,
          workspaceKey,
        },
        prediction,
      )
      this.runCleanups.set(runKey, (failed, message) => {
        if (observed) finishObserver()
        return binding?.finish(failed, message)
      })
      signal.throwIfAborted()
      this.forwardRunStatus(startedRun)
      const project =
        context?.workspaceRef?.kind === 'local' ? context.workspaceRef.path : undefined
      const tree = await this.executionTree(conversationId, project, runId, announced)
      this.inheritedBranches.delete(conversationId)
      replaySlot?.confirm()
      if (newUserMessage) {
        reviews?.remember(conversationId, message)
        this.onUserMessage?.(conversationId)
      }
      basis ??= reviews?.own(conversationId) ?? { messages: [], forward: [] }
      if (!prediction)
        this.turnSources.register(this.runtimeStateStore, startedRun, message, source, basis)
      reviews?.begin(conversationId, runId, basis)
      if (context?.workspaceRef?.kind === 'local')
        await wait(
          observer
            ?.beforeRun({
              conversationId,
              runId,
              workspacePath: worker?.worktreePath ?? tree?.path ?? context.workspaceRef.path,
            })
            .then(() => {
              if (signal.aborted) finishObserver()
              else observed = !prediction
            })
            .catch((error) =>
              console.warn('[AgentBridge] 运行前改动快照失败:', this.extractErrorMessage(error)),
            ),
        )
      signal.throwIfAborted()
      if (context?.automaticRuntime && !prediction) {
        await wait(
          this.prepareTaskRuntime(
            conversationId,
            preparation,
            context?.workspaceRef?.kind === 'local' ? context.workspaceRef.path : undefined,
            context?.sessionId === null,
          ),
        )
      }
      if (this.runtime.isBusy(conversationId)) {
        throw new Error('Agent 当前 Thread 已有活动任务，请等待完成或取消后重试')
      }
      if (context?.sessionId !== undefined && context.sessionId !== null) {
        const restorableSessionId = this.resolveRestorableSessionId(
          conversationId,
          context.sessionId,
          context.sessionCompatibilityFingerprint,
          workspaceKey,
        )
        if (!restorableSessionId)
          throw new Error('请求的 Runtime Session 无法在当前工作区和运行时中恢复')
        this.runtime.restoreConversation(conversationId, restorableSessionId)
        if (restorableSessionId) runtimeSessionMode = 'resumed'
      } else if (context?.sessionId === null) {
        this.runtime.restoreConversation(conversationId, null)
      }
      // Studio-issued task boundary; renderer IPC can never supply it.
      const boundRun = await wait(
        prepareConversationRun(this.runBindings, {
          conversationId,
          runId,
          workspacePath: project,
        }).then((result) => {
          if (signal.aborted || !this.runCleanups.has(runKey)) void result?.finish(true, '已取消')
          else binding = result
          return result?.run
        }),
      )
      const discussion = boundRun?.kind === 'affair-discussion' ? boundRun : undefined
      signal.throwIfAborted()
      const sendPlan = this.resolveSendPlan(
        conversationId,
        context,
        discussion ? undefined : startedRun.permissionMode,
      )
      const noTools = isTextOnlyTurn(context)
      if (sendPlan.browserTabId && noTools)
        throw new Error('纯文本回合不能绑定浏览器操作目标，请先移除该目标。')
      if (sendPlan.browserTabId) {
        await wait(this.syncVisibleBrowserPage(sendPlan.browserTabId, sendPlan.workspaceKey))
      }
      const settings = this.deps.getSettingsSnapshot?.() ?? DEFAULT_SETTINGS
      const resourceContext = await wait(
        buildAgentResourceContext({
          message,
          scope: this.runtime.getScope(conversationId),
          browserTabId: sendPlan.browserTabId,
          context,
          browserManager: noTools ? undefined : this.deps.browserManager,
          playwrightBridge: noTools ? undefined : this.deps.playwrightBridge,
          settings: {
            ...settings,
            permissionMode: startedRun.permissionMode ?? settings.permissionMode,
          },
        }),
      )
      const capability = boundRun?.kind === 'capability' ? boundRun : undefined
      if (capability && !capability.builtin) {
        if (tree || worker || dispatch || resourceContext.workspace.key !== project)
          throw Error('能力会话的项目或执行目录不匹配')
        if (capability.executionRoot) resourceContext.workspace.rootPath = capability.executionRoot
      }
      if (tree) resourceContext.workspace.rootPath = tree.path
      if (worker?.worktreePath) resourceContext.workspace.rootPath = worker.worktreePath
      preparation.controller.signal.throwIfAborted()
      const browserTask = this.startBrowserTaskIfNeeded(
        conversationId,
        message,
        sendPlan.browserTabId,
        sendPlan.workspaceKey,
        runId,
        interactiveChat && !discussion,
      )
      const syncPath = syncAddressPath(conversationId, context, {
        getScopeKind: () => this.runtime.getScope(conversationId).kind,
        hasDiscussion: !!discussion,
        hasBrowserTask: !!browserTask,
      })
      const syncAddress =
        syncPath !== undefined && asksForSyncAddress(message)
          ? await wait(this.deps.syncAddressContext?.(syncPath).catch(() => undefined))
          : undefined
      const studioContext =
        discussion?.contextText ??
        ([syncAddress, capability?.contextText].filter(Boolean).join('\n\n') || undefined)
      preparation?.controller.signal.throwIfAborted()
      // Use the same mode for the grant, executor and every approval, even after async preparation.
      const grant =
        discussion || dispatch ? undefined : retainMachineAccess(conversationId, context, !!worker)
      const machineAccess =
        grant?.automaticProject &&
        (startedRun.permissionMode !== 'auto' ||
          settings.autoProjectAccess !== 'machine' ||
          !['codex', 'claude-local', 'claude-code', 'agy'].includes(
            handoffKindOf(effectiveRuntime) ?? '',
          ) ||
          !!browserTask ||
          sendPlan.options.forceVisibleBrowser ||
          this.runtime.getScope(conversationId).kind !== 'all')
          ? undefined
          : grant
      this.conversationFileScopes.set(conversationId, machineAccess ? 'machine' : 'workspace')
      const prepared = () =>
        context?.onRunPrepared?.({
          conversationId,
          runId,
          browserTaskRunId: browserTask?.id ?? null,
        })
      if (!tree && !capability?.executionRoot) {
        await wait(prepared())
      }
      const terminalMounts = planTerminalMounts(conversationId, context, {
        getScopeKind: () => this.runtime.getScope(conversationId).kind,
        hasDiscussion: !!discussion,
      })
      const personal =
        ordinaryAgentChat(conversationId) && this.deps.personalMemory
          ? await (() => {
              const memoryTarget =
                !tree &&
                planPersonalMemory(context, {
                  ordinaryLocalTools,
                  getScopeKind: () => this.runtime.getScope(conversationId).kind,
                  hasDiscussion: !!discussion,
                  hasBrowserTask: !!browserTask,
                  runtime: effectiveRuntime,
                  sendOptions: sendPlan.options,
                })
              return this.deps.personalMemory!.prepare(
                memoryTarget
                  ? { conversation: conversationId, run: runId, ...memoryTarget }
                  : undefined,
                conversationId,
                newUserMessage ? message : '',
              )
            })().catch((error: unknown) => {
              console.warn(
                '[AgentBridge] 个人记忆准备失败',
                error instanceof Error ? error.constructor.name : typeof error,
              )
              return { reset: false, prompt: '', current: undefined, unavailable: true }
            })
          : undefined
      if (personal?.unavailable)
        console.warn(
          '[AgentBridge] 本轮个人记忆不可用，已跳过注入与记忆工具，请检查本机项目身份和记忆库',
        )
      if (personal?.reset) {
        // Commit revocation even if Stop arrived while prepare was reading memory.
        const retiredSessionId =
          this.runtime.getStatus(conversationId).sessionId ??
          this.runtimeStateStore.getSession(conversationId)?.sessionId
        this.forgetNativeSession(conversationId)
        try {
          // Unlike ordinary resets, revocation cannot roll trust back on a failed write.
          await this.runtimeStateStore.clearConversation(conversationId, runId)
          await this.deps.personalMemory?.confirmReset?.(conversationId)
        } catch {
          throw this.resetPersistenceFailure(conversationId, runId, signal.aborted)
        } finally {
          this.deliverRuntimeEvent({
            type: 'system',
            conversationId,
            runId,
            data: {
              type: 'system',
              subtype: 'runtime-selected',
              ...(retiredSessionId ? { retiredSessionId } : {}),
              sessionCompatibilityFingerprint: null,
            },
          })
        }
        runtimeSessionMode = 'new'
      }
      signal.throwIfAborted()
      const prefix = [
        studioContext,
        personal?.prompt,
        source.kind === 'delegation' ? DELEGATED_TURN_GUIDANCE : undefined,
      ]
        .filter(Boolean)
        .join('\n')
      const suggestionKey = promptSuggestionWorkspaceKey(conversationId, context, {
        workspaceKey,
        hasDiscussion: !!discussion,
        hasBrowserTask: !!browserTask,
        runtime: effectiveRuntime,
        enabled: settings.promptSuggestions,
      })
      if (!suggestionKey && context?.interactiveLocalMessage && ordinaryAgentChat(conversationId)) {
        const skipReason =
          settings.promptSuggestions === false
            ? 'disabled'
            : context.automaticRuntime
              ? 'automatic'
              : context.workspaceRef?.kind !== 'local' || !workspaceKey
                ? 'non-local-workspace'
                : discussion
                  ? 'affair-discussion'
                  : browserTask
                    ? 'browser-task'
                    : context.articlePublishingPolicy ||
                        context.imageResearchPolicy ||
                        context.disableBuiltinTools
                      ? 'policy-restricted'
                      : 'unsupported-runtime'
        console.info('[AgentSuggestion]', {
          stage: 'eligibility',
          provider: promptSuggestionRuntimeKey(effectiveRuntime),
          conversation: conversationId.slice(-8),
          run: runId.slice(-8),
          reason: skipReason,
        })
      }
      const productResources = context?.resources?.some((r) => r.kind === 'product-node')
        ? await wait(
            resolveProductMessageResources(context.resources, context.workspaceRef, signal),
          )
        : undefined
      // Snapshotting, memory and task preparation can outlive the registration.
      // Verify the exact directory again before acknowledging or starting a turn.
      if (tree) {
        await this.executionTree(conversationId, project, undefined, tree)
        preparation?.controller.signal.throwIfAborted()
        if (context?.onRunPrepared) {
          await wait(prepared())
          await this.executionTree(conversationId, project, undefined, tree)
        }
      } else if (this.worktrees && ordinaryAgentChat(conversationId)) {
        await this.executionTree(conversationId, project, undefined, null)
      }
      if (dispatch) this.requireBotWorker(conversationId, dispatch)
      if (capability?.executionRoot) {
        capability.assertCurrent?.()
        await wait(prepared())
      }
      capability?.assertCurrent?.()
      const args: Parameters<AgentRuntime['sendMessage']> = [
        buildAgentMessageWithContext(prefix ? prefix + '\n' + message : message, {
          boardDesign,
          productResources,
          pdfMounts,
          resources: context?.resources,
          terminalMounts,
          workspaceRef: context?.workspaceRef,
          automaticRuntime: usesAutomaticMessageContext(
            conversationId,
            context,
            !!discussion,
            !!worker,
          ),
          disableBuiltinTools: context?.disableBuiltinTools,
          allowedTools: context?.allowedTools,
          articlePublishingPolicy: context?.articlePublishingPolicy,
          imageResearchPolicy: context?.imageResearchPolicy,
          reviewContext: reviewContextFor(conversationId, context, !!discussion),
          skills: resolvedSkills.map((skill) => ({
            skillId: skill.skillId,
            version: skill.version,
            label: skill.label,
            description: skill.description,
            source: skill.source,
            contentHash: skill.contentHash,
            markdown: skill.markdown,
          })),
        }),
        conversationId,
        {
          ...(prediction || context?.textSignal ? { ephemeral: true as const } : {}),
          ...sendPlan.options,
          ...(worker
            ? {
                verifiedBotWorker: true as const,
                ...(dispatch
                  ? {
                      workspaceAccess:
                        worker.mode === 'readonly' ? ('readonly' as const) : ('workspace' as const),
                      workspaceDeniedRoots: this.botDataRoot ? [this.botDataRoot] : [],
                    }
                  : {}),
              }
            : {}),
          ...(boardDesign ? { boardDesign: {} } : {}),
          ...(pdfMounts?.length ? { pdfMounts } : {}),
          ...(terminalMounts?.length ? { terminalMounts } : {}),
          permissionMode: startedRun.permissionMode,
          ...(isInteractiveRequest(context) ? { interactiveLocalMessage: true } : {}),
          ...(suggestionKey
            ? { promptSuggestion: this.promptSuggestionFor(conversationId, runId, suggestionKey) }
            : {}),
          agentGoal: message,
          runId,
          ...(() => {
            if (this.defaultAgentConfig.type === 'cclink-agent') return {}
            const resolvedModelId = resolveEffectiveRuntimeModel(
              context?.modelId,
              settings.defaultRuntimeModels,
              localModelRuntimeKeyOf(bound),
            )
            return resolvedModelId ? { modelId: resolvedModelId } : {}
          })(),
          images: context?.images,
          ...(tree
            ? { execution: 'session-worktree' as const }
            : capability?.executionRoot
              ? { execution: 'capability-definition' as const }
              : {}),
          workspacePath: resourceContext.workspace.rootPath ?? undefined,
          resourceContext,
          // Bot history stays visible in Studio. Only the trusted native session may carry it
          // into a turn, otherwise the renderer snapshot can replay a revoked rule or role.
          // Once a fresh native session exists, handoff uses the renderer’s
          // history after the latest reconciled boundary.
          continuity: continuityFor(
            conversationId,
            context,
            this.runtimeStateStore.hasContextReset(conversationId),
          ),
          articlePublishingPolicy: context?.articlePublishingPolicy,
          imageResearchPolicy: context?.imageResearchPolicy,
          ...(hasOnlyImageAttachments(conversationId, context, resourceContext)
            ? { onlyImageAttachments: true as const }
            : {}),
          externalInput: hasExternalInput(context, resourceContext),
          ...(discussion ? { affairDiscussion: discussion.policy } : {}),
          ...(machineAccess ? { machineAccess } : {}),
          studioInstructions: STUDIO_INSTRUCTIONS,
        },
      ]
      if (attempt) {
        const kind = handoffKindOf(bound)
        if (
          !kind ||
          this.runtime.getBackendType(conversationId) === 'cclink-agent' ||
          this.runtimeStateStore.getRun(conversationId, runId)?.status !== 'running'
        )
          throw Error('续接运行或本机算力位已变化')
        attempt.dispatch(kind, receipt())
        this.resumeDispatches.set(conversationId, attempt)
      }
      signal.throwIfAborted()
      if (personal?.current && !personal.current()) throw Error('个人记忆授权已变化，请重新发送')
      this.finishRunPreparation(conversationId, preparation, true)
      await this.runtime.sendMessage(...args)
      if (attempt) {
        // A cancelled backend may also resolve its send without submitting.
        if (this.runtimeStateStore.getRun(conversationId, runId)?.status === 'running')
          attempt.returned()
        else attempt.failed()
      }
    } catch (error) {
      attempt?.failed(error)
      replaySlot?.release()
      const current = this.runtimeStateStore.getRun(conversationId, runId)
      if (dispatch && !this.runCleanups.has(runKey) && this.botRuns.get(conversationId) === runId)
        this.botRuns.delete(conversationId)
      if (
        preparation.controller.signal.aborted ||
        current?.status === 'cancelling' ||
        current?.status === 'cancelled'
      ) {
        await this.finishCancellation(conversationId, runId)
        throw sanitizedAgentError(error)
      }
      if (
        context?.callerHandlesFailure &&
        current?.status === 'running' &&
        this.runsWithVisibleOutput.has(runKey)
      ) {
        await this.handleRuntimeEvent({
          type: 'error',
          conversationId,
          runId,
          data: {
            type: 'error',
            code: this.extractErrorCode(error) ?? 'runtime_error',
            message: this.extractErrorMessage(error),
          },
        })
      } else {
        if (current?.status === 'running') {
          this.failActiveBrowserTask(conversationId, error)
          const terminal = await this.finishRun(conversationId, runId, 'failed', {
            startRejected: !this.runsWithVisibleOutput.has(runKey),
            code: this.extractErrorCode(error) ?? 'run_start_failed',
            message: this.extractErrorMessage(error),
          })
          if (terminal) this.forwardRunStatus(terminal)
        }
        throw sanitizedAgentError(error)
      }
    } finally {
      this.runsWithVisibleOutput.delete(runKey)
      if (attempt && this.resumeDispatches.get(conversationId) === attempt)
        this.resumeDispatches.delete(conversationId)
      this.finishRunPreparation(conversationId, preparation)
    }
    return receipt()
  }

  async sendScheduledTaskMessage(input: {
    message: string
    conversationId: string
    runId: string
    workspacePath: string
    taskId: string
    taskRevision: number
    readRoots: string[]
    webSearch?: ScheduledSearchAccess
  }): Promise<void> {
    if (this.configurationChangePending) {
      throw new Error('Agent 配置正在切换，请稍后重试')
    }
    const activeRun = this.runtimeStateStore.getActiveRun(input.conversationId)
    if (activeRun) throw new Error(`Agent 当前 Thread 已有活动任务: ${activeRun.runId}`)
    this.bindConversationRuntime(input.conversationId, NEW_LOCAL_AGENT_RUNTIME_BINDING)
    const workspaceKey = workspaceRefKey({ kind: 'local', path: input.workspacePath })
    this.conversationWorkspaceKeys.set(input.conversationId, workspaceKey)
    const preparation = this.createRunPreparation(input.conversationId, input.runId)
    try {
      const startedRun = await this.runtimeStateStore.beginRun({
        permissionMode: this.permissionManager.getMode(),
        conversationId: input.conversationId,
        runId: input.runId,
        workspaceKey,
      })
      this.turnSources.register(
        this.runtimeStateStore,
        startedRun,
        input.message,
        { kind: 'automation' },
        { messages: [], forward: [] },
      )
      this.forwardRunStatus(startedRun)
      await this.prepareTaskRuntime(input.conversationId, preparation, input.workspacePath)
      this.finishRunPreparation(input.conversationId, preparation, true)
      const tools = planScheduledTaskTools(!!input.webSearch?.isGranted())
      await this.runtime.sendMessage(input.message, input.conversationId, {
        permissionMode: startedRun.permissionMode,
        runId: input.runId,
        workspacePath: input.workspacePath,
        allowedTools: tools.allowedTools,
        disableBuiltinTools: true,
        scheduledTaskPolicy: {
          origin: 'scheduled-task',
          taskId: input.taskId,
          taskRevision: input.taskRevision,
          runId: input.runId,
          workspaceRoot: input.workspacePath,
          readRoots: input.readRoots,
          allowedTools: tools.policyTools,
          ...(input.webSearch ? { webSearch: input.webSearch } : {}),
        },
      })
    } catch (error) {
      await this.finishRejectedOperation(input.conversationId, input.runId, preparation, error)
      throw sanitizedAgentError(error)
    } finally {
      this.finishRunPreparation(input.conversationId, preparation)
    }
  }

  onRuntimeEvent(listener: (event: AgentRuntimeEvent) => void): () => void {
    this.runtimeListeners.add(listener)
    return () => this.runtimeListeners.delete(listener)
  }

  /**
   * 为应用内部能力执行一次无工具、无会话续接的文本生成。
   * 结果不会进入普通 Agent 对话流；调用方仍需对文本做领域 schema 校验。
   */
  async requestInternalText(input: {
    images?: TextRequest['images']
    purpose: string
    prompt: string
    workspacePath?: string
    timeoutMs?: number
    signal?: AbortSignal
    predictionBinding?: AgentRuntimeBinding
    modelId?: string | null
  }): Promise<string> {
    return this.internalText(input)
  }
  async runTextWithFallback(input: TextRequest) {
    return runText(
      input,
      async (slot) => {
        if (this.configurationChangePending) throw Error('配置切换中')
        if (slot === 'claude-local') {
          await this.prepareLocalClaude()
          if (!this.localClaudeStatus?.installed) throw Error('未安装本机 Claude')
        } else {
          const ready = await selectAutomaticTaskAgent({
            order: [slot],
            signal: input.signal,
            claudeConfig: this.defaultAgentConfig,
          })
          if (handoffKindOf(ready.binding) !== slot) throw Error('引擎不匹配')
        }
      },
      async (slot) => {
        let model: string | undefined
        const text = await this.internalText(input, {
          binding: handoffBinding(slot),
          report: (value) => {
            model = value
          },
        })
        return { text, model }
      },
    )
  }
  private async internalText(
    input: Parameters<AgentBridge['requestInternalText']>[0],
    explicit?: { binding: AgentRuntimeBinding; report: (model: string | undefined) => void },
  ): Promise<string> {
    if (this.configurationChangePending) {
      throw new Error('Agent 配置正在切换，请稍后重试')
    }
    const conversationId = `internal-${input.purpose}-${randomUUID()}`
    const runId = `run-${randomUUID()}`
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 180_000, 10_000), 300_000)
    input.signal?.throwIfAborted()
    if (input.predictionBinding) this.predictionConversationId = conversationId
    this.rendererSuppressedConversationIds.add(conversationId)

    let cancel: (() => void) | undefined
    let cancellation: Promise<unknown> | undefined
    let timer: ReturnType<typeof setTimeout> | null = null
    let unsubscribe: () => void = () => undefined
    try {
      const result = new Promise<string>((resolve, reject) => {
        const finish = (callback: () => void): void => {
          if (timer) clearTimeout(timer)
          unsubscribe()
          callback()
        }
        unsubscribe = this.onRuntimeEvent((event) => {
          if (event.conversationId !== conversationId || event.runId !== runId) return
          if (event.type === 'complete') {
            const text =
              event.data && typeof event.data === 'object'
                ? (event.data as { result?: unknown }).result
                : null
            if (this.isErrorResult(event.data)) {
              finish(() => reject(new Error(this.extractErrorMessage(event.data))))
              return
            }
            if (typeof text !== 'string' || !text.trim()) {
              finish(() => reject(new EmptyInternalText('Agent 未返回可解析的文本结果')))
              return
            }
            explicit?.report(reportedModel(event.data))
            finish(() => resolve(text.trim()))
          } else if (event.type === 'error') {
            finish(() => reject(new Error(this.extractErrorMessage(event.data))))
          }
        })
        cancel = () => {
          cancellation = this.abort(conversationId, runId, !!input.predictionBinding).catch(
            () => undefined,
          )
          finish(() => reject(new Error('已取消提炼')))
        }
        input.signal?.addEventListener('abort', cancel, { once: true })
        // Manual prediction has one end-to-end deadline including queueing and startup.
        if (!input.predictionBinding)
          timer = setTimeout(() => {
            void this.abort(conversationId, runId).catch(() => undefined)
            finish(() => reject(new Error('Agent 生成超时，请稍后重试')))
          }, timeoutMs)
      })

      // Observe rejection immediately even when a backend holds sendMessage until completion.
      void result.catch(() => undefined)
      const sending = this.sendMessage(input.prompt, conversationId, {
        images: input.images,
        automaticRuntime: !explicit,
        ...(explicit ? { runtimeBinding: explicit.binding, textSignal: input.signal } : {}),
        ...(input.predictionBinding
          ? {
              runtimeBinding: input.predictionBinding,
              predictionSignal: input.signal,
              modelId: input.modelId,
            }
          : {}),
        runId,
        workspaceRef: input.workspacePath
          ? { kind: 'local', path: input.workspacePath }
          : { kind: 'global' },
        allowedTools: [],
        disableBuiltinTools: true,
      })
      const text = await Promise.race([sending.then(() => result), result])
      await sending
      return text
    } finally {
      if (timer) clearTimeout(timer)
      if (cancel) input.signal?.removeEventListener('abort', cancel)
      unsubscribe()
      if ((explicit || input.predictionBinding) && cancellation) await cancellation
      await this.closeConversation(conversationId).catch(() => undefined)
      this.rendererSuppressedConversationIds.delete(conversationId)
      if (this.predictionConversationId === conversationId)
        this.predictionConversationId = undefined
    }
  }

  async getContextUsage(
    conversationId = DEFAULT_CONVERSATION_ID,
  ): Promise<AgentContextUsageSnapshot | null> {
    return this.runtime.getContextUsage(conversationId)
  }

  async compactConversation(
    conversationId: string,
    payload: AgentCompactConversationPayload,
  ): Promise<void> {
    if (this.configurationChangePending) throw new Error('Agent 配置正在切换，请稍后重试')
    if (isOwnerConversationId(conversationId)) throw Error('旧版 Bot 会话已停用')
    if (!supportsManualCompaction(this.getConversationRuntimeBinding(conversationId))) {
      throw new Error('当前 Agent 运行环境暂不支持手动压缩上下文')
    }
    if (this.isBusy(conversationId) || this.runtimeStateStore.getActiveRun(conversationId))
      throw new Error('Agent 正在响应中，暂时不能压缩上下文')
    this.bindConversationConfiguration(conversationId, payload.configuration)
    const sessionId = payload.sessionId.trim()
    if (!sessionId) throw new Error('当前会话还没有可压缩的 Agent 会话')
    const compatibleSessionId = this.resolveRestorableSessionId(
      conversationId,
      sessionId,
      payload.sessionCompatibilityFingerprint,
      payload.workspaceRef ? workspaceRefKey(payload.workspaceRef) : null,
    )
    if (!compatibleSessionId) {
      throw new Error('当前 Agent 会话与已启用的运行时不兼容，请发送新消息开始新会话')
    }
    const workspacePath =
      payload.workspaceRef?.kind === 'local' ? payload.workspaceRef.path : undefined
    const workspaceKey = payload.workspaceRef ? workspaceRefKey(payload.workspaceRef) : null
    const runId = payload.runId?.trim() || `compact-${randomUUID()}`
    this.conversationWorkspaceKeys.set(conversationId, workspaceKey)
    const preparation = this.createRunPreparation(conversationId, runId)
    const { signal } = preparation.controller
    try {
      const startedRun = await this.runtimeStateStore.beginRun({
        conversationId,
        runId,
        workspaceKey,
        permissionMode: this.permissionManager.getMode(),
      })
      signal.throwIfAborted()
      this.turnSources.register(
        this.runtimeStateStore,
        startedRun,
        payload.instructions ?? '',
        { kind: 'automation' },
        { messages: [], forward: [] },
      )
      this.forwardRunStatus(startedRun)
      const tree = await this.executionTree(conversationId, workspacePath, runId)
      const resourceContext =
        tree || payload.workspaceRef?.kind === 'global'
          ? await buildAgentResourceContext({
              message: payload.instructions ?? '',
              scope: this.runtime.getScope(conversationId),
              browserTabId: null,
              context: { workspaceRef: payload.workspaceRef },
              settings: this.deps.getSettingsSnapshot?.() ?? DEFAULT_SETTINGS,
            })
          : undefined
      if (this.worktrees && ordinaryAgentChat(conversationId))
        await this.executionTree(conversationId, workspacePath, undefined, tree ?? null)
      this.finishRunPreparation(conversationId, preparation, true)
      if (tree && resourceContext) resourceContext.workspace.rootPath = tree.path
      this.runtime.restoreConversation(conversationId, compatibleSessionId)
      await this.runtime.compactConversation(conversationId, payload.instructions, {
        permissionMode: startedRun.permissionMode,
        runId,
        workspacePath: tree?.path ?? workspacePath,
        ...(tree ? { execution: 'session-worktree' as const } : {}),
        resourceContext,
        studioInstructions: STUDIO_INSTRUCTIONS,
      })
    } catch (error) {
      await this.finishRejectedOperation(conversationId, runId, preparation, error)
      throw sanitizedAgentError(error)
    } finally {
      this.finishRunPreparation(conversationId, preparation)
    }
  }

  private resolveSendPlan(
    conversationId: string,
    context?: AgentSendMessageContext,
    mode?: AgentSendOptions['permissionMode'],
  ): {
    options: AgentSendOptions
    browserTabId: string | null
    workspaceKey: string | null
  } {
    const scope = this.runtime.getScope(conversationId)
    const workspaceKey = context?.workspaceRef ? workspaceRefKey(context.workspaceRef) : null
    const explicitBrowserTabId = this.getMountedBrowserTabId(context, workspaceKey)
    const scopedBrowserTabId = scope.kind === 'browser' ? scope.instanceId : null
    this.assertBrowserWorkspace(scopedBrowserTabId, workspaceKey)
    const browserTabId = explicitBrowserTabId ?? scopedBrowserTabId
    return {
      options: planSendOptions({
        context,
        scopeKind: scope.kind,
        explicitBrowserTabId,
        browserTabId,
        permissionMode: mode,
      }),
      browserTabId,
      workspaceKey,
    }
  }

  private getMountedBrowserTabId(
    context: AgentSendMessageContext | undefined,
    workspaceKey: string | null,
  ): string | null {
    // The renderer sends the page to operate last. Never fall back to another page here: a Tab not
    // visited since a restart has no view yet, and the tools must refuse rather than use a wrong one.
    for (const resource of [...(context?.resources ?? [])].reverse()) {
      if ((resource.kind === 'browser' || resource.ref.type === 'browser') && resource.ref.tabId) {
        if (resource.ref.workspaceKey !== undefined && resource.ref.workspaceKey !== workspaceKey) {
          throw new Error('挂载的浏览器资源不属于当前会话项目，已拒绝跨项目操作')
        }
        this.assertBrowserWorkspace(resource.ref.tabId, workspaceKey)
        return resource.ref.tabId
      }
    }
    return null
  }

  private assertBrowserWorkspace(tabId: string | null, workspaceKey: string | null): void {
    if (!tabId) return
    const actualWorkspaceKey = this.deps.browserManager?.getViewWorkspaceKey?.(tabId)
    if (actualWorkspaceKey !== undefined && actualWorkspaceKey !== workspaceKey) {
      throw new Error('浏览器 Tab 不属于当前会话项目，已拒绝跨项目操作')
    }
  }

  private async syncVisibleBrowserPage(
    tabId: string | null,
    workspaceKey: string | null,
  ): Promise<void> {
    if (this.deps.playwrightBridge?.onDemand) return
    const visibleTabId = tabId ?? this.deps.browserManager?.getViewIdForWorkspace?.(workspaceKey)
    if (!visibleTabId) return
    this.assertBrowserWorkspace(visibleTabId, workspaceKey)
    try {
      await this.deps.playwrightBridge?.switchToPage(visibleTabId)
    } catch (error) {
      const message = this.extractErrorMessage(error)
      console.warn(`[AgentBridge] 同步可视浏览器页失败 tabId=${visibleTabId}:`, message)
    }
  }

  /** 补充只交给仍在执行的精确 Run，接收事实由后端回执确认。 */
  async supplement(
    conversationId: string,
    input: import('../../shared/agent-protocol').AgentSupplementInput,
  ): Promise<import('../../shared/agent-protocol').AgentSupplementResult> {
    const run = this.runtimeStateStore.getRun(conversationId, input.runId)
    if (run?.status !== 'running' || this.runtime.getStatus(conversationId).runId !== input.runId) {
      return { status: 'rejected', error: '原任务已结束或正在停止，补充未发送' }
    }
    const backend = this.runtime.getBackend(conversationId)
    if (!backend.supplement) return { status: 'rejected', error: '当前 Runtime 不支持补充当前任务' }
    const result = await backend.supplement(input)
    if (result.status === 'received') {
      this.onUserMessage?.(conversationId)
      this.permissionManager.reviews?.supplement(conversationId, input.runId, input.content)
      const runtime = this.deps.browserTaskRuntime
      const task = runtime?.getTaskForAgentRun(conversationId, input.runId, run.workspaceKey)
      if (task) runtime?.supplementRequirement(task.id, input.content)
    }
    return result
  }

  canAbortRun(conversationId: string, runId: string): boolean {
    // The ledger stays cancelling after a rejected abort. Only offer another
    // attempt once the previous request has settled.
    if (this.cancellingRuns.has(`${conversationId}\0${runId}`)) return false
    const preparation = this.preparingRuns.get(conversationId)
    if (preparation?.runId === runId) return !preparation.controller.signal.aborted
    return (
      this.runtime.getConversationIds().includes(conversationId) &&
      !this.cancellationError(conversationId, runId)
    )
  }

  private cancellationError(conversationId: string, runId: string): string | undefined {
    if (this.runtime.getStatus(conversationId).runId !== runId)
      return '目标 run 当前不由该 Runtime 执行'
    if (!this.runtime.supportsExactCancellation(conversationId))
      return 'cclink-agent HTTP/SSE 服务缺少按 request_id 精确取消接口；Studio 未把断开流伪装成取消完成'
  }

  private async finishRejectedOperation(
    conversationId: string,
    runId: string,
    preparation: AgentRunPreparation,
    error: unknown,
  ) {
    const current = this.runtimeStateStore.getRun(conversationId, runId)
    if (
      preparation.controller.signal.aborted ||
      current?.status === 'cancelling' ||
      current?.status === 'cancelled'
    )
      return this.finishCancellation(conversationId, runId)
    const terminal = await this.finishRun(conversationId, runId, 'failed', {
      code: 'run_start_failed',
      message: this.extractErrorMessage(error),
    })
    if (terminal) this.forwardRunStatus(terminal)
  }

  private async finishCancellation(conversationId: string, runId: string) {
    const current = this.runtimeStateStore.getRun(conversationId, runId)
    if (!current || current.status === 'cancelled') return
    // For an active backend the first abort request already cancelled both.
    if (this.preparingRuns.get(conversationId)?.runId === runId) {
      this.permissionManager.cancelForRun(conversationId, runId)
      this.cancelActiveBrowserTask(conversationId)
    }
    this.runtime.releaseCancellationReservation(conversationId, runId)
    const terminal = await this.finishRun(conversationId, runId, 'cancelled')
    if (terminal) this.forwardRunStatus(terminal)
  }

  async abort(
    conversationId: string,
    runId: string,
    waitForCompletion = false,
  ): Promise<AgentAbortResult> {
    const existing = this.runtimeStateStore.getRun(conversationId, runId)
    if (!existing) return { accepted: false, run: null, error: '未找到目标 Agent run' }
    if (
      existing.status === 'succeeded' ||
      existing.status === 'failed' ||
      existing.status === 'cancelled'
    ) {
      return { accepted: existing.status === 'cancelled', run: existing }
    }
    const key = `${conversationId}\0${runId}`
    if (existing.status === 'cancelling' && this.cancellingRuns.has(key)) {
      if (waitForCompletion) await this.cancellingRuns.get(key)
      return { accepted: true, run: existing }
    }
    const preparation = this.preparingRuns.get(conversationId)
    if (preparation?.runId === runId) {
      // Stop before awaiting persistence so a completed probe cannot launch a model turn.
      preparation.controller.abort(new Error('Agent 启动准备已取消'))
      const cancellation = preparation.done.finally(() => {
        if (this.cancellingRuns.get(key) === cancellation) this.cancellingRuns.delete(key)
      })
      this.cancellingRuns.set(key, cancellation)
      const cancelling = await this.runtimeStateStore.markCancelling(conversationId, runId)
      if (
        cancelling?.status === 'cancelling' &&
        this.getRunStatus(conversationId, runId)?.status === 'cancelling'
      )
        this.forwardRunStatus(cancelling)
      if (waitForCompletion) await cancellation
      return { accepted: true, run: cancelling }
    }
    const error = this.cancellationError(conversationId, runId)
    if (error) return { accepted: false, run: existing, error }

    this.runtime.reserveCancellation(conversationId, runId)
    const marking = this.runtimeStateStore.markCancelling(conversationId, runId)
    const cancellation = marking
      .then(async (record) => {
        const current = this.getRunStatus(conversationId, runId) ?? record
        if (current?.status !== 'cancelling') {
          this.runtime.releaseCancellationReservation(conversationId, runId)
          return
        }
        if (existing.status === 'running') this.forwardRunStatus(current)
        try {
          await this.runtime.abort(conversationId, runId)
        } catch (error) {
          if (this.runtime.getStatus(conversationId).runId === runId) {
            const restored = await this.runtimeStateStore.resumeAfterFailedAbort(
              conversationId,
              runId,
              '停止失败，任务仍在运行，请重试。' + this.extractErrorMessage(error),
            )
            if (restored) this.forwardRunStatus(restored)
            throw sanitizedAgentError(error)
          }
        }
        if (this.getRunStatus(conversationId, runId)?.status !== 'cancelling') return
        const terminal = await this.finishRun(conversationId, runId, 'cancelled')
        if (terminal) this.forwardRunStatus(terminal)
      })
      .finally(() => {
        if (this.cancellingRuns.get(key) === cancellation) this.cancellingRuns.delete(key)
      })
    this.cancellingRuns.set(key, cancellation)
    void cancellation.catch((error) => {
      console.warn(
        '[AgentBridge] run 取消尚未确认',
        conversationId,
        runId,
        this.extractErrorMessage(error),
      )
    })
    if (
      existing.status === 'running' &&
      this.getRunStatus(conversationId, runId)?.status === 'cancelling'
    ) {
      this.permissionManager.cancelForRun(conversationId, runId)
      this.cancelActiveBrowserTask(conversationId)
    }
    const record = await marking
    const cancelling = this.getRunStatus(conversationId, runId) ?? record
    if (!cancelling) return { accepted: false, run: null, error: '未找到目标 Agent run' }
    if (cancelling.status !== 'cancelling') {
      return {
        accepted: cancelling.status === 'cancelled',
        run: cancelling,
        error: cancelling.status === 'cancelled' ? undefined : '目标任务已自然结束',
      }
    }
    if (waitForCompletion) await cancellation
    return { accepted: true, run: cancelling }
  }

  getRunStatus(conversationId: string, runId: string): AgentRuntimeRunRecord | null {
    return this.runtimeStateStore.getRun(conversationId, runId)
  }

  getActiveBrowserTask(conversationId: string): BrowserTaskRun | null {
    return (
      this.deps.browserTaskRuntime?.getActiveTaskForConversation(
        conversationId,
        this.conversationWorkspaceKeys.get(conversationId),
      ) ?? null
    )
  }

  getRuntimeIdentity(conversationId: string): {
    agentRuntimeBindingKey: string
    agentRuntimeEpoch: number
  } {
    return {
      agentRuntimeBindingKey: this.getRuntimeBindingKey(conversationId),
      agentRuntimeEpoch: this.runtimeEpoch,
    }
  }

  /** 获取后端状态 */
  getStatus(conversationId = DEFAULT_CONVERSATION_ID): {
    contextBoundary?: AgentRuntimeRunRecord['contextBoundary']
    connected: boolean
    busy: boolean
    runId: string | null
    sessionId: string | null
    runtimeBinding: AgentRuntimeBinding
    sessionCompatibilityFingerprint: string | null
    runtimeProvenance: ClaudeRuntimeProvenance | null
    conversationConfiguration: AgentConversationConfiguration
    fileScope?: 'machine' | 'workspace'
    permissionMode?: AgentRuntimeRunRecord['permissionMode']
    sessionRef: string | null
    ready: boolean
    codexDiagnostic?: import('../../shared/codex-runtime').CodexRuntimeDiagnostic
    nativeSchedulingPolicy?: typeof CLAUDE_NATIVE_SCHEDULING_POLICY_STATUS
  } {
    const status = this.runtime.getStatus(conversationId)
    const active = this.runtimeStateStore.getActiveRun(conversationId)
    const conversationConfiguration = this.getConversationConfiguration(conversationId)
    return {
      ...status,
      ...this.runtimeStateStore.contextProjection(conversationId),
      busy: this.isBusy(conversationId),
      runId: status.runId ?? this.preparingRuns.get(conversationId)?.runId ?? active?.runId ?? null,
      permissionMode: active?.permissionMode,
      runtimeBinding: this.getConversationRuntimeBinding(conversationId),
      sessionCompatibilityFingerprint: this.getConversationCompatibilityFingerprint(conversationId),
      conversationConfiguration,
      fileScope: this.conversationFileScopes.get(conversationId),
      runtimeProvenance:
        this.runtime.getBackendType(conversationId) === 'local-claude-code' &&
        this.getConversationRuntimeBinding(conversationId).kind !== 'claude-local'
          ? this.runtimeProvenance
          : null,
      sessionRef: this.getSessionDiagnosticRef(status.sessionId),
      ready: true,
      ...(this.runtime.getBackendType(conversationId) === 'local-claude-code'
        ? { nativeSchedulingPolicy: CLAUDE_NATIVE_SCHEDULING_POLICY_STATUS }
        : {}),
    }
  }

  /** 后端是否正在处理一条消息（响应进行中） */
  isBusy(conversationId = DEFAULT_CONVERSATION_ID): boolean {
    return (
      this.switching.has(conversationId) ||
      this.preparingRuns.has(conversationId) ||
      this.runtime.isBusy(conversationId)
    )
  }

  hasActiveWork(): boolean {
    return (
      this.switching.size > 0 ||
      this.preparingRuns.size > 0 ||
      this.runtimeStateStore.hasActiveRuns() ||
      this.runtime.getConversationIds().some((id) => this.runtime.isBusy(id))
    )
  }

  async beginConfigurationChange(): Promise<boolean> {
    if (this.manualPrediction && !(await this.drainPromptSuggestion())) return false
    if (this.configurationChangePending || this.manualPrediction || this.hasActiveWork())
      return false
    this.configurationChangePending = true
    return true
  }

  endConfigurationChange(): void {
    this.configurationChangePending = false
  }

  private readonly switching = new Set<string>()
  private readonly claudeReplies = new Map<string, { runId: string; uuid: string }>()

  async branchConversation(
    id: string,
    input: BranchRequest,
    current: () => boolean,
  ): Promise<BranchResult> {
    const source = this.runtimeStateStore.getSession(id)
    if (
      !ordinaryAgentChat(id) ||
      input.workspaceRef.kind !== 'local' ||
      !source ||
      source.workspaceKey !== input.workspaceRef.path ||
      source.sessionId !== input.sessionId ||
      source.compatibilityFingerprint !== input.fingerprint ||
      !source.branchPoints?.some((p) => p.runId === input.runId) ||
      !this.resolveRestorableSessionId(id, input.sessionId, input.fingerprint, source.workspaceKey)
    )
      return {
        success: false,
        retryable: false,
        error: '此回复缺少匹配的原生会话位置，无法精确分支',
      }
    if (this.isBusy(id) || this.runtimeStateStore.getActiveRun(id))
      return { success: false, retryable: true, error: '请等待当前任务结束' }
    this.switching.add(id)
    try {
      const root = input.workspaceRef.path
      const tree = await this.executionTree(id, root)
      if (!current()) return { success: false, error: '项目已切换，未创建分支' }
      const fork = await forkNativeConversation(
        source,
        input.runId,
        this.claudeConfigDir,
        tree?.path ?? root,
      )
      const conversationId = 'agent-' + Date.now() + '-' + randomUUID().replaceAll('-', '')
      if (!current() || this.runtimeStateStore.getSession(id)?.sessionId !== source.sessionId)
        return { success: false, error: '项目或会话已经变化，未切换到分支' }
      const child: TrustedAgentSessionRecord = {
        ...source,
        conversationId,
        sessionId: fork.sessionId,
        branchPoints: fork.points,
        updatedAt: Date.now(),
      }
      try {
        if (tree) {
          const inherited = await this.worktrees!.inherit(id, conversationId, root)
          if (inherited.kind !== 'bound' || !isDeepStrictEqual(inherited.tree, tree)) throw Error()
        } else await this.executionTree(id, root, undefined, null)
        await this.runtimeStateStore.rememberSession(child)
        if (!current()) throw Error()
        this.runtime.setScope(structuredClone(this.runtime.getScope(id)), conversationId)
        if (tree) this.inheritedBranches.set(conversationId, { root, source: id })
      } catch {
        await this.runtimeStateStore.clearSession(conversationId)
        if (tree) await this.worktrees!.releaseInherited(conversationId, root)
        return { success: false, error: '项目已切换或分支保存失败，原会话已保留' }
      }
      return { success: true, conversationId, sessionId: child.sessionId }
    } catch {
      return {
        success: false,
        error: '无法核验原生分支，请检查运行时版本及本机历史记录。原会话已保留。',
      }
    } finally {
      this.switching.delete(id)
    }
  }

  async handoff(
    id: string,
    request: HandoffRequest,
    stillCurrent: () => boolean,
  ): Promise<HandoffResult> {
    const workspace = request.workspaceRef
    if (
      !ordinaryAgentChat(id) ||
      !workspace ||
      workspace.kind === 'remote' ||
      this.switching.has(id) ||
      this.runtimeStateStore.hasActiveRuns(id)
    )
      throw Error('只能交接已停止的普通本机会话')
    const key = workspaceRefKey(workspace)
    const check = () => {
      const live = this.runtime.getStatus(id)
      const source = this.conversationRuntimeBindings.get(id)
      const previous = this.runtimeStateStore.getSession(id)
      if (
        !stillCurrent() ||
        this.configurationChangePending ||
        this.runtimeStateStore.hasActiveRuns(id) ||
        live.connected ||
        live.runId ||
        this.preparingRuns.has(id) ||
        (source && handoffKindOf(source) !== request.from) ||
        (previous && previous.workspaceKey !== key) ||
        (this.conversationWorkspaceKeys.has(id) && this.conversationWorkspaceKeys.get(id) !== key)
      )
        throw Error('原会话仍在运行，或工作空间和运行环境已变化')
      if (request.quotaRunId) {
        const run = this.runtimeStateStore.getRun(id, request.quotaRunId)
        if (
          !source ||
          isOpenCode(source) ||
          this.runtimeStateStore.latestRunId(id) !== request.quotaRunId ||
          run?.status !== 'failed' ||
          run.workspaceKey !== key ||
          run.errorCode !== 'quota_exhausted'
        )
          throw Error('未确认当前任务额度耗尽')
      }
    }
    this.switching.add(id)
    if (this.manualPrediction?.input.conversationId === id) this.manualPrediction.controller.abort()
    try {
      await this.runtime.getBackend(id).waitForTerminalCleanup?.()
      check()
      const skipped: string[] = []
      const ordered = !!request.quotaRunId || request.next || request.targets.length > 1
      for (const target of new Set(request.targets)) {
        if (target === request.from) continue
        let binding: AgentRuntimeBinding
        try {
          if (target === 'opencode') {
            if (workspace.kind !== 'local') throw Error('OpenCode 仅用于普通本地项目会话')
            const status = await this.deps.openCode?.action({ action: 'status' })
            if (!status?.version || !status.configured || !status.model)
              throw Error('请在设置 → API Key 与连接 → 本机 OpenCode 完成安装和配置')
            if (ordered && !openCodeApproved(id, request.openCode, status.selection))
              throw Error('请确认当前 OpenCode 连接和 API 计费')
          } else if (target === 'claude-local') {
            await this.prepareLocalClaude()
            if (!this.localClaudeStatus?.installed) throw Error('未安装')
          } else if (target === 'agy') {
            // A manual switch stays immediate: the menu shows the login state and a send reports
            // it. An automatic relay must know, or it would stop at an unusable slot.
            const agy = await probeAcpRuntime(
              AGY_PROFILE,
              AbortSignal.timeout(16000),
              !!request.quotaRunId,
            )
            if (agy.state !== 'ready') throw Error(agy.message)
          } else {
            if (target === 'claude-code') {
              const settings = this.deps.getSettingsSnapshot?.() ?? DEFAULT_SETTINGS
              if (
                request.api?.provider !== settings.provider ||
                request.api.modelName !== settings.modelName ||
                request.api.apiBaseUrl !== settings.apiBaseUrl
              )
                throw Error('请确认当前服务商和 API 计费')
            }
            await selectAutomaticTaskAgent({
              workspacePath: workspace.kind === 'local' ? workspace.path : undefined,
              claudeConfig: this.defaultAgentConfig,
              signal: AbortSignal.timeout(16000),
              order: [target],
            })
          }
          binding = this.resolveRuntimeBinding(id, handoffBinding(target))
          if (
            ordered &&
            isOpenCode(binding) &&
            !openCodeApproved(id, request.openCode, binding.selection)
          )
            throw Error('OpenCode 连接已变化，请重新授权')
        } catch (error) {
          skipped.push(handoffLabels[target] + ' · ' + this.extractErrorMessage(error))
          continue
        }
        check()
        const config = this.configForBinding(id, binding)
        const oldSession = this.runtimeStateStore.getSession(id)
        await this.runtimeStateStore.clearSession(id)
        try {
          check()
          if (
            ordered &&
            isOpenCode(binding) &&
            !openCodeApproved(
              id,
              request.openCode,
              this.deps.openCode?.connections?.preferred('opencode'),
            )
          )
            throw Error('OpenCode 连接已变化，请重新授权')
        } catch (error) {
          if (oldSession) await this.runtimeStateStore.rememberSession(oldSession)
          throw sanitizedAgentError(error)
        }
        this.sessionDiagnosticRefs.delete(this.runtime.getStatus(id).sessionId)
        this.trustedClaudeSessions.delete(id)
        this.runtime.resetSession(id)
        this.runtime.bindConversationBackend(id, config)
        this.conversationRuntimeBindings.set(id, binding)
        this.conversationWorkspaceKeys.set(id, key)
        if (request.quotaRunId)
          this.turnSources.handoff(
            id,
            request.quotaRunId,
            target === 'opencode' ? request.openCode : undefined,
          )
        return {
          target,
          skipped,
          ...('selection' in binding && binding.selection ? { binding } : {}),
        }
      }
      throw Error(skipped.join('；') || '没有其他可用算力位')
    } finally {
      this.switching.delete(id)
    }
  }

  /** 重置会话 */
  resetSession(conversationId = DEFAULT_CONVERSATION_ID): void {
    if (
      this.preparingRuns.has(conversationId) ||
      this.runtimeStateStore.hasActiveRuns(conversationId)
    )
      throw Error('Agent 当前 Thread 已有活动任务')
    this.forgetNativeSession(conversationId)
    this.persistSessionChange(this.runtimeStateStore.clearSession(conversationId))
  }

  private forgetNativeSession(conversationId: string) {
    const sessionId = this.runtime.getStatus(conversationId).sessionId
    this.sessionDiagnosticRefs.delete(sessionId)
    this.trustedClaudeSessions.delete(conversationId)
    this.runtime.resetSession(conversationId)
  }

  /** 恢复历史会话的后端 session id */
  restoreConversation(
    conversationId: string,
    sessionId: string | null,
    configuration: AgentConversationConfiguration,
    sessionCompatibilityFingerprint?: string | null,
    skills: AgentSkillRef[] = [],
    runtimeBinding?: AgentRuntimeBinding,
    workspaceKey: string | null = null,
  ): void | Promise<void> {
    const restore = () => {
      if (this.manualPrediction?.input.conversationId === conversationId)
        this.manualPrediction.controller.abort()
      if (this.switching.has(conversationId)) throw Error('正在切换算力位')
      if (this.preparingRuns.has(conversationId))
        throw new Error('Agent 正在启动，不能切换或恢复会话')
      const bound = this.bindConversationRuntime(conversationId, runtimeBinding)
      this.bindConversationConfiguration(conversationId, configuration)
      this.bindConversationSkills(conversationId, skills)
      // Only ordinary ACP chats have a trusted session record; Bot text steps never resume.
      if (sessionId === null || !this.hasTrustedSession(conversationId, bound)) {
        if (workspaceKey && ordinaryAgentChat(conversationId))
          this.conversationWorkspaceKeys.set(conversationId, workspaceKey)
        this.runtime.restoreConversation(conversationId, null)
        return
      }
      const compatibleSessionId = this.resolveRestorableSessionId(
        conversationId,
        sessionId,
        sessionCompatibilityFingerprint,
        workspaceKey,
      )
      if (!compatibleSessionId) {
        throw new Error('请求的 Runtime Session 无法在当前工作区和运行时中恢复')
      }
      this.conversationWorkspaceKeys.set(conversationId, workspaceKey)
      this.runtime.restoreConversation(conversationId, compatibleSessionId)
    }
    if (
      (runtimeBinding ?? this.getConversationRuntimeBinding(conversationId)).kind === 'claude-local'
    )
      return this.prepareLocalClaude().then(restore)
    restore()
  }

  listSkills(): AgentSkillSummary[] {
    return this.skillRegistry.list()
  }

  /**
   * 当前会话可透传的后端原生 “/” 命令（ADR 0032）。目前只有 Claude Code 提供；
   * Codex 映射需本机实测后逐项开放，在此之前返回空。目录读取失败时降级为空，不影响发送。
   */
  async listCommands(conversationId = DEFAULT_CONVERSATION_ID): Promise<AgentCommandSummary[]> {
    const kind = this.getConversationRuntimeBinding(conversationId).kind
    if (kind !== 'claude-code' && kind !== 'claude-local') return []
    if (this.runtime.getBackendType(conversationId) !== 'local-claude-code') return []
    try {
      const commands = await this.runtime.listNativeCommands(conversationId)
      this.claudeNativeCommandNames.set(
        kind,
        new Set(commands.map((command) => normalizeCommandName(command.name))),
      )
      return toPassthroughClaudeCommands(commands)
    } catch (error) {
      console.warn('[AgentBridge] Claude Code 命令目录不可用:', this.extractErrorMessage(error))
      return []
    }
  }

  async listModels(
    runtimeKey: LocalModelRuntimeKey,
    options?: { force?: boolean },
  ): Promise<AgentRuntimeModelCatalog> {
    return this.modelCatalog.listModels(runtimeKey, options)
  }

  /** 发送前拦截：会改变后端会话、模型、权限或配置的原生命令不得透传。 */
  private assertNativeCommandAllowed(message: string, runtime: AgentRuntimeBinding): void {
    if (runtime.kind !== 'claude-code' && runtime.kind !== 'claude-local') return
    const parsed = parseLeadingSlashCommand(message)
    if (!parsed) return
    const decision = classifyClaudeNativeCommand(
      parsed.name,
      this.claudeNativeCommandNames.get(runtime.kind),
    )
    if (decision.kind === 'redirect') {
      throw new Error(`请使用 Studio 的 /${decision.studioCommand}，不直接透传 /${parsed.name}`)
    }
    if (decision.kind === 'blocked') throw new Error(decision.reason)
  }

  /** 销毁一个会话 backend（关闭历史会话时释放资源） */
  async closeConversation(conversationId = DEFAULT_CONVERSATION_ID): Promise<void> {
    if (this.manualPrediction?.input.conversationId === conversationId)
      this.manualPrediction.controller.abort()
    if (this.switching.has(conversationId)) throw Error('正在切换算力位')
    const status = this.runtime.getConversationIds().includes(conversationId)
      ? this.runtime.getStatus(conversationId)
      : undefined
    const activeRunId = this.preparingRuns.get(conversationId)?.runId ?? status?.runId
    if (activeRunId) {
      const aborted = await this.abort(conversationId, activeRunId, true)
      if (!aborted.accepted) {
        throw new Error(aborted.error ?? '活动 Agent run 无法安全取消')
      }
    }
    this.cancelActiveBrowserTask(conversationId)
    if (status) this.sessionDiagnosticRefs.delete(status.sessionId)
    await this.runtime.closeConversation(conversationId)
    this.turnSources.forget(conversationId)
    this.permissionManager.reviews?.forget(conversationId)
    this.trustedClaudeSessions.delete(conversationId)
    await this.runtimeStateStore.clearSession(conversationId)
    // Renderer rollback only. Never unbind a published branch or one that ran.
    const branch = this.inheritedBranches.get(conversationId)
    this.inheritedBranches.delete(conversationId)
    if (branch && !this.runtimeStateStore.latestRunId(conversationId))
      await this.worktrees?.rollbackDraft(conversationId, branch.root, branch.source)
    this.conversationWorkspaceKeys.delete(conversationId)
    this.conversationFileScopes.delete(conversationId)
    this.conversationConfigurations.delete(conversationId)
    this.conversationSkills.delete(conversationId)
    this.conversationRuntimeBindings.delete(conversationId)
  }

  /**
   * 设置操作作用域
   *
   * - 响应进行中拒绝切换（运行中进程仍是旧 allowlist），并回传系统事件提示。
   * - browser scope：把目标 Tab 切为 Playwright 活跃页 + 拉到前台（setActive），对齐「操作过程可视化」。
   *   Phase 1 单页阶段 switchToPage 可能抛错（实例未登记），用 try/catch 兜底——
   *   收窄逻辑仍生效，寻址在 Phase 2 claimPageForView 接线后真正落地。
   *
   * @returns 成功与否（失败时已通过事件回传原因）
   */
  setScope(scope: AgentScope, conversationId = DEFAULT_CONVERSATION_ID): boolean {
    if (this.isBusy(conversationId)) {
      this.forwardToRenderer(
        'error',
        {
          type: 'error',
          message: 'AI 正在响应中，请等待完成后再切换操作目标',
        },
        conversationId,
      )
      return false
    }

    // browser scope 只切自动化目标；原生 View 可见性由 renderer 当前 Tab 唯一决定。
    if (scope.kind === 'browser') {
      const bridge = this.deps.playwrightBridge
      if (!bridge) {
        this.forwardToRenderer(
          'error',
          {
            type: 'error',
            message: '浏览器自动化当前不可用，请切换到其他操作目标或查看能力诊断',
          },
          conversationId,
        )
        return false
      }
      if (!bridge.onDemand)
        bridge.switchToPage(scope.instanceId).catch((err: Error) => {
          // Phase 1：实例尚未在 PlaywrightBridge 登记（claimPageForView 在 Phase 2 接线）
          // 不阻断收窄——工具表/allowedTools 仍按 browser 收窄，Agent 用当前活跃页
          console.warn(
            `[AgentBridge] switchToPage(${scope.instanceId}) 失败，降级用当前活跃页:`,
            this.extractErrorMessage(err),
          )
        })
    }

    this.runtime.setScope(scope, conversationId)
    console.log(
      `[AgentBridge] 操作作用域已切换: kind=${scope.kind}${scope.kind === 'browser' ? ` instance=${scope.instanceId}` : ''}`,
    )
    return true
  }

  /** 获取当前作用域 */
  getScope(conversationId = DEFAULT_CONVERSATION_ID): AgentScope {
    return this.runtime.getScope(conversationId)
  }

  /**
   * 把 browser scope 降级回 all（目标 Tab 被关闭等失效场景调用）
   * @internal 供 BrowserManager 失效回调触发
   */
  invalidateBrowserScope(instanceId: string): void {
    for (const conversationId of this.runtime.getConversationIds()) {
      const scope = this.runtime.getScope(conversationId)
      if (scope.kind === 'browser' && scope.instanceId === instanceId) {
        this.runtime.setScope({ kind: 'all' }, conversationId)
        this.forwardToRenderer(
          'system',
          {
            type: 'system',
            subtype: 'scope-invalidated',
            message: `操作目标浏览器实例 ${instanceId} 已关闭，作用域已切回「全部」`,
          },
          conversationId,
        )
        console.log(`[AgentBridge] browser scope 失效，降级回 all: ${instanceId}`)
      }
    }
  }

  /** 晚绑定 BrowserManager（createWindow 先于 AgentBridge 构造时用） */
  attachBrowserManager(browserManager: BrowserManager): void {
    this.deps.browserManager = browserManager
  }

  /** The state store now holds the new path; drop copies of the old one. */
  sessionsRelocated(ids: readonly string[], path: string): void {
    for (const id of ids) {
      this.trustedClaudeSessions.delete(id)
      if (this.conversationWorkspaceKeys.has(id)) this.conversationWorkspaceKeys.set(id, path)
    }
  }

  /** 获取当前后端 */
  getBackend(): IAgentBackend {
    return this.runtime.getBackend(DEFAULT_CONVERSATION_ID)
  }

  /** 切换后端（使用存储的依赖） */
  switchBackend(config: BackendConfig, preserveSessions = true): void {
    const affected = this.runtime.switchBackend(config, preserveSessions)
    if (!preserveSessions) {
      for (const conversationId of affected) {
        this.trustedClaudeSessions.delete(conversationId)
        this.persistSessionChange(this.runtimeStateStore.clearSession(conversationId))
      }
    }
  }

  /** 根据 API 设置重新配置后端（用于设置变更时的热重载） */
  reconfigure(
    apiSettings: {
      agentEngine?: string
      claudeCodePath?: string
      apiFormat?: string
      apiBaseUrl?: string
      apiKey?: string
      modelName?: string
      claudeRuntimeError?: string
      claudeRuntimeErrorCode?: ClaudeRuntimeErrorCode
      sessionCompatibilityFingerprint?: string
      runtimeProvenance?: ClaudeRuntimeProvenance
    },
    options?: { forceResetSessions?: boolean },
  ): void {
    if (this.defaultAgentConfig.type === 'cclink-agent') return
    const config = this.buildBackendConfig({
      agentEngine: 'local-claude-code',
      claudeCodePath: apiSettings.claudeCodePath,
      claudeRuntimeError: apiSettings.claudeRuntimeError,
      claudeRuntimeErrorCode: apiSettings.claudeRuntimeErrorCode,
      apiBaseUrl: apiSettings.apiBaseUrl,
      apiKey: apiSettings.apiKey,
      modelName: apiSettings.modelName,
      runtimeProvenance: apiSettings.runtimeProvenance,
    })
    this.defaultAgentConfig = config
    const nextFingerprint = apiSettings.sessionCompatibilityFingerprint ?? null
    const preserveSessions =
      options?.forceResetSessions !== true &&
      this.sessionCompatibilityFingerprint !== null &&
      this.sessionCompatibilityFingerprint === nextFingerprint
    this.switchBackend(config, preserveSessions)
    this.sessionCompatibilityFingerprint = nextFingerprint
    this.modelCatalog.clearCache('claude-code')
    this.runtimeProvenance = apiSettings.runtimeProvenance ?? null
  }

  /** 销毁资源；普通调用严格等待，只有 App 明确退出时允许脱离未完成 run。 */
  async destroy(options: AgentBridgeDestroyOptions = {}): Promise<void> {
    this.mainWindow?.off?.('closed', this.onSuggestionWindowClosed)
    this.invalidatePromptSuggestions()
    if (options.waitForActiveRuns !== false) await this.drainPromptSuggestion()
    this.mainWindow = null
    const preparations = [...this.preparingRuns.values()]
    for (const preparation of preparations)
      preparation.controller.abort(new Error('Studio 正在退出'))
    if (options.waitForActiveRuns !== false)
      await Promise.all(preparations.map((preparation) => preparation.done))
    if (options.waitForActiveRuns === false) {
      // 先持久化 running/cancelling。Runtime 与工具若无法结束，下次启动会对账为
      // runtime_owner_lost；这里仍发出停止信号，但不能让 will-quit 无限等待。
      await this.runtimeStateStore.flush()
      void this.runtime.destroy().catch((error) => {
        console.warn(
          '[AgentBridge] App 退出时 Runtime 后台清理未完成:',
          this.extractErrorMessage(error),
        )
      })
      await this.cclinkAgentService?.stop()
    } else {
      await this.runtime.destroy()
      await this.cclinkAgentService?.stop()
      await Promise.allSettled(this.cancellingRuns.values())
      await this.runtimeStateStore.flush()
    }
    this.activeBrowserTaskIds.clear()
    this.sessionDiagnosticRefs.clear()
    this.runtimeListeners.clear()
    this.botGuard = undefined
    this.botRuns.clear()
    for (const end of this.decisionEnds.values()) end()
    this.decisionEnds.clear()
    this.rendererSuppressedConversationIds.clear()
    this.conversationConfigurations.clear()
    this.conversationSkills.clear()
    this.conversationRuntimeBindings.clear()
    this.conversationWorkspaceKeys.clear()
    this.conversationFileScopes.clear()
    this.cancellingRuns.clear()
    const unfinished = [...this.runCleanups.values()]
    this.runCleanups.clear()
    await Promise.all(unfinished.map((cleanup) => cleanup(true, 'Studio 正在退出')))
    this.runsWithVisibleOutput.clear()
    this.claudeReplies.clear()
    this.trustedClaudeSessions.clear()
    this.unbindRunMode?.()
  }

  /** Keep the normal runtime guard authoritative even when cancellation stalls. */
  async drainPromptSuggestion(): Promise<boolean> {
    const pending = this.manualPrediction
    if (!pending) return true
    pending.controller.abort()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        pending.done.then(() => !this.manualPrediction),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), 1500)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  cancelPromptSuggestion(requestId: string, sender: number): void {
    const current = this.manualPrediction
    if (current?.sender === sender && current.input.requestId === requestId)
      current.controller.abort()
  }

  private predictionBinding(input: PromptSuggestionRequest) {
    const { conversationId: id, runId, workspaceKey } = input
    if (
      !this.mainWindow ||
      this.mainWindow.isDestroyed() ||
      this.configurationChangePending ||
      !ordinaryAgentChat(id) ||
      this.conversationWorkspaceKeys.get(id) !== workspaceKey ||
      this.isBusy(id) ||
      this.runtimeStateStore.hasActiveRuns(id)
    )
      return
    const latest = this.runtimeStateStore.latestRunId(id)
    if (
      latest &&
      (latest !== runId || this.runtimeStateStore.getRun(id, latest)?.workspaceKey !== workspaceKey)
    )
      return
    const binding = this.conversationRuntimeBindings.get(id)
    if (
      binding?.kind === 'claude-code' &&
      (this.defaultAgentConfig.type !== 'local-claude-code' ||
        (binding.selection && !this.deps.openCode?.connections))
    )
      return
    if (input.expectedRuntime && input.expectedRuntime !== promptSuggestionRuntimeKey(binding))
      return
    if (supportsLocalPromptSuggestion(binding)) return binding
  }

  async requestPromptSuggestion(
    input: PromptSuggestionRequest,
    sender: number,
  ): Promise<PromptSuggestionResult> {
    const started = Date.now()
    const report = (result: PromptSuggestionResult) => {
      console.info('[AgentSuggestion]', {
        stage: 'manual',
        reason: result.status,
        elapsedMs: Date.now() - started,
      })
      return result
    }
    if (this.deps.getSettingsSnapshot?.().promptSuggestions === false)
      return report({ status: 'disabled' })
    const binding = this.predictionBinding(input)
    if (!binding) return report({ status: 'unavailable' })
    const previous = this.manualPrediction
    previous?.controller.abort()
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => controller.abort('timeout'), predictionTimeoutMs)
    const cancelled = (): PromptSuggestionResult => ({
      status: signal.reason === 'timeout' ? 'timeout' : 'cancelled',
    })
    // Serialize cleanup too. The caller may stop waiting before a native backend exits.
    const generate = async (): Promise<PromptSuggestionResult> => {
      await previous?.done
      if (signal.aborted || this.predictionBinding(input) !== binding) return cancelled()
      try {
        const text = await this.requestInternalText({
          purpose: 'prompt-suggestion',
          prompt: manualSuggestionPrompt(input.recentTurns),
          predictionBinding: binding,
          modelId: input.modelId,
          signal,
        })
        if (signal.aborted || this.predictionBinding(input) !== binding) return cancelled()
        return parseManualSuggestion(text)
      } catch (error) {
        if (signal.aborted) return cancelled()
        return { status: error instanceof EmptyInternalText ? 'empty' : 'unavailable' }
      }
    }
    const done = generate().finally(() => {
      clearTimeout(timer)
      if (this.manualPrediction?.controller === controller) this.manualPrediction = undefined
    })
    this.manualPrediction = { input, sender, controller, done }
    return report(
      await Promise.race([
        done,
        new Promise<PromptSuggestionResult>((resolve) =>
          signal.addEventListener('abort', () => resolve(cancelled()), { once: true }),
        ),
      ]),
    )
  }

  private suggestionLifetime = new AbortController()

  invalidatePromptSuggestions(): void {
    this.manualPrediction?.controller.abort()
    this.suggestionLifetime.abort()
    this.suggestionLifetime = new AbortController()
  }

  // Remote providers verify success and ownership against their own turn facts.
  // Capture the lifetime before sending, even when the Host assigns the id later.
  remotePromptSuggestion(conversationId: string, workspaceKey: string) {
    if (this.deps.getSettingsSnapshot?.().promptSuggestions === false) return
    const { signal } = this.suggestionLifetime
    return (runId: string) => this.suggestionTarget(conversationId, runId, workspaceKey, signal)
  }

  private promptSuggestionFor(conversationId: string, runId: string, workspaceKey: string) {
    return this.suggestionTarget(
      conversationId,
      runId,
      workspaceKey,
      this.suggestionLifetime.signal,
      () => {
        const run = this.runtimeStateStore.getRun(conversationId, runId)
        if (run?.status !== 'succeeded') return 'not-succeeded'
        if (run.workspaceKey !== workspaceKey) return 'run-workspace-mismatch'
        if (this.runtimeStateStore.latestRunId(conversationId) !== runId) return 'not-latest'
        if (this.conversationWorkspaceKeys.get(conversationId) !== workspaceKey)
          return 'workspace-mismatch'
        if (this.rendererSuppressedConversationIds.has(conversationId)) return 'suppressed'
        return null
      },
    )
  }

  private suggestionTarget(
    conversationId: string,
    runId: string,
    workspaceKey: string,
    signal: AbortSignal,
    rejectReason?: () => string | null,
  ): NonNullable<AgentSendOptions['promptSuggestion']> {
    return {
      signal,
      publish: (suggestion) => {
        const blocked = signal.aborted
          ? 'aborted'
          : this.deps.getSettingsSnapshot?.().promptSuggestions === false
            ? 'disabled'
            : (rejectReason?.() ??
              (!this.mainWindow || this.mainWindow.isDestroyed() ? 'window-unavailable' : null))
        if (blocked) {
          console.info('[AgentSuggestion]', {
            stage: 'bridge',
            conversation: conversationId.slice(-8),
            run: runId.slice(-8),
            reason: blocked,
          })
          return blocked
        }
        // Never route a post-result hint through the active run or the transcript.
        this.mainWindow!.webContents.send(agentIpcEvents.stream, {
          type: 'prompt_suggestion',
          conversationId,
          runId,
          workspaceKey,
          suggestion,
        } satisfies AgentPromptSuggestion)
        console.info('[AgentSuggestion]', {
          stage: 'bridge',
          conversation: conversationId.slice(-8),
          run: runId.slice(-8),
          reason: 'sent',
        })
        return 'sent'
      },
    }
  }

  private handleRuntimeEvent(event: AgentRuntimeEvent): void | Promise<void> {
    if (event.type === 'error' || (event.type === 'complete' && this.isErrorResult(event.data))) {
      const data: Record<string, unknown> =
        typeof event.data === 'object' && event.data !== null ? { ...event.data } : {}
      for (const key of ['message', 'result', 'error']) {
        if (data[key] != null) data[key] = this.extractErrorMessage(data[key])
      }
      if (Array.isArray(data.errors))
        data.errors = data.errors.map((item) => this.extractErrorMessage(item))
      if (event.type === 'error' && !data.message)
        data.message = data.error ?? this.extractErrorMessage(event.data)
      event = { ...event, data }
    }
    this.resumeDispatches.get(event.conversationId)?.event(event)
    const data = event.data as { type?: string; uuid?: string; parent_tool_use_id?: string } | null
    if (
      event.type === 'stream' &&
      event.runId &&
      ordinaryAgentChat(event.conversationId) &&
      data?.type === 'assistant' &&
      !data.parent_tool_use_id &&
      typeof data.uuid === 'string'
    )
      this.claudeReplies.set(event.conversationId, { runId: event.runId, uuid: data.uuid })
    if (
      event.type === 'error' ||
      (event.type === 'system' && (event.data as { subtype?: string })?.subtype === 'init')
    )
      this.claudeReplies.delete(event.conversationId)
    if (
      event.type === 'system' &&
      typeof event.data === 'object' &&
      event.data !== null &&
      (event.data as { subtype?: unknown }).subtype === 'init'
    ) {
      this.persistSessionChange(this.rememberTrustedClaudeSession(event.conversationId))
    }
    if (event.type === 'error' && !this.runtime.getStatus(event.conversationId).sessionId) {
      this.trustedClaudeSessions.delete(event.conversationId)
      this.persistSessionChange(this.runtimeStateStore.clearSession(event.conversationId))
    }
    if ((event.type === 'complete' || event.type === 'error') && event.runId) {
      const tracked = this.runtimeStateStore.getRun(event.conversationId, event.runId)
      if (tracked) {
        if (tracked.status !== 'running') return
        if (
          tracked.errorCode === 'abort_failed' &&
          event.type === 'error' &&
          this.extractErrorCode(event.data) === 'query_aborted'
        )
          return this.finishCancellation(event.conversationId, event.runId)
        // complete/error clears activeRunId before the renderer sees the terminal
        // status. Refresh the still-active reset projection first on a reloaded page.
        if (tracked.contextReset) this.sendRunToRenderer(tracked)
        return this.persistAndDeliverTerminalEvent(event)
      }
    }
    this.deliverRuntimeEvent(this.normalizeBrowserTerminalEvent(event))
  }

  private async persistAndDeliverTerminalEvent(event: AgentRuntimeEvent): Promise<void> {
    const terminalEvent = this.normalizeBrowserTerminalEvent(event)
    let terminal: AgentRuntimeRunRecord | null = null
    try {
      const failed = terminalEvent.type === 'error' || this.isErrorResult(terminalEvent.data)
      const id = event.conversationId
      if (!failed) this.confirmMemorySent(id, terminalEvent.runId!)
      const reply = this.claudeReplies.get(id)
      this.claudeReplies.delete(id)
      const data = terminalEvent.data as
        | { branchTurnId?: string; operation?: string; session_id?: string }
        | undefined
      const source = this.runtimeStateStore.getSession(id)
      const nativeId =
        source?.runtimeBindingKey === 'codex'
          ? data?.branchTurnId
          : reply?.runId === event.runId
            ? reply?.uuid
            : undefined
      const branch =
        ordinaryAgentChat(id) &&
        source?.workspaceKey &&
        source.sessionId === data?.session_id &&
        data.operation !== 'compact' &&
        typeof nativeId === 'string' &&
        nativeId
          ? { sessionId: source.sessionId, nativeId }
          : undefined
      terminal = await this.finishRun(
        terminalEvent.conversationId,
        terminalEvent.runId!,
        failed ? 'failed' : 'succeeded',
        failed
          ? {
              code: this.extractErrorCode(terminalEvent.data) ?? 'runtime_error',
              message: this.extractErrorMessage(terminalEvent.data),
            }
          : undefined,
        branch,
      )
    } catch (error) {
      console.error(
        `[AgentBridge] 写入 run 终态失败 conversation=${event.conversationId} run=${event.runId}:`,
        this.extractErrorMessage(error),
      )
    }
    // 写盘失败也只能投递核验后的结果，不能把已拒绝的完成事件重新判为成功。
    this.deliverRuntimeEvent(terminalEvent)
    if (terminal) this.forwardRunStatus(terminal)
  }

  private confirmMemorySent(conversationId: string, runId: string) {
    void this.deps.personalMemory
      ?.confirmSent?.(conversationId, runId)
      ?.catch(() => console.warn('[AgentBridge] 个人记忆发送回执写入失败，下轮将重新核对'))
  }

  private deliverRuntimeEvent(event: AgentRuntimeEvent): void {
    const { type, runId, data, conversationId } = event
    if (type === 'stream' && runId) {
      const stream = data as {
        type?: string
        event?: {
          type?: string
          text?: string
          content_block?: { type?: string; text?: string }
          delta?: { type?: string; text?: string; thinking?: string }
        }
        message?: { content?: { type?: string; tool_use_id?: string }[] }
      } | null
      const event = stream?.event
      const visible =
        event?.type === 'tool' ||
        ((event?.type === 'text-delta' || event?.type === 'thought-delta') && event.text) ||
        (event?.type === 'content_block_delta' && (event.delta?.text || event.delta?.thinking)) ||
        (event?.type === 'content_block_start' &&
          (event.content_block?.type === 'tool_use' || event.content_block?.text)) ||
        (stream?.type === 'user' &&
          stream.message?.content?.some((b) => b.type === 'tool_result' && b.tool_use_id))
      const key = conversationId + '\0' + runId
      if ((visible || stream?.type === 'assistant') && !this.runsWithVisibleOutput.has(key))
        this.confirmMemorySent(conversationId, runId)
      if (visible) this.runsWithVisibleOutput.add(key)
    }
    for (const listener of this.runtimeListeners) listener(event)
    const taskId = this.resolveBrowserTaskIdForEvent(event)
    if (taskId && event.type !== 'complete' && event.type !== 'error') {
      this.syncActiveBrowserTaskCorrelation(event.conversationId, taskId, event.runId)
    }
    if (event.type === 'complete') {
      this.recordAgentUsage(event)
      if (this.isErrorResult(event.data)) {
        this.failActiveBrowserTask(event.conversationId, event.data, taskId, event.runId)
      } else {
        this.finishActiveBrowserTask(event.conversationId, taskId, event.runId)
      }
    } else if (event.type === 'error') {
      this.failActiveBrowserTask(event.conversationId, event.data, taskId, event.runId)
    }
    if (!this.rendererSuppressedConversationIds.has(event.conversationId)) {
      this.forwardToRenderer(event.type, event.data, event.conversationId, event.runId)
    }
  }

  private normalizeBrowserTerminalEvent(event: AgentRuntimeEvent): AgentRuntimeEvent {
    if (event.type !== 'complete' || this.isErrorResult(event.data)) return event
    const taskId = this.resolveBrowserTaskIdForEvent(event)
    if (!taskId || !this.deps.browserTaskRuntime) return event
    const task =
      this.deps.browserTaskRuntime.getTask?.(taskId) ??
      this.getActiveBrowserTask(event.conversationId)
    if (!task) return event
    if (task.status === 'failed' || task.status === 'cancelled') {
      return this.browserCompletionError(
        event,
        'browser_task_not_successful',
        task.failureReason === 'tab_closed'
          ? '任务完成前网页已关闭，本轮操作中断。'
          : task.status === 'cancelled'
            ? '浏览器任务已终止。'
            : task.errorMessage || '浏览器操作失败，请检查网页后重试。',
      )
    }
    if (task.status === 'paused') {
      return this.browserCompletionError(
        event,
        'browser_task_waiting_human',
        `浏览器任务已暂停，等待用户处理：${task.takeoverReason || '请检查当前页面'}`,
      )
    }
    if (task.reobservationRequired || task.actionResultUnknown) {
      return this.browserCompletionError(
        event,
        'browser_reobservation_required',
        '浏览器动作结果仍未知，Agent 必须先重新截图或读取页面后才能完成本轮。',
      )
    }
    const actionLogs = this.deps.browserTaskRuntime.listActionLogs(taskId)
    const requirement = this.deps.browserTaskRuntime.getRequirement?.(taskId)
    if (browserEvidenceSatisfied(requirement, actionLogs, event.data)) return event

    return this.browserCompletionError(
      event,
      'visible_browser_action_not_verified',
      '缺少所请求的网页操作或结果的成功记录，请核对当前页面和浏览器工具记录。',
    )
  }

  private browserCompletionError(
    event: AgentRuntimeEvent,
    code: string,
    message: string,
  ): AgentRuntimeEvent {
    return {
      ...event,
      type: 'error',
      data: {
        type: 'error',
        code,
        message,
      },
    }
  }

  private recordAgentUsage(event: AgentRuntimeEvent): void {
    const ledger = this.deps.usageLedgerService
    if (!ledger || !event.data || typeof event.data !== 'object') return
    const totalCostUsd = (event.data as { total_cost_usd?: unknown }).total_cost_usd
    if (typeof totalCostUsd !== 'number' || !Number.isFinite(totalCostUsd)) return
    void ledger
      .record({
        conversationId: event.conversationId,
        ...(event.runId ? { runId: event.runId } : {}),
        source: 'agent-model',
        provider: 'claude-code',
        quantity: 1,
        unit: 'usd',
        amount: Math.max(0, totalCostUsd),
        estimated: true,
        status: this.isErrorResult(event.data) ? 'failed' : 'succeeded',
      })
      .catch((error) => {
        console.warn('[AgentBridge] 记录 Agent 用量失败:', this.extractErrorMessage(error))
      })
  }

  private startBrowserTaskIfNeeded(
    conversationId: string,
    message: string,
    browserTabId: string | null = null,
    workspaceKey: string | null = null,
    agentRunId: string | null = null,
    interactiveChat = false,
  ): BrowserTaskRun | null {
    const scope = this.runtime.getScope(conversationId)
    const tabId = browserTabId ?? (scope.kind === 'browser' ? scope.instanceId : null)
    if (!tabId) return null
    const runtime = this.deps.browserTaskRuntime
    if (!runtime) return null

    const identity = this.deps.playwrightBridge?.onDemand
      ? this.deps.browserManager?.getViewRuntimeIdentity(tabId)
      : null
    const goal = browserTaskGoal(message, '浏览器任务')
    const sessionId = this.runtime.getStatus(conversationId).sessionId
    // 先固定用户指定的 Tab，首次网页工具调用再从账号服务核实归属并取得租约。
    // 发布和图片任务仍由各自的启动过程补全精确的事务绑定。
    const task = runtime.startTask({
      tabId,
      goal,
      ...(interactiveChat && { requirement: browserRequirement(message) }),
      correlation: {
        workspaceKey,
        conversationId,
        agentRunId,
        agentSessionRef: this.getSessionDiagnosticRef(sessionId),
        profileId: this.deps.browserManager?.getViewProfileId(tabId) ?? null,
        ...(identity && {
          browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
          webContentsId: identity.webContentsId,
        }),
      },
    })
    this.activeBrowserTaskIds.set(conversationId, task.id)
    return task
  }

  private finishActiveBrowserTask(
    conversationId: string,
    resolvedTaskId?: string | null,
    agentRunId?: string | null,
  ): void {
    const taskId =
      resolvedTaskId === undefined
        ? this.resolveActiveBrowserTaskId(conversationId)
        : resolvedTaskId
    if (!taskId) return
    if (resolvedTaskId === undefined) this.syncActiveBrowserTaskCorrelation(conversationId, taskId)
    const task = this.deps.browserTaskRuntime?.getTask?.(taskId) ?? null
    this.deps.browserTaskRuntime?.finishTask(taskId)
    this.reconcileCorrelatedBrowserTasksEnd(
      conversationId,
      agentRunId ?? task?.correlation?.agentRunId ?? null,
      task,
      'Agent Run 已结束，但发布 Attempt 未进入终态',
    )
    if (this.activeBrowserTaskIds.get(conversationId) === taskId) {
      this.activeBrowserTaskIds.delete(conversationId)
    }
  }

  private cancelActiveBrowserTask(conversationId: string): void {
    const taskId = this.resolveActiveBrowserTaskId(conversationId)
    if (!taskId) return
    this.syncActiveBrowserTaskCorrelation(conversationId, taskId)
    const task = this.deps.browserTaskRuntime?.getTask?.(taskId) ?? null
    this.deps.browserTaskRuntime?.cancelTask(taskId)
    this.reconcileCorrelatedBrowserTasksEnd(
      conversationId,
      task?.correlation?.agentRunId ?? null,
      task,
      'Agent Run 或 BrowserTask 已取消',
    )
    this.activeBrowserTaskIds.delete(conversationId)
  }

  private failActiveBrowserTask(
    conversationId: string,
    error: unknown,
    resolvedTaskId?: string | null,
    agentRunId?: string | null,
  ): void {
    const taskId =
      resolvedTaskId === undefined
        ? this.resolveActiveBrowserTaskId(conversationId)
        : resolvedTaskId
    if (!taskId) return
    if (resolvedTaskId === undefined) this.syncActiveBrowserTaskCorrelation(conversationId, taskId)
    const task = this.deps.browserTaskRuntime?.getTask?.(taskId) ?? null
    this.deps.browserTaskRuntime?.failTask(taskId, {
      reason: 'unknown',
      errorMessage: this.extractErrorMessage(error),
    })
    this.reconcileCorrelatedBrowserTasksEnd(
      conversationId,
      agentRunId ?? task?.correlation?.agentRunId ?? null,
      task,
      `Agent Run 或 BrowserTask 失败：${this.extractErrorMessage(error)}`,
    )
    if (this.activeBrowserTaskIds.get(conversationId) === taskId) {
      this.activeBrowserTaskIds.delete(conversationId)
    }
  }

  private resolveActiveBrowserTaskId(conversationId: string): string | null {
    const active = this.getActiveBrowserTask(conversationId)
    if (active) return active.id
    const cached = this.activeBrowserTaskIds.get(conversationId)
    if (!cached) return null
    const task = this.deps.browserTaskRuntime?.getTask?.(cached)
    const owner = this.conversationWorkspaceKeys.get(conversationId)
    return owner !== undefined &&
      task?.correlation?.workspaceKey === owner &&
      task.correlation.conversationId === conversationId
      ? cached
      : null
  }

  private reconcileCorrelatedBrowserTaskEnd(task: BrowserTaskRun | null, reason: string): void {
    const callback = this.deps.onCorrelatedBrowserTaskEnded
    const correlation = task?.correlation
    if (
      !callback ||
      !task ||
      !correlation?.workspaceKey ||
      !correlation.affairId ||
      !correlation.affairAttemptId ||
      correlation.affairExecutionGeneration === undefined ||
      !correlation.affairLaunchOperationId ||
      correlation.browserViewRuntimeGeneration === undefined ||
      correlation.webContentsId === undefined ||
      correlation.playwrightConnectionGeneration === undefined ||
      correlation.playwrightPageBindingGeneration === undefined
    ) {
      return
    }
    const input = {
      workspacePath: correlation.workspaceKey,
      affairId: correlation.affairId,
      attemptId: correlation.affairAttemptId,
      browserTaskRunId: task.id,
      executionGeneration: correlation.affairExecutionGeneration,
      launchOperationId: correlation.affairLaunchOperationId,
      tabId: task.tabId,
      browserViewRuntimeGeneration: correlation.browserViewRuntimeGeneration,
      webContentsId: correlation.webContentsId,
      playwrightConnectionGeneration: correlation.playwrightConnectionGeneration,
      playwrightPageBindingGeneration: correlation.playwrightPageBindingGeneration,
      reason: reason.slice(0, 1_000),
    }
    try {
      void Promise.resolve(callback(input)).catch((error) => {
        console.error(
          '[AgentBridge] 关联网页事务运行终态收敛失败:',
          this.extractErrorMessage(error),
        )
      })
    } catch (error) {
      console.error('[AgentBridge] 关联网页事务运行终态收敛失败:', this.extractErrorMessage(error))
    }
  }

  private reconcileCorrelatedBrowserTasksEnd(
    conversationId: string,
    agentRunId: string | null,
    primaryTask: BrowserTaskRun | null,
    reason: string,
  ): void {
    const owner = primaryTask?.correlation
      ? primaryTask.correlation.workspaceKey
      : this.conversationWorkspaceKeys.get(conversationId)
    const candidates = [
      ...(primaryTask ? [primaryTask] : []),
      ...(agentRunId
        ? (this.deps.browserTaskRuntime?.listTasks?.() ?? []).filter(
            (task) =>
              owner !== undefined &&
              task.correlation?.workspaceKey === owner &&
              task.correlation.conversationId === conversationId &&
              task.correlation.agentRunId === agentRunId,
          )
        : []),
    ]
    const seenTasks = new Set<string>()
    const seenAttempts = new Set<string>()
    for (const task of candidates) {
      if (seenTasks.has(task.id)) continue
      seenTasks.add(task.id)
      const correlation = task.correlation
      const attemptKey =
        correlation?.workspaceKey && correlation.affairId && correlation.affairAttemptId
          ? `${correlation.workspaceKey}\u0000${correlation.affairId}\u0000${correlation.affairAttemptId}`
          : null
      if (attemptKey && seenAttempts.has(attemptKey)) continue
      if (attemptKey) seenAttempts.add(attemptKey)
      this.reconcileCorrelatedBrowserTaskEnd(task, reason)
    }
  }

  private resolveBrowserTaskIdForEvent(event: AgentRuntimeEvent): string | null {
    const runtime = this.deps.browserTaskRuntime
    if (event.runId && runtime?.getTaskForAgentRun) {
      const run = this.runtimeStateStore.getRun(event.conversationId, event.runId)
      const owner = run
        ? run.workspaceKey
        : this.conversationWorkspaceKeys.get(event.conversationId)
      return runtime.getTaskForAgentRun(event.conversationId, event.runId, owner)?.id ?? null
    }
    return this.resolveActiveBrowserTaskId(event.conversationId)
  }

  private syncActiveBrowserTaskCorrelation(
    conversationId: string,
    taskId: string,
    eventRunId: string | null = null,
  ): void {
    const status = this.runtime.getStatus(conversationId)
    this.deps.browserTaskRuntime?.updateCorrelation(taskId, {
      agentRunId: eventRunId ?? status.runId,
      agentSessionRef: this.getSessionDiagnosticRef(status.sessionId),
    })
  }

  private getSessionDiagnosticRef(sessionId: string | null): string | null {
    return this.sessionDiagnosticRefs.get(sessionId)
  }

  private isErrorResult(data: unknown): boolean {
    return (
      typeof data === 'object' &&
      data !== null &&
      (data as { is_error?: unknown }).is_error === true
    )
  }

  private extractErrorMessage(error: unknown): string {
    if (error instanceof Error) return unwrapRemoteIpcErrorMessage(error)
    if (typeof error === 'object' && error !== null && 'message' in error) {
      return unwrapRemoteIpcErrorMessage((error as { message?: unknown }).message)
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'result' in error &&
      typeof error.result === 'string'
    )
      return unwrapRemoteIpcErrorMessage(error.result)
    return unwrapRemoteIpcErrorMessage(error)
  }

  private extractErrorCode(error: unknown): string | null {
    if (!error || typeof error !== 'object' || !('code' in error)) return null
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' && code.trim() ? code.trim() : null
  }

  /** 将后端事件转发到渲染进程 */
  private forwardToRenderer(
    type: AgentRuntimeEvent['type'],
    data: unknown,
    conversationId = DEFAULT_CONVERSATION_ID,
    runId: string | null = null,
  ): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return

    const payload =
      typeof data === 'object' && data !== null
        ? {
            ...(data as Record<string, unknown>),
            conversationId,
            runId,
            runtimeBinding: this.getConversationRuntimeBinding(conversationId),
            sessionCompatibilityFingerprint:
              this.getConversationCompatibilityFingerprint(conversationId),
            conversationConfiguration: this.getConversationConfiguration(conversationId),
          }
        : {
            value: data,
            conversationId,
            runId,
            runtimeBinding: this.getConversationRuntimeBinding(conversationId),
            sessionCompatibilityFingerprint:
              this.getConversationCompatibilityFingerprint(conversationId),
            conversationConfiguration: this.getConversationConfiguration(conversationId),
          }
    // A retired session has no compatibility fingerprint. Automatic selection
    // carries its actual fingerprint (or omits it when none is known).
    if (type === 'system' && 'subtype' in payload && payload.subtype === 'runtime-selected') {
      if (
        data &&
        typeof data === 'object' &&
        'sessionCompatibilityFingerprint' in data &&
        data.sessionCompatibilityFingerprint === null
      )
        payload.sessionCompatibilityFingerprint = null
      else if (!payload.sessionCompatibilityFingerprint)
        Reflect.deleteProperty(payload, 'sessionCompatibilityFingerprint')
    }
    if (type === 'complete') {
      Reflect.deleteProperty(payload, 'branchTurnId')
      if (
        runId &&
        this.runtimeStateStore.getSession(conversationId)?.branchPoints?.at(-1)?.runId === runId
      )
        Object.assign(payload, { branchReady: true })
      this.mainWindow.webContents.send(agentIpcEvents.complete, payload)
    } else if (type === 'error') {
      this.mainWindow.webContents.send(agentIpcEvents.error, payload)
    } else {
      this.mainWindow.webContents.send(agentIpcEvents.stream, payload)
    }
  }

  private resetPersistenceFailure(conversationId: string, runId: string, cancelled: boolean) {
    const message = '记忆撤销未能写入磁盘，已在本次运行中阻止旧会话恢复。请检查磁盘后再重启。'
    console.error('[AgentBridge]', message)
    if (cancelled)
      this.deliverRuntimeEvent({
        type: 'stream',
        conversationId,
        runId,
        data: { protocol: 'studio-agent-event-v1', event: { type: 'notice', text: message } },
      })
    return Error(message)
  }

  private async finishRun(...args: Parameters<AgentRuntimeStateStore['finishRun']>) {
    const [conversationId, runId, status] = args
    let terminal: AgentRuntimeRunRecord | null = null
    try {
      terminal = await this.finishLocalRun(...args)
    } catch (error) {
      // The store owns the transition before its persistence await. A failed
      // snapshot must not lose the original result or skip paired completion.
      console.error(
        '[AgentBridge] 写入 run 终态失败',
        conversationId,
        runId,
        this.extractErrorMessage(error),
      )
      terminal = this.runtimeStateStore.getRun(conversationId, runId)
      if (terminal?.status !== status) throw sanitizedAgentError(error)
      if (status === 'cancelled' && terminal.contextReset) {
        const failure = this.resetPersistenceFailure(conversationId, runId, true)
        this.forwardRunStatus(terminal)
        throw failure
      }
    } finally {
      if (terminal?.status === status) {
        const key = conversationId + '\0' + runId
        this.runsWithVisibleOutput.delete(key)
        if (this.botRuns.get(conversationId) === runId) this.botRuns.delete(conversationId)
        const cleanup = this.runCleanups.get(key)
        this.runCleanups.delete(key)
        await cleanup?.(
          status !== 'succeeded',
          status === 'cancelled' ? '已取消' : terminal.errorMessage,
        )
      }
    }
    return terminal
  }

  private forwardRunStatus(run: AgentRuntimeRunRecord): void {
    if (run.status !== 'running' && run.status !== 'cancelling')
      this.permissionManager.reviews?.finish(run.conversationId, run.runId)
    if (run.conversationId === this.predictionConversationId) return
    if (run.conversationId.startsWith('bot-decide-')) {
      if (run.status === 'cancelled') this.decisionEnds.get(run.conversationId)?.()
      return
    }
    if (
      run.status !== 'running' &&
      run.status !== 'cancelling' &&
      this.botRuns.get(run.conversationId) === run.runId
    )
      this.botRuns.delete(run.conversationId)
    try {
      this.onRunStatus?.(run)
    } catch {
      // An observer must never break run forwarding.
    }
    this.sendRunToRenderer(run)
  }

  private sendRunToRenderer(run: AgentRuntimeRunRecord) {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    this.mainWindow.webContents.send(agentIpcEvents.runStatus, {
      ...run,
      ...this.runtimeStateStore.contextProjection(run.conversationId),
    })
  }

  private resolveRestorableSessionId(
    conversationId: string,
    sessionId: string | null,
    persistedFingerprint?: string | null,
    workspaceKey?: string | null,
  ): string | null {
    const trusted =
      this.trustedClaudeSessions.get(conversationId) ??
      this.runtimeStateStore.getSession(conversationId)
    if (
      !trusted ||
      trusted.workspaceKey !== (workspaceKey ?? null) ||
      trusted.runtimeBindingKey !== this.getRuntimeBindingKey(conversationId)
    ) {
      return null
    }
    return resolveCompatibleClaudeSessionId(
      sessionId,
      persistedFingerprint,
      this.getConversationCompatibilityFingerprint(conversationId),
      trusted,
    )
  }

  private hasTrustedSession(conversationId: string, runtime: AgentRuntimeBinding): boolean {
    return (
      runtime.kind !== 'acp' ||
      (isInteractiveAcp(runtime) &&
        (ordinaryAgentChat(conversationId) || !!this.managedWorker(conversationId)))
    )
  }

  private persistSessionChange(change: Promise<void>) {
    void change.catch((error) =>
      console.error('[AgentBridge] 会话变更写入失败', this.extractErrorMessage(error)),
    )
  }

  private async rememberTrustedClaudeSession(conversationId: string): Promise<void> {
    if (conversationId === this.predictionConversationId) return
    const runtime = this.getConversationRuntimeBinding(conversationId)
    if (!this.hasTrustedSession(conversationId, runtime)) return
    const sessionId = this.runtime.getStatus(conversationId).sessionId?.trim()
    const compatibilityFingerprint = this.getConversationCompatibilityFingerprint(conversationId)
    if (!sessionId || !compatibilityFingerprint) return
    const prior = this.runtimeStateStore.getSession(conversationId)
    const record: TrustedAgentSessionRecord = {
      ...(prior?.sessionId === sessionId &&
      prior.workspaceKey === this.conversationWorkspaceKeys.get(conversationId) &&
      prior.branchPoints
        ? { branchPoints: prior.branchPoints }
        : {}),
      conversationId,
      sessionId,
      compatibilityFingerprint,
      workspaceKey: this.conversationWorkspaceKeys.get(conversationId) ?? null,
      runtimeBindingKey: this.getRuntimeBindingKey(conversationId),
      ...('selection' in runtime && runtime.selection ? { selection: runtime.selection } : {}),
      updatedAt: Date.now(),
    }
    this.trustedClaudeSessions.set(conversationId, record)
    await this.runtimeStateStore.rememberSession(record)
  }

  private getRuntimeBindingKey(conversationId: string): string {
    if (this.runtime.getBackendType(conversationId) === 'cclink-agent') {
      return 'cclink-agent:http-sse:1'
    }
    const binding = this.getConversationRuntimeBinding(conversationId)
    return binding.kind === 'acp' ? `acp:${binding.implementationId}` : binding.kind
  }

  private prepareLocalClaude(): Promise<void> {
    if (this.localClaudeStatus?.installed) return Promise.resolve()
    this.localClaudeProbe ??= detectLocalClaudeForOwnLogin()
      .then((status) => {
        this.localClaudeStatus = status
      })
      .finally(() => {
        this.localClaudeProbe = undefined
      })
    return this.localClaudeProbe
  }

  private resolveRuntimeBinding(
    conversationId: string,
    requestedBinding?: AgentRuntimeBinding,
  ): AgentRuntimeBinding {
    let binding = normalizeAgentRuntimeBinding(
      requestedBinding ?? this.conversationRuntimeBindings.get(conversationId),
    )
    const current = this.conversationRuntimeBindings.get(conversationId)
    const registry = this.deps.openCode?.connections
    if (registry && (isOpenCode(binding) || binding.kind === 'claude-code')) {
      const usage = isOpenCode(binding) ? 'opencode' : 'claude'
      const trusted = this.runtimeStateStore.getSession(conversationId)
      const remembered =
        trusted?.runtimeBindingKey === (usage === 'opencode' ? 'acp:opencode' : 'claude-code')
          ? trusted.selection
          : undefined
      const prior =
        current?.kind === binding.kind && 'selection' in current ? current.selection : undefined
      // A cold start has no in-memory binding. The persisted session still pins its selection.
      if (
        remembered &&
        binding.selection &&
        !agentRuntimeBindingsEqual(binding, { ...binding, selection: remembered })
      )
        throw new Error('已有原生 Session 不能切换模型连接，请新建会话')
      const selection = binding.selection ?? prior ?? remembered ?? registry.preferred(usage)
      if (selection) {
        registry.resolve(usage, selection)
        binding = { ...binding, selection }
      }
    }
    return binding
  }
  private configForBinding(conversationId: string, binding: AgentRuntimeBinding): BackendConfig {
    return binding.kind === 'codex'
      ? {
          type: 'local-codex',
          codex: {
            getWorkspacePath: this.getWorkspacePath,
            createUsageObserver: this.deps.usageLedgerService?.startModelRun,
            codexHome: codexHomeDirectory(),
          },
        }
      : isOpenCode(binding)
        ? {
            type: 'local-opencode',
            createUsageObserver: this.deps.usageLedgerService?.startModelRun,
            manager: this.deps.openCode,
            selection: binding.selection,
          }
        : isAgy(binding)
          ? ordinaryAgentChat(conversationId) || this.managedWorker(conversationId)
            ? {
                type: 'local-agy',
                agy: { workspaceRoot: this.acpWorkspaceRoot, probeQuota: probeLocalAgy },
              }
            : {
                type: 'local-acp',
                acp: { implementationId: 'agy', workspaceRoot: this.acpWorkspaceRoot },
              }
          : binding.kind === 'claude-local'
            ? {
                type: 'local-claude-code',
                claudeCode: {
                  credentialMode: 'own-login',
                  onRateLimit: this.deps.onLocalClaudeRateLimit,
                  claudeCodePath: this.localClaudeStatus?.path ?? undefined,
                  runtimeError: this.localClaudeStatus?.error,
                  getWorkspacePath: this.getWorkspacePath,
                  createUsageObserver: this.deps.usageLedgerService?.startModelRun,
                  hostContext: {
                    hostName: 'CCLink Studio',
                    mcpServerName: 'cclink_studio',
                    androidControllerName: 'CCLink Studio',
                  },
                },
              }
            : this.buildBackendConfigFromCurrentAgent(
                binding.kind === 'claude-code' ? binding.selection : undefined,
              )
  }

  private bindConversationRuntime(
    conversationId: string,
    requestedBinding?: AgentRuntimeBinding,
    preparationRunId?: string,
  ): AgentRuntimeBinding {
    const binding = this.resolveRuntimeBinding(conversationId, requestedBinding)
    const current = this.conversationRuntimeBindings.get(conversationId)
    if (isRetiredRuntimeBinding(binding)) {
      // Retired (ADR 0028): keep the label for history, never start codex-acp.
      if (current && !agentRuntimeBindingsEqual(current, binding))
        throw new Error('已有原生 Session 或运行中的会话不能切换 Agent，请新建会话')
      this.conversationRuntimeBindings.set(conversationId, binding)
      return binding
    }
    if (isRetiredRuntimeBinding(current) && !this.runtimeStateStore.hasActiveRuns(conversationId)) {
      // Leaving a retired ACP conversation starts a fresh native session; nothing migrates.
      this.trustedClaudeSessions.delete(conversationId)
      this.persistSessionChange(this.runtimeStateStore.clearSession(conversationId))
      this.runtime.resetSession(conversationId)
    } else if (current && !agentRuntimeBindingsEqual(current, binding)) {
      const status = this.runtime.getStatus(conversationId)
      const preparation = this.preparingRuns.get(conversationId)
      const active = this.runtimeStateStore.getActiveRun(conversationId)
      const ownsPreparation =
        preparationRunId !== undefined &&
        preparation?.runId === preparationRunId &&
        !preparation.controller.signal.aborted &&
        active?.runId === preparationRunId &&
        active.status === 'running'
      if (
        (this.runtimeStateStore.hasActiveRuns(conversationId) && !ownsPreparation) ||
        status.connected ||
        status.runId ||
        status.sessionId ||
        this.runtimeStateStore.getSession(conversationId)
      ) {
        throw new Error('已有原生 Session 或运行中的会话不能切换 Agent，请新建会话')
      }
    }
    this.runtime.bindConversationBackend(
      conversationId,
      this.configForBinding(conversationId, binding),
    )
    this.conversationRuntimeBindings.set(conversationId, binding)
    return binding
  }

  private createRunPreparation(conversationId: string, runId: string): AgentRunPreparation {
    let finish!: () => void
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const preparation = { runId, controller: new AbortController(), done, finish }
    this.preparingRuns.set(conversationId, preparation)
    return preparation
  }

  /**
   * Startup readiness for a brand-new Studio-owned session.
   * Same probe as automatic tasks; it only picks the engine for a conversation that has no
   * native session yet and never moves an existing one.
   */
  async selectAgentForNewSession(
    order?: readonly LocalTaskRuntime[],
  ): ReturnType<typeof selectAutomaticTaskAgent> {
    const controller = new AbortController()
    return selectAutomaticTaskAgent({
      workspacePath: this.getWorkspacePath?.() || undefined,
      claudeConfig: this.defaultAgentConfig,
      signal: controller.signal,
      order,
    })
  }

  private automaticTaskBinding(conversationId: string): AgentRuntimeBinding {
    const current = this.conversationRuntimeBindings.get(conversationId)
    if (current) return current
    const key = this.runtimeStateStore.getSession(conversationId)?.runtimeBindingKey
    return key === 'claude-code' || key === 'codex'
      ? { kind: key }
      : NEW_LOCAL_AGENT_RUNTIME_BINDING
  }

  private finishRunPreparation(
    conversationId: string,
    preparation: AgentRunPreparation | null,
    beforeSend = false,
  ): void {
    if (!preparation) return
    if (beforeSend) preparation.controller.signal.throwIfAborted()
    if (this.preparingRuns.get(conversationId) === preparation)
      this.preparingRuns.delete(conversationId)
    preparation.finish()
  }

  private async prepareTaskRuntime(
    conversationId: string,
    preparation: AgentRunPreparation,
    workspacePath?: string,
    freshSession = false,
  ): Promise<void> {
    preparation.controller.signal.throwIfAborted()
    // A product-owned new operation explicitly starts a fresh session; this is
    // not a continuation or migration of the previous native session.
    if (freshSession) {
      this.runtime.resetSession(conversationId)
      this.trustedClaudeSessions.delete(conversationId)
      await this.runtimeStateStore.clearSession(conversationId)
      preparation.controller.signal.throwIfAborted()
    }
    if (
      this.runtime.getStatus(conversationId).sessionId ||
      this.runtimeStateStore.getSession(conversationId)
    )
      return
    const selected = await selectAutomaticTaskAgent({
      workspacePath,
      claudeConfig: this.defaultAgentConfig,
      signal: preparation.controller.signal,
    })
    preparation.controller.signal.throwIfAborted()
    this.bindConversationRuntime(conversationId, selected.binding, preparation.runId)
    console.info(
      `[AgentBridge] 自动选择 Agent conversation=${conversationId} run=${preparation.runId} selected=${selected.binding.kind} reason=${selected.reason}`,
    )
    this.deliverRuntimeEvent({
      conversationId,
      runId: preparation.runId,
      type: 'system',
      data: {
        type: 'system',
        subtype: 'runtime-selected',
        runtimeBinding: selected.binding,
        message: `任务已自动选择 ${handoffLabels[handoffKindOf(selected.binding) ?? 'claude-code']}`,
      },
    })
  }

  private buildBackendConfigFromCurrentAgent(
    selection?: import('../../shared/model-connections').ModelSelection,
  ): BackendConfig {
    const config = this.defaultAgentConfig
    const registry = this.deps.openCode?.connections
    if (config.type === 'local-claude-code' && registry && selection) {
      const { item } = registry.resolve('claude', selection)
      return {
        ...config,
        claudeCode: {
          ...config.claudeCode,
          ...(config.claudeCode?.runtimeErrorCode === 'AUTH_REQUIRED'
            ? { runtimeError: undefined, runtimeErrorCode: undefined }
            : {}),
          apiKey: undefined,
          apiBaseUrl: undefined,
          modelName: selection.model,
          connection: {
            registry,
            selection,
            label: item.label,
          },
        },
      }
    }
    return config
  }

  private getConversationRuntimeBinding(conversationId: string): AgentRuntimeBinding {
    return this.conversationRuntimeBindings.get(conversationId) ?? DEFAULT_AGENT_RUNTIME_BINDING
  }

  private getRuntimeCompatibilityFingerprint(conversationId: string): string | null {
    const binding = this.getConversationRuntimeBinding(conversationId)
    if (binding.kind === 'claude-local')
      return createHash('sha256').update('claude-local|own-login|v1').digest('hex')
    if ('selection' in binding && binding.selection) {
      if (!binding.selection.generation.startsWith('v1-'))
        return createHash('sha256')
          .update(JSON.stringify([binding.kind, binding.selection]))
          .digest('hex')
    }
    if (binding.kind === 'claude-code') return this.sessionCompatibilityFingerprint
    if (binding.kind === 'codex')
      return createHash('sha256').update('codex-app-server|studio-v1').digest('hex')
    return createHash('sha256').update(`local-acp|${binding.implementationId}|v1`).digest('hex')
  }

  private bindConversationConfiguration(
    conversationId: string,
    configuration: AgentConversationConfiguration | null | undefined,
  ): AgentConversationConfiguration {
    const currentConfiguration = this.conversationConfigurations.get(conversationId)
    const requestedConfiguration =
      configuration ?? currentConfiguration ?? createDefaultAgentConversationConfiguration(0)
    const nextConfiguration: AgentConversationConfiguration = {
      schemaVersion: 1,
      revision: requestedConfiguration.revision,
      updatedAt: requestedConfiguration.updatedAt,
    }
    if (currentConfiguration && currentConfiguration.revision !== nextConfiguration.revision) {
      if (this.runtime.isBusy(conversationId)) {
        throw new Error('Agent 正在响应中，暂时不能更改会话配置')
      }
      this.runtime.resetSession(conversationId)
    }
    this.conversationConfigurations.set(conversationId, nextConfiguration)
    return nextConfiguration
  }

  private getConversationConfiguration(conversationId: string): AgentConversationConfiguration {
    return (
      this.conversationConfigurations.get(conversationId) ??
      createDefaultAgentConversationConfiguration(0)
    )
  }

  private bindConversationSkills(
    conversationId: string,
    refs: AgentSkillRef[],
  ): BuiltinAgentSkill[] {
    const nextSkills = this.skillRegistry.resolveMany(refs)
    const currentSkills = this.conversationSkills.get(conversationId)
    if (currentSkills && !agentSkillSetsEqual(currentSkills, nextSkills)) {
      if (this.runtime.isBusy(conversationId)) {
        throw new Error('Agent 正在响应中，暂时不能修改 Skill')
      }
      this.runtime.resetSession(conversationId)
    }
    this.conversationSkills.set(conversationId, nextSkills)
    return nextSkills
  }

  private getConversationCompatibilityFingerprint(conversationId: string): string | null {
    const configuration = this.getConversationConfiguration(conversationId)
    const skills = this.conversationSkills.get(conversationId) ?? []
    const runtime = this.getRuntimeCompatibilityFingerprint(conversationId)
    if (!runtime) return null
    // 保留旧版默认会话的指纹格式。其他历史模板的指纹不能匹配，避免续接旧指令。
    return createHash('sha256')
      .update(
        [
          runtime,
          'default-assistant',
          '1',
          String(configuration.revision),
          '2',
          'e9852fb203bc8711ec31e2b61622c7ccfe0240d9a4f8dcd011c3bdac6639b2c6',
          skills
            .map((skill) => skill.skillId + '@' + skill.version + ':' + skill.contentHash)
            .join('\0'),
        ].join('\0'),
      )
      .digest('hex')
  }
}

const STUDIO_INSTRUCTIONS =
  '在回复中提及已核实的当前工作空间文档时，使用 Markdown 链接 [《文档标题》](<相对路径>)，保留真实文件名和扩展名，不猜路径。建议用户手动执行的终端命令用单独的 shell 代码块，简短单条命令可用行内代码。不要把说明或示例输出混入命令。'

function agentSkillSetsEqual(left: BuiltinAgentSkill[], right: BuiltinAgentSkill[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (skill, index) =>
        skill.skillId === right[index]?.skillId &&
        skill.version === right[index]?.version &&
        skill.contentHash === right[index]?.contentHash,
    )
  )
}

export function resolveCompatibleClaudeSessionId(
  sessionId: string | null,
  persistedFingerprint: string | null | undefined,
  activeFingerprint: string | null,
  trustedSession?: { sessionId: string; compatibilityFingerprint: string } | null,
): string | null {
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!normalizedSessionId) return null
  if (!activeFingerprint || persistedFingerprint !== activeFingerprint) return null
  if (
    trustedSession?.sessionId !== normalizedSessionId ||
    trustedSession.compatibilityFingerprint !== activeFingerprint
  ) {
    return null
  }
  return normalizedSessionId
}

export function asksForSyncAddress(message: string) {
  const value = message.trim()
  return (
    value.length <= 240 &&
    /git|仓库|同步|远程|远端|origin/i.test(value) &&
    /地址|网址|链接|url|同步到哪|remote -v|remote get-url/i.test(value)
  )
}
