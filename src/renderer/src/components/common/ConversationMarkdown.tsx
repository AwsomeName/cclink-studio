import { DocumentTitle } from '../../features/agent-conversations/conversation-documents'
import { useCallback, type ReactNode } from 'react'
import { decodeFileLinkPath } from '@shared/remote-file-path'
import type Token from 'markdown-it/lib/token.mjs'
import {
  openHttpUrlInNewBrowserTab,
  normalizeHttpUrl,
} from '../../features/browser/browser-link-navigation'
import { copyMarkdownCode } from '../../features/markdown/copy-markdown-code'
import { renderMarkdownMath } from '../../features/markdown/markdown-math-render'
import { MessageImageCard } from './MessageImageCard'
import { IconClipboard } from './Icons'
import {
  conversationMarkdown,
  startsWithShellCommand,
  inlineCommands,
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
  const tokens = conversationMarkdown.parse(source, { fileLinks: !!onOpenFilePath })
  const effectiveBudget = partLinkBudget ?? { remaining: MAX_PART_LINKS_PER_MESSAGE }
  return (
    <div className="conversation-markdown">
      {renderTokens(tokens, {
        onOpenFilePath,
        // A linked image keeps its own target even when prose links are disabled inside the link.
        onOpenImagePath: onOpenFilePath,
        resolveLocalLink,
        commandContext,
        partLinkEnv: partLinkEnv && partLinkEnv.catalog.totalParts > 0 ? partLinkEnv : undefined,
        partLinkBudget: effectiveBudget,
        source,
        commands: commandContext ? inlineCommands(tokens) : undefined,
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
  return text.replace(/\s+/g, ' ').trim()
}

function collectTokenText(token: Token): string[] {
  if (token.type === 'image') return token.content ? [`图片：${token.content}`] : []
  if (token.children?.length) return token.children.flatMap((child) => collectTokenText(child))
  if (token.type === 'math_inline' || token.type === 'math_display') return [token.content]
  return token.content ? [token.content.replace(/[*~`]{2,}/g, ' ')] : []
}

interface ConversationMarkdownRenderOptions {
  inLink?: boolean
  onOpenImagePath?: (path: string) => void
  commands?: ReturnType<typeof inlineCommands>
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
          ? {
              ...options,
              inLink: true,
              onOpenFilePath: undefined,
              partLinkEnv: undefined,
              commands: undefined,
            }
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
    const href = normalizeHttpUrl(token.attrGet('href'))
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

// Only stand-alone paths with familiar file extensions. Paths with spaces use Markdown or inline code.
const documentReference =
  /《[^《》\n]{1,200}》|(?<![^\s，。、；：（(【「])(?:\.?\/)?[\p{L}\p{N}_-][\p{L}\p{N}_./-]*\.(?:md|markdown|txt|pdf|docx?|xlsx?|pptx?|csv|json|ya?ml|tsx?|jsx?|css|html|py|png|jpe?g|svg)(?=$|[\s，。、；：）)】」,.!?！？])/giu

function renderProse(
  text: string,
  key: number,
  options: ConversationMarkdownRenderOptions,
): ReactNode {
  const open = options.onOpenFilePath
  if (!open) return renderParts(text, key, options)
  const nodes: ReactNode[] = []
  let start = 0
  for (const match of text.matchAll(documentReference)) {
    const value = match[0]
    const index = match.index
    if (index > start) nodes.push(renderParts(text.slice(start, index), index, options))
    nodes.push(
      value.startsWith('《') ? (
        <DocumentTitle key={index} text={value} open={open} />
      ) : (
        <button
          key={index}
          type="button"
          className="conversation-markdown-file-link"
          title={'打开 ' + value}
          onClick={() => open(value)}
        >
          {value}
        </button>
      ),
    )
    start = index + value.length
  }
  if (!start) return renderParts(text, key, options)
  nodes.push(renderParts(text.slice(start), start, options))
  return nodes
}

function renderParts(
  text: string,
  key: number,
  options: ConversationMarkdownRenderOptions,
): ReactNode {
  if (!options.partLinkEnv || options.partLinkBudget.remaining <= 0) {
    return text
  }
  const segments = segmentTextWithPartLinks(
    text,
    options.partLinkEnv.catalog,
    options.partLinkEnv.rankingContext,
    options.partLinkBudget,
  )
  if (segments.length === 1 && segments[0].kind === 'text') {
    return text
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

function renderLeafToken(
  token: Token,
  key: number,
  options: ConversationMarkdownRenderOptions,
): ReactNode {
  switch (token.type) {
    case 'math_pending':
      return (
        <span key={key} style={{ whiteSpace: 'pre-wrap' }}>
          {token.content}
        </span>
      )
    case 'math_inline':
    case 'math_display':
      return (
        <ConversationMath
          key={key}
          source={token.content}
          display={token.type === 'math_display'}
          inLink={options.inLink}
        />
      )
    case 'text': {
      return renderProse(token.content, key, options)
    }
    case 'softbreak':
    case 'hardbreak':
      return <br key={key} />
    case 'code_inline': {
      const filePath = normalizeConversationMarkdownFilePath(token.content, 'inline')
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
      const location = options.commands?.get(token)
      if (location && options.commandContext)
        return (
          <span className="conversation-inline-command" key={key}>
            <code>{token.content}</code>
            <ConversationCodeRunButton context={options.commandContext} {...location} />
          </span>
        )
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
          onOpenFilePath={options.onOpenImagePath}
        />
      )
    case 'html_block':
    case 'html_inline':
      return token.content
    default:
      return token.content || null
  }
}

function ConversationMath({
  source,
  display,
  inLink,
}: {
  source: string
  display: boolean
  inLink?: boolean
}): React.ReactElement {
  // SSR and the first paint show escaped TeX. React detaches the ref on source
  // changes, so a late import cannot replace a newer streamed formula.
  const mount = useCallback(
    (host: HTMLSpanElement | null) => {
      if (!host) return
      let active = true
      void renderMarkdownMath(source, display).then((result) => {
        if (active) host.replaceChildren(result)
      })
      return () => {
        active = false
      }
    },
    [source, display],
  )

  return (
    <span className={display ? 'conversation-math-display' : 'conversation-math-inline'}>
      <span className="conversation-math-content" ref={mount}>
        {source}
      </span>
      {display && !inLink && (
        <button
          type="button"
          className="conversation-markdown-code-copy"
          onClick={() => void copyMarkdownCode(source, '公式源码已复制')}
          title="复制源码"
          aria-label="复制源码"
        >
          <IconClipboard size={12} />
          <span>复制源码</span>
        </button>
      )}
    </span>
  )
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

  return (
    <div className="conversation-markdown-code-block">
      <div className="conversation-markdown-code-actions">
        {runButton}
        <button
          type="button"
          className="conversation-markdown-code-copy"
          onClick={() => void copyMarkdownCode(code)}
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

export { normalizeHttpUrl as normalizeConversationHttpUrl }

export function normalizeConversationMarkdownFilePath(
  value: string | null,
  source: 'href' | 'inline' = 'href',
): string | null {
  if (!value) return null
  const path = source === 'href' ? decodeFileLinkPath(value) : value.trim()
  if (!path || !/\.[a-z0-9_+-]{1,18}$/iu.test(path) || /[\u0000-\u001f\u007f<>]/u.test(path))
    return null
  if (source === 'inline' && (/^v?\d+(?:\.\d+)+$/iu.test(path) || startsWithShellCommand(path)))
    return null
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
