import * as React from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ConversationMarkdown,
  markdownPreviewText,
  normalizeConversationMarkdownFilePath,
  normalizeConversationHttpUrl,
} from './ConversationMarkdown'
import {
  ConversationDocuments,
  documentsForReply,
} from '../../features/agent-conversations/conversation-documents'
import { buildDrawingPartCatalog } from '../../features/altium/altium-part-matcher'

beforeAll(() => {
  vi.stubGlobal('React', React)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('ConversationMarkdown', () => {
  it('Agent 消息链接必须通过统一路由打开普通 Browser Tab', () => {
    const source = readFileSync(new URL('./ConversationMarkdown.tsx', import.meta.url), 'utf8')
    expect(source).toContain('openHttpUrlInNewBrowserTab')
    expect(source).not.toContain('useTabStore.getState().openTab')
  })

  it('renders common Markdown structures as semantic React elements', () => {
    const html = renderToStaticMarkup(
      <ConversationMarkdown
        source={
          '## 结论\n\n这是 **重点** 和 `code`。\n\n- 第一项\n- 第二项\n\n```ts\nconst ok = true\n```'
        }
      />,
    )

    expect(html).toContain('<h2>结论</h2>')
    expect(html).toContain('<strong>重点</strong>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<pre><code class="language-ts">const ok = true')
    expect(html).toContain('class="conversation-markdown-code-copy"')
    expect(html).toContain('aria-label="复制 ts 代码块"')
    expect(html).not.toContain('```')
  })

  it('adds a dedicated copy action only to block code', () => {
    const html = renderToStaticMarkup(
      <ConversationMarkdown source={'行内 `code`\n\n    block command'} />,
    )

    expect(html.match(/conversation-markdown-code-copy/g)).toHaveLength(1)
    expect(html).toContain('aria-label="复制代码块"')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<pre><code>block command')
  })

  it('makes Markdown file paths clickable only when a file opener is available', () => {
    const html = renderToStaticMarkup(
      <ConversationMarkdown
        source={'`docs/design/需求描述.md` 和 [交付物](docs/delivery.markdown) 以及 `pnpm test`'}
        onOpenFilePath={() => undefined}
      />,
    )

    expect(html.match(/conversation-markdown-file-link/g)).toHaveLength(2)
    expect(html).toContain('<code>docs/design/需求描述.md</code>')
    expect(html).toContain('title="打开 docs/delivery.markdown"')
    expect(html).toContain('<code>pnpm test</code>')
  })

  it('keeps raw HTML inert and never loads Markdown images', () => {
    const html = renderToStaticMarkup(
      <ConversationMarkdown
        source={
          '<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n![远程图](https://example.com/a.png)'
        }
      />,
    )

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;')
    expect(html).toContain('图片：远程图')
  })

  it('renders incomplete streaming fences without throwing', () => {
    const html = renderToStaticMarkup(
      <ConversationMarkdown source={'```sh\necho still-streaming'} />,
    )

    expect(html).toContain('<pre><code class="language-sh">echo still-streaming')
  })

  it('only accepts HTTP and HTTPS links', () => {
    expect(normalizeConversationHttpUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(normalizeConversationHttpUrl('http://example.com')).toBe('http://example.com/')
    expect(normalizeConversationHttpUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeConversationHttpUrl('file:///etc/passwd')).toBeNull()
    expect(normalizeConversationHttpUrl('/relative')).toBeNull()
  })

  it('recognizes only bounded Markdown file path candidates', () => {
    expect(normalizeConversationMarkdownFilePath(' docs/readme.md ')).toBe('docs/readme.md')
    expect(normalizeConversationMarkdownFilePath('docs/readme.markdown')).toBe(
      'docs/readme.markdown',
    )
    expect(normalizeConversationMarkdownFilePath('C:\\project\\readme.md')).toBe(
      'C:\\project\\readme.md',
    )
    expect(normalizeConversationMarkdownFilePath('docs/%E9%9C%80%E6%B1%82.md')).toBe('docs/需求.md')
    expect(normalizeConversationMarkdownFilePath('pnpm test')).toBeNull()
    expect(normalizeConversationMarkdownFilePath('https://example.com/readme.md')).toBeNull()
  })

  it('removes Markdown punctuation from collapsed thinking previews', () => {
    expect(markdownPreviewText('**结论**：使用 `npm pack`。')).toBe('结论 ：使用 npm pack 。')
    expect(markdownPreviewText('**第一步****第二步**')).toBe('第一步 第二步')
  })

  it('只解析开头生成思考预览，长思考的耗时不随全文增长', () => {
    const long = `开头结论。${'继续推理 https://example.com/x '.repeat(20_000)}`
    expect(markdownPreviewText(long).startsWith('开头结论。')).toBe(true)
    expect(markdownPreviewText(long).length).toBeLessThanOrEqual(1_000)
    const started = performance.now()
    for (let i = 0; i < 50; i += 1) markdownPreviewText(long)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('renders grounded Altium part links in prose, tables, and single-part inline code while skipping code blocks, existing links, and pins', () => {
    const catalog = buildDrawingPartCatalog([
      {
        source: {
          path: '/ws/power_audio.SchDoc',
          fileName: 'power_audio.SchDoc',
          documentKind: 'schematic',
          isOpenTab: true,
          isDirectlyMountedFile: false,
        },
        parts: [
          { designator: 'U6', comment: 'EA3059C', side: 'unknown' },
          { designator: 'LW2', comment: '1.5uH', side: 'unknown' },
          { designator: 'R35', comment: '430K', side: 'unknown' },
          { designator: 'FB1', comment: '600R', side: 'unknown' },
        ],
        pinNames: ['LX1', 'FB1', 'EN1', 'VIN3', 'GND1'],
      },
      {
        source: {
          path: '/ws/LCD.PcbDoc',
          fileName: 'LCD.PcbDoc',
          documentKind: 'pcb',
          isOpenTab: false,
          isDirectlyMountedFile: true,
        },
        parts: [{ designator: 'U6', comment: 'EA3059C', footprint: 'QFN24', side: 'top' }],
      },
    ])

    const md = [
      '电源芯片 U6 与标注 `PMIC_10W`、行内代码位号 `R35`、公式 `0.6*(R35/R36+1)`，以及 [手册 U6](https://example.com/u6)。',
      '',
      '| 通道 | 电感 | 输出 |',
      '| --- | --- | --- |',
      '| 第一路：LX1、FB1 | 右下 LW2 | 3.3V |',
      '',
      '```txt',
      'U6 LW2 R35 should never become links inside fenced code blocks',
      '```',
    ].join('\n')

    const html = renderToStaticMarkup(
      <ConversationMarkdown source={md} partLinkEnv={{ catalog, rankingContext: {} }} />,
    )

    const partMatches = [...html.matchAll(/data-part-designator="([^"]+)"/g)].map((m) => m[1])
    // Only prose U6, inline-code `R35`, and table cell LW2 become part links!
    expect(partMatches).toEqual(['U6', 'R35', 'LW2'])
    // U6 exists in both SchDoc and PcbDoc -> multi-candidate chevron button rendered
    expect(html).toContain('data-part-multi="U6"')
    // Inline code `R35` keeps its <code> tag inside the link, while `PMIC_10W` stays plain <code>
    expect(html).toContain('<code>R35</code></button>')
    expect(html).toContain('<code>PMIC_10W</code>')
    // No nested button inside <a href="https://example.com/u6">
    expect(html).toContain('<a href="https://example.com/u6">手册 U6</a>')
  })
})

it('resolves encoded file names in Markdown links but keeps literal inline file paths intact', () => {
  const html = renderToStaticMarkup(
    <ConversationMarkdown
      source={'[demo](docs/a%23b%20c.html?view=1#intro) 和 `docs/a%20b.html`'}
      onOpenFilePath={() => undefined}
    />,
  )
  expect(html).toContain('title="打开 docs/a#b c.html"')
  expect(html).toContain('title="打开 docs/a%20b.html"')
})
it('keeps a version number, a command and encoded controls out of conversation file links', () => {
  const html = renderToStaticMarkup(
    <ConversationMarkdown
      source={['v0.3.17', 'pnpm exec vitest run foo.test.ts'].map((x) => '`' + x + '`').join(' ')}
      onOpenFilePath={() => undefined}
    />,
  )
  expect(html).not.toContain('conversation-markdown-file-link')
  expect(normalizeConversationMarkdownFilePath('docs/item%00.md')).toBeNull()
})

it('links exact successful document references and paths while preserving explicit web links', () => {
  const docs = documentsForReply({
    id: 'answer',
    role: 'assistant',
    timestamp: 1,
    rawText: '',
    content: [
      {
        type: 'tool_use',
        id: 'a',
        name: 'editor_write',
        input: { filePath: 'docs/方案 1B.md', content: '# 推进计划' },
      },
      { type: 'tool_result', tool_use_id: 'a', content: 'ok' },
      { type: 'tool_use', id: 'b', name: 'Write', input: { file_path: 'other/方案 1B.md' } },
      { type: 'tool_result', tool_use_id: 'b', content: 'failed', is_error: true },
      {
        type: 'tool_use',
        id: 'c',
        name: 'fileChange',
        input: { changes: [{ path: 'old/推进计划.md' }] },
      },
      { type: 'tool_result', tool_use_id: 'c', content: 'ok' },
    ],
  })
  const html = renderToStaticMarkup(
    <ConversationDocuments.Provider value={docs}>
      <ConversationMarkdown
        source={
          '**《方案 1B》** 《推进计划》 《未知》 docs/report.md README.md [网页](https://example.org/file.md)'
        }
        onOpenFilePath={() => {}}
      />
    </ConversationDocuments.Provider>,
  )
  expect(html).toContain('title="打开 docs/方案 1B.md"')
  expect(html).toContain('title="选择同名文档"')
  expect(html).not.toContain('other/方案')
  expect(html).not.toContain('>《未知》</button>')
  expect(html).toContain('title="打开 docs/report.md"')
  expect(html).toContain('title="打开 README.md"')
  expect(html).toContain('href="https://example.org/file.md"')
})

it('keeps a standalone Markdown file clickable when it ends a paragraph', () => {
  const html = renderToStaticMarkup(
    <ConversationMarkdown source="alias.md" onOpenFilePath={() => {}} />,
  )
  expect(html).toContain('title="打开 alias.md"')
})

it('resolves a filename inside a title against this turn, not the workspace root', () => {
  const html = renderToStaticMarkup(
    <ConversationDocuments.Provider value={new Map([['README.md', ['docs/README.md']]])}>
      <ConversationMarkdown source="打开《README.md》" onOpenFilePath={() => {}} />
    </ConversationDocuments.Provider>,
  )
  expect(html).toContain('title="打开 docs/README.md"')
  expect(html).not.toContain('title="打开 README.md"')
})

it('offers inline commands only in actionable message contexts, outside links', () => {
  const source = '\x60pwd\x60 [\x60ls\x60](https://example.org) \x60npm publish\x60 \x60npm\x60'
  const html = renderToStaticMarkup(
    <ConversationMarkdown
      source={source}
      commandContext={{
        conversationId: 'c',
        messageId: 'm',
        contentIndex: 0,
        workspaceKey: '/a',
        isStreaming: false,
      }}
    />,
  )
  expect(html.match(/data-code-command=/g)).toHaveLength(2)
  expect(renderToStaticMarkup(<ConversationMarkdown source={source} />)).not.toContain(
    'data-code-command',
  )
})

describe('conversation math without a DOM', () => {
  it('preserves TeX as escaped text across headings, lists, quotes, paragraphs and tables', () => {
    const source = [
      '# $x_1$',
      '',
      '- \\(a+b\\)',
      '- $$x^2$$',
      '',
      '> \\[',
      '> a < b',
      '>',
      '> + c',
      '> \\]',
      '',
      '正文 $<img src=x>$，$$y$$。',
      '',
      '| $h$ | 符号 |',
      '| --- | --- |',
      '| $>$ | \\[z\\] |',
    ].join('\n')
    const html = renderToStaticMarkup(<ConversationMarkdown source={source} />)
    expect(html).toContain('<h1><span class="conversation-math-inline"')
    expect(html).toContain('>a+b</span>')
    expect(html).toContain('>x^2</span>')
    expect(html).toContain('<blockquote><span class="conversation-math-display"')
    expect(html).toContain('a &lt; b\n\n+ c')
    expect(html).toContain('&lt;img src=x&gt;')
    expect(html).not.toContain('<img')
    expect(html).toContain('<th><span class="conversation-math-inline"')
    expect(html).toContain('<td><span class="conversation-math-display"')
    expect(html.match(/aria-label="复制源码"/g)).toHaveLength(4)
  })

  it('leaves money, shell variables, escaped delimiters, whitespace and code alone', () => {
    const source = [
      '$100 - $200，$100 到 $200，$HOME/$PATH，$ a + b $，\\$x\\$',
      '`$x$ \\(z\\)`',
      '',
      '```sh',
      '$$x$$',
      '\\[z\\]',
      '```',
      '',
      '    $$x$$',
    ].join('\n')
    const html = renderToStaticMarkup(<ConversationMarkdown source={source} />)
    expect(html).not.toContain('conversation-math')
    expect(html).toContain('$100 - $200，$100 到 $200，$HOME/$PATH，$ a + b $，$x$')
    expect(html).toContain('<code>$x$ \\(z\\)</code>')
    expect(html).toContain('$$x$$\n\\[z\\]')
  })

  it('never turns formula content into file, part, web or command actions', () => {
    const catalog = buildDrawingPartCatalog([
      {
        source: {
          path: '/ws/test.SchDoc',
          fileName: 'test.SchDoc',
          documentKind: 'schematic',
          isOpenTab: true,
          isDirectlyMountedFile: false,
        },
        parts: [{ designator: 'U6', comment: 'EA3059C', side: 'unknown' }],
        pinNames: [],
      },
    ])
    const source =
      '$\\text{ U6 docs/x.md https://example.org }$ 和 \\(\\text{`pwd`}\\)\n\nU6 docs/x.md `ls`'
    const html = renderToStaticMarkup(
      <ConversationMarkdown
        source={source}
        onOpenFilePath={() => {}}
        partLinkEnv={{ catalog, rankingContext: {} }}
        commandContext={{
          conversationId: 'c',
          messageId: 'm',
          contentIndex: 0,
          workspaceKey: '/a',
          isStreaming: false,
        }}
      />,
    )
    expect(html.match(/conversation-math-inline/g)).toHaveLength(2)
    expect(html).not.toContain('<a ')
    expect(html.match(/data-part-designator=/g)).toHaveLength(1)
    expect(html.match(/conversation-markdown-file-link/g)).toHaveLength(1)
    expect(html.match(/data-code-command=/g)).toHaveLength(1)
    expect(html).toContain('<code>ls</code>')
  })

  it('keeps the formula body intact in collapsed previews', () => {
    expect(
      markdownPreviewText(
        '**结论** $x_1**2$ 与 \\(a_i + b_j\\)\n$$\n\\frac{1}{2}\n$$ \\[a \\ne b\\]',
      ),
    ).toBe('结论 x_1**2 与 a_i + b_j \\frac{1}{2} a \\ne b')
  })
})
