/**
 * MCP 模块类型定义
 *
 * 定义 ToolModule、ToolDefinition 等核心接口，
 * 供 McpToolHost 和各工具模块使用。
 */

// 权限模式联合类型唯一声明源在 shared/settings-constants（ADR 0020）。
export type { PermissionMode } from '../../../shared/settings-constants'

/** 工具注解（Phase 2 权限分类用） */
export interface ToolAnnotations {
  /** true = 只读操作，不改变页面/系统状态 */
  readOnlyHint: boolean
  /** true = 不可逆操作（如执行 JS、删除文件） */
  destructiveHint: boolean
}

/** 工具定义 */
export interface ToolDefinition {
  /** 工具名，如 browser_navigate */
  name: string
  /** 工具描述，AI 会读取此文本决定何时使用 */
  description: string
  /** 输入参数的 JSON Schema */
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
  }
  /** 工具注解（权限分类） */
  annotations: ToolAnnotations
}

/**
 * ADR 0060: this run may use any path the macOS user can. Issued by the main process for one
 * user-sent local message; IPC, tool inputs and session history can never provide it.
 */
export interface MachineAccessGrant {
  automaticProject?: true
  /** Canonical folders Studio's own file tools may read but never write (Studio's userData). */
  protectedRoots: readonly string[]
}

/** Only supplied by the host for an explicitly authorized run. */
export interface ScheduledSearchAccess {
  isGranted(): boolean
  observe(
    provider: import('../../../shared/web-search/web-search-types').SearchProviderId,
    event: 'used' | 'failed' | 'empty' | 'succeeded',
  ): void
  blocked(reason: 'blocked' | 'limit' | 'revoked'): void
}

/** 单轮 MCP 调用的宿主归属；工具不得用当前可见项目覆盖这里的来源。 */
export interface ToolExecutionContext {
  /** Explicit task boundary, independent of the host's approval mode. */
  workspaceAccess?: 'readonly' | 'workspace'
  /** Main-issued, copied to the tool session and checked even on a direct tools/call. */
  boardDesign?: {
    path?: string
    bind?: (path: string) => Promise<void>
    revision?: number
    savedHash?: string
    paused?: boolean
  }
  /** Only explicit resources attached to this local run, never tool arguments. */
  pdfMounts?: readonly { ref: string; path: string; workspaceKey: string }[]
  terminalMounts?: readonly { ref: string; tabId: string; key: string }[]
  /** Issued only for an interactive, sandboxed local Codex run. */
  workspaceCommands?: {
    run(
      input: import('./workspace-command').WorkspaceCommand,
    ): Promise<import('./workspace-command').WorkspaceCommandResult>
  }
  /** Assigned by OwnerRuntime only; binds this worker run to its responsible Bot. */
  ownerExecutionId?: string
  /** This turn includes mounted resources or external research results. */
  ownerExternalInput?: boolean
  /** Main-process command evidence for this run only. Never accepted from IPC or tool inputs. */
  ownerCommandNeedsConfirmation?: boolean
  ownerVerifiedCommandScope?: { protected: readonly string[]; writable: readonly string[] }
  /** Present only in a local Codex Bot tool session. */
  ownerCommandStatus?: { unavailableReason?: string }
  runOwnerCommand?: (command: string, confirmed: boolean, signal?: AbortSignal) => Promise<unknown>
  conversationId?: string
  workspaceKey?: string | null
  /** 宿主在启动 Agent run 时固定的工作空间；模型不能通过工具参数覆盖。 */
  trustedWorkspace?:
    | {
        kind: 'local'
        rootPath: string
        execution?: 'session-worktree'
        /** Set only by ToolHost for an authorized local call, never by IPC or tool arguments. */
        fullLocalAccess?: true
        /** Canonical constraints on a single broker-authorized editor mutation. */
        writeBoundary?: { root: string; protectedPaths: string[] }
        machineAccess?: MachineAccessGrant
        workspaceKey: string
      }
    | {
        kind: 'remote'
        workspaceKey: string
      }
    | {
        kind: 'global'
        workspaceKey: null
        fullLocalAccess?: true
      }
  /** Trusted host snapshot, never read from tool arguments. */
  permissionMode?: import('../../../shared/settings-constants').PermissionMode
  /** 当前 Agent Run，用于把首次工具调用关联到可诊断的任务。 */
  agentRunId?: string | null
  /** 当前用户目标，只在主进程的短期 MCP session 内使用。 */
  agentGoal?: string
  /** Exact Studio tools available to a restricted Bot affair run (bare names). */
  ownerAllowedTools?: string[]
  /** Backend transport capacity only. Never identifies a Bot. */
  backendToolNames?: readonly string[]
  ownerSession?: import('../../owner/owner-identity-context').OwnerSession
  ownerDeskFiles?: import('../../owner/owner-identity-context').OwnerDeskFiles
  scheduledTaskPolicy?: {
    origin: 'scheduled-task'
    taskId: string
    taskRevision: number
    runId: string
    workspaceRoot: string
    readRoots: string[]
    webSearch?: ScheduledSearchAccess
    allowedTools: string[]
  }
  /**
   * 文章发布运行由主进程在启动时签发的不可伪造身份。
   * 模型参数只表达“要报告什么”，不得用 affairId/attemptId 冒充当前执行代次。
   */
  articlePublishingPolicy?: {
    origin: 'article-publishing'
    workspaceId: string
    affairId: string
    attemptId: string
    executionGeneration: number
    launchOperationId: string
  }
  /**
   * 短工作（ADR 0035）运行由主进程按任务文件签发：只允许写可写资源，命令行关闭。
   * 渲染端 IPC 和模型参数都不能提供或覆盖它。
   */
  workTaskPolicy?: {
    origin: 'work-task'
    taskId: string
    title: string
    taskPath: string
    workspaceRoot: string
    directoryIdentity?: string
    /** 绝对路径；同时含字面路径和解析符号链接后的路径。不含任务文件本身。 */
    writablePaths: string[]
    /** 面向用户的项目相对路径，用于拒绝原因。 */
    writableLabels: string[]
  }
  /** 图片调研运行由主进程签发的不可伪造身份。 */
  imageResearchPolicy?: {
    origin: 'image-research'
    workspaceId: string
    affairId: string
    attemptId: string
    executionGeneration: number
    launchOperationId: string
  }
  /** Operation target selected by the user and frozen for this tool session. */
  agentScope?: import('../../../shared/agent-protocol').AgentScope
  /** 启动本次 MCP session 的本地 Agent；由宿主写入，模型不能覆盖。 */
  agentBackend?: 'codex' | 'claude-code' | 'opencode' | 'agy'
  /** Native CLI MCP calls only, never populated by renderer or MCP arguments. */
  nativeMcp?: true
  /** 本轮任务绑定可视浏览器；不可见的联网搜索等工具不出现。 */
  forceVisibleBrowser?: boolean
  /** Page bound alongside other tools, not a browser-only scope. */
  browserAttachment?: true
  /** 联网搜索的调用来源（用量统计）；Owner / 公司决策由宿主签发。 */
  webSearchSource?: 'owner' | 'decision'
  /** Owner / 公司决策事务已由用户勾选允许联网搜索。 */
  webSearchAllowed?: boolean
  /** 工具宿主已为本次调用取得显式用户确认。 */
  confirmationGranted?: boolean
  /** run 取消时触发；执行时间较长的模块应协作停止尚未提交的工作。 */
  abortSignal?: AbortSignal
  /** 主机在会话正常释放、取消或停止时撤销跨调用借用的资源。 */
  sessionEndSignal?: AbortSignal
}

// Preserve a module's structured business refusal during approval preview.
// Throwing this can only terminate the call, never authorize execution.
export class ToolPreviewRefusal extends Error {
  constructor(readonly result: { ok: false; code: string; reason: string; message: string }) {
    super(result.message)
  }
}

export interface ToolExecutionPolicy {
  requireConfirmation: boolean
  /** Main-only, one call. The broker serializes personal decisions by target within a run. */
  singleUse?: {
    target: string
    signal: AbortSignal
    describe(): Promise<import('../../../shared/agent-protocol').ToolConfirmationSummaryRow[]>
    dispose(): void
    grant(source: 'once' | 'full'): void
  }
  humanOnly?: boolean
  /** Require explicit user confirmation even in full-access mode (e.g. ADR 0037 production host). */
  confirmEvenInFull?: boolean
  /** Require the user in non-full modes, without classifying this as a personal action. */
  userConfirmation?: boolean
  riskLevel?: 'read' | 'write' | 'destructive'
  reason?: string
  summary?: import('../../../shared/agent-protocol').ToolConfirmationSummaryRow[]
  guard?: string
  allowAlways?: boolean
  /** 专用主进程策略已校验精确、短期、有界授权；统一 broker 不再重复弹确认。 */
  authorizationSatisfied?: boolean
}

/** 工具模块接口 */
export interface ToolModule {
  /** 模块名，如 'browser'、'file'、'editor' */
  name: string
  /** 该模块提供的所有工具定义 */
  tools: ToolDefinition[]
  /** 按本次 MCP session 决定是否列出并允许该模块的工具；省略表示始终可见。 */
  isVisible?(context?: ToolExecutionContext, toolName?: string): boolean
  /** Stop pending approvals and release transient module resources on user disable. */
  onDisabled?(): void
  /** 解释当前业务前提，不改变宿主签发的工具清单和授权。 */
  unavailableReason?(context: ToolExecutionContext): string | undefined
  /** 根据目标页面和参数追加运行时确认策略。 */
  getExecutionPolicy?(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<ToolExecutionPolicy | null> | ToolExecutionPolicy | null
  /** 执行工具调用 */
  execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown>
}
