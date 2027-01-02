/**
 * CCLink Studio 全局类型定义
 */

import type { WorkspaceRef } from '@shared/workspace-ref'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import type { TerminalCommandConfirmationRequest, TerminalTabRef } from '@shared/terminal'
import type { AgentSkillRef } from '@shared/agent-skill'
import type { TabIdentityColor } from '../features/tab-identity/tab-identity'
import type { PromotionPage, PromotionPanel } from '../features/promotion/promotion-stages'

export type { LocalIdentity } from '@shared/ipc/identity'

// ─── UI 类型 ───────────────────────────────────────

/** Activity Bar 面板类型 */
export type ActivityPanel =
  | 'frontend-hosting'
  | 'backend-hosting'
  | 'workspace-home'
  | 'projects'
  | 'browser'
  | 'files'
  | 'data-sources'
  | 'company-accounts'
  | 'company-workspace'
  | 'company-dashboards'
  | 'video-creation'
  | 'production'
  | 'terminal'
  | 'operations'
  | 'affairs'
  | PromotionPanel
  | 'sessions'
  | 'handoffs'
  | 'project-bot'
  | 'scheduled-tasks'
  | 'writing'
  | 'product-shape'
  | 'circuit-design'
  | 'custom-capability'
  | 'cclink'

/** Workbench Tab 类型 */
export type TabType =
  | 'cloud-storage'
  | 'project-hub'
  | 'frontend-hosting'
  | 'backend-hosting'
  | 'workspace-frontend'
  | 'custom-capability'
  | 'app-development'
  | 'workspace-progress'
  | 'promotion'
  | 'workspace-home'
  | 'browser'
  | 'editor'
  | 'settings'
  | 'preview'
  | 'file-preview'
  | 'remote-desktop'
  | 'folder-browser'
  | 'android'
  | 'model'
  | 'product-shape'
  | 'part'
  | 'conversation'
  | 'remote-conversation'
  | 'hardware-gerber'
  | 'terminal'
  | 'terminal-record'
  | 'data-source-query'
  | 'data-source-result'
  | 'scheduled-task'
  | 'web-resource'
  | 'web-affair'
  | 'article-publishing'
  | 'remote-file'
  | 'media-production'
  | 'company-accounts'
  | 'company-workspace'
  | 'product-design'
  | 'production-board'
  | 'project-document'

export type ConversationSurface = 'assistant-panel' | 'workbench-tab'

export type ConversationRuntimeLocation = 'local'

export type ConversationTransport = 'local'

export type ConversationBackend = 'cclink-studio-agent' | 'codex' | 'claude-code' | 'custom'

export type AgentMountedResourceKind = import('@shared/ipc/agent').AgentSendResourceKind

/** 会话已挂载资源：M3 先作为前端会话状态，M5 再进入发送协议。 */
export interface AgentMountedResource {
  /** Explicit reference shared across product drafts until consumed by one message. */
  lifetime?: 'next-message'
  messageOnly?: true
  id: string
  kind: AgentMountedResourceKind
  label: string
  detail?: string
  /** Raster data URL for immediate message preview; stripped before persistence. */
  previewDataUrl?: string
  ref: {
    type: AgentMountedResourceKind
    productNode?: import('@shared/app-development').ProductNodeRef
    affairId?: string
    path?: string
    tabId?: string
    workspaceKey?: string | null
    sourceId?: string
    collection?: string
    savedQueryId?: string
    queryId?: string
    recordId?: string
    sourceUrl?: string
    imageAssetId?: string
    publishedAt?: string
    collectedAt?: string
    executedAt?: string
    total?: number
    returned?: number
    truncated?: boolean
    format?: 'markdown'
    startLine?: number
    endLine?: number
    startColumn?: number
    endColumn?: number
    terminalMount?: string
    selectedText?: string
    sourceSnapshot?: string
    snapshotHash?: string
    dirty?: boolean
    mediaType?: import('@shared/ipc/agent').AgentImageMediaType
    size?: number
  }
}

/** 会话只持版本化 Skill 引用；内容、可用状态和指纹由主进程 Skill Registry 拥有。 */
export type AgentMountedSkill = AgentSkillRef

/** 会话运行环境 */
export type ConversationRuntimeRef = {
  location: ConversationRuntimeLocation
  transport: ConversationTransport
  backend?: ConversationBackend
  workspaceRef?: WorkspaceRef
}

/** Workbench 会话 Tab 引用 */
export type ConversationTabRef = {
  surface: 'workbench-tab'
  runtime: ConversationRuntimeRef
  sessionId: string
}

export interface WebAffairDraftState {
  kind?: 'generic' | 'image-research'
  title: string
  objective: string
  principalId: string
  accountIds: string[]
  accountGroupIds: string[]
  materialPaths: string[]
  nodeTitles: string[]
  templateRef?: {
    templateId: string
    version: number
  }
  imageResearchAccountId?: string
  imageResearchSearchTerms?: string
  imageResearchTargetCount?: number
}

/** Workbench Tab */
export interface Tab {
  /** Remote desktop Tabs reference a Studio-local device; host/port are legacy, migrated on open. */
  desktopTarget?: {
    hostKey?: string
    hostName?: string
    deviceId?: string
    host?: string
    port?: number
  }
  /** 远程桌面标签上手动设的简称和颜色；缺省时按设备名和设备 ID 自动算。 */
  desktopIdentity?: { shortName?: string; color?: TabIdentityColor }
  desktopMode?: 'local-capture' | 'vnc'
  desktopCapture?: { kind: 'display' | 'window'; appName: string; title: string }
  /** Remote desktop scaling, persisted per Tab. Fullscreen is session-only and never persisted. */
  desktopView?: 'fit' | 'original'
  /** Which display of a multi-display Mac to show; by role, as display ids are not stable. */
  desktopDisplay?: 'all' | { main: boolean; rank: number }
  /** Local presentation preference, persisted by the existing Tab owner. */
  workbenchLayout?: 'standard' | 'focus'
  editorPresentation?: 'markdown' | 'source'
  id: string
  type: TabType
  /** Transient workbench surface. The workspace still owns login and runtime bindings. */
  tabScope?: string
  hubPath?: string[]
  promotionStage?: PromotionPage
  manuscriptId?: string
  manuscriptRequest?: string
  manuscriptGoal?: string
  designView?: {
    section?: string
    version?: string
    fitOpen?: boolean
    picked?: { x: number; y: number; z: number } | null
  }
  directoryGoal?: string
  circuitRoot?: string
  kicadView?: { x: number; y: number; scale: number }
  circuit?: import('../features/eda/circuit-model').CircuitPanel
  boardView?: {
    section?: string
    selected?: string | null
    zoom?: { scale: number; x: number; y: number }
  }
  writing?: import('@shared/promotion-writing').WritingTabRef
  productSelection?: string
  /** The object whose reference is being read, when the selection was not opened at its source. */
  productVia?: string
  productTree?: { closed: boolean; collapsed: string[] }
  title: string
  icon: string
  /** 固定标签排在前面，批量关闭时保留；随所属工作空间恢复。 */
  pinned?: boolean
  /** Tab 所属工作空间；设置页等全局 Tab 可省略。 */
  workspaceRef?: WorkspaceRef
  /** 交办的未保存编辑。 */
  affairDraft?: {
    /** Task form or Markdown project affair. */
    kind?: 'affair'
    affair?: {
      title?: string
      goal?: string
      acceptance?: string
      codePaths?: string
      plan?: { id: string; hash: string; text: string }
    }
  }
  /** 关联的文件路径（编辑器 Tab 使用） */
  filePath?: string
  /** 会话已发送图片预览（无工作区文件路径，复用工作台图片预览器） */
  messageImage?: {
    conversationId: string
    imageKey: string
    assetId?: string
    sourceUrl?: string
    /** 内存中的即时预览 data URL，持久化前剥离。 */
    dataUrl?: string
    name: string
  }
  /**
   * ADR 0082: `filePath` is a local file outside the project, opened from 打开文件 / 文件夹标签.
   * The Tab still belongs to the current project; only the file is outside it.
   */
  localExternal?: true
  matchedLocalRoot?: string
  localPreviewReason?: string
  localOpenError?: string
  localOriginalType?: Tab['type']
  /** ADR 0082: 文件夹标签浏览的本机目录与显示选项。 */
  folderBrowser?: { path: string; showHidden?: boolean }
  /** Ephemeral navigation for the lifetime of a folder tab. */
  folderView?: { back: string[]; forward: string[]; filter: string; icons: boolean }
  /** CCLink 远程文件；内容事实和有边界的修改由 RemoteProvider 处理。 */
  /** Runtime availability of a preview alongside a remote text buffer. */
  remoteTextPreview?: boolean
  remoteFile?: {
    viewOnly?: true
    line?: number
    serverId: string
    workspaceId: string
    workspacePath: string
    path: string
  }
  /** 是否有未保存的修改 */
  dirty?: boolean
  /** 复制编辑器 Tab 时的种子内容（仅激活创建时消费一次） */
  initialContent?: string
  /** 新建/复制浏览器 Tab 时的初始 URL（仅激活创建时消费一次） */
  initialUrl?: string
  /** 浏览器持久化 Profile，用于隔离平台登录态。 */
  dashboard?: import('@shared/company-workspace/company-dashboard').DashboardRef
  browserProfile?: string | null
  /** 仅本次打开有效，恢复时重新申请登录环境。 */
  browserSaveError?: string
  /** Preserve the return action with the originating browser tab. */
  fromGlobalSearch?: boolean
  /** 全局网站账号资源引用；Browser Tab 只是当前工作空间的可关闭运行投影。 */
  webResourceRef?: {
    accountId: string
  }
  /** 尚未保存的网站账号草稿引用；随 Tab 恢复，草稿事实由 WebResourceService 拥有。 */
  webResourceDraftRef?: {
    draftId: string
  }
  /** 从快照重建时的视图模式/缩放（仅激活创建时消费一次） */
  restore?: {
    viewMode: 'desktop' | 'mobile'
    zoomMode: 'fit' | 'manual'
    manualZoom: number
    history?: string[]
    historyIndex?: number
  }
  /** 通用会话 Tab 引用 */
  conversation?: ConversationTabRef
  /** 远程会话由工作空间决定通道。null 仅指该空间尚未发送的新会话。 */
  remoteConversation?: {
    sessionId: string | null
  }
  /** 本项目内的独立前端标识 */
  hostingEntryId?: string
  /** 登记时的目标地址。保存账号及恢复网页可以改变 initialUrl。 */
  hostingEntryUrl?: string
  hostingNarrow?: boolean
  frontendId?: string
  driveView?: import('@shared/cloud-storage').DriveView
  hostingTarget?: import('@shared/backend-hosting').HostingTarget
  capabilityId?: string
  /** 设置页目标分组 */
  settingsSection?: string
  /** Gerber 生产包层预览 */
  hardwareGerber?: {
    workspacePath: string
    packagePath: string
    entry?: string
  }
  companyWorkspace?: {
    /** `operations` is the pre-2026-11 name of `promote`, kept so restored tabs still open. */
    section: 'overview' | 'projects' | 'promote' | 'customers' | 'operations' | 'knowledge'
    businessId: string | null
    month?: string
    createBusiness?: boolean
    /** Customers & after-sales filter chosen from a home to-do. */
    caseFilter?: string
  }
  companyAccounts?: { month: string; projectId: string | null }
  /** Terminal 工作现场；M6 先定义模型，不开放真实 shell */
  terminal?: TerminalTabRef
  /** Terminal 只读历史记录 */
  terminalRecord?: TerminalSessionSnapshot
  /** 数据源查询现场 */
  dataSourceQuery?: {
    sourceId: string
    collection?: string
    savedQueryId?: string
  }
  /** 工作空间定时任务编辑现场 */
  scheduledTask?: {
    taskId: string | null
    draftKey: string
    prefill?: import('../features/scheduled-tasks/scheduled-task-draft-registry').TaskPrefill
  }
  /** 网站与账号资源详情。 */
  webResource?: {
    accountId: string
  }
  /** 持久网页事务详情。 */
  webAffair?: {
    affairId: string | null
    draftKey?: string
    draft?: WebAffairDraftState
  }
  /** 一个文章发布 Tab 一一绑定一个持久事务；null 只表示尚未选定输入的临时新建页。 */
  articlePublishing?: {
    affairId: string | null
    draftKey?: string
    phone?: boolean
    fromPromotion?: true
    submission?: import('@shared/article-publishing/submission').SubmissionRef
    /** Company 宣发预填；仅新建页消费一次，仍由用户在原发布页确认后执行。 */
    prefill?: { markdownPath: string; platform: string; accountId: string }
  }
  /** 宣发视频工程 Tab 只持有主进程工程引用，并可指向同一工程的不同迭代版本。 */
  mediaProject?: {
    projectId: string
    versionId?: string
    versionLabel?: string
    draft?: {
      mode: 'home' | 'footage' | 'outline'
      title: string
      parent: string
      video: string
      materials: string[]
      outline: string
      platforms: import('@shared/media-production/media-project-types').MediaProjectPlatform[]
      mutedCopy: boolean
    }
  }
}

// ─── Playwright 类型 ───────────────────────────────

/** Playwright 连接状态 */
export interface PlaywrightStatus {
  connected: boolean
  pageUrl: string | null
}

// ─── Agent 消息类型 ────────────────────────────────

/** Agent 消息角色 */
export type AgentMessageRole = 'user' | 'assistant' | 'system'

/** Agent 后端状态 */
export type AgentBackendState =
  | 'disconnected' // 未连接（初始状态）
  | 'connecting' // 正在启动 CLI
  | 'connected' // CLI 就绪
  | 'streaming' // 正在接收流式响应
  | 'error' // 出错

// ─── 内容块类型（支持流式渲染） ─────────────────────

/** 文本内容块 */
export interface TextContentBlock {
  type: 'text'
  text: string
}

/** 思考内容块 */
export interface ThinkingContentBlock {
  type: 'thinking'
  thinking: string
}

/** 工具调用内容块 */
export interface ToolUseContentBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
  /** 内部字段：流式接收时暂存未完成的 JSON 字符串 */
  _rawInputJson?: string
}

/** 工具结果内容块 */
export interface ToolResultContentBlock {
  type: 'tool_result'
  tool_use_id: string
  content: string
  is_error?: boolean
}

/** 所有内容块联合类型 */
export type ContentBlock =
  | TextContentBlock
  | ThinkingContentBlock
  | ToolUseContentBlock
  | ToolResultContentBlock

/** Agent 消息 — 支持流式和完整两种模式 */
export interface AgentMessage {
  referenceLabel?: string
  delegationLinks?: string[]
  supplement?: {
    runId: string
    status: 'pending' | 'received' | 'rejected' | 'unknown'
    error?: string
  }
  id: string
  role: AgentMessageRole
  /** 结构化内容块 */
  content: ContentBlock[]
  /** 纯文本（从 content 中 text 块提取，方便简单显示） */
  rawText: string
  timestamp: number
  /** 是否仍在流式接收中 */
  isStreaming?: boolean
  /** 用户发送该消息时附带的一次性片段资源快照 */
  resources?: AgentMountedResource[]
  /** 系统消息附带的修复入口；只由主进程返回的错误码决定（ADR 0051）。 */
  remedy?: AgentMessageRemedy
  /** 用于将同一轮的浏览器错误与任务提示合并展示。 */
  browserFailureRunId?: string
}

export type AgentMessageRemedy = 'enable-managed-claude'

export type {
  AgentScope,
  ClaudeAssistantEvent,
  ClaudeEvent,
  ClaudeResultEvent,
  ClaudeStreamEvent,
  ClaudeSystemInitEvent,
  ToolConfirmationRequest,
} from '@shared/ipc/agent'

export type { PermissionMode } from '@shared/ipc/settings'
export type { TerminalCommandConfirmationRequest }
