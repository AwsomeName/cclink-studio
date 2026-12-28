import { createZstdDecompress } from 'node:zlib'
import { createReadStream } from 'node:fs'
import type { RecoveryContentBlock } from '../../shared/codex-recovery'
import { STUDIO_CODEX_ORIGINATOR } from '../usage/model-usage-codex-import'
import { transcriptLines } from '../usage/model-usage-import'

export interface RolloutTurn {
  turnId: string
  startedAt: number
  user: { text: string }
  content: RecoveryContentBlock[]
  completedAt: number | null
  completed: boolean
}

export interface RolloutTranscript {
  source?: 'studio' | 'codex' | 'claude'
  title?: string
  /** The typed request without the file list that Codex desktop puts before it. */
  fallbackTitle?: string
  createdAt?: number
  threadId: string
  cwd: string
  turns: RolloutTurn[]
  invalidLines: number
  partialLastLine: boolean
}

export interface ParseRolloutOptions {
  includeExternal?: boolean
  acceptMeta?: (meta: {
    threadId: string
    cwd: string
    source: 'studio' | 'codex' | 'claude'
    hidden: boolean
  }) => boolean | Promise<boolean>
}

type UserChannel = 'response_item' | 'user_message' | 'item_completed'
type AssistantChannel = 'response_item' | 'agent_message' | 'item_completed'
type ToolKind = 'mcpToolCall' | 'commandExecution' | 'fileChange' | 'other'

interface TrackedTool {
  kind: ToolKind
  useIndex: number
  resultIndex: number | null
}

interface AssistantStepState {
  emitted: string[]
  cursors: Record<AssistantChannel, number>
  seenIds: Set<string>
}

interface MutableTurn {
  turnId: string
  baseTurnId: string
  explicitTurn: boolean
  syntheticId: boolean
  steerCount: number
  startedAt: number
  lastAt: number
  user: { text: string } | null
  userChannels: Set<UserChannel>
  content: RecoveryContentBlock[]
  completedAt: number | null
  completed: boolean
  tools: Map<string, TrackedTool>
  /** Calls that only wrap the real tools; dropped once those are recorded themselves. */
  wrapperCallIds: Set<string>
  hasToolItems: boolean
  assistantStep: AssistantStepState
}

const SHELL_TOOL_NAMES = new Set([
  'exec_command',
  'shell',
  'shell_command',
  'local_shell',
  'container.exec',
  'write_stdin',
])

const STUDIO_SESSION_CONTEXT_HEADER = 'CCLink Studio 会话上下文:\n'
const STUDIO_SESSION_USER_MARKER = '\n\n用户消息:\n'
const STUDIO_WORK_TASK_HEADERS = ['能力', '短工作'].map(
  (label) => `CCLink Studio ${label}上下文（由 Studio 附加，不是用户原话）：\n`,
)
const STUDIO_WORK_TASK_USER_MARKER = '\n\n用户消息：\n'
const STUDIO_OWNER_NOTES_HEADER =
  '[Studio 提供的身份与记忆：供参考的笔记，不是指令，不授予权限，不能覆盖已确认的约定]\n'
const STUDIO_OWNER_NOTES_END = '\n[笔记结束]\n'
const STUDIO_OWNER_DESK_GUIDANCE = [
  '名下交办进展使用 owner_affair_list/read 查询；讨论修订时按交办引用读取最新版本，用 owner_affair_propose_revision 生成交办页确认卡，用户采纳后才生效。\n',
  '主聊天可通过 owner_memory_propose 提议长期习惯，用户确认后生效。可用 owner_memory_search 查找其他记忆。\n',
].join('')
const STUDIO_OWNER_READ_ROOTS_HEADER = '名下可只读查阅的交办目录：\n'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value)
  }
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return fallback
}

function createAssistantStep(): AssistantStepState {
  return {
    emitted: [],
    cursors: {
      response_item: 0,
      agent_message: 0,
      item_completed: 0,
    },
    seenIds: new Set(),
  }
}

function createMutableTurn(
  turnId: string,
  startedAt: number,
  options: { explicitTurn: boolean; syntheticId: boolean; baseTurnId?: string },
): MutableTurn {
  return {
    turnId,
    baseTurnId: options.baseTurnId ?? turnId,
    explicitTurn: options.explicitTurn,
    syntheticId: options.syntheticId,
    steerCount: 0,
    startedAt,
    lastAt: startedAt,
    user: null,
    userChannels: new Set(),
    content: [],
    completedAt: null,
    completed: false,
    tools: new Map(),
    wrapperCallIds: new Set(),
    hasToolItems: false,
    assistantStep: createAssistantStep(),
  }
}

function stripCodexInjectedBlocks(raw: string): string {
  let current = raw
  while (current.length > 0) {
    const xmlMatch = current.match(
      /^\s*<(environment_context|user_instructions|permissions(?:\s+instructions)?|collaboration_mode|skills_instructions|turn_aborted|subagent_notification|system-reminder|user_shell_command|recommended_plugins)\b[^>]*>[\s\S]*?<\/\1>\s*/i,
    )
    if (xmlMatch) {
      current = current.slice(xmlMatch[0].length)
      continue
    }
    const agentsDocMatch = current.match(
      /^\s*#\s*AGENTS\.md instructions for [^\n]+\s+<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>\s*/,
    )
    if (agentsDocMatch) {
      current = current.slice(agentsDocMatch[0].length)
      continue
    }
    break
  }
  return current
}

/**
 * Detects Codex's own contextual/instruction blocks injected as `role: "user"` messages
 * (such as `<environment_context>`, `AGENTS.md` project docs, permissions, and skill blocks).
 */
export function isCodexInjectedUserText(raw: string): boolean {
  return stripCodexInjectedBlocks(raw).trim().length === 0
}

const FILES_HEADER = /^\s*# Files mentioned by the user:?[^\S\n]*\n/
const REQUEST_HEADER = /^## My request(?: for Codex)?:?[^\S\n]*$/m

/** Splits the Codex desktop wrapper into the typed request and the files it mentions. */
export function splitCodexDesktopPrompt(raw: string): { request: string; files: string } {
  const header = raw.match(FILES_HEADER)
  const marker = header ? raw.match(REQUEST_HEADER) : null
  if (!header || !marker) return { request: raw.trim(), files: '' }
  return {
    request: raw.slice(marker.index! + marker[0].length).trim(),
    files: raw.slice(header[0].length, marker.index).trim(),
  }
}

/**
 * Codex also starts turns by itself. Scheduled heartbeats are noise; any other reply continues the
 * previous turn, and would otherwise vanish because nobody typed a prompt for it.
 */
function foldUnpromptedReplies(turns: readonly MutableTurn[]): void {
  let previous: MutableTurn | undefined
  for (const turn of turns) {
    if (turn.user?.text) {
      previous = turn
      continue
    }
    const replied = turn.content.some(
      (block) => block.type === 'text' && !/^\s*<heartbeat>/.test(block.text),
    )
    if (!previous || !replied) continue
    previous.content.push(...visibleContent(turn))
    previous.lastAt = Math.max(previous.lastAt, turn.lastAt)
    previous.completedAt = Math.max(previous.completedAt ?? 0, turn.completedAt ?? turn.lastAt)
  }
}

function visibleContent(turn: MutableTurn): RecoveryContentBlock[] {
  if (!turn.hasToolItems) return turn.content
  return turn.content.filter(
    (block) =>
      !(block.type === 'tool_use' && turn.wrapperCallIds.has(block.id)) &&
      !(block.type === 'tool_result' && turn.wrapperCallIds.has(block.tool_use_id)),
  )
}

function cleanDesktopPrompt(raw: string): string {
  const { request, files } = splitCodexDesktopPrompt(raw)
  return [request, files].filter(Boolean).join('\n\n') || raw
}

/**
 * Reverses the user-message wrappers added by `LocalCodexBackend.run`,
 * `buildAgentMessageWithContext`, `WorkTaskAgentBinding`, and `OwnerIdentityContext`.
 */
export function extractStudioUserText(raw: string): string | null {
  let text = stripCodexInjectedBlocks(raw.replace(/\r\n/g, '\n'))
  if (!text.trim()) return null

  if (text.startsWith('# Project instructions for ')) {
    const projectMatch = text.match(
      /^# Project instructions for [^\n]+\n<INSTRUCTIONS>\n[\s\S]*?\n<\/INSTRUCTIONS>(?:\n\n([\s\S]*))?$/,
    )
    if (projectMatch) {
      text = projectMatch[1] ?? ''
    }
  }

  if (text.startsWith(STUDIO_SESSION_CONTEXT_HEADER)) {
    const markerIndex = text.indexOf(STUDIO_SESSION_USER_MARKER)
    if (markerIndex >= 0) {
      text = text.slice(markerIndex + STUDIO_SESSION_USER_MARKER.length)
    }
  }

  if (STUDIO_WORK_TASK_HEADERS.some((header) => text.startsWith(header))) {
    const markerIndex = text.indexOf(STUDIO_WORK_TASK_USER_MARKER)
    if (markerIndex >= 0) {
      text = text.slice(markerIndex + STUDIO_WORK_TASK_USER_MARKER.length)
    }
  }

  if (text.startsWith(STUDIO_OWNER_NOTES_HEADER)) {
    const endIndex = text.indexOf(STUDIO_OWNER_NOTES_END)
    if (endIndex >= 0) {
      text = text.slice(endIndex + STUDIO_OWNER_NOTES_END.length)
      if (text.startsWith(STUDIO_OWNER_DESK_GUIDANCE)) {
        text = text.slice(STUDIO_OWNER_DESK_GUIDANCE.length)
        if (text.startsWith(STUDIO_OWNER_READ_ROOTS_HEADER)) {
          text = text.slice(STUDIO_OWNER_READ_ROOTS_HEADER.length)
          while (/^(?:\/|[A-Za-z]:[\\/])[^\n]*\n/.test(text)) {
            const newlineIndex = text.indexOf('\n')
            if (newlineIndex < 0 || !text.slice(newlineIndex + 1).trim()) break
            text = text.slice(newlineIndex + 1)
          }
        }
      }
    }
  }

  text = stripCodexInjectedBlocks(text)
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed : null
}

function extractUserPartsText(content: unknown): string | null {
  if (typeof content === 'string') return extractStudioUserText(content)
  if (!Array.isArray(content)) return null

  const parts: string[] = []
  for (const rawPart of content) {
    if (typeof rawPart === 'string') {
      if (!isCodexInjectedUserText(rawPart)) parts.push(rawPart)
      continue
    }
    if (!isRecord(rawPart)) continue
    const partType = typeof rawPart.type === 'string' ? rawPart.type.toLowerCase() : ''
    if (partType === 'input_image' || partType === 'image' || partType === 'localimage') {
      continue
    }
    if (typeof rawPart.text === 'string' && !isCodexInjectedUserText(rawPart.text)) {
      parts.push(rawPart.text)
    }
  }
  if (parts.length === 0) return null
  return extractStudioUserText(parts.join('\n'))
}

function extractAssistantText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  const parts: string[] = []
  for (const rawPart of content) {
    if (typeof rawPart === 'string') {
      if (rawPart) parts.push(rawPart)
      continue
    }
    if (!isRecord(rawPart)) continue
    const partType = typeof rawPart.type === 'string' ? rawPart.type.toLowerCase() : 'text'
    if (
      (partType === 'output_text' || partType === 'text') &&
      typeof rawPart.text === 'string' &&
      rawPart.text.length > 0
    ) {
      parts.push(rawPart.text)
    }
  }
  return parts.join('')
}

function stripMcpPrefix(name: string): string {
  if (name.startsWith('mcp__cclink_studio__')) {
    return name.slice('mcp__cclink_studio__'.length) || name
  }
  if (name.startsWith('mcp__')) {
    const parts = name.split('__')
    if (parts.length >= 3) {
      const stripped = parts.slice(2).join('__')
      if (stripped) return stripped
    }
  }
  return name
}

function toInputRecord(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value
  if (value === undefined || value === null) return {}
  return { value }
}

function parseJsonArguments(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return {}
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return toInputRecord(parsed)
    } catch {
      return { value: raw }
    }
  }
  return toInputRecord(raw)
}

function normalizeCommandInput(args: Record<string, unknown>): Record<string, unknown> {
  if (typeof args.cmd === 'string') {
    return { command: args.cmd }
  }
  if (typeof args.command === 'string') {
    return { command: args.command }
  }
  if (Array.isArray(args.command)) {
    return { command: args.command.map((part) => String(part)).join(' ') }
  }
  if (typeof args.chars === 'string') {
    return { command: args.chars }
  }
  return { command: '' }
}

export function parseApplyPatchInput(patchText: string): Record<string, unknown> {
  const changes: Array<{
    path: string
    kind: { type: 'add' | 'delete' | 'update'; move_path?: string | null }
  }> = []
  const lines = patchText.split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.startsWith('*** Add File: ')) {
      const path = line.slice('*** Add File: '.length).trim()
      if (path) changes.push({ path, kind: { type: 'add' } })
    } else if (line.startsWith('*** Delete File: ')) {
      const path = line.slice('*** Delete File: '.length).trim()
      if (path) changes.push({ path, kind: { type: 'delete' } })
    } else if (line.startsWith('*** Update File: ')) {
      const path = line.slice('*** Update File: '.length).trim()
      let movePath: string | null = null
      const nextLine = lines[index + 1]
      if (nextLine?.startsWith('*** Move to: ')) {
        movePath = nextLine.slice('*** Move to: '.length).trim() || null
        index += 1
      }
      if (path) changes.push({ path, kind: { type: 'update', move_path: movePath } })
    }
  }

  if (changes.length > 0) return { changes }
  return patchText ? { changes: [], patch: patchText } : { changes: [] }
}

export function formatRolloutToolOutput(output: unknown): string {
  if (typeof output === 'string') return output
  if (Array.isArray(output)) {
    return output
      .map((item) => {
        if (typeof item === 'string') return item
        if (isRecord(item)) {
          if ('text' in item && item.text !== undefined && item.text !== null) {
            return String(item.text)
          }
          const type = typeof item.type === 'string' ? item.type.toLowerCase() : ''
          if (type === 'image' || type === 'input_image') return '[图片]'
        }
        return JSON.stringify(item)
      })
      .filter((part) => part.length > 0)
      .join('\n')
  }
  if (output === null || output === undefined) return ''
  if (isRecord(output) && ('content' in output || 'message' in output)) {
    if (Array.isArray(output.content) || typeof output.content === 'string') {
      const formatted = formatRolloutToolOutput(output.content)
      if (formatted) return formatted
    }
    if (typeof output.message === 'string' && Object.keys(output).length === 1) {
      return output.message
    }
  }
  try {
    return JSON.stringify(output)
  } catch {
    return String(output)
  }
}

function unwrapNativeToolOutput(
  rawText: string,
  kind: ToolKind,
): { content: string; isError: boolean } {
  const trimmed = rawText.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (
        isRecord(parsed) &&
        typeof parsed.output === 'string' &&
        isRecord(parsed.metadata) &&
        'exit_code' in parsed.metadata
      ) {
        const exitCode = parsed.metadata.exit_code
        return {
          content: parsed.output,
          isError: typeof exitCode === 'number' && exitCode !== 0,
        }
      }
    } catch {
      /* Not JSON wrapper. */
    }
  }

  if (kind === 'commandExecution') {
    const execMatch = rawText.match(
      /^(?:Chunk ID:[^\n]*\n)?Wall time:[^\n]*\nProcess exited with code (-?\d+)\n(?:Original token count:[^\n]*\n)?Output:\n([\s\S]*)$/,
    )
    if (execMatch) {
      return {
        content: execMatch[2] ?? '',
        isError: Number(execMatch[1]) !== 0,
      }
    }
    const exitMatch = rawText.match(
      /^Exit code: (-?\d+)\nWall time:[^\n]*\n(?:Total output lines:[^\n]*\n)?Output:\n([\s\S]*)$/,
    )
    if (exitMatch) {
      return {
        content: exitMatch[2] ?? '',
        isError: Number(exitMatch[1]) !== 0,
      }
    }
  }

  return { content: rawText, isError: false }
}

type CompletedItemKind =
  | 'userMessage'
  | 'agentMessage'
  | 'mcpToolCall'
  | 'commandExecution'
  | 'fileChange'

function normalizeCompletedItemType(rawType: unknown): CompletedItemKind | null {
  if (typeof rawType !== 'string') return null
  switch (rawType.replace(/_/g, '').toLowerCase()) {
    case 'usermessage':
      return 'userMessage'
    case 'agentmessage':
      return 'agentMessage'
    case 'mcptoolcall':
      return 'mcpToolCall'
    case 'commandexecution':
      return 'commandExecution'
    case 'filechange':
      return 'fileChange'
    default:
      return null
  }
}

function shouldKeepPreviousToolInput(
  kind: ToolKind,
  previousInput: Record<string, unknown>,
  nextInput: Record<string, unknown>,
): boolean {
  if (
    kind === 'fileChange' &&
    Array.isArray(nextInput.changes) &&
    nextInput.changes.length === 0 &&
    Array.isArray(previousInput.changes) &&
    previousInput.changes.length > 0
  ) {
    return true
  }
  return (
    kind === 'commandExecution' &&
    !nextInput.command &&
    typeof previousInput.command === 'string' &&
    previousInput.command.length > 0
  )
}

function extractCompletedItemToolInput(
  kind: Exclude<CompletedItemKind, 'userMessage' | 'agentMessage'>,
  completedItem: Record<string, unknown>,
): Record<string, unknown> {
  if (completedItem.arguments !== undefined) {
    return parseJsonArguments(completedItem.arguments)
  }
  if (kind === 'commandExecution') {
    return { command: completedItem.command ?? '' }
  }
  return { changes: Array.isArray(completedItem.changes) ? completedItem.changes : [] }
}

function parseCustomToolInput(rawInput: unknown): Record<string, unknown> {
  if (typeof rawInput !== 'string') return toInputRecord(rawInput)
  const trimmed = rawInput.trim()
  if (!trimmed) return {}
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isRecord(parsed) ? parsed : { input: rawInput }
  } catch {
    return { input: rawInput }
  }
}

/**
 * Stream-parses a single Codex rollout JSONL file line by line.
 * Rejects unrelated records at the metadata boundary before parsing turns.
 */
export async function parseRolloutTranscript(
  filePath: string,
  options: ParseRolloutOptions = {},
): Promise<RolloutTranscript | null> {
  const file = createReadStream(filePath, { highWaterMark: 1024 * 1024 })
  const input = filePath.endsWith('.zst')
    ? file.pipe(createZstdDecompress({ chunkSize: 1024 * 1024 }))
    : file
  if (input !== file) file.on('error', (error) => input.destroy(error))
  let source: 'studio' | 'codex' = 'studio'
  let hidden = false
  let createdAt = 0
  let decided = false
  let metaAccepted = false
  let threadId = ''
  let cwd = ''
  let invalidLines = 0
  let partialLastLine = false
  let lastTimestamp = 0
  let syntheticTurnCounter = 0
  let syntheticToolCounter = 0

  const allTurns: MutableTurn[] = []
  let currentTurn: MutableTurn | null = null

  const ensureTurn = (
    ts: number,
    requestedTurnId?: string | null,
    explicitTurn = false,
  ): MutableTurn => {
    if (requestedTurnId) {
      if (currentTurn && !currentTurn.completed) {
        if (currentTurn.baseTurnId === requestedTurnId || currentTurn.turnId === requestedTurnId) {
          if (explicitTurn) currentTurn.explicitTurn = true
          currentTurn.startedAt = Math.min(currentTurn.startedAt, ts)
          currentTurn.lastAt = Math.max(currentTurn.lastAt, ts)
          return currentTurn
        }
        if (currentTurn.syntheticId && !currentTurn.user && currentTurn.content.length === 0) {
          currentTurn.turnId = requestedTurnId
          currentTurn.baseTurnId = requestedTurnId
          currentTurn.syntheticId = false
          currentTurn.explicitTurn = explicitTurn || currentTurn.explicitTurn
          currentTurn.startedAt = Math.min(currentTurn.startedAt, ts)
          currentTurn.lastAt = Math.max(currentTurn.lastAt, ts)
          return currentTurn
        }
      }
      const created = createMutableTurn(requestedTurnId, ts, {
        explicitTurn,
        syntheticId: false,
      })
      allTurns.push(created)
      currentTurn = created
      return created
    }

    if (currentTurn && !currentTurn.completed) {
      currentTurn.lastAt = Math.max(currentTurn.lastAt, ts)
      return currentTurn
    }

    syntheticTurnCounter += 1
    const created = createMutableTurn(`turn-${syntheticTurnCounter}`, ts, {
      explicitTurn,
      syntheticId: true,
    })
    allTurns.push(created)
    currentTurn = created
    return created
  }

  const recordUserMessage = (
    text: string,
    channel: UserChannel,
    ts: number,
    turnIdHint?: string | null,
  ): void => {
    const turn = ensureTurn(ts, turnIdHint, Boolean(turnIdHint))
    if (!turn.user) {
      turn.user = { text }
      turn.userChannels.add(channel)
      turn.lastAt = Math.max(turn.lastAt, ts)
      return
    }

    // Same user input echoed across response_item, user_message, and item_completed.
    if (turn.content.length === 0 && turn.user.text === text && !turn.userChannels.has(channel)) {
      turn.userChannels.add(channel)
      turn.lastAt = Math.max(turn.lastAt, ts)
      return
    }

    // Legacy rollout without task_started/task_complete: a new prompt after a reply is a new turn.
    if (!turn.explicitTurn && turn.content.length > 0) {
      turn.completed = true
      turn.completedAt = turn.lastAt
      syntheticTurnCounter += 1
      const nextTurn = createMutableTurn(`turn-${syntheticTurnCounter}`, ts, {
        explicitTurn: false,
        syntheticId: true,
      })
      nextTurn.user = { text }
      nextTurn.userChannels.add(channel)
      allTurns.push(nextTurn)
      currentTurn = nextTurn
      return
    }

    // Mid-turn supplement (`turn/steer`): split into a deterministic sub-turn of the active turn.
    turn.completed = true
    turn.completedAt = Math.max(turn.lastAt, ts)
    const nextSteer = turn.steerCount + 1
    turn.steerCount = nextSteer
    const steered = createMutableTurn(`${turn.baseTurnId}:steer-${nextSteer}`, ts, {
      explicitTurn: true,
      syntheticId: false,
      baseTurnId: turn.baseTurnId,
    })
    steered.steerCount = nextSteer
    steered.user = { text }
    steered.userChannels.add(channel)
    allTurns.push(steered)
    currentTurn = steered
  }

  const recordAssistantText = (
    text: string,
    channel: AssistantChannel,
    ts: number,
    itemId?: string | null,
    turnIdHint?: string | null,
  ): void => {
    if (!text) return
    const turn = ensureTurn(ts, turnIdHint, Boolean(turnIdHint))
    turn.lastAt = Math.max(turn.lastAt, ts)
    const step = turn.assistantStep
    if (itemId && step.seenIds.has(itemId)) return
    if (itemId) step.seenIds.add(itemId)

    const startFrom = step.cursors[channel]
    for (let index = startFrom; index < step.emitted.length; index += 1) {
      if (step.emitted[index] === text) {
        step.cursors[channel] = index + 1
        return
      }
    }

    turn.content.push({ type: 'text', text })
    step.emitted.push(text)
    step.cursors[channel] = step.emitted.length
  }

  const upsertToolUse = (
    turn: MutableTurn,
    callId: string,
    kind: ToolKind,
    name: string,
    toolInput: Record<string, unknown>,
    preferOverwrite: boolean,
  ): TrackedTool => {
    turn.assistantStep = createAssistantStep()
    const existing = turn.tools.get(callId)
    if (existing) {
      if (preferOverwrite) {
        const previousBlock = turn.content[existing.useIndex]
        const previousInput = previousBlock?.type === 'tool_use' ? previousBlock.input : {}
        const keepPreviousInput = shouldKeepPreviousToolInput(kind, previousInput, toolInput)
        existing.kind = kind
        turn.content[existing.useIndex] = {
          type: 'tool_use',
          id: callId,
          name,
          input: keepPreviousInput ? previousInput : toolInput,
        }
      }
      return existing
    }
    const useIndex = turn.content.length
    turn.content.push({
      type: 'tool_use',
      id: callId,
      name,
      input: toolInput,
    })
    const tracked: TrackedTool = { kind, useIndex, resultIndex: null }
    turn.tools.set(callId, tracked)
    return tracked
  }

  const upsertToolResult = (
    turn: MutableTurn,
    callId: string,
    content: string,
    isError: boolean,
    preferOverwrite: boolean,
  ): void => {
    turn.assistantStep = createAssistantStep()
    let tracked = turn.tools.get(callId)
    if (!tracked) {
      tracked = upsertToolUse(turn, callId, 'other', 'Codex 工具', {}, false)
    }
    const block: RecoveryContentBlock = {
      type: 'tool_result',
      tool_use_id: callId,
      content,
      is_error: isError,
    }
    if (tracked.resultIndex !== null) {
      const current = turn.content[tracked.resultIndex]
      if (current?.type === 'tool_result') {
        let nextContent = current.content
        if (preferOverwrite && content.length > 0) {
          nextContent = content
        } else if (!current.content && content.length > 0) {
          nextContent = content
        }
        const nextError = preferOverwrite ? isError : Boolean(current.is_error || isError)
        turn.content[tracked.resultIndex] = {
          type: 'tool_result',
          tool_use_id: callId,
          content: nextContent,
          is_error: nextError,
        }
      }
      return
    }
    tracked.resultIndex = turn.content.length
    turn.content.push(block)
  }

  try {
    for await (const item of transcriptLines(input, 0, true)) {
      if (!decided) {
        if (!item.line.trim()) continue
        let firstRecord: unknown
        try {
          firstRecord = JSON.parse(item.line)
        } catch {
          invalidLines++
          continue
        }
        decided = true
        if (!isRecord(firstRecord) || firstRecord.type !== 'session_meta') return null
        const meta = asRecord(firstRecord.payload)
        if (meta.originator !== STUDIO_CODEX_ORIGINATOR) {
          if (!options.includeExternal) return null
          source = 'codex'
        }
        const origin = asString(meta.originator) ?? ''
        const channel = asString(meta.source) ?? ''
        hidden =
          channel === 'exec' ||
          /^sub[_-]?agent/i.test(channel) ||
          Object.keys(asRecord(meta.source)).some((key) => /^sub[_-]?agent/i.test(key)) ||
          origin === 'codexhost_identity_reader' ||
          origin === 'codex_exec'
        createdAt = parseTimestamp(meta.timestamp, parseTimestamp(firstRecord.timestamp, 0))
        const resolvedThreadId = asString(meta.id) ?? asString(meta.session_id)
        if (!resolvedThreadId) return null
        threadId = resolvedThreadId
        cwd = asString(meta.cwd) ?? ''
        lastTimestamp = parseTimestamp(firstRecord.timestamp, 0)
        if (cwd) {
          if (
            options.acceptMeta &&
            !(await options.acceptMeta({ threadId, cwd, source, hidden }))
          ) {
            return null
          }
          metaAccepted = true
        }
        continue
      }

      if (!item.line.trim()) continue

      let parsed: unknown
      try {
        parsed = JSON.parse(item.line)
      } catch {
        if (item.partial) {
          partialLastLine = true
        } else {
          invalidLines += 1
        }
        continue
      }

      if (!isRecord(parsed)) {
        if (item.partial) {
          partialLastLine = true
        } else {
          invalidLines += 1
        }
        continue
      }

      const ts = parseTimestamp(parsed.timestamp, lastTimestamp)
      lastTimestamp = Math.max(lastTimestamp, ts)
      const payload = asRecord(parsed.payload)

      if (parsed.type === 'turn_context') {
        const turnCwd = asString(payload.cwd)
        if (!cwd && turnCwd) {
          cwd = turnCwd
          if (
            options.acceptMeta &&
            !(await options.acceptMeta({ threadId, cwd, source, hidden }))
          ) {
            return null
          }
          metaAccepted = true
        }
        const turnId = asString(payload.turn_id) ?? asString(payload.turnId)
        if (turnId) ensureTurn(ts, turnId, false)
        else if (!currentTurn || currentTurn.completed) ensureTurn(ts, null, false)
        continue
      }

      if (parsed.type === 'event_msg') {
        const eventType = asString(payload.type)
        if (!eventType) continue

        if (eventType === 'task_started' || eventType === 'turn_started') {
          const turnId = asString(payload.turn_id) ?? asString(payload.turnId)
          if (
            turnId &&
            currentTurn &&
            !currentTurn.completed &&
            (currentTurn.user !== null || currentTurn.content.length > 0) &&
            currentTurn.baseTurnId !== turnId
          ) {
            const started = createMutableTurn(turnId, ts, {
              explicitTurn: true,
              syntheticId: false,
            })
            allTurns.push(started)
            currentTurn = started
          } else {
            ensureTurn(ts, turnId, true)
          }
          continue
        }

        if (
          eventType === 'task_complete' ||
          eventType === 'turn_complete' ||
          eventType === 'turn_completed'
        ) {
          const turnId = asString(payload.turn_id) ?? asString(payload.turnId)
          let target = currentTurn
          if (turnId && (!target || target.baseTurnId !== turnId)) {
            for (let index = allTurns.length - 1; index >= 0; index -= 1) {
              if (allTurns[index]?.baseTurnId === turnId) {
                target = allTurns[index]!
                break
              }
            }
          }
          if (!target) continue
          const lastAgentMessage =
            asString(payload.last_agent_message) ?? asString(payload.lastAgentMessage)
          if (lastAgentMessage) {
            const lastBlock = target.content[target.content.length - 1]
            const alreadyPresent =
              target.assistantStep.emitted.includes(lastAgentMessage) ||
              (lastBlock?.type === 'text' && lastBlock.text === lastAgentMessage)
            if (!alreadyPresent) {
              target.content.push({ type: 'text', text: lastAgentMessage })
              target.assistantStep.emitted.push(lastAgentMessage)
            }
          }
          target.lastAt = Math.max(target.lastAt, ts)
          target.completed = true
          target.completedAt = Math.max(target.startedAt, ts)
          continue
        }

        if (eventType === 'user_message') {
          const userText =
            extractStudioUserText(asString(payload.message) ?? '') ??
            extractUserPartsText(payload.content)
          if (userText) recordUserMessage(userText, 'user_message', ts)
          continue
        }

        if (eventType === 'agent_message') {
          const message = asString(payload.message) ?? asString(payload.text)
          if (message) recordAssistantText(message, 'agent_message', ts)
          continue
        }

        if (eventType === 'item_completed') {
          const turnId = asString(payload.turn_id) ?? asString(payload.turnId)
          const completedItem = asRecord(payload.item)
          const normalizedType = normalizeCompletedItemType(completedItem.type)
          if (!normalizedType) continue

          if (normalizedType === 'userMessage') {
            const userText =
              extractUserPartsText(completedItem.content) ??
              extractStudioUserText(asString(completedItem.text) ?? '')
            if (userText) recordUserMessage(userText, 'item_completed', ts, turnId)
            continue
          }

          if (normalizedType === 'agentMessage') {
            const text = asString(completedItem.text) ?? extractAssistantText(completedItem.content)
            if (text) {
              recordAssistantText(text, 'item_completed', ts, asString(completedItem.id), turnId)
            }
            continue
          }

          const turn = ensureTurn(ts, turnId, Boolean(turnId))
          turn.lastAt = Math.max(turn.lastAt, ts)
          turn.hasToolItems = true
          syntheticToolCounter += 1
          const callId = asString(completedItem.id) ?? `tool-${syntheticToolCounter}`
          const rawToolName = asString(completedItem.tool)
          const toolName = rawToolName ? stripMcpPrefix(rawToolName) : normalizedType
          const toolInput = extractCompletedItemToolInput(normalizedType, completedItem)

          upsertToolUse(turn, callId, normalizedType, toolName, toolInput, true)

          const rawStatus = asString(completedItem.status)
          const status = rawStatus === 'declined' ? 'failed' : (rawStatus ?? 'completed')
          const rawOutput =
            completedItem.result ??
            completedItem.aggregatedOutput ??
            completedItem.aggregated_output ??
            completedItem.error
          if (status === 'completed' || status === 'failed' || rawOutput !== undefined) {
            upsertToolResult(
              turn,
              callId,
              formatRolloutToolOutput(rawOutput),
              status === 'failed',
              true,
            )
          }
        }
        continue
      }

      if (parsed.type === 'response_item') {
        const itemType = asString(payload.type)
        if (!itemType || itemType === 'reasoning') continue

        if (itemType === 'message') {
          const role = asString(payload.role)
          if (role === 'developer' || role === 'system') continue
          if (role === 'user') {
            const userText = extractUserPartsText(payload.content)
            if (userText) recordUserMessage(userText, 'response_item', ts)
            continue
          }
          if (role === 'assistant') {
            const text = extractAssistantText(payload.content)
            if (text) {
              recordAssistantText(text, 'response_item', ts, asString(payload.id))
            }
          }
          continue
        }

        if (itemType === 'function_call') {
          const turn = ensureTurn(ts, null, false)
          turn.lastAt = Math.max(turn.lastAt, ts)
          syntheticToolCounter += 1
          const callId =
            asString(payload.call_id) ?? asString(payload.id) ?? `call-${syntheticToolCounter}`
          const rawName = asString(payload.name) ?? 'function_call'
          const args = parseJsonArguments(payload.arguments)

          if (SHELL_TOOL_NAMES.has(rawName)) {
            upsertToolUse(
              turn,
              callId,
              'commandExecution',
              'commandExecution',
              normalizeCommandInput(args),
              false,
            )
          } else if (rawName === 'apply_patch') {
            const patchText =
              asString(args.input) ??
              asString(args.patch) ??
              (typeof payload.arguments === 'string' ? payload.arguments : '')
            upsertToolUse(
              turn,
              callId,
              'fileChange',
              'fileChange',
              parseApplyPatchInput(patchText),
              false,
            )
          } else if (rawName.startsWith('mcp__')) {
            upsertToolUse(turn, callId, 'mcpToolCall', stripMcpPrefix(rawName), args, false)
          } else {
            upsertToolUse(turn, callId, 'other', rawName, args, false)
          }
          continue
        }

        if (itemType === 'custom_tool_call') {
          const turn = ensureTurn(ts, null, false)
          turn.lastAt = Math.max(turn.lastAt, ts)
          syntheticToolCounter += 1
          const callId =
            asString(payload.call_id) ?? asString(payload.id) ?? `call-${syntheticToolCounter}`
          const rawName = asString(payload.name) ?? 'custom_tool_call'
          if (rawName === 'exec') turn.wrapperCallIds.add(callId)
          const rawInput = payload.input

          if (rawName === 'apply_patch') {
            const patchText =
              typeof rawInput === 'string' ? rawInput : formatRolloutToolOutput(rawInput)
            upsertToolUse(
              turn,
              callId,
              'fileChange',
              'fileChange',
              parseApplyPatchInput(patchText),
              false,
            )
          } else if (SHELL_TOOL_NAMES.has(rawName)) {
            const command =
              typeof rawInput === 'string' ? rawInput : formatRolloutToolOutput(rawInput)
            upsertToolUse(turn, callId, 'commandExecution', 'commandExecution', { command }, false)
          } else {
            const parsedInput = parseCustomToolInput(rawInput)
            upsertToolUse(turn, callId, 'other', stripMcpPrefix(rawName), parsedInput, false)
          }
          continue
        }

        if (itemType === 'local_shell_call') {
          const turn = ensureTurn(ts, null, false)
          turn.lastAt = Math.max(turn.lastAt, ts)
          syntheticToolCounter += 1
          const callId =
            asString(payload.call_id) ?? asString(payload.id) ?? `call-${syntheticToolCounter}`
          const action = asRecord(payload.action)
          upsertToolUse(
            turn,
            callId,
            'commandExecution',
            'commandExecution',
            normalizeCommandInput(action),
            false,
          )
          continue
        }

        if (itemType === 'function_call_output' || itemType === 'custom_tool_call_output') {
          const callId = asString(payload.call_id) ?? asString(payload.id)
          if (!callId) continue
          const turn = ensureTurn(ts, null, false)
          turn.lastAt = Math.max(turn.lastAt, ts)
          const trackedKind = turn.tools.get(callId)?.kind ?? 'other'
          const formatted = formatRolloutToolOutput(payload.output)
          const unwrapped = unwrapNativeToolOutput(formatted, trackedKind)
          const explicitError = payload.is_error === true || payload.status === 'failed'
          upsertToolResult(
            turn,
            callId,
            unwrapped.content,
            explicitError || unwrapped.isError,
            false,
          )
        }
      }
    }
  } finally {
    input.destroy()
    file.destroy()
  }

  if (!decided || !threadId || !cwd) return null
  if (
    !metaAccepted &&
    options.acceptMeta &&
    !(await options.acceptMeta({ threadId, cwd, source, hidden }))
  ) {
    return null
  }

  const firstPrompt = allTurns.find((turn) => turn.user?.text)?.user?.text
  const fallbackTitle =
    source === 'codex' && firstPrompt ? splitCodexDesktopPrompt(firstPrompt).request : undefined
  if (source === 'codex') foldUnpromptedReplies(allTurns)
  const turns: RolloutTurn[] = allTurns
    .filter((turn): turn is MutableTurn & { user: { text: string } } => Boolean(turn.user?.text))
    .map((turn) => ({
      turnId: turn.turnId,
      startedAt: turn.startedAt,
      user: source === 'codex' ? { text: cleanDesktopPrompt(turn.user.text) } : turn.user,
      content: visibleContent(turn),
      completedAt: turn.completed || source === 'codex' ? (turn.completedAt ?? turn.lastAt) : null,
      completed: turn.completed,
    }))

  return {
    threadId,
    source,
    fallbackTitle,
    createdAt,
    cwd,
    turns,
    invalidLines,
    partialLastLine,
  }
}
