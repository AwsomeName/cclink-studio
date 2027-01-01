import type { AgentConversationState } from '../agent-conversations/conversation-state'
import MarkdownIt from 'markdown-it'
import parseBackticks from 'markdown-it/lib/rules_inline/backticks.mjs'
import type Token from 'markdown-it/lib/token.mjs'
import { markdownItMath } from '../markdown/markdown-it-math'

export const conversationMarkdown = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
}).use(markdownItMath)
// Markdown normalizes newlines inside backticks to spaces. Verify the original span
// at its own parser offset, even if another span has the same displayed command.
const literalSpans = new WeakSet<Token>()
conversationMarkdown.inline.ruler.at('backticks', (state, silent) => {
  const start = state.pos
  const matched = parseBackticks(state, silent)
  if (matched && !silent) {
    const token = state.tokens.at(-1)
    if (
      token?.type === 'code_inline' &&
      state.src.slice(start, state.pos) === token.markup + token.content + token.markup
    )
      literalSpans.add(token)
  }
  return matched
})

// Bare README.md is a domain to linkify. Rejoin it with the surrounding prose
// before resolving titles such as 《README.md》. Keep explicit web links intact.
conversationMarkdown.core.ruler.before('text_join', 'conversation_files', (state) => {
  if (!state.env.fileLinks) return
  for (const block of state.tokens) {
    const children = block.children
    if (!children) continue
    for (let i = 0; i + 2 < children.length; i++) {
      const open = children[i]
      if (open.type !== 'link_open' || open.markup !== 'linkify') continue
      const text = children[i + 1]
      const close = children[i + 2]
      if (
        close.type !== 'link_close' ||
        !/^[\p{L}\p{N}_.-]+\.md$/iu.test(text.content) ||
        /^www\./iu.test(text.content)
      )
        continue
      open.type = close.type = 'text'
      open.nesting = close.nesting = 0
    }
  }
})

const SHELL_LANGUAGES = new Set(['sh', 'bash', 'zsh', 'shell'])
const UNLABELLED_COMMAND =
  /^(?:sudo|git|pnpm|npm|yarn|bun|ls|pwd|cat|echo|printf|cd|mkdir|cp|mv|rm|curl|wget|brew|python3?|node|ssh|xcodebuild|read)\b/u

export function startsWithShellCommand(text: string): boolean {
  const command = UNLABELLED_COMMAND.exec(text)?.[0]
  return !!command && /\s/u.test(text.charAt(command.length))
}

export function runnableCodeBlock(token: Token, source: string): boolean {
  if (token.type !== 'fence' && token.type !== 'code_block') return false
  const code = token.content.trim()
  if (!code || code.length > 4000 || /[\x00-\x08\x0b-\x1f\x7f\ufffd]/u.test(token.content))
    return false
  const language = token.info.trim().split(/\s+/u)[0].toLowerCase()
  if (language ? !SHELL_LANGUAGES.has(language) : !UNLABELLED_COMMAND.test(code)) return false
  if (token.type === 'fence') {
    // markdown-it 也渲染未闭合 fence；中断生成的半条命令不能执行。
    const end = token.map?.[1]
    const lastLine = end ? source.split('\n')[end - 1]?.trim() : ''
    if (
      !lastLine ||
      !new RegExp(`^${token.markup[0]}{${token.markup.length},}\\s*$`).test(lastLine)
    )
      return false
  }
  return true
}

export function supportsConversationCommands(conversation?: AgentConversationState): boolean {
  return (
    !!conversation &&
    !conversation.archivedAt &&
    conversation.runtime.location === 'local' &&
    conversation.runtime.workspaceRef?.kind === 'local' &&
    ['codex', 'claude-code', 'claude-local'].includes(
      conversation.runtimeBinding?.kind ?? 'claude-code',
    )
  )
}

function isInlineCommand(code: string): boolean {
  return (
    code.length <= 4000 &&
    (/^(?:pwd|ls)$/u.test(code) ||
      (startsWithShellCommand(code) && /^[a-z0-9]+(?: +[\w@./:+,=-]+)+$/iu.test(code)))
  )
}

// Use the same token coordinates for display and dispatch, including repeated spans on one line.
export function inlineCommands(tokens: Token[]) {
  const commands = new Map<Token, { line: number; inlineIndex: number }>()
  let inlineIndex = 0
  for (const parent of tokens) {
    if (parent.type !== 'inline' || !parent.map) continue
    let linked = false
    for (const child of parent.children ?? []) {
      if (child.type === 'link_open') linked = true
      if (child.type === 'link_close') linked = false
      if (child.type !== 'code_inline') continue
      const index = inlineIndex++
      if (!linked && isInlineCommand(child.content) && literalSpans.has(child)) {
        commands.set(child, { line: parent.map[0], inlineIndex: index })
      }
    }
  }
  return commands
}

export function findCommandCodeBlock(
  source: string,
  line: number,
  inlineIndex?: number,
): string | null {
  const tokens = conversationMarkdown.parse(source, {})
  if (inlineIndex !== undefined) {
    for (const [token, location] of inlineCommands(tokens)) {
      if (location.line === line && location.inlineIndex === inlineIndex) return token.content
    }
    return null
  }
  const token = tokens.find((item) => item.map?.[0] === line && runnableCodeBlock(item, source))
  return token?.content.trim() ?? null
}

/** 只决定是否展示终端，不推断进程状态或命令成功。 */
export function terminalInteractionPrompt(output: string): string | null {
  const clean = output
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/gu, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '')
  const tail =
    clean
      .split(/[\r\n]/u)
      .at(-1)
      ?.trim() ?? ''
  if (
    /(?:password|passphrase|密码|口令)[^\r\n]*[:：?？]\s*$/iu.test(tail) ||
    /(?:\[[yYnN/]+\]|\([yYnN/]+\)|\(yes\/no(?:\/[^)]*)?\))\s*[:?？]?\s*$/u.test(tail) ||
    /(?:press|hit)\s+(?:enter|return|any key)|按.*(?:回车|任意键)|(?:enter|input|请输入|输入).{0,100}[:：?？]\s*$/iu.test(
      tail,
    ) ||
    /^\?\s+.{1,200}/u.test(tail)
  )
    return tail
  return null
}
