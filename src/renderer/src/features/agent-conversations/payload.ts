import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import { isCodexHostAttachmentPath } from '@shared/codexhost-workspace'
import type { RemoteWorkspaceTransport } from '@shared/workspace-ref'
import { MAX_CONTEXT_RESOURCES } from '@shared/agent-resource-context'
import type {
  AgentConversationContinuity,
  AgentImageAttachment,
  AgentSendMessagePayload,
  AgentSendResource,
  AgentSendSkill,
} from '@shared/ipc/agent'
import {
  manualTextLimit,
  manualTurnLimit,
  manualTurnTextLimit,
  type PromptSuggestionRequest,
} from '@shared/prompt-suggestion'
import { sanitizeDiagnosticText } from '@shared/diagnostics'
import {
  referenceAnchor,
  withMessageParts,
  editMessageBody,
  parseMessageParts,
  parseProductMessage,
} from '@shared/message-parts'
import { historyExcerpt } from './handoff-history'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import type { AgentConversationState } from '../../stores/agent-store'
import type { AgentMessage, AgentMountedResource, AgentMountedSkill } from '../../types'
import type { AgentResourceCandidate, AgentSkillCandidate } from './view-model'
import {
  DEFAULT_AGENT_RUNTIME_BINDING,
  promptSuggestionRuntimeKey,
  supportsLocalPromptSuggestion,
} from '@shared/agent-runtime'

export const MAX_FILE_RANGE_BYTES = 32 * 1024
export const MAX_FILE_RANGE_LINES = 200
export const MAX_MESSAGE_FILE_RANGE_BYTES = 64 * 1024
const MAX_CONTINUITY_MESSAGES = 10
const MAX_CONTINUITY_RECENT_MESSAGES = 6
const MAX_CONTINUITY_USER_MESSAGES = 4
const MAX_CONTINUITY_MESSAGE_LENGTH = 1200
const MAX_CONTINUITY_TASKS = 12
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i

export function toMountedResource(resource: AgentResourceCandidate): AgentMountedResource {
  return {
    ...(resource.lifetime ? { lifetime: resource.lifetime } : {}),
    id: resource.id,
    kind: resource.kind,
    label: resource.label,
    detail: resource.detail,
    ref: resource.ref,
  }
}

export function toMountedSkill(skill: AgentSkillCandidate): AgentMountedSkill {
  return {
    skillId: skill.skillId,
    version: skill.version,
  }
}

export function toSendResources(resources: AgentMountedResource[]): AgentSendResource[] {
  let rangeBytes = 0
  return resources.flatMap((resource) => {
    if (resource.kind === 'file-range') {
      const snapshot = resource.ref.sourceSnapshot ?? ''
      const lines =
        typeof resource.ref.startLine === 'number' && typeof resource.ref.endLine === 'number'
          ? resource.ref.endLine - resource.ref.startLine + 1
          : snapshot.split('\n').length
      const bytes = new TextEncoder().encode(snapshot).byteLength
      if (
        !snapshot ||
        lines > MAX_FILE_RANGE_LINES ||
        bytes > MAX_FILE_RANGE_BYTES ||
        rangeBytes + bytes > MAX_MESSAGE_FILE_RANGE_BYTES
      ) {
        return []
      }
      rangeBytes += bytes
    }
    const { snapshotHash, ...ref } = resource.ref
    return [
      {
        id: resource.id,
        kind: resource.kind,
        label: resource.label,
        ...(resource.detail !== undefined ? { detail: resource.detail } : {}),
        ref: {
          // Optional UI fields may exist with an undefined value. IPC resources
          // are JSON, so omit absent fields without coercing other invalid data.
          ...Object.fromEntries(Object.entries(ref).filter(([, value]) => value !== undefined)),
          type: ref.type,
          ...(snapshotHash && SHA256_HEX_PATTERN.test(snapshotHash)
            ? { snapshotHash: snapshotHash.toLowerCase() }
            : {}),
        },
      },
    ]
  })
}

export function resolveAgentMessageText(
  content: string,
  resources: AgentMountedResource[],
  images: AgentImageAttachment[] = [],
): string {
  const text = content.trim()
  if (text) return text
  // Keep selected text in its resource, including the original source coordinates.
  // A range dropped by the payload limits must not enable an empty send.
  if (
    resources.some(({ ref }) => ref.selectedText) &&
    toSendResources(resources).some(({ ref }) => ref.selectedText?.trim())
  ) {
    return images.length
      ? '请结合当前对话查看我选中的文本和附带的图片。'
      : '请结合当前对话查看我选中的文本。'
  }
  if (resources.some(isMessageFile))
    return images.length ? '请查看我发送的文件和图片。' : '请查看我发送的文件。'
  return images.length ? '请查看我发送的图片。' : ''
}

export const isMessageFile = (resource: AgentMountedResource) =>
  resource.kind === 'file' && resource.messageOnly === true

export const isRetryableAttachment = (resource: AgentMountedResource) =>
  isMessageFile(resource) || resource.lifetime === 'next-message'

export const isTransientMount = (resource: AgentMountedResource) =>
  isRetryableAttachment(resource) ||
  resource.kind === 'file-range' ||
  resource.kind === 'owner-affair'

export function transientMessageResources(
  resources: AgentMountedResource[],
  images: AgentImageAttachment[] = [],
): AgentMountedResource[] {
  return [
    ...resources.filter(isTransientMount),
    ...images.map((image) => ({
      id: image.id,
      kind: 'image' as const,
      label: image.name,
      detail: `${image.mediaType} · ${formatBytes(image.size)}`,
      previewDataUrl: `data:${image.mediaType};base64,${image.data}`,
      ref: {
        type: 'image' as const,
        mediaType: image.mediaType,
        size: image.size,
      },
    })),
  ]
}

export function toSendSkills(skills: AgentMountedSkill[]): AgentSendSkill[] {
  return skills.map((skill) => ({ ...skill }))
}

export function buildAgentSendPayload(
  message: string,
  conversation: AgentConversationState | undefined,
  runId?: string,
): AgentSendMessagePayload {
  return {
    message,
    runtimeBinding: conversation?.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
    ...(conversation?.modelOverride !== undefined ? { modelId: conversation.modelOverride } : {}),
    ...(runId ? { runId } : {}),
    resources: toSendResources(conversation?.mountedResources ?? []),
    skills: toSendSkills(conversation?.mountedSkills ?? []),
    images: conversation?.pendingImages ?? [],
    sessionId: conversation?.sessionId ?? null,
    sessionCompatibilityFingerprint: conversation?.sessionCompatibilityFingerprint ?? null,
    configuration: conversation?.configuration,
    continuity: buildConversationContinuity(conversation, message),
    reviewContext: latestReviewContext(conversation, message),
    ...(conversation?.runtime.workspaceRef
      ? { workspaceRef: conversation.runtime.workspaceRef }
      : {}),
  }
}

function latestReviewContext(
  conversation: AgentConversationState | undefined,
  prompt: string,
): string | undefined {
  if (!conversation) return
  const messages = conversation.messages
  const reviews: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'system' && m.id.startsWith('workspace-binding-')) break
    if (
      conversation.sessionId &&
      m.role === 'assistant' &&
      !m.isStreaming &&
      getContinuityMessageText(m)
    )
      break
    if (m.role === 'system' && m.id.startsWith('review-')) {
      reviews.push(m.rawText.trim())
    }
  }
  if (!reviews.length) return
  reviews.reverse()
  // The newest reviews stay whole. Only what no longer fits is excerpted.
  const budget = 12000
  const recent: string[] = []
  let left = budget
  while (reviews.length && reviews[reviews.length - 1].length + 2 <= left) {
    const text = reviews.pop()!
    recent.unshift(text)
    left -= text.length + 2
  }
  if (!recent.length) {
    const text = reviews[reviews.length - 1]
    const gap = '\n[中间已截断]\n'
    const head = Math.floor(budget * 0.7)
    return text.slice(0, head) + gap + text.slice(-(budget - head - gap.length))
  }
  const older = historyExcerpt(reviews, prompt, left)
  return [older, ...recent].filter(Boolean).join('\n\n') || undefined
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function buildConversationContinuity(
  conversation: AgentConversationState | undefined,
  currentMessage: string,
): AgentConversationContinuity | undefined {
  if (!conversation) return undefined
  const boundary = conversation.messages.map(isWorkspaceBoundary).lastIndexOf(true)
  const messages = conversation.messages.slice(boundary + 1)
  const lastMessage = messages.at(-1)
  if (lastMessage?.role === 'user' && lastMessage.rawText.trim() === currentMessage.trim()) {
    messages.pop()
  }

  const continuityCandidates = messages.flatMap((message, index) => {
    if (message.id.startsWith('review-')) return []
    const text = getContinuityMessageText(message)
    return text ? [{ index, role: message.role, text: truncateContinuityText(text) }] : []
  })
  const anchor = continuityCandidates.find(({ role }) => role === 'user')
  const selectedMessageIndexes = new Set([
    ...continuityCandidates.slice(-MAX_CONTINUITY_RECENT_MESSAGES).map(({ index }) => index),
    ...continuityCandidates
      .filter(({ role }) => role === 'user')
      .slice(-MAX_CONTINUITY_USER_MESSAGES)
      .map(({ index }) => index),
  ])
  const recentMessages = continuityCandidates
    .filter(({ index }) => selectedMessageIndexes.has(index))
    .slice(-MAX_CONTINUITY_MESSAGES)
    .map(({ role, text }) => ({ role, text }))
  if (
    anchor &&
    !selectedMessageIndexes.has(anchor.index) &&
    messages.some((m) => m.id.startsWith('handoff-'))
  ) {
    if (recentMessages.length === MAX_CONTINUITY_MESSAGES) recentMessages.shift()
    recentMessages.unshift({ role: 'user', text: anchor.text })
  }
  // Preserve only tool names, affected paths and reported outcomes. Never replay arguments,
  // command text, raw tool output or thinking as instructions.
  if (
    !conversation.sessionId &&
    messages.some((m) => m.role === 'system' && m.id.startsWith('handoff-'))
  ) {
    const blocks = messages.slice(-30).flatMap((m) => m.content)
    const results = new Map(
      blocks.flatMap((b) =>
        b.type === 'tool_result' ? [[b.tool_use_id, b.is_error ? '失败' : '已返回'] as const] : [],
      ),
    )
    const actions = blocks
      .flatMap((b) => {
        if (b.type !== 'tool_use') return []
        const path = b.input?.file_path ?? b.input?.path
        return [
          b.name +
            (typeof path === 'string' ? ' ' + path.slice(0, 180) : '') +
            ' · ' +
            (results.get(b.id) ?? '结果待核对'),
        ]
      })
      .slice(-6)
    if (actions.length) {
      if (recentMessages.length === MAX_CONTINUITY_MESSAGES) recentMessages.splice(1, 1)
      recentMessages.push({
        role: 'system',
        text: truncateContinuityText(
          '交接前的工具记录，先核实现状，不要重复执行：' + actions.join('；'),
        ),
      })
    }
  }
  const tasks = findLatestTasks(messages)
  // A new native segment has no access to the previous model's transcript.
  // Keep remote replies in the separately labelled untrusted review context.
  if (
    !conversation.sessionId &&
    ordinaryAgentChat(conversation.id) &&
    conversation.runtime.location === 'local' &&
    conversation.runtime.workspaceRef?.kind !== 'remote'
  ) {
    const earlier = messages.flatMap((m, i) => {
      if (
        m.id === 'welcome' ||
        (i === anchor?.index && recentMessages[0]?.text === anchor.text) ||
        (m.role !== 'user' && m.role !== 'assistant') ||
        selectedMessageIndexes.has(i)
      )
        return []
      const text = m.content
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('\n')
        .trim()
      if (!text) return []
      return [m.role === 'user' ? '用户 · ' + continuityUserText(text) : '助手 · ' + text]
    })
    const earlierText = historyExcerpt(earlier, currentMessage, 12000)
    if (earlierText) return { recentMessages, tasks, earlierText }
  }

  return recentMessages.length > 0 || tasks.length > 0 ? { recentMessages, tasks } : undefined
}

function isWorkspaceBoundary(message: AgentMessage) {
  return message.role === 'system' && message.id.startsWith('workspace-binding-')
}

/** Walk newest first and only project visible prose. Attachments, tools and thinking stay out. */
export function manualSuggestionHistory(messages: AgentMessage[]) {
  const recentTurns: PromptSuggestionRequest['recentTurns'] = []
  let remaining = manualTextLimit
  let lastReply: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (isWorkspaceBoundary(message)) break
    if (lastReply && (!remaining || recentTurns.length === manualTurnLimit)) break
    // A series of failed sends can fill the entire budget. Keep room for the last real answer.
    const reserveReply = !lastReply && message.role === 'user'
    if (
      reserveReply &&
      (recentTurns.length === manualTurnLimit - 1 || remaining <= manualTurnTextLimit)
    )
      continue
    if (
      message.role === 'system' ||
      message.id === 'welcome' ||
      message.isStreaming ||
      message.id.startsWith('review-') ||
      (message.supplement && message.supplement.status !== 'received')
    )
      continue
    const body =
      message.role === 'assistant'
        ? getContinuityMessageText(message)
        : parseMessageParts(parseProductMessage(message.rawText).text).body
    const text = sanitizeDiagnosticText(body, manualTurnTextLimit)
      .replace(/(?:[A-Za-z]:\\|~?\/)[^\s，。]+/g, '[路径]')
      .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]+/g, '[凭证]')
      .slice(
        0,
        Math.min(reserveReply ? remaining - manualTurnTextLimit : remaining, manualTurnTextLimit),
      )
      .trim()
    if (!text) continue
    if (message.role === 'assistant') lastReply ??= message.id
    recentTurns.unshift({ role: message.role, text })
    remaining -= text.length
  }
  return lastReply ? { lastReply, recentTurns } : undefined
}

export function localSuggestionSource(conversation: AgentConversationState) {
  const { id: conversationId, messages, activeRunId, lastRunId, runStatus } = conversation
  if (
    conversation.runtime.location !== 'local' ||
    conversation.runtime.workspaceRef?.kind === 'remote' ||
    conversation.remoteReview ||
    conversation.handoff?.switching ||
    conversation.handoff?.pending ||
    runStatus === 'cancelling'
  )
    return
  const binding = conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
  const runtime = promptSuggestionRuntimeKey(binding)
  const running = runStatus === 'starting' || runStatus === 'running'
  const manual =
    !running &&
    !activeRunId &&
    !conversation.loading &&
    !conversation.productContext &&
    ordinaryAgentChat(conversationId) &&
    supportsLocalPromptSuggestion(binding)
  const runId =
    activeRunId ?? lastRunId ?? (manual ? manualSuggestionHistory(messages)?.lastReply : undefined)
  if (!runId || (!manual && !running && runStatus !== 'completed')) return
  return {
    conversationId,
    runtime,
    runId,
    completed: runStatus === 'completed' || manual,
    modelId: conversation.modelOverride,
    manualTurns: manual ? () => manualSuggestionHistory(messages)?.recentTurns : undefined,
  }
}

function getContinuityMessageText(message: AgentMessage): string {
  if (message.role === 'assistant') {
    const visibleText = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim()
    return visibleText
  }
  return message.role === 'user' ? continuityUserText(message.rawText) : message.rawText.trim()
}

// Keep legacy continuity verbatim, but never replay an inline snapshot as instructions.
function continuityUserText(value: string) {
  const { body, refs } = parseMessageParts(value)
  return (refs.length ? body : value).trim()
}

function truncateContinuityText(text: string): string {
  if (text.length <= MAX_CONTINUITY_MESSAGE_LENGTH) return text
  const tailLength = 320
  return `${text.slice(0, MAX_CONTINUITY_MESSAGE_LENGTH - tailLength - 5)}\n...\n${text.slice(-tailLength)}`
}

function findLatestTasks(messages: AgentMessage[]): AgentConversationContinuity['tasks'] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message) continue
    for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex -= 1) {
      const block = message.content[blockIndex]
      if (block?.type !== 'tool_use' || block.name !== 'TodoWrite') continue
      const todos = Array.isArray(block.input.todos) ? block.input.todos : []
      return todos.slice(0, MAX_CONTINUITY_TASKS).flatMap((todo) => {
        if (!todo || typeof todo !== 'object') return []
        const candidate = todo as { content?: unknown; status?: unknown }
        if (
          typeof candidate.content !== 'string' ||
          !candidate.content.trim() ||
          (candidate.status !== 'pending' &&
            candidate.status !== 'in_progress' &&
            candidate.status !== 'completed')
        ) {
          return []
        }
        return [
          {
            content: candidate.content.trim().slice(0, 300),
            status: candidate.status,
          },
        ]
      })
    }
  }
  return []
}

export function stripTrailingMentionToken(text: string): string {
  return editMessageBody(text, (body) => body.replace(/(^|\s)([@/])([^\s@/]*)$/, '$1').trimEnd())
}

export function splitInlineReferences(content: string) {
  const { body, refs, files } = parseMessageParts(content)
  const resources: AgentSendResource[] = refs.map(({ id, kind, label, number, ref, detail }) => ({
    id,
    kind,
    label: referenceAnchor({ label, number }),
    ref,
    ...(detail ? { detail } : {}),
  }))
  const only =
    resources.length && !resources.reduce((text, r) => text.replaceAll(r.label, ''), body).trim()
  const prefix = only
    ? resources.some((r) => r.ref.selectedText)
      ? '请结合当前对话查看我选中的文本。'
      : '请查看我引用的内容。'
    : ''
  return { message: withMessageParts({ body: prefix + body, files, refs: [] }), resources }
}

export const isSelection = (r: Pick<AgentMountedResource, 'kind' | 'ref'>) =>
  r.kind === 'file-range' || (r.kind === 'terminal' && r.ref.selectedText !== undefined)
export const legacyLimit = '旧选区超出限制，请移除后重新选择'

type Reference = Pick<AgentMountedResource, 'kind' | 'ref' | 'label'>

/** Within one validated draft, a tab and its text selections are distinct resources. */
export function resourceKey({ kind, ref: r, label }: Reference) {
  if (r.selectedText !== undefined || kind === 'file-range')
    return JSON.stringify([
      kind,
      r.path,
      r.path ? null : r.tabId,
      r.sourceId,
      r.startLine,
      r.endLine,
      r.startColumn,
      r.endColumn,
      r.snapshotHash,
      !r.path && !r.tabId ? label : null,
      r.selectedText ?? r.sourceSnapshot,
    ])
  if (kind === 'project') return 'project:' + (r.workspaceKey ?? 'global')
  if (kind === 'browser' && r.sourceUrl) return JSON.stringify([kind, r.tabId, r.sourceUrl])
  if (kind === 'product-node' && r.productNode) return JSON.stringify([kind, r.productNode])
  if ((kind === 'file' || kind === 'folder') && r.path) return kind + ':' + r.path
  if (r.tabId && ['browser', 'terminal', 'android', 'tab'].includes(kind))
    return kind + ':' + r.tabId
  if (r.sourceId)
    return JSON.stringify([
      kind,
      r.sourceId,
      r.collection,
      r.queryId,
      r.savedQueryId,
      r.recordId,
      r.queryId || r.savedQueryId ? null : r.tabId,
    ])
}

export const overlapNotice = '本条引用和常驻挂载只传一份，按 1 项计数'
export function overlaps(item: Reference, others: readonly Reference[]) {
  const key = resourceKey(item)
  return !!key && others.some((other) => resourceKey(other) === key)
}

/** Last occurrence wins so the explicit inline page remains the browser target.
 * Inline terminal grants have already been checked and assigned at dispatch. */
export function messageResources<T extends Reference>(items: T[]) {
  const seen = new Set<string>()
  return items
    .slice()
    .reverse()
    .filter((item) => {
      const key = resourceKey(item)
      if (!key) return true
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .reverse()
}

/** A copy Studio placed on the remote computer, not a file of the remote project. */
export const isHostAttachment = (
  { kind, ref }: Pick<Reference, 'kind' | 'ref'>,
  transport: RemoteWorkspaceTransport,
) =>
  transport === 'codexhost' &&
  kind === 'file' &&
  !!ref.workspaceKey &&
  isCodexHostAttachmentPath(ref.path)

export function referenceLimit(
  value: string,
  mounted: AgentMountedResource[],
  workspace?: string | null,
  remote?: RemoteWorkspaceTransport,
) {
  const { refs } = parseMessageParts(value)
  if (messageResources([...mounted, ...refs]).length > MAX_CONTEXT_RESOURCES)
    return '本条消息最多包含 20 项资源，请移除部分引用'
  let bytes = 0
  for (const item of refs) {
    const r = item.ref
    if (
      workspace !== undefined &&
      (remote || r.workspaceKey !== undefined) &&
      r.workspaceKey !== workspace
    )
      return '此选区属于其他工作空间'
    if (
      remote &&
      !isHostAttachment(item, remote) &&
      ((r.path && (/^(?:[\\/]|[a-z]:)/i.test(r.path) || r.path.split(/[\\/]/).includes('..'))) ||
        !['terminal', 'file-range'].includes(item.kind))
    )
      return '此选区属于其他工作空间'
    if (!isSelection(item)) continue
    const text = r.sourceSnapshot ?? r.selectedText ?? ''
    const size = new TextEncoder().encode(text).length
    if (
      !text ||
      size > MAX_FILE_RANGE_BYTES ||
      new TextEncoder().encode(r.selectedText ?? '').length > MAX_FILE_RANGE_BYTES ||
      text.split('\n').length > MAX_FILE_RANGE_LINES ||
      (r.endLine ?? 0) - (r.startLine ?? 0) + 1 > MAX_FILE_RANGE_LINES
    )
      return '选区最多 200 行且不超过 32KB'
    if (item.kind === 'file-range') {
      if (!r.sourceSnapshot) return '选区快照缺失，请重新选择'
      bytes += size
      if (bytes > MAX_MESSAGE_FILE_RANGE_BYTES) return '本条消息的文件选区合计不能超过 64KB'
    }
  }
  return undefined
}

export function remoteReferenceError(
  value: string,
  mounted: AgentMountedResource[],
  key: string,
  transport: RemoteWorkspaceTransport,
) {
  const { refs } = parseMessageParts(value)
  const reason = referenceLimit(value, mounted, key, transport)
  if (reason) return reason
  const terminals = new Set(
    [...mounted, ...refs]
      .filter((item) => item.kind === 'terminal')
      .map((item) => (item.ref.selectedText ? item.id : item.ref.tabId)),
  )
  if (terminals.size > 8) return '一条消息最多引用 8 个远程终端'
  if (transport === 'codexhost')
    return value.length > MAX_CODEXHOST_MESSAGE_LENGTH
      ? '选区加上当前输入超过 ' + MAX_CODEXHOST_MESSAGE_LENGTH + ' 个字符'
      : undefined
  if (new TextEncoder().encode(value).length > 8192)
    return '选区加上当前输入超过远程消息 8 KiB 限制'
  return undefined
}
