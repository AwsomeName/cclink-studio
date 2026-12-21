import { browserAutomationLines } from './browser-automation-diagnostic'
import type {
  BrowserActionLog,
  BrowserDownloadRecord,
  BrowserPageDiagnosticSummary,
  BrowserRuntimeDiagnosticSummary,
  BrowserTaskRun,
  BrowserViewState,
} from '@shared/ipc/browser'
import type {
  AgentBackendState,
  AgentMessage,
  AgentScope,
  ContentBlock,
  PermissionMode,
} from '../../types'
import type { AgentCapabilityStatus, AgentStatus } from '@shared/agent-protocol'
import type { AgentConversationState } from '../../stores/agent-store'
import {
  workspaceRefKey,
  workspaceRefLabel,
  workspaceRefSourceLabel,
} from '../../../../shared/workspace-ref'
import type { WorkspaceRef } from '../../../../shared/workspace-ref'
import { formatCodexDiagnostic } from './codex-diagnostic-report'
import { canChangeConversationRuntime } from '../agent-conversations/conversation-state'

const MAX_TIMELINE_ITEMS = 100
const MAX_FIELD_LENGTH = 500
const SENSITIVE_KEY_RE =
  /(password|passwd|pwd|token|secret|cookie|authorization|api[-_]?key|session|验证码|校验码|短信|code)/i
const SENSITIVE_ASSIGNMENT_RE =
  /((?:password|passwd|pwd|token|secret|cookie|authorization|api[-_]?key|session|验证码|校验码|短信验证码|code|密码)\s*[:：=]\s*)(?!\[redacted(?:\]|:))([^\s,;，。]+)/gi
const PHONE_RE = /(?<!\d)(1[3-9]\d)(\d{4})(\d{4})(?!\d)/g
const EMAIL_RE = /\b([A-Z0-9._%+-]{2})[A-Z0-9._%+-]*(@[A-Z0-9.-]+\.[A-Z]{2,})\b/gi
const QUERY_SECRET_RE =
  /([?&](?:token|access_token|auth|authorization|session|code|key|secret)=)[^&#\s]+/gi

export interface BrowserDiagnosticSnapshot {
  tabId: string | null
  url: string | null
  title: string | null
  profile: string | null
  viewState: BrowserViewState | null
}

export interface AgentDiagnosticReportInput {
  generatedAt?: number
  appVersion?: string
  platform?: string
  workspaceRef?: WorkspaceRef | null
  conversation?: AgentConversationState | null
  agentRuntime?: AgentStatus | null
  capabilities?: AgentCapabilityStatus[]
  messages: AgentMessage[]
  backendState: AgentBackendState
  permissionMode: PermissionMode
  scope: AgentScope
  browser: BrowserDiagnosticSnapshot
  browserRuntime?: BrowserRuntimeDiagnosticSummary | null
  pageDiagnostics?: BrowserPageDiagnosticSummary | null
  browserTask: BrowserTaskRun | null
  browserActionLogs: BrowserActionLog[]
  browserDownloads: BrowserDownloadRecord[]
  pendingConfirmationCount: number
}

export interface DiagnosticBrowserTaskSelection {
  tasks: BrowserTaskRun[]
  tabId: string | null
  workspaceKey: string | null
  conversationId: string | null
}

interface TimelineEvent {
  timestamp: number
  kind: string
  summary: string
}

export function buildAgentDiagnosticMarkdown(input: AgentDiagnosticReportInput): string {
  const generatedAt = input.generatedAt ?? Date.now()
  const conversation = input.conversation
  const workspaceName = input.workspaceRef ? workspaceRefLabel(input.workspaceRef) : '未绑定'
  const workspaceSource = input.workspaceRef ? workspaceRefSourceLabel(input.workspaceRef) : '无'
  const workspaceKey = input.workspaceRef ? workspaceRefKey(input.workspaceRef) : null
  const userGoal = latestUserMessage(input.messages)
  const timeline = buildTimeline(input).slice(-MAX_TIMELINE_ITEMS)
  const runtime = input.browserRuntime
  const correlation = formatCorrelationDiagnostics(input, workspaceKey)

  return [
    '# CCLink Studio 诊断日志',
    '',
    '## 元信息',
    `- 生成时间：${formatDateTime(generatedAt)}`,
    `- CCLink Studio 版本：${redactText(input.appVersion ?? 'unknown')}`,
    `- 平台：${redactText(input.platform ?? 'unknown')}`,
    `- 工作区：${redactText(workspaceSource)} · ${redactText(workspaceName)}`,
    `- 工作区 Key：${redactText(workspaceKey ?? '未绑定')}`,
    `- 会话 ID：${redactText(conversation?.id ?? '未找到')}`,
    `- 会话标题：${redactText(conversation?.title ?? '未找到')}`,
    '',
    '## 关联链',
    ...correlation,
    '',
    '## 用户目标',
    userGoal ? redactText(userGoal) : '未找到最近用户消息',
    '',
    '## 当前浏览器',
    `- Scope：${formatScope(input.scope)}`,
    `- tabId：${redactText(input.browser.tabId ?? '未挂载浏览器')}`,
    `- URL：${redactUrl(input.browser.url ?? '未知')}`,
    `- Title：${redactText(input.browser.title ?? '未知')}`,
    `- Profile：${redactText(input.browser.profile ?? 'default')}`,
    `- View Mode：${input.browser.viewState?.viewMode ?? 'unknown'}`,
    `- Zoom：${input.browser.viewState ? `${input.browser.viewState.zoomMode} / ${input.browser.viewState.zoomFactor}` : 'unknown'}`,
    `- 浏览器内核：Electron ${redactText(runtime?.engineVersions?.electron ?? 'unknown')} / Chromium ${redactText(runtime?.engineVersions?.chromium ?? 'unknown')}`,
    '',
    '## 浏览器绑定',
    `- 绑定状态：${runtime?.bindingStatus ?? 'unknown'}`,
    `- 请求 tabId：${redactText(runtime?.requestedTabId ?? input.browser.tabId ?? '未知')}`,
    `- 可视 tabId：${redactText(runtime?.visibleTabId ?? '无')}`,
    `- 可视 URL：${redactUrl(runtime?.visibleUrl ?? '未知')}`,
    `- 可视 Title：${redactText(runtime?.visibleTitle ?? '未知')}`,
    `- 自动化 tabId：${redactText(runtime?.playwrightTabId ?? '无')}`,
    `- 自动化 URL：${redactUrl(runtime?.playwrightUrl ?? '未知')}`,
    `- 自动化 Title：${redactText(runtime?.playwrightTitle ?? '未知')}`,
    `- Popup：${runtime?.popup ? `${runtime.popup.adoptionState} / ${runtime.popup.disposition}` : '否'}`,
    ...browserAutomationLines(runtime),
    ...formatBindingWarning(runtime),
    `- 最近 Claim：${formatLastClaim(runtime)}`,
    '- 最近 URL：',
    ...(runtime?.recentUrls.length
      ? runtime.recentUrls.map((url) => `  - ${redactUrl(url)}`)
      : ['  - 无']),
    '',
    '## 浏览器适宽',
    ...formatFitWidthDiagnostics(runtime),
    '',
    '## 登录态',
    ...formatSessionDiagnostics(runtime, input.pageDiagnostics),
    '',
    '## Agent 状态',
    `- 后端状态：${input.backendState}`,
    `- 会话运行标记：${conversation?.runStatus ?? 'unknown'}`,
    `- UI loading：${conversation?.loading ?? false}`,
    `- UI 当前 runId：${redactText(conversation?.activeRunId ?? '无')}`,
    `- 主进程 busy：${input.agentRuntime?.busy ?? input.agentRuntime?.connected ?? 'unknown'}`,
    `- 主进程 ready：${input.agentRuntime?.ready ?? 'unknown'}`,
    `- Agent runtime：${formatAgentRuntime(input)}`,
    `- 允许切换 Agent：${canChangeConversationRuntime(conversation ?? undefined) ? '是（未建立原生 Session）' : '否（已有 Session、正在运行或历史状态不满足切换条件）'}`,
    ...(input.agentRuntime?.codexDiagnostic
      ? [
          '- 当前会话最近 Codex 启动/运行结果：',
          formatCodexDiagnostic(input.agentRuntime.codexDiagnostic, 'run'),
        ]
      : []),
    `- Claude 运行时来源：${input.agentRuntime?.runtimeProvenance?.source ?? 'unknown'}`,
    `- Agent SDK 版本：${input.agentRuntime?.runtimeProvenance?.sdkVersion ?? 'unknown'}`,
    `- Claude Code 版本：${input.agentRuntime?.runtimeProvenance?.claudeCodeVersion ?? 'unknown'}`,
    `- 原生调度策略：${formatNativeSchedulingPolicy(input.agentRuntime)}`,
    `- 主进程当前 runId：${redactText(input.agentRuntime?.runId ?? '无')}`,
    `- 最近运行事件：${conversation?.lastRunEventAt ? formatDateTime(conversation.lastRunEventAt) : '无'}`,
    `- 最近终止原因：${conversation?.lastRunTerminalReason ?? '无'}`,
    `- 上下文压缩：${conversation?.contextCompaction.status ?? 'unknown'}`,
    `- 压缩失败分类：${conversation?.contextCompaction.errorCode ?? '-'}`,
    `- 压缩失败原因：${redactText(conversation?.contextCompaction.error ?? '-')}`,
    `- 后端 Session：${input.agentRuntime?.sessionId ? '已存在' : '无'}`,
    `- Agent 角色：${
      conversation?.configuration
        ? `${conversation.configuration.roleRef.roleId}@${conversation.configuration.roleRef.version} · revision ${conversation.configuration.revision}`
        : input.agentRuntime?.conversationConfiguration
          ? `${input.agentRuntime.conversationConfiguration.roleRef.roleId}@${input.agentRuntime.conversationConfiguration.roleRef.version} · revision ${input.agentRuntime.conversationConfiguration.revision}`
          : 'unknown'
    }`,
    `- 角色 Prompt 编译器：${input.agentRuntime?.profilePromptCompilerVersion ?? 'unknown'}`,
    `- Session 兼容指纹：${formatSessionCompatibilityFingerprint(
      input.agentRuntime?.sessionCompatibilityFingerprint,
    )}`,
    `- 流式消息：${conversation?.streamingMessageId ? '进行中' : '无'}`,
    `- 权限模式：${input.permissionMode}`,
    ...(input.agentRuntime?.permissionMode
      ? [`- 本轮实际权限：${input.agentRuntime.permissionMode}`]
      : []),
    `- 最近一次运行的文件范围：${formatFileScope(input.agentRuntime?.fileScope)}`,
    `- 待确认操作：${input.pendingConfirmationCount}`,
    `- 任务状态：${input.browserTask?.status ?? '无浏览器任务'}`,
    `- 任务归因：${formatBrowserTaskAttribution(input)}`,
    `- taskRunId：${redactText(input.browserTask?.id ?? '无')}`,
    `- failureReason：${input.browserTask?.failureReason ?? '-'}`,
    `- errorMessage：${redactText(input.browserTask?.errorMessage ?? '-')}`,
    '',
    '## 能力状态',
    ...formatCapabilities(input.capabilities),
    '',
    '## 时间线',
    ...(timeline.length > 0 ? timeline.map(formatTimelineEvent) : ['- 无事件']),
    '',
    '## 最近浏览器错误',
    ...formatPageDiagnostics(input.pageDiagnostics),
    '',
    '## 下载/上传',
    ...formatDownloads(input.browserDownloads),
    '',
    '## 脱敏说明',
    'password/token/cookie/authorization/api key/session/验证码/手机号/邮箱等字段已脱敏或截断。',
  ].join('\n')
}

function formatFitWidthDiagnostics(
  runtime: BrowserRuntimeDiagnosticSummary | null | undefined,
): string[] {
  const fit = runtime?.fitWidth
  if (!fit) return ['- 无诊断']
  return [
    `- 触发/状态：${fit.trigger} / ${fit.status}`,
    `- 文档代次：${fit.documentGeneration}`,
    `- Pane/View：${fit.paneWidth}px / ${fit.viewBounds.width}x${fit.viewBounds.height}`,
    `- 内容宽度：${fit.contentWidth ?? 'unknown'}`,
    `- Raw/Applied/Actual：${fit.rawFactor ?? 'unknown'} / ${fit.appliedFactor} / ${fit.actualZoomFactor}`,
    `- Visual Scale（复位前/实际）：${fit.visualScaleBeforeReset ?? 'unknown'} / ${fit.actualVisualScale ?? 'unknown'}`,
    `- 拒绝原因：${fit.rejectionReason ?? '无'}`,
    '- 采样：',
    ...(fit.samples.length > 0
      ? fit.samples.map(
          (sample) =>
            `  - +${sample.offsetMs}ms viewport=${sample.viewportWidth} root=${sample.rootWidth} body=${sample.bodyWidth}`,
        )
      : ['  - 无']),
  ]
}

function formatNativeSchedulingPolicy(status: AgentStatus | null | undefined): string {
  const policy = status?.nativeSchedulingPolicy
  if (!policy) return 'unknown'
  return policy.enforced && policy.loopSkillDisabled && policy.preToolUseGuard
    ? `enforced · deny=${policy.deniedToolCount} · loop=${policy.sdkSkillOverride}`
    : 'degraded'
}

function formatAgentRuntime(input: AgentDiagnosticReportInput): string {
  const binding = input.agentRuntime?.runtimeBinding ?? input.conversation?.runtimeBinding
  return binding?.kind === 'acp'
    ? `acp/${binding.implementationId}`
    : (binding?.kind ?? 'claude-code')
}

function formatFileScope(scope: AgentStatus['fileScope']): string {
  if (!scope) return '尚未运行'
  return scope === 'machine' ? '全机' : '当前工作空间'
}

function formatSessionCompatibilityFingerprint(value: string | null | undefined): string {
  return value ? `${value.slice(0, 12)}...` : '无'
}

export function selectDiagnosticBrowserTask({
  tasks,
  tabId,
  workspaceKey,
  conversationId,
}: DiagnosticBrowserTaskSelection): BrowserTaskRun | null {
  const candidates = tasks
    .filter((task) => !tabId || task.tabId === tabId)
    .sort((a, b) => b.startedAt - a.startedAt)
  const exact = candidates.filter(
    (task) =>
      task.correlation?.conversationId === conversationId &&
      task.correlation.workspaceKey === workspaceKey,
  )
  const legacy = tabId ? candidates.filter((task) => !task.correlation) : []
  return pickCurrentTask(exact) ?? pickCurrentTask(legacy)
}

function pickCurrentTask(tasks: BrowserTaskRun[]): BrowserTaskRun | null {
  return tasks.find((task) => !isFinalBrowserTaskStatus(task.status)) ?? tasks[0] ?? null
}

function isFinalBrowserTaskStatus(status: BrowserTaskRun['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function formatCorrelationDiagnostics(
  input: AgentDiagnosticReportInput,
  workspaceKey: string | null,
): string[] {
  const task = input.browserTask
  const taskCorrelation = task?.correlation
  const conversationId = input.conversation?.id ?? null
  const uiRunId = input.conversation?.activeRunId ?? null
  const mainRunId = input.agentRuntime?.runId ?? null
  const uiSessionId = input.conversation?.sessionId ?? null
  const mainSessionId = input.agentRuntime?.sessionId ?? null
  const mainSessionRef = input.agentRuntime?.sessionRef ?? null
  const actualProfileId = input.browserRuntime?.profileId ?? input.browser.profile
  const mismatches: string[] = []
  const missing: string[] = []

  if (!task) {
    return [
      '- 状态：unavailable',
      `- Workspace：${redactText(workspaceKey ?? 'global')}`,
      `- Conversation：${redactText(conversationId ?? '无')}`,
      '- BrowserTaskRun：无',
      '- 说明：当前没有可归因到该会话和浏览器 Tab 的任务记录。',
    ]
  }
  if (!taskCorrelation) {
    return [
      '- 状态：incomplete',
      `- Workspace：${redactText(workspaceKey ?? 'global')}`,
      `- Conversation：${redactText(conversationId ?? '无')}`,
      `- BrowserTaskRun：${redactText(task.id)}`,
      '- 说明：历史或手动任务没有关联元数据，不能证明 workspace/run/session/profile 属于同一次操作。',
    ]
  }

  compareCorrelation('workspace', taskCorrelation.workspaceKey, workspaceKey, mismatches)
  compareCorrelation('conversation', taskCorrelation.conversationId, conversationId, mismatches)
  compareCorrelation('tab', task.tabId, input.browser.tabId, mismatches)
  if (input.browserRuntime) {
    compareCorrelation('profile', taskCorrelation.profileId, actualProfileId, mismatches)
  } else {
    missing.push('browser-runtime')
  }

  const currentRunIds = [uiRunId, mainRunId].filter((value): value is string => Boolean(value))
  if (!taskCorrelation.agentRunId) {
    missing.push('agent-run')
  } else if (currentRunIds.some((runId) => runId !== taskCorrelation.agentRunId)) {
    mismatches.push('agent-run')
  }

  if (uiSessionId && mainSessionId && uiSessionId !== mainSessionId) {
    mismatches.push('agent-session-ui-main')
  }
  if (!taskCorrelation.agentSessionRef) {
    missing.push('agent-session')
  } else if (mainSessionRef && mainSessionRef !== taskCorrelation.agentSessionRef) {
    mismatches.push('agent-session')
  }

  const status = mismatches.length > 0 ? 'mismatch' : missing.length > 0 ? 'incomplete' : 'matched'
  return [
    `- 状态：${status}`,
    `- Workspace：当前=${redactText(workspaceKey ?? 'global')} · task=${redactText(taskCorrelation.workspaceKey ?? 'global')}`,
    `- Conversation：当前=${redactText(conversationId ?? '无')} · task=${redactText(taskCorrelation.conversationId)}`,
    `- Agent run：UI=${redactText(uiRunId ?? '无')} · main=${redactText(mainRunId ?? '无')} · task=${redactText(taskCorrelation.agentRunId ?? '无')}`,
    `- Agent session：UI/Main=${formatSessionMatch(uiSessionId, mainSessionId)} · ref=${mainSessionRef ?? '无'} · task=${taskCorrelation.agentSessionRef ?? '无'}`,
    `- Browser task/tab：taskRunId=${redactText(task.id)} · taskTab=${redactText(task.tabId)} · currentTab=${redactText(input.browser.tabId ?? '无')}`,
    `- Browser profile：current=${redactText(actualProfileId ?? 'default')} · task=${redactText(taskCorrelation.profileId ?? 'default')}`,
    `- 缺失字段：${missing.length > 0 ? missing.join(', ') : '无'}`,
    `- 错配字段：${mismatches.length > 0 ? mismatches.join(', ') : '无'}`,
  ]
}

function formatSessionMatch(uiSessionId: string | null, mainSessionId: string | null): string {
  if (!uiSessionId && !mainSessionId) return '均无'
  if (!uiSessionId || !mainSessionId) return '一侧缺失'
  return uiSessionId === mainSessionId ? '一致' : '错配'
}

function compareCorrelation(
  field: string,
  taskValue: string | null,
  currentValue: string | null,
  mismatches: string[],
): void {
  if (taskValue !== currentValue) mismatches.push(field)
}

function formatCapabilities(capabilities?: AgentCapabilityStatus[]): string[] {
  if (!capabilities?.length) return ['- 未获取能力状态']
  return capabilities.map((capability) => {
    const reason = capability.reason ? ` · 原因：${redactText(capability.reason)}` : ''
    const updatedAt = capability.updatedAt > 0 ? formatDateTime(capability.updatedAt) : '未记录'
    return `- ${redactText(capability.label)} (${capability.name})：${capability.state}${reason} · 更新时间：${updatedAt}`
  })
}

export function redactDiagnosticValue(key: string, value: unknown): unknown {
  if (value == null) return value
  if (SENSITIVE_KEY_RE.test(key)) return '[redacted]'
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map((item) => redactDiagnosticValue(key, item))
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [
        childKey,
        redactDiagnosticValue(childKey, childValue),
      ]),
    )
  }
  return value
}

export function redactText(value: string): string {
  return truncate(value)
    .replace(SENSITIVE_ASSIGNMENT_RE, (_match, prefix: string, secret: string) => {
      return `${prefix}[redacted:${secret.length} chars]`
    })
    .replace(QUERY_SECRET_RE, '$1[redacted]')
    .replace(PHONE_RE, '$1****$3')
    .replace(EMAIL_RE, (_match, prefix: string, domain: string) => `${prefix}***${domain}`)
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value)
    const redactedSentinel = '__CCLINK_REDACTED_VALUE__'
    for (const key of Array.from(url.searchParams.keys())) {
      if (SENSITIVE_KEY_RE.test(key)) {
        url.searchParams.set(key, redactedSentinel)
      }
    }
    return redactText(url.toString().replaceAll(redactedSentinel, '[redacted]'))
  } catch {
    return redactText(value)
  }
}

function buildTimeline(input: AgentDiagnosticReportInput): TimelineEvent[] {
  const messageEvents = input.messages.flatMap((message) => messageToEvents(message))
  const actionEvents = input.browserActionLogs.flatMap((log) => actionLogToEvents(log))
  const downloadEvents = input.browserDownloads.map((download) => ({
    timestamp: download.completedAt ?? download.createdAt,
    kind: 'download',
    summary: `${download.status} ${download.suggestedFilename} (${download.trigger}/${download.retention})`,
  }))

  return [...messageEvents, ...actionEvents, ...downloadEvents].sort(
    (a, b) => a.timestamp - b.timestamp,
  )
}

function messageToEvents(message: AgentMessage): TimelineEvent[] {
  if (message.id === 'welcome') return []
  if (message.role === 'user') {
    const imageResources = message.resources?.filter((resource) => resource.kind === 'image') ?? []
    const imageSummary =
      imageResources.length > 0
        ? ` [图片附件: ${imageResources.length}; ${imageResources
            .map(
              (resource) =>
                `${resource.ref.mediaType ?? 'unknown'}:${resource.ref.size ?? 'unknown'}`,
            )
            .join(', ')}]`
        : ''
    return [
      {
        timestamp: message.timestamp,
        kind: 'user_message',
        summary: `${message.rawText}${imageSummary}`,
      },
    ]
  }
  if (message.role === 'system') {
    return [{ timestamp: message.timestamp, kind: 'system_message', summary: message.rawText }]
  }

  return message.content.map((block) => ({
    timestamp: message.timestamp,
    kind: blockKind(block),
    summary:
      block.type === 'tool_result' &&
      block.is_error &&
      !block.content.trim() &&
      message.content.some(
        (use) =>
          use.type === 'tool_use' &&
          use.id === block.tool_use_id &&
          use.name === 'commandExecution',
      )
        ? block.tool_use_id + ' 历史记录未保留失败或拒绝原因'
        : blockSummary(block),
  }))
}

function actionLogToEvents(log: BrowserActionLog): TimelineEvent[] {
  const duration =
    typeof log.endedAt === 'number' ? `${Math.max(0, log.endedAt - log.startedAt)}ms` : 'running'
  const base = `[taskRunId=${log.taskRunId}] ${log.action} ${duration} ${redactText(log.paramsSummary)}`
  const events: TimelineEvent[] = [
    {
      timestamp: log.startedAt,
      kind: 'browser_action_start',
      summary: base,
    },
  ]
  if (log.endedAt) {
    events.push({
      timestamp: log.endedAt,
      kind: log.status === 'failed' ? 'browser_action_fail' : 'browser_action_done',
      summary:
        log.status === 'failed'
          ? `[taskRunId=${log.taskRunId}] ${log.action} failed reason=${log.failureReason ?? 'unknown'} error=${redactText(log.errorMessage ?? '-')}`
          : `[taskRunId=${log.taskRunId}] ${log.action} ${log.status} ${duration}`,
    })
  }
  return events
}

function blockKind(block: ContentBlock): string {
  switch (block.type) {
    case 'tool_use':
      return 'tool_start'
    case 'tool_result':
      return block.is_error ? 'tool_fail' : 'tool_result'
    case 'thinking':
      return 'assistant_thinking'
    default:
      return 'assistant_text'
  }
}

function blockSummary(block: ContentBlock): string {
  switch (block.type) {
    case 'tool_use':
      if (block.name === 'workspace_command' || block.name === 'workspace_process')
        return block.name + ' ' + block.id + '（已隐藏参数）'
      return `${block.name} ${safeJson(redactDiagnosticValue(block.name, block.input))}`
    case 'tool_result':
      if (block.content.startsWith('命令审批 · '))
        return block.tool_use_id + ' ' + block.content.split('\n', 1)[0]
      return `${block.tool_use_id} ${block.is_error ? 'error' : 'ok'} ${block.content}`
    case 'thinking':
      return block.thinking
    case 'text':
      return block.text
  }
}

function formatTimelineEvent(event: TimelineEvent): string {
  return `[${formatTime(event.timestamp)}] ${event.kind}: ${redactText(event.summary)}`
}

function formatDownloads(downloads: BrowserDownloadRecord[]): string[] {
  if (downloads.length === 0) return ['- 无']
  return downloads.map((download) => {
    const path = download.savedPath ?? download.tempPath ?? ''
    return [
      `- ${redactText(download.suggestedFilename)}`,
      `状态=${download.status}`,
      `触发=${download.trigger}`,
      `保留=${download.retention}`,
      `路径=${path ? redactText(path) : '无'}`,
    ].join(' · ')
  })
}

function formatPageDiagnostics(summary?: BrowserPageDiagnosticSummary | null): string[] {
  if (!summary) return ['- 页面诊断：不可用']
  const native = summary.collectionScope === 'native-network'
  const lines = [
    ...(native ? ['- 仅采集控制台级别和网络异常摘要，未读取正文、控制台原文或响应内容。'] : []),
    `- 当前 URL：${redactUrl(summary.url)}`,
    `- 当前标题：${redactText(summary.title || '未知')}`,
    `- 疑似挑战：${summary.suspectedChallenges.length > 0 ? summary.suspectedChallenges.join(', ') : '无'}`,
  ]
  if (summary.consoleErrors.length > 0) {
    lines.push('- Console：')
    lines.push(
      ...summary.consoleErrors.slice(-5).map((entry) => {
        return `  - [${formatTime(entry.timestamp)}] ${entry.type}: ${redactText(entry.text)}`
      }),
    )
  } else {
    lines.push('- Console：无 error/warn')
  }
  if (summary.networkIssues.length > 0) {
    lines.push('- Network：')
    lines.push(
      ...summary.networkIssues.slice(-8).map((entry) => {
        const status = entry.failed
          ? `failed:${entry.errorText ?? 'unknown'}`
          : `status:${entry.status ?? 'unknown'}`
        return `  - [${formatTime(entry.timestamp)}] ${entry.method} ${status} ${redactUrl(entry.url)}`
      }),
    )
  } else {
    lines.push(native ? '- 主文档未记录加载失败' : '- Network：无失败/4xx/5xx')
  }
  if (summary.pageTextSample) {
    lines.push(`- 页面文本片段：${redactText(summary.pageTextSample)}`)
  }
  return lines
}

function formatBindingWarning(runtime?: BrowserRuntimeDiagnosticSummary | null): string[] {
  if (!runtime || runtime.bindingStatus === 'matched') return []
  switch (runtime.bindingStatus) {
    case 'url_mismatch':
      return ['- 警告：可视页面与自动化页面 URL 不一致，工具结果不可直接当作屏幕状态。']
    case 'tab_mismatch':
      return ['- 警告：可视 Tab、请求 Tab 与自动化 Tab 未对齐。']
    case 'on_demand_idle':
      return []
    case 'unclaimed':
      return ['- 警告：当前可视页面尚未绑定 Playwright Page，自动化不可用。']
    case 'view_missing':
      return ['- 警告：主进程中找不到请求的可视浏览器 View。']
  }
}

function formatLastClaim(runtime?: BrowserRuntimeDiagnosticSummary | null): string {
  const claim = runtime?.lastClaim
  if (!claim) return '无记录'
  const base = `${claim.status} · ${formatDateTime(claim.timestamp)} · expected=${redactUrl(claim.expectedUrl)}`
  return claim.errorMessage ? `${base} · error=${redactText(claim.errorMessage)}` : base
}

function formatSessionDiagnostics(
  runtime?: BrowserRuntimeDiagnosticSummary | null,
  pageDiagnostics?: BrowserPageDiagnosticSummary | null,
): string[] {
  const session = runtime?.session
  if (!session) return ['- Session：不可用']
  const likelyAuth = session.likelyAuthCookies
  const pageRequiresAuth =
    runtime?.page?.suspectedChallenges.includes('auth_required') ||
    pageDiagnostics?.suspectedChallenges.includes('auth_required') ||
    false
  const cookieNames =
    session.cookieNames.length > 0 ? session.cookieNames.map(redactText).join(', ') : '无'
  const lines = [
    `- 实际 Profile：${redactText(runtime?.profileId ?? 'default')}`,
    `- Partition：${redactText(session.partition)}`,
    `- 持久 Session：${session.persistent ? '是' : '否'}`,
    `- Cookie 已 flush：${session.cookieStoreFlushed ? '是' : '否'}`,
    `- 当前站点 Cookie：${session.cookieCount}（持久 ${session.persistentCookieCount}，已过期 ${session.expiredCookieCount}）`,
    `- 疑似认证 Cookie：${likelyAuth.length}`,
    `- Cookie 名称：${cookieNames}`,
    '- 最近 Cookie 变更：',
    ...(session.recentCookieChanges.length > 0
      ? session.recentCookieChanges.map((change) => {
          const action = change.removed ? 'removed' : 'added/updated'
          const expires =
            typeof change.expiresAt === 'number' ? formatDateTime(change.expiresAt) : '会话结束'
          return `  - [${formatTime(change.timestamp)}] ${redactText(change.name)} · ${action} · cause=${change.cause} · auth=${change.likelyAuth ? '是' : '否'} · session=${change.session ? '是' : '否'} · expires=${expires}`
        })
      : ['  - 无']),
  ]
  if (likelyAuth.length > 0) {
    lines.push(
      ...likelyAuth.map((cookie) => {
        const expires =
          typeof cookie.expiresAt === 'number' ? formatDateTime(cookie.expiresAt) : '会话结束'
        return `  - ${redactText(cookie.name)} · domain=${redactText(cookie.domain)} · session=${cookie.session ? '是' : '否'} · expires=${expires}`
      }),
    )
  }
  if (pageRequiresAuth && likelyAuth.length === 0) {
    const removedAuth = [...session.recentCookieChanges]
      .reverse()
      .find((change) => change.likelyAuth && change.removed)
    if (removedAuth) {
      lines.push(
        `- 登录态判断：页面要求登录，且认证 Cookie ${redactText(removedAuth.name)} 曾被删除（cause=${removedAuth.cause}）；认证态已被清除或撤销。`,
      )
    } else {
      lines.push(
        '- 登录态判断：未发现常见认证 Cookie，变更时间线也没有认证 Cookie 删除记录；认证态可能从未建立。',
      )
    }
  } else if (pageRequiresAuth) {
    lines.push(
      '- 登录态判断：页面仍要求登录；疑似认证 Cookie 的存在不能证明认证有效，可能已失效或不完整。',
    )
  } else if (likelyAuth.length === 0) {
    lines.push('- 登录态判断：未发现常见认证 Cookie；当前页面也未明确判定需要登录。')
  }
  if (session.errorMessage) {
    lines.push(`- Session 诊断错误：${redactText(session.errorMessage)}`)
  }
  return lines
}

function latestUserMessage(messages: AgentMessage[]): string | null {
  const user = [...messages].reverse().find((message) => message.role === 'user')
  return user?.rawText ?? null
}

function formatScope(scope: AgentScope): string {
  switch (scope.kind) {
    case 'browser':
      return `browser:${scope.instanceId}`
    case 'editor':
      return 'editor'
    case 'android':
      return 'android'
    case 'all':
      return 'all'
  }
}

function formatBrowserTaskAttribution(input: AgentDiagnosticReportInput): string {
  if (input.browserTask) return '已绑定 BrowserTaskRun'
  if (!input.browser.tabId) return '未挂载浏览器 tab'
  if (input.scope.kind === 'all') {
    return '未绑定任务；旧版本可能因 scope=all 未自动归因到活跃浏览器'
  }
  if (input.scope.kind === 'browser') return 'scope 已指向浏览器，但未找到任务记录'
  return `当前 scope=${input.scope.kind}，未进入浏览器任务轨道`
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return '[unserializable]'
  }
}

function truncate(value: string): string {
  if (value.length <= MAX_FIELD_LENGTH) return value
  return `${value.slice(0, MAX_FIELD_LENGTH - 3)}...`
}

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  const ms = String(date.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${ms}`
}
