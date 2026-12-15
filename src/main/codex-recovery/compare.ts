import { randomUUID } from 'node:crypto'
import {
  deriveAgentMessageRawText,
  type ImportedFrom,
} from '../../shared/agent-conversation-persistence'
import {
  createDefaultAgentConversationConfiguration,
  type AgentConversationConfiguration,
  type AgentConversationConfigurationEvent,
  type AgentRunConfigurationReceipt,
  type AgentSkillRef,
} from '../../shared/agent-role'
import {
  NEW_LOCAL_AGENT_RUNTIME_BINDING,
  type AgentRuntimeBinding,
} from '../../shared/agent-runtime'
import type { AgentContextUsageSnapshot, AgentScope } from '../../shared/agent-protocol'
import type { RecoveryContentBlock } from '../../shared/codex-recovery'
import type { WorkspaceRef } from '../../shared/workspace-ref'
import type { RolloutTranscript, RolloutTurn } from './rollout-transcript'

export interface PersistedRecoveryMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: RecoveryContentBlock[]
  rawText?: string
  timestamp: number
  isStreaming?: boolean
  [key: string]: unknown
}

export interface SavedConversationInput {
  id: string
  title?: string
  importedFrom?: ImportedFrom
  sessionId?: string | null
  messages?: PersistedRecoveryMessage[]
  surface?: 'assistant-panel' | 'workbench-tab'
  runtime?: {
    location: 'local'
    transport: 'local'
    backend?: 'cclink-studio-agent' | 'codex' | 'claude-code' | 'custom'
    workspaceRef?: WorkspaceRef
  }
  runtimeBinding?: AgentRuntimeBinding
  configuration?: AgentConversationConfiguration
  configurationEvents?: AgentConversationConfigurationEvent[]
  sessionCompatibilityFingerprint?: string | null
  createdAt?: number
  updatedAt?: number
  archivedAt?: number | null
  [key: string]: unknown
}

export interface PersistedRecoveryConversation {
  id: string
  title: string
  surface: 'assistant-panel' | 'workbench-tab'
  runtime: {
    location: 'local'
    transport: 'local'
    backend: 'cclink-studio-agent'
    workspaceRef: WorkspaceRef
  }
  runtimeBinding: AgentRuntimeBinding
  configuration: AgentConversationConfiguration
  configurationEvents: AgentConversationConfigurationEvent[]
  lastRunConfigurationReceipt: AgentRunConfigurationReceipt | null
  messages: PersistedRecoveryMessage[]
  input: string
  loading: boolean
  backendState: 'disconnected'
  runStatus: 'idle'
  activeRunId: null
  lastRunEventAt: number | null
  lastRunTerminalReason: null
  sessionId: string | null
  sessionCompatibilityFingerprint: string | null
  streamingMessageId: null
  lastCost: null
  contextUsage: AgentContextUsageSnapshot | null
  contextCompaction: {
    status: 'idle'
    trigger: null
    preTokens: null
    postTokens: null
    error: null
    updatedAt: null
  }
  scope: AgentScope
  mountedResources: unknown[]
  pendingImages: never[]
  mountedSkills: AgentSkillRef[]
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  [key: string]: unknown
}

export type CodexRecoveryPlan =
  | {
      kind: 'up-to-date'
      threadId: string
      conversationId: string | null
    }
  | {
      kind: 'append'
      threadId: string
      conversationId: string
      title: string
      missingTurns: number
      lastAt: number
      preselected: boolean
      importedFrom?: ImportedFrom
      messages: PersistedRecoveryMessage[]
    }
  | {
      kind: 'copy'
      threadId: string
      conversationId: string
      title: string
      missingTurns: number
      lastAt: number
      preselected: false
      note: string
      conversation: PersistedRecoveryConversation
    }
  | {
      kind: 'create'
      threadId: string
      conversationId: null
      title: string
      missingTurns: number
      lastAt: number
      preselected: false
      note: string
      conversation: PersistedRecoveryConversation
    }

const ANCHOR_TIME_TOLERANCE_MS = 2 * 60 * 1000
const CREATE_NOTE = '可能没存上，也可能是你删过或清空过的'
const COPY_NOTE = '找不到衔接轮次，将另建“（找回）”副本，原会话不动'

export function codexRecoveredUserMessageId(turnId: string): string {
  return `codex-${turnId}-user`
}

export function codexRecoveredAssistantMessageId(turnId: string): string {
  return `codex-${turnId}-assistant`
}

function normalizeUserText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim()
}

function storedMessageText(message: PersistedRecoveryMessage): string {
  if (typeof message.rawText === 'string') return message.rawText
  return deriveAgentMessageRawText(message.content) ?? ''
}

function buildPersistedMessage(
  id: string,
  role: 'user' | 'assistant',
  content: RecoveryContentBlock[],
  timestamp: number,
): PersistedRecoveryMessage {
  const clonedContent = content.map((block) =>
    block.type === 'tool_use' ? { ...block, input: { ...block.input } } : { ...block },
  )
  const derived = deriveAgentMessageRawText(clonedContent)
  return {
    id,
    role,
    content: clonedContent,
    ...(derived === null ? { rawText: '' } : {}),
    timestamp,
    isStreaming: false,
  }
}

function blockCompletenessMetrics(blocks: readonly RecoveryContentBlock[]): {
  toolUses: number
  toolResults: number
  compactTextChars: number
} {
  let toolUses = 0
  let toolResults = 0
  let visibleText = ''
  for (const block of blocks) {
    if (block.type === 'tool_use') toolUses += 1
    else if (block.type === 'tool_result') toolResults += 1
    else if (block.type === 'text') visibleText += block.text
  }
  return {
    toolUses,
    toolResults,
    compactTextChars: visibleText.replace(/\s+/g, '').length,
  }
}

export function isRecoveredReplyMoreComplete(
  existingBlocks: readonly RecoveryContentBlock[],
  recoveredBlocks: readonly RecoveryContentBlock[],
): boolean {
  if (recoveredBlocks.length === 0) return false
  const existing = blockCompletenessMetrics(existingBlocks)
  const recovered = blockCompletenessMetrics(recoveredBlocks)
  if (recovered.compactTextChars !== existing.compactTextChars) {
    return recovered.compactTextChars > existing.compactTextChars
  }
  return recovered.toolUses >= existing.toolUses && recovered.toolResults > existing.toolResults
}

function turnLastTimestamp(turn: RolloutTurn): number {
  return Math.max(turn.startedAt, turn.completedAt ?? 0)
}

function createMonotonicClock(initialLastTimestamp: number): (preferred: number) => number {
  let last = Number.isFinite(initialLastTimestamp) ? Math.trunc(initialLastTimestamp) : 0
  return (preferred: number) => {
    const preferredTimestamp =
      Number.isFinite(preferred) && preferred > 0 ? Math.trunc(preferred) : last + 1
    const next = preferredTimestamp > last ? preferredTimestamp : last + 1
    last = next
    return next
  }
}

function deriveConversationTitle(transcript: RolloutTranscript, workspacePath: string): string {
  const firstPrompt = transcript.fallbackTitle || (transcript.turns[0]?.user.text ?? '')
  let oneLine = firstPrompt.replace(/\s+/g, ' ').trim()
  if (workspacePath && oneLine.startsWith(workspacePath)) {
    oneLine = oneLine.slice(workspacePath.length).replace(/^[\s/,，:：-]+/, '')
  }
  if (!oneLine) return '导入的会话'
  return oneLine.length > 28 ? `${oneLine.slice(0, 28)}...` : oneLine
}

function formatCopyTitle(baseTitle: string): string {
  const suffix = '（找回）'
  if (baseTitle.endsWith(suffix)) return baseTitle.slice(0, 200)
  const maxBase = 200 - suffix.length
  const trimmedBase = baseTitle.length > maxBase ? baseTitle.slice(0, maxBase) : baseTitle
  return `${trimmedBase}${suffix}`
}

function allocateDeterministicConversationId(
  baseId: string,
  existingIds: ReadonlySet<string>,
): string {
  if (!existingIds.has(baseId)) return baseId
  let suffix = 2
  while (existingIds.has(`${baseId}-${suffix}`)) {
    suffix += 1
  }
  return `${baseId}-${suffix}`
}

function buildFullConversationMessages(turns: readonly RolloutTurn[]): PersistedRecoveryMessage[] {
  const nextTimestamp = createMonotonicClock(0)
  const messages: PersistedRecoveryMessage[] = []
  for (const turn of turns) {
    messages.push(
      buildPersistedMessage(
        codexRecoveredUserMessageId(turn.turnId),
        'user',
        [{ type: 'text', text: turn.user.text }],
        nextTimestamp(turn.startedAt),
      ),
    )
    if (turn.content.length > 0) {
      messages.push(
        buildPersistedMessage(
          codexRecoveredAssistantMessageId(turn.turnId),
          'assistant',
          turn.content,
          nextTimestamp(turn.completedAt ?? turn.startedAt),
        ),
      )
    }
  }
  return messages
}

function resolveRecoveredConfiguration(
  baseConversation: SavedConversationInput | undefined,
  createdAt: number,
): AgentConversationConfiguration {
  const baseConfiguration = baseConversation?.configuration
  if (
    baseConfiguration &&
    baseConfiguration.schemaVersion === 1 &&
    baseConfiguration.roleRef &&
    Number.isInteger(baseConfiguration.revision) &&
    baseConfiguration.revision > 0
  ) {
    return {
      schemaVersion: 1,
      roleRef: { ...baseConfiguration.roleRef },
      revision: baseConfiguration.revision,
      updatedAt: Number.isFinite(baseConfiguration.updatedAt)
        ? baseConfiguration.updatedAt
        : createdAt,
    }
  }
  return createDefaultAgentConversationConfiguration(createdAt)
}

function createRecoveredConversation(input: {
  id: string
  title: string
  threadId: string
  workspacePath: string
  turns: readonly RolloutTurn[]
  baseConversation?: SavedConversationInput
}): PersistedRecoveryConversation {
  const messages = buildFullConversationMessages(input.turns)
  const firstTurnAt = input.turns[0]?.startedAt ?? 1
  const lastTurnAt = turnLastTimestamp(input.turns[input.turns.length - 1]!)
  const createdAt = messages[0]?.timestamp ?? firstTurnAt
  const updatedAt = Math.max(lastTurnAt, messages[messages.length - 1]?.timestamp ?? createdAt)
  const configuration = resolveRecoveredConfiguration(input.baseConversation, createdAt)

  return {
    id: input.id,
    title: input.title,
    surface: input.baseConversation?.surface ?? 'assistant-panel',
    runtime: {
      location: 'local',
      transport: 'local',
      backend: 'cclink-studio-agent',
      workspaceRef: { kind: 'local', path: input.workspacePath },
    },
    runtimeBinding: { ...NEW_LOCAL_AGENT_RUNTIME_BINDING },
    configuration,
    configurationEvents: Array.isArray(input.baseConversation?.configurationEvents)
      ? [...input.baseConversation.configurationEvents]
      : [],
    lastRunConfigurationReceipt: null,
    messages,
    input: '',
    loading: false,
    backendState: 'disconnected',
    runStatus: 'idle',
    activeRunId: null,
    lastRunEventAt: updatedAt,
    lastRunTerminalReason: null,
    sessionId: input.threadId,
    // A new/copied conversation has neither an AgentRuntimeStateStore trusted-session entry nor
    // reliable role/skill hashes in the rollout; keeping null avoids restore/send errors.
    sessionCompatibilityFingerprint: null,
    streamingMessageId: null,
    lastCost: null,
    contextUsage: null,
    contextCompaction: {
      status: 'idle',
      trigger: null,
      preTokens: null,
      postTokens: null,
      error: null,
      updatedAt: null,
    },
    scope: { kind: 'all' },
    mountedResources: [],
    pendingImages: [],
    mountedSkills: [],
    createdAt,
    updatedAt,
    archivedAt: null,
  }
}

type CandidateEvaluation =
  | {
      status: 'up-to-date'
      conversation: SavedConversationInput
      anchorIndex: number
    }
  | {
      status: 'append'
      conversation: SavedConversationInput
      anchorIndex: number
      messages: PersistedRecoveryMessage[]
      missingTurns: number
      lastAt: number
    }
  | {
      status: 'unanchored'
      conversation: SavedConversationInput
    }

type UpToDateEvaluation = Extract<CandidateEvaluation, { status: 'up-to-date' }>
type AppendEvaluation = Extract<CandidateEvaluation, { status: 'append' }>

function findAnchorTurnIndex(
  turns: readonly RolloutTurn[],
  lastUserMessage: PersistedRecoveryMessage,
): number {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (lastUserMessage.id === codexRecoveredUserMessageId(turns[index]!.turnId)) {
      return index
    }
  }
  const targetText = normalizeUserText(storedMessageText(lastUserMessage))
  const distance = (index: number) => Math.abs(turns[index]!.startedAt - lastUserMessage.timestamp)
  // Short prompts such as “继续” repeat, so the closest turn in time wins, not the last one.
  const closest = (indexes: number[]) =>
    indexes.reduce(
      (best, index) => (best < 0 || distance(index) < distance(best) ? index : best),
      -1,
    )
  const all = turns.map((_turn, index) => index)
  const sameText = targetText
    ? all.filter((index) => normalizeUserText(turns[index]!.user.text) === targetText)
    : []
  if (sameText.length > 0) return closest(sameText)
  return closest(all.filter((index) => distance(index) <= ANCHOR_TIME_TOLERANCE_MS))
}

function evaluateMatchedConversation(
  conversation: SavedConversationInput,
  transcript: RolloutTranscript,
  transcriptLastAt: number,
): CandidateEvaluation {
  const existingMessages = Array.isArray(conversation.messages) ? conversation.messages : []
  let lastUserIndex = -1
  for (let index = existingMessages.length - 1; index >= 0; index -= 1) {
    if (existingMessages[index]?.role === 'user') {
      lastUserIndex = index
      break
    }
  }
  if (lastUserIndex < 0) {
    return { status: 'unanchored', conversation }
  }

  const lastUserMessage = existingMessages[lastUserIndex]!
  const anchorIndex = findAnchorTurnIndex(transcript.turns, lastUserMessage)
  if (anchorIndex < 0) {
    return { status: 'unanchored', conversation }
  }

  const anchorTurn = transcript.turns[anchorIndex]!
  const messages = [...existingMessages]
  const existingIds = new Set(messages.map((message) => message.id).filter(Boolean))

  const replies = messages.slice(lastUserIndex + 1).filter((item) => item.role === 'assistant')
  const lastAssistantIndex = replies.length
    ? messages.lastIndexOf(replies[replies.length - 1]!)
    : -1

  const tailTimestamp = messages[messages.length - 1]?.timestamp ?? 0
  const nextTimestamp = createMonotonicClock(tailTimestamp)
  let anchorCompleted = false

  const finalText = anchorTurn.content.filter((block) => block.type === 'text').at(-1)
  if (replies.length > 1) {
    // One turn stored as several replies: only add the closing answer when it is missing.
    const savedText = replies.map(storedMessageText).join('\n')
    const id = codexRecoveredAssistantMessageId(anchorTurn.turnId)
    if (finalText && !savedText.includes(finalText.text) && !existingIds.has(id)) {
      messages.push(
        buildPersistedMessage(
          id,
          'assistant',
          [finalText],
          nextTimestamp(anchorTurn.completedAt ?? anchorTurn.startedAt),
        ),
      )
      existingIds.add(id)
      anchorCompleted = true
    }
  } else if (lastAssistantIndex >= 0) {
    const existingAssistant = messages[lastAssistantIndex]!
    const currentBlocks = Array.isArray(existingAssistant.content) ? existingAssistant.content : []
    if (isRecoveredReplyMoreComplete(currentBlocks, anchorTurn.content)) {
      const leadingThinking = currentBlocks.filter((block) => block.type === 'thinking')
      const mergedBlocks =
        leadingThinking.length > 0
          ? [...leadingThinking, ...anchorTurn.content]
          : anchorTurn.content
      const replacement = buildPersistedMessage(
        existingAssistant.id,
        'assistant',
        mergedBlocks,
        existingAssistant.timestamp,
      )
      const { rawText: _omittedRawText, ...restExisting } = existingAssistant
      messages[lastAssistantIndex] = {
        ...restExisting,
        ...replacement,
      }
      anchorCompleted = true
    }
  } else if (anchorTurn.content.length > 0) {
    const anchorAssistantId = codexRecoveredAssistantMessageId(anchorTurn.turnId)
    if (!existingIds.has(anchorAssistantId)) {
      messages.push(
        buildPersistedMessage(
          anchorAssistantId,
          'assistant',
          anchorTurn.content,
          nextTimestamp(anchorTurn.completedAt ?? anchorTurn.startedAt),
        ),
      )
      existingIds.add(anchorAssistantId)
      anchorCompleted = true
    }
  }

  let appendedTurns = 0
  for (const turn of transcript.turns.slice(anchorIndex + 1)) {
    const userId = codexRecoveredUserMessageId(turn.turnId)
    const assistantId = codexRecoveredAssistantMessageId(turn.turnId)
    let turnAdded = false

    if (!existingIds.has(userId)) {
      messages.push(
        buildPersistedMessage(
          userId,
          'user',
          [{ type: 'text', text: turn.user.text }],
          nextTimestamp(turn.startedAt),
        ),
      )
      existingIds.add(userId)
      turnAdded = true
    }

    if (turn.content.length > 0 && !existingIds.has(assistantId)) {
      messages.push(
        buildPersistedMessage(
          assistantId,
          'assistant',
          turn.content,
          nextTimestamp(turn.completedAt ?? turn.startedAt),
        ),
      )
      existingIds.add(assistantId)
      turnAdded = true
    }

    if (turnAdded) appendedTurns += 1
  }

  if (!anchorCompleted && appendedTurns === 0) {
    return { status: 'up-to-date', conversation, anchorIndex }
  }

  return {
    status: 'append',
    conversation,
    anchorIndex,
    messages,
    missingTurns: appendedTurns > 0 ? appendedTurns : 1,
    lastAt: transcriptLastAt,
  }
}

/**
 * Pure comparison of one parsed Codex rollout transcript against the saved conversations
 * of a workspace, producing an idempotent recovery plan (`append` | `copy` | `create` | `up-to-date`).
 */
export function compareRolloutTranscript(
  transcript: RolloutTranscript,
  conversations: readonly SavedConversationInput[],
  options: { workspacePath?: string } = {},
): CodexRecoveryPlan {
  if (transcript.turns.length === 0) {
    return { kind: 'up-to-date', threadId: transcript.threadId, conversationId: null }
  }

  const workspacePath = options.workspacePath ?? transcript.cwd
  if (transcript.source === 'codex' || transcript.source === 'claude') {
    return compareExternal(transcript, transcript.source, conversations, workspacePath)
  }
  const existingIds = new Set(conversations.map((conversation) => conversation.id))
  const lastTurn = transcript.turns[transcript.turns.length - 1]!
  // A recovered conversation may have moved on to a new Codex session, so recognise it by the
  // turn ids it already holds before looking at session ids.
  const recovered = conversations.find((conversation) => {
    if (conversation.importedFrom) return false
    const has = (id: string) => conversation.messages?.some((message) => message.id === id) ?? false
    return (
      has(codexRecoveredUserMessageId(lastTurn.turnId)) &&
      (lastTurn.content.length === 0 || has(codexRecoveredAssistantMessageId(lastTurn.turnId)))
    )
  })
  if (recovered) {
    return {
      kind: 'up-to-date',
      threadId: transcript.threadId,
      conversationId: recovered.id,
    }
  }
  const matching = conversations.filter(
    (conversation) =>
      conversation.sessionId === transcript.threadId ||
      conversation.id === `codex-${transcript.threadId}` ||
      conversation.id === `codex-${transcript.threadId}-copy`,
  )
  const transcriptLastAt = turnLastTimestamp(lastTurn)
  const fallbackTitle = deriveConversationTitle(transcript, workspacePath)

  if (matching.length === 0) {
    const newId = allocateDeterministicConversationId(`codex-${transcript.threadId}`, existingIds)
    const created = createRecoveredConversation({
      id: newId,
      title: fallbackTitle,
      threadId: transcript.threadId,
      workspacePath,
      turns: transcript.turns,
    })
    return {
      kind: 'create',
      threadId: transcript.threadId,
      conversationId: null,
      title: created.title,
      missingTurns: transcript.turns.length,
      lastAt: transcriptLastAt,
      preselected: false,
      note: CREATE_NOTE,
      conversation: created,
    }
  }

  const evaluations = matching.map((conversation) =>
    evaluateMatchedConversation(conversation, transcript, transcriptLastAt),
  )

  const upToDate = evaluations
    .filter((item): item is UpToDateEvaluation => item.status === 'up-to-date')
    .sort(
      (left, right) =>
        right.anchorIndex - left.anchorIndex ||
        (right.conversation.updatedAt ?? 0) - (left.conversation.updatedAt ?? 0),
    )[0]
  if (upToDate) {
    return {
      kind: 'up-to-date',
      threadId: transcript.threadId,
      conversationId: upToDate.conversation.id,
    }
  }

  const appendCandidates = evaluations
    .filter((item): item is AppendEvaluation => item.status === 'append')
    .sort(
      (left, right) =>
        right.anchorIndex - left.anchorIndex ||
        (right.conversation.updatedAt ?? 0) - (left.conversation.updatedAt ?? 0),
    )
  const bestAppend = appendCandidates[0]
  if (bestAppend) {
    const currentTitle = bestAppend.conversation.title?.trim()
    return {
      kind: 'append',
      threadId: transcript.threadId,
      conversationId: bestAppend.conversation.id,
      title: currentTitle?.slice(0, 200) || fallbackTitle,
      missingTurns: bestAppend.missingTurns,
      lastAt: bestAppend.lastAt,
      preselected: true,
      messages: bestAppend.messages,
    }
  }

  const baseConversation = [...matching].sort(
    (left, right) =>
      (right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0),
  )[0]!
  const baseTitle =
    baseConversation.title?.trim() && baseConversation.title.trim() !== '新会话'
      ? baseConversation.title.trim()
      : fallbackTitle
  const copyTitle = formatCopyTitle(baseTitle)
  const copyId = allocateDeterministicConversationId(
    `codex-${transcript.threadId}-copy`,
    existingIds,
  )
  const copied = createRecoveredConversation({
    id: copyId,
    title: copyTitle,
    threadId: transcript.threadId,
    workspacePath,
    turns: transcript.turns,
    baseConversation,
  })

  return {
    kind: 'copy',
    threadId: transcript.threadId,
    conversationId: baseConversation.id,
    title: copyTitle,
    missingTurns: transcript.turns.length,
    lastAt: transcriptLastAt,
    preselected: false,
    note: COPY_NOTE,
    conversation: copied,
  }
}

/** Compare only the imported prefix. A local follow-up must never become a fuzzy anchor. */
function compareExternal(
  transcript: RolloutTranscript,
  source: ImportedFrom['source'],
  conversations: readonly SavedConversationInput[],
  workspacePath: string,
): CodexRecoveryPlan {
  const { threadId, turns } = transcript
  const last = turns.at(-1)!
  const lastAt = turnLastTimestamp(last)
  const importedFrom = { source, sessionId: threadId, lastTurnId: last.turnId }
  const title =
    transcript.title?.trim().slice(0, 200) || deriveConversationTitle(transcript, workspacePath)
  const existing = conversations.find(
    (c) =>
      c.sessionId === threadId ||
      c.id === (source === 'claude' ? 'agent-claude-' : 'codex-') + threadId,
  )
  if (existing) return { kind: 'up-to-date', threadId, conversationId: existing.id }
  const copies = conversations.filter(
    (c) => c.importedFrom?.source === source && c.importedFrom.sessionId === threadId,
  )
  let append: AppendEvaluation | undefined
  for (const copy of copies) {
    const marker = copy.importedFrom!.lastTurnId
    if (!turns.some((t) => t.turnId === marker)) continue
    const messages = copy.messages ?? []
    const index = messages.findIndex((m) => m.id === codexRecoveredUserMessageId(marker))
    if (index < 0) continue
    const end =
      index + (messages[index + 1]?.id === codexRecoveredAssistantMessageId(marker) ? 2 : 1)
    const continued =
      !!copy.sessionId ||
      messages.slice(end).some((m) => m.role === 'user' || m.role === 'assistant')
    const evaluation = evaluateMatchedConversation(
      continued ? { ...copy, messages: messages.slice(0, end) } : copy,
      transcript,
      lastAt,
    )
    if (evaluation.status === 'up-to-date')
      return { kind: 'up-to-date', threadId, conversationId: copy.id }
    if (
      !continued &&
      evaluation.status === 'append' &&
      (!append || evaluation.anchorIndex > append.anchorIndex)
    ) {
      append = evaluation
    }
  }
  const common = { threadId, title, lastAt, preselected: false as const }
  if (append)
    return {
      ...common,
      kind: 'append',
      conversationId: append.conversation.id,
      messages: append.messages,
      missingTurns: append.missingTurns,
      importedFrom,
    }
  const conversation = createRecoveredConversation({
    id: 'agent-' + randomUUID(),
    title,
    threadId,
    workspacePath,
    turns,
  })
  conversation.sessionId = null
  conversation.importedFrom = importedFrom
  conversation.createdAt = transcript.createdAt || turns[0]!.startedAt
  conversation.updatedAt = lastAt
  const full = { ...common, conversation, missingTurns: turns.length }
  if (copies.length)
    return {
      ...full,
      kind: 'copy',
      conversationId: copies.at(-1)!.id,
      note: '将另建副本，原会话不动',
    }
  return { ...full, kind: 'create', conversationId: null, note: '新导入' }
}
