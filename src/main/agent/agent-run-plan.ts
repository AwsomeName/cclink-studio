/**
 * AgentBridge 运行计划推导：把一次发送的输入快照映射为具名的请求选项。
 *
 * 约束：
 * - 只有无状态纯函数。这里不签发授权，权限仍由主进程统一逻辑决定。
 * - scope 会在 await 前后变化，由调用方在每个使用点现读后传入，不得跨 await 复用推导结果。
 * - 各能力的条件看似相近但并不相同，差异由 agent-run-plan.test.ts 的真值表锁定，不得顺手统一。
 */
import { handoffKindOf, ordinaryAgentChat, type HandoffKind } from '../../shared/agent-handoff'
import type { AgentResourceContextSnapshot } from '../../shared/agent-resource-context'
import type { AgentRuntimeBinding } from '../../shared/agent-runtime'
import { isOwnerConversationId } from '../../shared/owner/profile'
import { WEB_SEARCH_TOOL_NAMES } from '../../shared/web-search/web-search-types'
import type { ToolExecutionContext } from '../agent-core/tools/types'
import type { AgentSendOptions } from './backend/types'
import type { AgentSendMessageContext } from './message-context'
import type { AgentScope } from './scope'

type Context = AgentSendMessageContext | undefined
type ScopeKind = AgentScope['kind']
type OwnerSession = AgentSendMessageContext['ownerSession']

/** 异步准备之后才知道的本轮事实。ownerSession 是总台身份与 context 合并后的结果。 */
export interface PreparedRunFacts {
  getScopeKind: () => ScopeKind
  hasWorkTask: boolean
  hasBrowserTask: boolean
  ownerSession: OwnerSession
}

/** 普通对话或主进程核实的托管工作轮次，均须没有其他产品限制。 */
export function isInteractiveChat(
  conversationId: string,
  context: Context,
  verifiedWorker = false,
): boolean {
  return !!(
    context?.interactiveLocalMessage &&
    (verifiedWorker || ordinaryAgentChat(conversationId)) &&
    !context.automaticRuntime &&
    !context.ownerSession &&
    !context.ownerExecutionId &&
    !context.allowedTools &&
    !context.disableBuiltinTools &&
    !context.articlePublishingPolicy &&
    !context.imageResearchPolicy
  )
}

/** 在 isInteractiveChat 之上要求本地项目。 */
export function usesOrdinaryLocalTools(
  conversationId: string,
  context: Context,
  verifiedWorker = false,
): boolean {
  return (
    isInteractiveChat(conversationId, context, verifiedWorker) &&
    context?.workspaceRef?.kind === 'local'
  )
}

/** 本轮挂载且属于当前项目的 PDF。ref 序号取原资源位置。模块开关由调用方核对。 */
export function planPdfMounts(
  resources: AgentSendMessageContext['resources'],
  workspaceKey: string,
): NonNullable<ToolExecutionContext['pdfMounts']>[number][] | undefined {
  return resources
    ?.slice(0, 20)
    .flatMap((r, i) =>
      r.kind === 'file' &&
      r.ref.type === 'file' &&
      r.ref.path &&
      /\.pdf$/i.test(r.ref.path) &&
      (!r.ref.workspaceKey || r.ref.workspaceKey === workspaceKey)
        ? [{ ref: 'pdf' + (i + 1), path: r.ref.path, workspaceKey }]
        : [],
    )
}

/** 浏览器目标与工具范围。不看会话类型，未归档（global）会话也可附加网页。 */
export function planSendOptions(input: {
  context: Context
  scopeKind: ScopeKind
  explicitBrowserTabId: string | null
  browserTabId: string | null
  permissionMode: AgentSendOptions['permissionMode']
}): AgentSendOptions {
  const { context } = input
  // A page pins browser actions. Only an unrestricted full turn can also run non-web tools.
  const attachment =
    input.explicitBrowserTabId &&
    input.scopeKind === 'all' &&
    input.permissionMode === 'full' &&
    context?.interactiveLocalMessage &&
    !context.automaticRuntime &&
    (context.workspaceRef?.kind === 'local' || context.workspaceRef?.kind === 'global') &&
    !context.allowedTools &&
    !context.disableBuiltinTools &&
    !context.articlePublishingPolicy &&
    !context.imageResearchPolicy &&
    !context.ownerExecutionId &&
    !context.ownerSession?.affairId
  return {
    forceVisibleBrowser: !!input.browserTabId && !attachment,
    ...(attachment ? { browserAttachment: true as const } : {}),
    allowedTools: context?.allowedTools,
    disableBuiltinTools: context?.disableBuiltinTools,
  }
}

/** 纯文本回合：禁用内置工具，且 MCP 清单为空或属于 Bot 交办。 */
export function isTextOnlyTurn(context: Context, ownerSession: OwnerSession): boolean {
  return !!(
    context?.disableBuiltinTools &&
    (context.allowedTools?.length === 0 || ownerSession?.affairId)
  )
}

/**
 * 可附带同步地址的本地项目路径，消息是否在问地址由调用方判断。
 * 与终端挂载不同：这里不检查 allowedTools 和 ownerExecutionId。
 */
export function syncAddressPath(
  conversationId: string,
  context: Context,
  facts: PreparedRunFacts,
): string | undefined {
  return context?.interactiveLocalMessage &&
    context.workspaceRef?.kind === 'local' &&
    ordinaryAgentChat(conversationId) &&
    !facts.hasWorkTask &&
    !facts.ownerSession &&
    !context.automaticRuntime &&
    !context.disableBuiltinTools &&
    !context.articlePublishingPolicy &&
    !context.imageResearchPolicy &&
    !facts.hasBrowserTask &&
    facts.getScopeKind() === 'all' &&
    !context.resources?.length
    ? context.workspaceRef.path
    : undefined
}

/**
 * 本轮只读终端挂载。与同步地址不同：这里检查 allowedTools 和 ownerExecutionId，
 * 但不要求本地项目，也不受浏览器任务影响。
 */
export function planTerminalMounts(
  conversationId: string,
  context: Context,
  facts: Omit<PreparedRunFacts, 'hasBrowserTask'>,
): NonNullable<ToolExecutionContext['terminalMounts']>[number][] | undefined {
  return facts.getScopeKind() === 'all' &&
    context?.interactiveLocalMessage &&
    ordinaryAgentChat(conversationId) &&
    !facts.ownerSession &&
    !facts.hasWorkTask &&
    !context.automaticRuntime &&
    !context.allowedTools &&
    !context.disableBuiltinTools &&
    !context.ownerExecutionId &&
    !context.articlePublishingPolicy &&
    !context.imageResearchPolicy
    ? context.resources
        ?.slice(0, 20)
        .flatMap((r, i) =>
          r.kind === 'terminal' &&
          r.ref.type === 'terminal' &&
          r.ref.terminalMount &&
          r.ref.tabId &&
          r.ref.selectedText === undefined
            ? [{ ref: 't' + (i + 1), tabId: r.ref.tabId, key: r.ref.terminalMount }]
            : [],
        )
    : undefined
}

/** 可使用个人记忆的项目与 Agent。附加网页的完全访问轮次仍可用，锁定网页的不可用。 */
export function planPersonalMemory(
  context: Context,
  facts: PreparedRunFacts & {
    ordinaryLocalTools: boolean
    runtime: AgentRuntimeBinding
    sendOptions: Pick<AgentSendOptions, 'browserAttachment' | 'forceVisibleBrowser'>
  },
): { root: string; agent: HandoffKind } | undefined {
  const agent = handoffKindOf(facts.runtime)
  return facts.ordinaryLocalTools &&
    context?.workspaceRef?.kind === 'local' &&
    !facts.hasWorkTask &&
    !facts.ownerSession &&
    (!facts.hasBrowserTask || facts.sendOptions.browserAttachment) &&
    !facts.sendOptions.forceVisibleBrowser &&
    facts.getScopeKind() === 'all' &&
    agent
    ? { root: context.workspaceRef.path, agent }
    : undefined
}

/** 消息包装是否按自动运行处理。非普通会话（含 Bot、产品任务）一律视为自动。 */
export function usesAutomaticMessageContext(
  conversationId: string,
  context: Context,
  hasWorkTask: boolean,
  verifiedWorker = false,
): boolean {
  return (
    !!context?.automaticRuntime ||
    hasWorkTask ||
    (!verifiedWorker && !ordinaryAgentChat(conversationId))
  )
}

/** 远端评审记录只进普通交互会话。只看 context 自带的 ownerSession，不检查工具限制。 */
export function reviewContextFor(
  conversationId: string,
  context: Context,
  hasWorkTask: boolean,
): string | undefined {
  return context?.interactiveLocalMessage &&
    ordinaryAgentChat(conversationId) &&
    !context.automaticRuntime &&
    !context.ownerSession &&
    !hasWorkTask
    ? context.reviewContext
    : undefined
}

/** 交给后端的交互标记，不要求普通会话。 */
export function isInteractiveRequest(context: Context): boolean {
  return !!context?.interactiveLocalMessage && !context.automaticRuntime
}

/** 可生成追问建议的项目键。不检查 allowedTools、ownerExecutionId 和 scope。 */
export function promptSuggestionWorkspaceKey(
  conversationId: string,
  context: Context,
  facts: Omit<PreparedRunFacts, 'getScopeKind'> & {
    workspaceKey: string | null
    runtime: AgentRuntimeBinding
    enabled: boolean | undefined
  },
): string | undefined {
  return context?.interactiveLocalMessage &&
    !context.automaticRuntime &&
    context.workspaceRef?.kind === 'local' &&
    facts.workspaceKey &&
    ordinaryAgentChat(conversationId) &&
    !facts.hasWorkTask &&
    !facts.ownerSession &&
    !context.articlePublishingPolicy &&
    !context.imageResearchPolicy &&
    !context.disableBuiltinTools &&
    !facts.hasBrowserTask &&
    ['codex', 'claude-code', 'claude-local'].includes(facts.runtime.kind) &&
    facts.enabled !== false
    ? facts.workspaceKey
    : undefined
}

type ExternalInputFacts = Pick<AgentResourceContextSnapshot, 'mountedResourceIds' | 'activeBrowser'>

/** 除用户图片外没有其他外部内容的普通会话轮次。 */
export function hasOnlyImageAttachments(
  conversationId: string,
  context: Context,
  resources: ExternalInputFacts,
): boolean {
  return !!(
    context?.interactiveLocalMessage &&
    ordinaryAgentChat(conversationId) &&
    context.images?.length &&
    !context.ownerExternalInput &&
    !resources.mountedResourceIds.length &&
    !resources.activeBrowser?.title
  )
}

export function hasExternalInput(context: Context, resources: ExternalInputFacts): boolean {
  return !!(
    context?.ownerExternalInput ||
    resources.mountedResourceIds.length ||
    context?.images?.length ||
    resources.activeBrowser?.title
  )
}

/** Bot 会话不回放 renderer 历史，记忆失效重置后也不回放。 */
export function continuityFor(
  conversationId: string,
  context: Context,
  memoryReset: boolean,
): AgentSendMessageContext['continuity'] {
  return memoryReset || isOwnerConversationId(conversationId) ? undefined : context?.continuity
}

/** 定时任务的固定只读工具。policyTools 是裸名，allowedTools 是后端看到的 MCP 名。 */
export function planScheduledTaskTools(webSearchGranted: boolean): {
  policyTools: string[]
  allowedTools: string[]
} {
  const policyTools = ['editor_read', 'editor_list']
  if (webSearchGranted) policyTools.push(...WEB_SEARCH_TOOL_NAMES)
  return {
    policyTools,
    allowedTools: policyTools.map((name) => 'mcp__cclink_studio__' + name),
  }
}
