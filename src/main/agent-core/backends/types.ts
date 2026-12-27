/**
 * IAgentBackend — 可插拔 AI 后端接口
 *
 * Claude Agent SDK 是其中一种实现。
 * M9 起开源底座只保留本机 Claude Code agent 完整工具模式。
 * HTTP Chat / 多模型直连后续作为独立后端再接入。
 */

/** 后端事件类型 */
export type AgentEventType = 'stream' | 'complete' | 'error' | 'system'

/** 后端事件回调 */
export type AgentEventHandler = (type: AgentEventType, data: unknown) => void

/** 后端状态 */
export interface AgentBackendStatus {
  connected: boolean
  sessionId: string | null
  codexDiagnostic?: import('../../../shared/codex-runtime').CodexRuntimeDiagnostic
  /** 由 AgentRuntime 注入；后端本身无需生成。 */
  runId?: string | null
}

/** Host-provided labels used by backend prompts and tool context. */
export interface AgentHostContext {
  /** Product or host application name shown to the model. */
  hostName?: string
  /** MCP server name shown in the generated tool table. */
  mcpServerName?: string
  /** Label for the process that owns Android device control. */
  androidControllerName?: string
}

/** AI 后端接口 — 所有后端必须实现 */
export interface IAgentBackend {
  /** false 时宿主必须拒绝取消请求，不能把传输断开伪装成 Runtime 已取消。 */
  readonly exactCancellationSupported?: boolean

  /** 启动后端（如需要初始化连接） */
  start?(): Promise<void>

  /**
   * 设置操作作用域（Agent 操作目标 + 工具收窄范围）
   *
   * 后端在每次 sendMessage 时读取最新值（每次 spawn CLI 参数，会话中途改也安全）。
   */
  setScope?(scope: import('../runtime/scope.js').AgentScope): void

  /** 发送用户消息 */
  sendMessage(message: string, options?: AgentSendOptions): Promise<void>
  supplement?(
    input: import('../../../shared/agent-protocol').AgentSupplementInput,
  ): Promise<import('../../../shared/agent-protocol').AgentSupplementResult>

  /** 在当前 SDK session 上执行手动上下文压缩。 */
  compact?(instructions?: string, options?: AgentSendOptions): Promise<void>

  /** 返回最近一次 SDK 上下文窗口占用；运行中可刷新真实值。 */
  getContextUsage?(): Promise<
    import('../../../shared/agent-protocol').AgentContextUsageSnapshot | null
  >

  /** 后端原生 “/” 命令目录（ADR 0032）；不支持的后端不实现。 */
  listNativeCommands?(): Promise<import('../../../shared/agent-command').NativeCommandDescriptor[]>

  waitForTerminalCleanup?(): Promise<void>

  /** 中止当前响应 */
  abort(): Promise<void>

  /** 获取后端状态 */
  getStatus(): AgentBackendStatus

  /** 重置会话（开始新对话） */
  resetSession(): void

  /** 获取会话 ID */
  getSessionId(): string | null

  /** 恢复已有会话 ID（用于渲染进程恢复历史会话后继续 resume） */
  setSessionId?(sessionId: string | null): void

  /** 注册事件回调 */
  onEvent(handler: AgentEventHandler): void

  /** 销毁资源 */
  destroy(): Promise<void>
}

/** 单轮发送策略：由宿主根据 @ 资源 / scope 判定。 */
export interface AgentSendOptions {
  /** Main-process result of resolving the session registry. */
  execution?: 'session-worktree'
  /** Main-issued local PCB run. */
  boardDesign?: import('../tools/types').ToolExecutionContext['boardDesign']
  /** Main-issued local chat tool surface, including verified project workers. */
  interactiveLocalMessage?: true
  /** Set only after AgentBridge verifies the private project session mapping. */
  verifiedBotWorker?: true
  workspaceDeniedRoots?: string[]
  workspaceAccess?: import('../tools/types').ToolExecutionContext['workspaceAccess']
  pdfMounts?: import('../tools/types').ToolExecutionContext['pdfMounts']
  terminalMounts?: import('../tools/types').ToolExecutionContext['terminalMounts']
  /** Bound by main to the source run. Predictions can arrive after its terminal event. */
  promptSuggestion?: { signal: AbortSignal; publish(text: string): string | void }
  /** 用户原始消息，用于工具任务标题。 */
  agentGoal?: string
  ownerSession?: import('../../owner/owner-identity-context').OwnerSession
  ownerDeskFiles?: import('../../owner/owner-identity-context').OwnerDeskFiles
  /** 当前消息所属会话，用于把 MCP 工具确认等运行态回传到正确会话。 */
  conversationId?: string
  /** Trusted host snapshot, never read from tool arguments. */
  permissionMode?: import('../../../shared/settings-constants').PermissionMode
  /** 当前发送对应的运行实例，由 renderer 创建并贯穿事件链。 */
  runId?: string
  /** One-shot internal prediction, without a resumable native transcript. */
  ephemeral?: true
  /** 当前轮次生效的模型 ID（已由主进程解析单会话覆盖或算力位默认）。 */
  modelId?: string
  /** Transient multimodal images for this user turn. */
  images?: import('../../../shared/ipc/agent').AgentImageAttachment[]
  /** 当前会话绑定的本地工作目录；优先级高于全局当前工作区。 */
  workspacePath?: string
  /**
   * true 时页面操作与核验走宿主可视浏览器；内置工具仅保留只读 WebFetch。
   */
  forceVisibleBrowser?: boolean
  /** Page pinned by a resource in an all-scope full turn. */
  browserAttachment?: true
  /** 宿主采样的结构化资源事实包，供后端 prompt 和诊断使用。 */
  resourceContext?: import('../../../shared/agent-resource-context').AgentResourceContextSnapshot
  /** UI 保存的最近对话与任务状态，用于长会话压缩或进程恢复后的连续性兜底。 */
  continuity?: import('../../../shared/ipc/agent').AgentConversationContinuity
  /** 宿主强制的精确 MCP allowlist；只供非交互式受限 origin 使用。 */
  /** Assigned by OwnerRuntime only; binds this worker run to its responsible Bot. */
  ownerExecutionId?: string
  /** This turn includes mounted resources or external research results. */
  ownerExternalInput?: boolean
  /** Ordinary chat, with no external context beyond the prepared user images. */
  onlyImageAttachments?: true
  allowedTools?: string[]
  /** 禁用 Claude Code 内置工具，只保留免确认的只读 WebFetch。 */
  disableBuiltinTools?: boolean
  /** 随一次 MCP session 固定的定时任务权限事实。 */
  scheduledTaskPolicy?: import('../tools/types.js').ToolExecutionContext['scheduledTaskPolicy']
  /** 随一次 MCP session 固定的文章发布执行身份；只能由 main 注入。 */
  articlePublishingPolicy?: import('../tools/types.js').ToolExecutionContext['articlePublishingPolicy']
  imageResearchPolicy?: import('../tools/types.js').ToolExecutionContext['imageResearchPolicy']
  /** 短工作写入边界（ADR 0035）；只能由 main 按任务文件注入。 */
  workTaskPolicy?: import('../tools/types.js').ToolExecutionContext['workTaskPolicy']
  /** “我的空间”全机访问（ADR 0060）；只能由 main 按用户发送的消息签发。 */
  machineAccess?: import('../tools/types.js').MachineAccessGrant
  /** 主进程解析后的内置角色；renderer 不得直接提供 system instructions。 */
  agentProfile?: {
    ref: import('../../../shared/agent-role').AgentRoleRef
    label: string
    disclaimer?: string
    systemInstructions: string
  }
}

/** 后端配置 */
export type BackendConfig =
  | {
      type: 'local-opencode'
      selection?: import('../../../shared/model-connections').ModelSelection
      createUsageObserver?: import('../../../shared/model-usage').CreateModelUsageObserver
      manager?: import('../../runtime-components/opencode-manager').OpenCodeManager
    }
  | {
      type: 'local-codex'
      codex: {
        getWorkspacePath?: () => string
        createUsageObserver?: import('../../../shared/model-usage').CreateModelUsageObserver
        /** Codex home holding rollouts (CODEX_HOME or ~/.codex), used for usage reconcile. */
        codexHome?: string
      }
    }
  | {
      type: 'local-claude-code'
      /** Claude Code 配置 */
      claudeCode?: {
        connection?: import('./claude-connection').ClaudeConnection
        createUsageObserver?: import('../../../shared/model-usage').CreateModelUsageObserver
        /** Claude Code executable 绝对路径；为空时按 PATH 解析。 */
        claudeCodePath?: string
        onRateLimit?(info: unknown): void
        credentialMode?: 'studio-api-key' | 'own-login'
        runtimeError?: string
        runtimeErrorCode?: import('../../../shared/claude-runtime').ClaudeRuntimeErrorCode
        /** Host-owned isolated Claude auth/session directory. */
        claudeConfigDir?: string
        /** Anthropic-compatible API base URL for the SDK subprocess. */
        apiBaseUrl?: string
        /** Anthropic-compatible API key for the SDK subprocess. */
        apiKey?: string
        /** Model name passed to the Claude Agent SDK query. */
        modelName?: string
        /** 获取当前工作区路径（用于把 Agent 的 cwd 绑定到工作区；空串=未选） */
        getWorkspacePath?: () => string
        /** 宿主产品/工具上下文标签；core 默认保持泛化，具体产品在宿主侧注入。 */
        hostContext?: AgentHostContext
      }
    }
  | {
      /** agy in an ordinary chat, with this turn's Studio authorization (ADR 0092). */
      type: 'local-agy'
      agy: {
        /** Parent of the empty folder used when the chat has no project. */
        workspaceRoot: string
        /** Live quota check, used only to classify a failed turn. */
        probeQuota?: (
          signal: AbortSignal,
        ) => Promise<import('../../../shared/compute-slots').ComputeSlotRuntime>
      }
    }
  | {
      /** Fixed, text-only ACP runtime profile (ADR 0030). */
      type: 'local-acp'
      acp: {
        implementationId: import('./local-acp-backend.js').AcpImplementationId
        /** Parent of the backend's own empty workspace; never a user folder. */
        workspaceRoot: string
      }
    }
  | {
      type: 'cclink-agent'
      cclinkAgent: {
        baseUrl: string
        token: string
        runtimeId: string
        getWorkspacePath?: () => string
      }
    }
