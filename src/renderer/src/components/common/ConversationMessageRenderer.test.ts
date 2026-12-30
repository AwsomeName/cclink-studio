import * as React from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { messageTtsAction } from '../../features/local-tts/TtsButton'
import type { TtsSnapshot } from '@shared/local-tts'
import { withMessageParts } from '@shared/message-parts'
import type { ContentBlock } from '../../types'
import {
  ConversationMessageRenderer,
  buildContentRenderUnits,
  getMessageCopyText,
  getToolExecutionSummary,
  parseCadModificationResult,
  parseWebSearchResult,
} from './ConversationMessageRenderer'

beforeAll(() => vi.stubGlobal('React', React))
afterAll(() => vi.unstubAllGlobals())

describe('ConversationMessageRenderer', () => {
  it('only toggles transport for the current full message in this workspace and conversation', () => {
    const target = {
      kind: 'message' as const,
      workspaceKey: 'w',
      conversationId: 'c',
      messageId: 'm',
    }
    const snapshot: TtsSnapshot = {
      source: { ...target, title: '正文', selection: false },
      phase: 'playing',
      wantPlaying: true,
      sessionId: 's',
      revision: 1,
      generation: 1,
      segments: ['正文'],
      index: 0,
      voice: 3,
      rate: 1,
      volume: 1,
      audioKey: 'clip',
      error: null,
      resource: null,
    }
    expect(messageTtsAction(snapshot, target)).toBe('pause')
    expect(messageTtsAction({ ...snapshot, phase: 'paused', wantPlaying: false }, target)).toBe(
      'resume',
    )
    for (const phase of ['failed', 'ended', 'stopped', 'needs-model', 'idle'] as const) {
      expect(messageTtsAction({ ...snapshot, phase }, target)).toBe('read')
    }
    for (const patch of [
      { workspaceKey: 'other' },
      { conversationId: 'other' },
      { messageId: 'other' },
      { selection: true },
    ]) {
      expect(
        messageTtsAction({ ...snapshot, source: { ...snapshot.source!, ...patch } }, target),
      ).toBe('read')
    }
  })

  it('groups message actions once, including the author row, and never reads incomplete or thinking-only blocks', () => {
    const message = {
      id: 'a',
      role: 'assistant' as const,
      rawText: '',
      timestamp: 1,
      content: [
        { type: 'thinking' as const, thinking: '省略' },
        { type: 'text' as const, text: '仅正文' },
      ],
    }
    expect(getMessageCopyText(message)).toBe('仅正文')
    for (const surface of ['side', 'center'] as const) {
      const render = (isStreaming: boolean, content: ContentBlock[] = message.content) =>
        renderToStaticMarkup(
          createElement(ConversationMessageRenderer, {
            conversationId: 'c',
            workspaceKey: null,
            surface,
            message: { ...message, isStreaming, content },
          }),
        )
      const html = render(false)
      expect(html).toContain('class="agent-chat-author"')
      expect(html.match(/class="message-actions"/g)).toHaveLength(1)
      expect(html).toContain('aria-label="朗读此消息"')
      expect(html).toContain('aria-label="复制整条消息"')
      expect(render(true)).not.toContain('tts-source-button')
      expect(render(false, [message.content[0]])).not.toContain('tts-source-button')
    }
  })

  it('shows all contributing search providers without assuming a price or accepting malformed proposals', () => {
    const result = parseWebSearchResult(
      JSON.stringify({
        kind: 'web_search',
        success: true,
        query: 'demo',
        provider: 'Tavily、Exa',
        results: [{ title: 'item', url: 'https://example.org/', providers: ['tavily', 'exa'] }],
      }),
    )
    expect(result?.summary).toContain('Tavily、Exa')
    expect(result?.summary).not.toContain('DeepSeek')
    expect(result?.items[0].title).toContain('Tavily、Exa')
    expect(
      parseWebSearchResult(
        JSON.stringify({ kind: 'search_proposal', success: true, next: { strategy: 'parallel' } }),
      ),
    ).toBeNull()
  })

  it('renders a sent local image as a preview instead of a filename chip', () => {
    const rendered = renderToStaticMarkup(
      createElement(ConversationMessageRenderer, {
        conversationId: 'local-thread',
        workspaceKey: null,
        message: {
          id: 'user-local-image',
          role: 'user',
          timestamp: 1,
          rawText: '确认一下这个事情',
          content: [{ type: 'text', text: '确认一下这个事情' }],
          resources: [
            {
              id: 'image-1',
              kind: 'image',
              label: 'screen.png',
              previewDataUrl: 'data:image/png;base64,AQID',
              ref: { type: 'image', mediaType: 'image/png', size: 3 },
            },
          ],
        },
      }),
    )
    expect(rendered).toContain('src="data:image/png;base64,AQID"')
    expect(rendered).toContain('alt="screen.png"')
    expect(rendered).not.toContain('message-resource-chip')
  })

  it('renders sent user message images above the bubble and file references beside pasted text cards', () => {
    const longLog = Array.from({ length: 42 }, (_, idx) => `log line ${idx + 1}`).join('\n')
    const text = withMessageParts({
      body: '请核对这些材料',
      refs: [],
      files: [{ id: 1, text: longLog }],
    })
    const rendered = renderToStaticMarkup(
      createElement(ConversationMessageRenderer, {
        conversationId: 'test',
        workspaceKey: null,
        message: {
          id: 'user-mixed-attachments',
          role: 'user',
          timestamp: 1,
          rawText: text,
          content: [{ type: 'text', text }],
          resources: [
            {
              id: 'image-1',
              kind: 'image',
              label: 'screen.png',
              previewDataUrl: 'data:image/png;base64,AQID',
              ref: { type: 'image', mediaType: 'image/png', size: 3 },
            },
            {
              id: 'file:/tmp/报价单.pdf',
              kind: 'file',
              label: '报价单.pdf',
              detail: '/tmp/报价单.pdf',
              messageOnly: true,
              ref: { type: 'file', path: '/tmp/报价单.pdf' },
            },
          ],
        },
      }),
    )
    expect(rendered).toContain('message-image-list')
    expect(rendered).toContain('pasted-text-open')
    expect(rendered).toContain('粘贴文本.txt')
    expect(rendered).toContain('sent-file-attachment-card')
    expect(rendered).not.toContain('message-resource-chip')
    expect(rendered.indexOf('message-image-list')).toBeLessThan(
      rendered.indexOf('agent-message-body'),
    )
    expect(rendered.indexOf('sent-file-attachment-card')).toBeLessThan(
      rendered.indexOf('请核对这些材料'),
    )
  })
  it('keeps large tool output out of a collapsed group while preserving the copyable record', () => {
    const content = 'large-result-marker'.repeat(10000)
    const message = {
      id: 'large',
      role: 'assistant' as const,
      rawText: '',
      timestamp: 1,
      content: [{ type: 'tool_result' as const, tool_use_id: 'read', content }],
    }
    const rendered = renderToStaticMarkup(
      createElement(ConversationMessageRenderer, {
        message,
        conversationId: 'test',
        workspaceKey: null,
      }),
    )
    expect(rendered).toContain('执行过程')
    expect(rendered).not.toContain('large-result-marker')
    expect(getMessageCopyText(message)).toBe(content)
  })

  it('groups consecutive tool blocks into one execution unit', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: '开始' },
      {
        type: 'tool_use',
        id: 'tool-1',
        name: 'mcp__cclink_studio__browser_navigate',
        input: { url: 'https://example.com' },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tool-1',
        content: 'ok',
      },
      { type: 'text', text: '完成' },
    ]

    expect(buildContentRenderUnits(blocks)).toEqual([
      { type: 'block', block: blocks[0] },
      { type: 'tool_group', blocks: [blocks[1], blocks[2]] },
      { type: 'block', block: blocks[3] },
    ])
  })

  it('starts a new execution unit after non-tool content', () => {
    const blocks: ContentBlock[] = [
      {
        type: 'tool_use',
        id: 'tool-1',
        name: 'fs_read_file',
        input: { path: 'README.md' },
      },
      { type: 'thinking', thinking: 'Need another check.' },
      {
        type: 'tool_use',
        id: 'tool-2',
        name: 'terminal_run',
        input: { command: 'pnpm typecheck' },
      },
    ]

    expect(buildContentRenderUnits(blocks)).toEqual([
      { type: 'tool_group', blocks: [blocks[0]] },
      { type: 'thinking_group', blocks: [blocks[1]] },
      { type: 'tool_group', blocks: [blocks[2]] },
    ])
  })

  it('does not count tool requests without results as completed actions', () => {
    const blocks: Array<Extract<ContentBlock, { type: 'tool_use' | 'tool_result' }>> = [
      {
        type: 'tool_use',
        id: 'tool-pending',
        name: 'editor_write',
        input: { filePath: '/project/report.md' },
      },
      {
        type: 'tool_use',
        id: 'tool-complete',
        name: 'editor_write',
        input: { filePath: '/project/ok.md' },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tool-complete',
        content: '{"persisted":true,"verified":true}',
      },
    ]

    expect(getToolExecutionSummary(blocks)).toEqual({
      actionCount: 2,
      completedCount: 1,
      failedCount: 0,
      pendingCount: 1,
    })
  })

  it('groups consecutive thinking blocks and separates them from text', () => {
    const blocks: ContentBlock[] = [
      { type: 'thinking', thinking: 'First thought.' },
      { type: 'thinking', thinking: 'Second thought.' },
      { type: 'text', text: 'Visible answer.' },
      { type: 'thinking', thinking: 'Follow-up thought.' },
    ]

    expect(buildContentRenderUnits(blocks)).toEqual([
      { type: 'thinking_group', blocks: [blocks[0], blocks[1]] },
      { type: 'block', block: blocks[2] },
      { type: 'thinking_group', blocks: [blocks[3]] },
    ])
  })

  it('uses raw text when copying a complete message', () => {
    expect(
      getMessageCopyText({
        id: 'message-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'rendered' }],
        rawText: 'original document text',
        timestamp: 1,
      }),
    ).toBe('original document text')
  })

  it('falls back to structured block text when raw text is empty', () => {
    expect(
      getMessageCopyText({
        id: 'message-2',
        role: 'assistant',
        content: [
          { type: 'text', text: 'answer' },
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: 'tool output',
          },
        ],
        rawText: '',
        timestamp: 1,
      }),
    ).toBe('answer\n\ntool output')
  })

  it('does not render non-HTTPS image resources as image sources', () => {
    const rendered = renderToStaticMarkup(
      createElement(ConversationMessageRenderer, {
        message: {
          id: 'unsafe-image',
          role: 'user',
          rawText: '图片',
          timestamp: 1,
          content: [{ type: 'text', text: '图片' }],
          resources: [
            {
              id: 'unsafe-image-resource',
              kind: 'image',
              label: '不安全图片',
              ref: { type: 'image', sourceUrl: 'javascript:alert(1)' },
            },
          ],
        },
        conversationId: 'test',
        workspaceKey: null,
      }),
    )

    expect(rendered).not.toContain('<img')
    expect(rendered).not.toContain('src="javascript:')
  })

  it('renders a concise evidence summary for a successful STEP modification result', () => {
    const content = JSON.stringify({
      kind: 'cad-modification-result',
      success: true,
      outputPath: '/workspace/model-x-plus-3.step',
      axis: 'x',
      direction: 'positive',
      distanceMm: 3,
      output: {
        solidCount: 1,
        volume: 11200.35,
        bounds: { size: { x: 151.1735, y: 42.9023, z: 50.5921 } },
        bop: { errorCount: 204, parserComplete: true },
      },
      validation: {
        status: 'passed-with-baseline-warning',
        fixedRegion: { symmetricDifferenceVolume: 0.0013 },
        fixedRegionToleranceMm3: 0.002,
        warning: '源模型已有 BOP 基线警告，需要专业 CAD 复核。',
      },
    })

    expect(parseCadModificationResult(content)?.summary).toBe(
      'STEP 已生成 · X +3 mm · 151.17 × 42.90 × 50.59 mm',
    )
    expect(parseCadModificationResult('not-json')).toBeNull()
  })

  it('shows the actual sign for a negative-axis STEP modification', () => {
    const content = JSON.stringify({
      kind: 'cad-modification-result',
      success: true,
      outputPath: '/workspace/model-x-minus-10.step',
      axis: 'x',
      direction: 'negative',
      distanceMm: 10,
      output: {
        solidCount: 1,
        volume: 12000,
        bounds: { size: { x: 158.1735, y: 42.9023, z: 50.5921 } },
      },
      validation: { status: 'passed' },
    })

    expect(parseCadModificationResult(content)?.summary).toContain('X -10 mm')
  })
})
