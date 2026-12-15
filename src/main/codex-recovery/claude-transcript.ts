import { createReadStream } from 'node:fs'
import { basename } from 'node:path'
import type { RecoveryContentBlock } from '../../shared/codex-recovery'
import { transcriptLines } from '../usage/model-usage-import'
import type { ParseRolloutOptions, RolloutTranscript, RolloutTurn } from './rollout-transcript'

type Row = Record<string, unknown>
function object(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function blocks(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(object) : [{ type: 'text', text: string(value) }]
}
function text(value: unknown) {
  return blocks(value)
    .filter((b) => b.type === 'text')
    .map((b) => string(b.text))
    .join('\n')
}
function userPrompt(value: unknown) {
  const prompt = text(value)
    .replace(
      /<(task-notification|system-reminder|(?:local-)?command-[\w-]+)\b[^>]*>[\s\S]*?<\/\1>/gi,
      '',
    )
    .replace(/<\/?pasted_content\b[^>]*>/gi, '')
    .trim()
  // Images are not imported, but the reply still needs the question it belongs to.
  return prompt || (blocks(value).some((b) => b.type === 'image') ? '（图片）' : '')
}

/** Stands in for the question when a record begins with a compaction summary and then a reply. */
const COMPACTED_START = '（更早的对话已压缩，原记录中没有保留）'

/** Bookkeeping rows that can be large and never take part in the message chain. */
const IGNORED_ROW =
  /^\{"type":"(?:api-request[\w-]*|file-history-[\w-]+|data-flow-records|tools-used|queue-operation|last-prompt)"/

interface Link {
  parent: string
  /** The row before this one on the main line, used when `parent` is not in this file. */
  before: string
  at: number
  prompt: string
  messageId: string
  content: RecoveryContentBlock[]
}

function visibleBlocks(value: unknown, assistant: boolean): RecoveryContentBlock[] {
  const result: RecoveryContentBlock[] = []
  for (const b of blocks(value)) {
    if (assistant && b.type === 'text' && string(b.text))
      result.push({ type: 'text', text: string(b.text) })
    if (assistant && b.type === 'tool_use' && string(b.id)) {
      result.push({
        type: 'tool_use',
        id: string(b.id),
        name: string(b.name) || 'Claude 工具',
        input: object(b.input) ? b.input : {},
      })
    }
    if (!assistant && b.type === 'tool_result' && string(b.tool_use_id)) {
      result.push({
        type: 'tool_result',
        tool_use_id: string(b.tool_use_id),
        content: text(b.content),
        is_error: b.is_error === true,
      })
    }
  }
  return result
}

/**
 * Follows the last message back to the start, so abandoned branches stay out. Parallel tool calls
 * fork the chain: their results and sibling reply rows hang off it and are added back.
 */
function selectRows(links: ReadonlyMap<string, Link>, tip: string): [string, Link][] {
  const chain = new Set<string>()
  let uuid = tip
  while (uuid && !chain.has(uuid)) {
    const link = links.get(uuid)
    if (!link) break
    chain.add(uuid)
    // Compaction often points at a message this file never stored.
    uuid = link.parent && !links.has(link.parent) ? link.before : link.parent
  }

  const replies = new Set<string>()
  for (const id of chain) replies.add(links.get(id)!.messageId)
  replies.delete('')
  const tools = new Set<string>()
  for (const [id, link] of links) {
    if (!chain.has(id) && !replies.has(link.messageId)) continue
    for (const block of link.content) if (block.type === 'tool_use') tools.add(block.id)
  }

  const rows: [string, Link][] = []
  for (const [id, link] of links) {
    if (chain.has(id) || replies.has(link.messageId)) {
      rows.push([id, link])
      continue
    }
    const content = link.content.filter(
      (block) => block.type === 'tool_result' && tools.has(block.tool_use_id),
    )
    if (content.length > 0) rows.push([id, { ...link, prompt: '', content }])
  }
  return rows
}

function collectTurns(links: ReadonlyMap<string, Link>, tip: string): RolloutTurn[] {
  const turns: RolloutTurn[] = []
  const owners = new Map<string, RolloutTurn>()
  const tools = new Map<string, RolloutTurn>()
  const finished = new Set<string>()
  for (const [uuid, link] of selectRows(links, tip)) {
    if (link.prompt)
      turns.push({
        turnId: uuid,
        startedAt: link.at,
        user: { text: link.prompt },
        content: [],
        completed: false,
        completedAt: null,
      })
    if (turns.length === 0 && link.content.some((block) => block.type !== 'tool_result'))
      turns.push({
        turnId: uuid,
        startedAt: link.at,
        user: { text: COMPACTED_START },
        content: [],
        completed: false,
        completedAt: null,
      })
    const current = owners.get(link.messageId) ?? turns.at(-1)
    if (!current) continue
    if (link.messageId) owners.set(link.messageId, current)
    for (const block of link.content) {
      const target = block.type === 'tool_result' ? tools.get(block.tool_use_id) : current
      if (!target) continue
      if (block.type === 'tool_use') {
        if (tools.has(block.id)) continue
        tools.set(block.id, target)
      }
      if (block.type === 'tool_result') {
        if (finished.has(block.tool_use_id)) continue
        finished.add(block.tool_use_id)
      }
      target.content.push(block)
      target.completed = true
      target.completedAt = Math.max(target.completedAt ?? 0, link.at)
    }
  }
  return turns
}

export async function parseClaudeTranscript(
  file: string,
  options: ParseRolloutOptions = {},
): Promise<RolloutTranscript | null> {
  const links = new Map<string, Link>()
  // A forked session starts with rows copied from its parent, including the parent's session id.
  const threadId = basename(file, '.jsonl')
  let cwd = '',
    title = '',
    tip = '',
    previous = ''
  let invalidLines = 0,
    partialLastLine = false,
    hidden = false,
    createdAt = 0,
    lineNumber = 0
  const input = createReadStream(file, { highWaterMark: 1024 * 1024 })
  try {
    for await (const item of transcriptLines(input, 0, true)) {
      lineNumber++
      if (IGNORED_ROW.test(item.line)) continue
      let row: unknown
      try {
        row = JSON.parse(item.line)
      } catch {
        if (item.partial) partialLastLine = true
        else invalidLines++
        continue
      }
      if (!object(row)) continue
      if (row.type === 'custom-title') {
        title = string(row.customTitle).trim() || title
        continue
      }
      if (!cwd) {
        hidden ||= row.isSidechain === true || string(row.entrypoint).startsWith('sdk-')
        cwd = string(row.cwd)
        if (cwd) {
          if (
            options.acceptMeta &&
            !(await options.acceptMeta({ cwd, threadId, hidden, source: 'claude' }))
          )
            return null
          if (hidden) return null
        }
      }
      const assistant = row.type === 'assistant'
      const message = assistant || row.type === 'user'
      const uuid = string(row.uuid) || (message ? 'line-' + lineNumber : '')
      if (!uuid) continue
      const body = object(row.message) ? row.message : {}
      const visible =
        message &&
        !row.isMeta &&
        !row.isCompactSummary &&
        !row.isVisibleInTranscriptOnly &&
        !row.isSidechain
      const at =
        typeof row.timestamp === 'number' ? row.timestamp : Date.parse(string(row.timestamp))
      const timestamp = Number.isFinite(at) && at > 0 ? at : 0
      if (message) createdAt ||= timestamp
      links.set(uuid, {
        parent:
          string(row.parentUuid) ||
          string(row.logicalParentUuid) ||
          (row.parentUuid === null ? '' : previous),
        before: previous,
        at: timestamp,
        prompt: visible && !assistant ? userPrompt(body.content) : '',
        messageId: visible && assistant ? string(body.id) : '',
        content: visible ? visibleBlocks(body.content, assistant) : [],
      })
      if (row.isSidechain) continue
      previous = uuid
      if (message) tip = uuid
    }
  } finally {
    input.destroy()
  }
  if (!cwd) return null
  return {
    source: 'claude',
    threadId,
    cwd,
    title,
    createdAt,
    turns: collectTurns(links, tip),
    invalidLines,
    partialLastLine,
  }
}
