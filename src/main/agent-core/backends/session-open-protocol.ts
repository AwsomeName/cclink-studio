import { z } from 'zod'
import {
  MAX_AGENT_OPEN_SESSION_PROMPT_CHARS,
  MAX_AGENT_OPEN_SESSION_TITLE_CHARS,
  normalizeAgentOpenSessionHarness,
  type AgentOpenSessionHarness,
} from '../../../shared/ipc/agent-session-open'

export interface ParsedNewSessionAction {
  title?: string
  prompt?: string
  send: boolean
  harness?: AgentOpenSessionHarness
}

const prefix = '[[CCLINK_NEW_SESSION:'
const completeLine = /^ {0,3}\[\[CCLINK_NEW_SESSION[:：](\{[^\r\n]*\})\]\][ \t]*\r?$/
const MAX_MARKER_LINE_CHARS = 36_000

export const NEW_SESSION_INSTRUCTION =
  '本会话由 CCLink Studio 托管。用户已要求新开会话时，请在最终回答的正文结束后独占一行附加 ' +
  '[[CCLINK_NEW_SESSION:{"title":"简短标题","prompt":"要带入新会话的完整开场上下文","send":true}]]' +
  '（必须是单行合法 JSON；若只要空白草稿或让用户先审阅，把 send 设为 false；若用户指定了特定 AI 可加 "harness":"codex|claude-code|antigravity|opencode|cursor-cli"，未指定则省略沿用当前 AI）。' +
  '不要说没有权限，也不要让用户手动点新建再复制粘贴；正文简短说明已为你打开新会话即可。'

// Matched verbatim when restoring remote message history. Keep older wording if ever revised.
const remoteNewSessionSuffix = '\n\n[Studio 新建会话提示] ' + NEW_SESSION_INSTRUCTION

const zhIntentPattern =
  /(?:新开|新建|另开|另起|另建|单开|单独开|单独建|重开|换个新|切到新|开个新|开一个新|起个新|起一个新|拆个新|拆一个新|建个新|建一个新)[^\n。！？!?]{0,12}(?:会话|窗口|对话|聊天|线程|话题|session|chat|thread|conversation)/iu
const zhDirectOpenPattern =
  /(?:帮我|给我|请|直接|顺手|再|来)?(?:开一个|开个|起一个|起个|建一个|建个)(?:独立|单独|新的|空白|新)?(?:的)?(?:会话|窗口|对话|聊天|线程|session|chat|thread)/iu
const enIntentPattern =
  /\b(?:open|start|create|spin\s+up)\s+(?:a\s+)?(?:new|separate|fresh)\s+(?:session|conversation|chat|thread|window)\b/i

/**
 * Only turns where the user explicitly asks to open/start a new session get the
 * remote new-session hint and permission to trigger Studio's session opener.
 * Normal turns have 0 extra prompt tokens and 0 prompt-injection surface.
 */
export function hasNewSessionIntent(message: string): boolean {
  const trimmed = message.trim()
  if (!trimmed || trimmed.startsWith('/')) return false
  return (
    zhIntentPattern.test(trimmed) ||
    zhDirectOpenPattern.test(trimmed) ||
    enIntentPattern.test(trimmed)
  )
}

export function withRemoteNewSessionHint(
  baseText: string,
  fits: (value: string) => boolean,
  originalUserMessage: string = baseText,
): { text: string; enabled: boolean } {
  if (!hasNewSessionIntent(originalUserMessage)) return { text: baseText, enabled: false }
  const extended = baseText + remoteNewSessionSuffix
  if (!fits(extended)) return { text: baseText, enabled: false }
  return { text: extended, enabled: true }
}

export function stripRemoteNewSessionHint(value: string): string {
  return value.endsWith(remoteNewSessionSuffix)
    ? value.slice(0, -remoteNewSessionSuffix.length)
    : value
}

const rawActionSchema = z.strictObject({
  title: z
    .string()
    .max(MAX_AGENT_OPEN_SESSION_TITLE_CHARS * 2)
    .optional(),
  prompt: z.string().max(MAX_AGENT_OPEN_SESSION_PROMPT_CHARS).optional(),
  send: z.boolean().optional(),
  harness: z.string().max(64).optional(),
})

export function parseNewSessionPayload(jsonText: string): ParsedNewSessionAction | undefined {
  if (jsonText.length > MAX_MARKER_LINE_CHARS) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return undefined
  }
  const checked = rawActionSchema.safeParse(parsed)
  if (!checked.success) return undefined
  const title = checked.data.title?.trim().slice(0, MAX_AGENT_OPEN_SESSION_TITLE_CHARS) || undefined
  const prompt = checked.data.prompt?.trim() ? checked.data.prompt : undefined
  const harness = normalizeAgentOpenSessionHarness(checked.data.harness)
  // Match local MCP studio_new_session default: non-empty prompt defaults to send=true unless explicitly false.
  const send = checked.data.send !== false && !!prompt
  return {
    ...(title ? { title } : {}),
    ...(prompt ? { prompt } : {}),
    send,
    ...(harness ? { harness } : {}),
  }
}

export function projectNewSessionText(
  value: string,
  complete = true,
): {
  text: string
  action?: ParsedNewSessionAction
} {
  const line = new NewSessionActionLine()
  const raw = line.push(value) + (complete ? line.finish() : '')
  const text = line.action ? raw.replace(/\r?\n[ \t]*$/, '') : raw
  return { text, ...(line.action ? { action: line.action } : {}) }
}

/**
 * Strips a trailing [[CCLINK_NEW_SESSION:{...}]] metadata line during streaming
 * and history projection, mirroring PromptSuggestionLine.
 */
export class NewSessionActionLine {
  private pending = ''
  private atStart = true
  action?: ParsedNewSessionAction

  push(delta: string): string {
    const text = this.pending + delta
    const end = text.trimEnd()
    let start = end.lastIndexOf('\n') + 1
    const line = end.slice(start).replace(/^ {1,3}/, '')
    const candidate =
      (start || this.atStart) &&
      text.length - start <= MAX_MARKER_LINE_CHARS &&
      (prefix.startsWith(line) || /^\[\[CCLINK_NEW_SESSION[:：]/.test(line))
    while (candidate && start > 1) {
      const previous = end.lastIndexOf('\n', start - 2) + 1
      if (!previous && !this.atStart) break
      if (
        text.length - previous > MAX_MARKER_LINE_CHARS ||
        !completeLine.test(end.slice(previous, start - 1))
      )
        break
      start = previous
    }
    const tail = candidate ? undefined : /(?:\r?\n {0,3}|\r)$/.exec(text)
    if (candidate || tail) {
      const split = tail ? tail.index : Math.max(0, start - (text[start - 2] === '\r' ? 2 : 1))
      this.pending = text.slice(split)
      if (split) this.atStart = false
      return text.slice(0, split)
    }
    this.pending = ''
    if (text) this.atStart = false
    return text
  }

  finish(): string {
    const pending = this.pending
    this.pending = ''
    const lines = pending.trim().split('\n')
    if (lines.length > 0 && lines.every((line) => completeLine.test(line))) {
      if (lines.length === 1) {
        const jsonText = completeLine.exec(lines[0])?.[1]
        if (jsonText) this.action = parseNewSessionPayload(jsonText)
      }
      return ''
    }
    return pending
  }
}
