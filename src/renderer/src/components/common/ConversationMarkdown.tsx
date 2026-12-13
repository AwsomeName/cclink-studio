import type { ReactNode } from 'react'
import type Token from 'markdown-it/lib/token.mjs'
import { openHttpUrlInNewBrowserTab } from '../../features/browser/browser-link-navigation'
import { copyTextToClipboard } from '../../utils/clipboard'
import { MessageImageCard } from './MessageImageCard'
import { IconClipboard } from './Icons'
import { useToastStore } from './Toast'
import {
  conversationMarkdown,
  runnableCodeBlock,
} from '../../features/terminal/conversation-command'
import {
  ConversationCodeRunButton,
  type ConversationCodeCommandContext,
} from '../../features/terminal/conversation-code-run-button'
import { AltiumPartLink } from '../../features/altium/AltiumPartLink'
import type { ConversationAltiumPartEnv } from '../../features/altium/altium-part-index'
import {
  MAX_PART_LINKS_PER_MESSAGE,
  matchInlineCodePart,
  segmentTextWithPartLinks,
} from '../../features/altium/altium-part-matcher'

const containerTags = new Map<string, keyof React.JSX.IntrinsicElements>([
  ['paragraph_open', 'p'],
  ['heading_open', 'h2'],
  ['blockquote_open', 'blockquote'],
  ['bullet_list_open', 'ul'],
  ['ordered_list_open', 'ol'],
  ['list_item_open', 'li'],
  ['table_open', 'table'],
  ['thead_open', 'thead'],
  ['tbody_open', 'tbody'],
  ['tr_open', 'tr'],
  ['th_open', 'th'],
  ['td_open', 'td'],
  ['strong_open', 'strong'],
  ['em_open', 'em'],
  ['s_open', 'del'],
])

export function ConversationMarkdown({
  source,
  workspaceKey,
  resolveLocalLink,
  onOpenFilePath,
  commandContext,
  partLinkEnv,
  partLinkBudget,
}: {
  source: string
  workspaceKey?: string | null
  resolveLocalLink?: (href: string) => (() => void) | undefined
  onOpenFilePath?: (path: string) => void
  commandContext?: ConversationCodeCommandContext
  partLinkEnv?: ConversationAltiumPartEnv
  /** Shared per-message link budget when a single assistant message spans multiple text blocks. */
  partLinkBudget?: { remaining: number }
}): React.ReactElement {
  const tokens = conversationMarkdown.parse(source, {})
  const effectiveBudget = partLinkBudget ?? { remaining: MAX_PART_LINKS_PER_MESSAGE }
  return (
    <div className="conversation-markdown">
      {renderTokens(tokens, {
        onOpenFilePath,
        resolveLocalLink,
        commandContext,
        partLinkEnv: partLinkEnv && partLinkEnv.catalog.totalParts > 0 ? partLinkEnv : undefined,
        partLinkBudget: effectiveBudget,
        source,
        workspaceKey,
      })}
    </div>
  )
}

/** 预览只显示几十个字；只解析开头，避免流式思考每来一个 token 就把全文重新解析一遍。 */
const MARKDOWN_PREVIEW_SOURCE_CHARS = 1_000

export function markdownPreviewText(source: string): string {
  const tokens = conversationMarkdown.parseInline(
    source.slice(0, MARKDOWN_PREVIEW_SOURCE_CHARS),
    {},
  )
  const text = tokens.flatMap((token) => collectTokenText(token)).join(' ')
  return text
    .replace(/[*~`]{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function collectTokenText(token: Token): string[] {
  if (token.type === 'image') return token.content ? [`图片：${token.content}`] : []
  if (token.children?.length) return token.children.flatMap((child) => collectTokenText(child))
  return token.content ? [token.content] : []
}

interface ConversationMarkdownRenderOptions {
  resolveLocalLink?: (href: string) => (() => void) | undefined
  onOpenFilePath?: (path: string) => void
  commandContext?: ConversationCodeCommandContext
  partLinkEnv?: ConversationAltiumPartEnv
  partLinkBudget: { remaining: number }
  source: string
  workspaceKey?: string | null
}

function renderTokens(tokens: Token[], options: ConversationMarkdownRenderOptions): ReactNode[] {
  const nodes: ReactNode[] = []

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]

    if (token.type === 'inline') {
      nodes.push(...renderTokens(token.children ?? [], options))
      continue
    }

    if (token.nesting === 1) {
      const closeIndex = findMatchingClose(tokens, index)
      const childOptions =
        token.type === 'link_open'
          ? { ...options, onOpenFilePath: undefined, partLinkEnv: undefined }
          : options
      const nested = tokens.slice(index + 1, closeIndex)
      if (token.type === 'link_open' && nested.some((child) => child.type === 'image')) {
        nodes.push(
          <span key={index}>
            {renderTokens(nested, childOptions)}
            {renderContainerToken(token, ['打开链接'], index, options)}
          </span>,
        )
        index = closeIndex
        continue
      }
      const children = renderTokens(nested, childOptions)
      nodes.push(renderContainerToken(token, children, index, options))
      index = closeIndex
      continue
    }

    if (token.nesting === -1) continue
    nodes.push(renderLeafToken(token, index, options))
  }

  return nodes
}

function findMatchingClose(tokens: Token[], openIndex: number): number {
  let depth = 0
  for (let index = openIndex; index < tokens.length; index += 1) {
    depth += tokens[index].nesting
    if (depth === 0) return index
  }
  return tokens.length - 1
}

function renderContainerToken(
  token: Token,
  children: ReactNode[],
  key: number,
  options: ConversationMarkdownRenderOptions,
): ReactNode {
  if (token.type === 'link_open') {
    const href = normalizeConversationHttpUrl(token.attrGet('href'))
    if (!href) {
      const openLocal = options.resolveLocalLink?.(token.attrGet('href') ?? '')
      if (openLocal)
        return (
          <button
            key={key}
            type="button"
            className="conversation-markdown-file-link"
            onClick={openLocal}
          >
            {children}
          </button>
        )
      const filePath = normalizeConversationMarkdownFilePath(token.attrGet('href'))
      if (!filePath || !options.onOpenFilePath) return <span key={key}>{children}</span>
      return (
        <button
          key={key}
          type="button"
          className="conversation-markdown-file-link"
          title={`打开 ${filePath}`}
          onClick={() => options.onOpenFilePath?.(filePath)}
        >
          {children}
        </button>
      )
    }
    return (
      <a
        key={key}
        href={href}
        title={token.attrGet('title') ?? undefined}
        onClick={(event) => {
          event.preventDefault()
          void openHttpUrlInNewBrowserTab({
            url: href,
            title: linkTitle(children),
          })
        }}
      >
        {children}
      </a>
    )
  }

  const tag =
    token.type === 'heading_open' ? safeHeadingTag(token.tag) : containerTags.get(token.type)
  if (!tag) return <span key={key}>{children}</span>

  if (token.type === 'table_open') {
    return (
      <div className="conversation-markdown-table" key={key}>
        <table>{children}</table>
      </div>
    )
  }

  if (token.type === 'ordered_list_open') {
    const start = Number(token.attrGet('start'))
    return (
      <ol key={key} start={Number.isFinite(start) && start > 1 ? start : undefined}>
        {children}
      </ol>
    )
  }

  const Tag = tag
  return <Tag key={key}>{children}</Tag>
}

function renderLeafToken(
  token: Token,
  key: number,
  options: ConversationMarkdownRenderOptions,
): ReactNode {
  switch (token.type) {
    case 'text': {
      if (!options.partLinkEnv || options.partLinkBudget.remaining <= 0) {
        return token.content
      }
      const segments = segmentTextWithPartLinks(
        token.content,
        options.partLinkEnv.catalog,
        options.partLinkEnv.rankingContext,
        options.partLinkBudget,
      )
      if (segments.length === 1 && segments[0].kind === 'text') {
        return token.content
      }
      return segments.map((segment, segIndex) =>
        segment.kind === 'text' ? (
          segment.text
        ) : (
          <AltiumPartLink
            key={`${key}-${segIndex}-${segment.match.normalizedKey}`}
            text={segment.text}
            match={segment.match}
          />
        ),
      )
    }
    case 'softbreak':
    case 'hardbreak':
      return <br key={key} />
    case 'code_inline': {
      const filePath = normalizeConversationMarkdownFilePath(token.content)
      if (filePath && options.onOpenFilePath) {
        return (
          <button
            key={key}
            type="button"
            className="conversation-markdown-file-link"
            title={`打开 ${filePath}`}
            onClick={() => options.onOpenFilePath?.(filePath)}
          >
            <code>{token.content}</code>
          </button>
        )
      }
      if (options.partLinkEnv && options.partLinkBudget.remaining > 0) {
        const match = matchInlineCodePart(
          token.content,
          options.partLinkEnv.catalog,
          options.partLinkEnv.rankingContext,
        )
        if (match) {
          options.partLinkBudget.remaining--
          return <AltiumPartLink key={key} text={token.content} match={match} isInlineCode />
        }
      }
      return <code key={key}>{token.content}</code>
    }
    case 'fence':
    case 'code_block': {
      const language = token.info.trim().split(/\s+/, 1)[0]
      return (
        <ConversationCodeBlock
          key={key}
          code={token.content}
          language={language}
          runButton={
            options.commandContext && runnableCodeBlock(token, options.source) ? (
              <ConversationCodeRunButton context={options.commandContext} line={token.map![0]} />
            ) : undefined
          }
        />
      )
    }
    case 'hr':
      return <hr key={key} />
    case 'image':
      return (
        <MessageImageCard
          key={key}
          src={token.attrGet('src') ?? ''}
          title={token.content.trim() || token.attrGet('title')?.trim() || ''}
          workspaceKey={options.workspaceKey}
        />
      )
    case 'html_block':
    case 'html_inline':
      return token.content
    default:
      return token.content || null
  }
}

function ConversationCodeBlock({
  code,
  language,
  runButton,
}: {
  code: string
  language: string
  runButton?: ReactNode
}): React.ReactElement {
  const copyLabel = language ? `复制 ${language} 代码块` : '复制代码块'

  const handleCopy = async (): Promise<void> => {
    try {
      await copyTextToClipboard(code)
      useToastStore.getState().show('代码块已复制', 'success')
    } catch (error) {
      useToastStore.getState().show(`复制失败: ${String(error)}`, 'error')
    }
  }

  return (
    <div className="conversation-markdown-code-block">
      <div className="conversation-markdown-code-actions">
        {runButton}
        <button
          type="button"
          className="conversation-markdown-code-copy"
          onClick={() => void handleCopy()}
          title={copyLabel}
          aria-label={copyLabel}
        >
          <IconClipboard size={12} />
          <span>复制</span>
        </button>
      </div>
      <pre>
        <code className={language ? `language-${safeCssName(language)}` : undefined}>{code}</code>
      </pre>
    </div>
  )
}

export function normalizeConversationHttpUrl(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

export function normalizeConversationMarkdownFilePath(value: string | null): string | null {
  let path = value?.trim()
  if (!path || path.includes('\0') || /[\r\n]/u.test(path)) return null
  if (path.includes('%')) {
    try {
      path = decodeURI(path)
    } catch {
      return null
    }
  }
  if (!/\.(?:md|markdown)$/iu.test(path)) return null
  if (/^[a-z][a-z\d+.-]*:/iu.test(path) && !/^[a-z]:[\\/]/iu.test(path)) return null
  return path
}

function safeHeadingTag(tag: string): 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' {
  return /^h[1-6]$/.test(tag) ? (tag as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6') : 'h2'
}

function safeCssName(value: string): string {
  return value.replace(/[^a-z0-9_-]/gi, '').slice(0, 40)
}

function linkTitle(children: ReactNode[]): string {
  const title = children
    .filter((child): child is string => typeof child === 'string')
    .join('')
    .trim()
  return title.slice(0, 40) || '链接'
}
