// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMarkdownDocument, markdownDocumentExtensions } from './markdown-document-view'
import { editableMarkdownDocument } from './markdown-editor-document'
import { MarkdownLiteralBlock } from './markdown-literal-block'
import {
  collectRecoveryBlocks,
  describeInvisibleWhitespace,
  inferPreservedLiteralLabel,
  inspectLiteralBlockRecovery,
  repairAllFixableRecoveryBlocks,
  replaceLiteralBlockWithDoc,
} from './markdown-recovery-repair'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'

let editor: Editor

let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  editor = new Editor({
    element: host,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    extensions: markdownDocumentExtensions(2, {}),
  })
})

afterEach(() => {
  editor.destroy()
  host.remove()
})

describe('markdown-recovery-repair', () => {
  it('describes invisible Unicode spaces and zero-width characters with code points', () => {
    const info = describeInvisibleWhitespace('##\u00a0今日打卡\u3000\u200b\u00a0')
    expect(info).toEqual([
      { codePoint: 'U+00A0', label: '不换行空格', count: 2 },
      { codePoint: 'U+3000', label: '全角空格', count: 1 },
      { codePoint: 'U+200B', label: '零宽空格', count: 1 },
    ])
  })

  it('infers clear labels for intentionally preserved literal blocks', () => {
    expect(inferPreservedLiteralLabel('---\ntitle: test\n---')).toBe('原文保留 · Frontmatter')
    expect(inferPreservedLiteralLabel('<!-- note -->')).toBe('原文保留 · HTML 注释')
    expect(inferPreservedLiteralLabel('<div>hello</div>')).toBe('原文保留 · HTML')
    expect(inferPreservedLiteralLabel(':::note\nhi\n:::')).toBe('原文保留 · 指令块')
  })

  it('keeps preserved HTML/frontmatter blocks distinct from recovery blocks', () => {
    const source = ['---', 'title: 日记', '---', '', '<!-- 备注 -->', '', '正文'].join('\n')
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    expect(collectRecoveryBlocks(editor)).toEqual([])
    const kinds: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'markdownLiteralBlock') kinds.push(String(node.attrs.kind))
    })
    expect(kinds).toEqual(['preserved', 'preserved'])
  })

  it('marks fallback blocks as recovery and restores a manually fixed block with single-step undo', () => {
    const source = '# 标题\n\n## 今日打卡\n\n正文'
    const originalParse = editor.markdown!.parse.bind(editor.markdown)
    vi.spyOn(editor.markdown!, 'parse').mockImplementation((input) => {
      if (input.includes('今日打卡')) throw new Error('simulated parse mismatch')
      return originalParse(input)
    })

    const { doc, diagnostics } = editableMarkdownDocument(editor, source)
    expect(diagnostics).toHaveLength(1)
    expect(doc.content?.[1]).toMatchObject({
      type: 'markdownLiteralBlock',
      attrs: { kind: 'recovery' },
    })

    // Once parsing succeeds again (e.g. user fixed text inside the recovery block), restore works.
    vi.restoreAllMocks()
    editor.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run()
    expect(
      host.querySelector('.markdown-literal-block[data-literal-kind="recovery"]'),
    ).not.toBeNull()
    const recovery = collectRecoveryBlocks(editor)
    expect(recovery).toHaveLength(1)
    expect(recovery[0].state.status).toBe('ready')
    expect(
      replaceLiteralBlockWithDoc(
        editor,
        recovery[0].pos,
        recovery[0].nodeSize,
        recovery[0].state.parsedDoc!,
      ),
    ).toBe(true)

    expect(collectRecoveryBlocks(editor)).toEqual([])
    expect(editor.getJSON().content?.map((n) => n.type)).toEqual([
      'heading',
      'heading',
      'paragraph',
    ])
    expect(inspectMarkdownEditorBeforeSave(editor, source).safeToSave).toBe(true)

    expect(editor.commands.undo()).toBe(true)
    expect(collectRecoveryBlocks(editor)).toHaveLength(1)
  })

  it('auto-fixes invisible-whitespace round-trip mismatches in one undoable transaction without losing visible text', () => {
    // An editor without MarkdownEntity reproduces Marked dropping trailing NBSP in ATX headings.
    const minimalHost = document.createElement('div')
    document.body.append(minimalHost)
    const minimal = new Editor({
      element: minimalHost,
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      extensions: [StarterKit, Markdown, MarkdownLiteralBlock],
    })
    try {
      const source = '# 日记\n\n## 今日打卡\u00a0\n\n记录'
      const { doc } = editableMarkdownDocument(minimal, source)
      minimal.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run()

      const recoveryEl = minimalHost.querySelector(
        '.markdown-literal-block[data-literal-kind="recovery"]',
      )
      expect(recoveryEl).not.toBeNull()
      expect(recoveryEl?.textContent).toContain('U+00A0')
      const fixBtn = recoveryEl?.querySelector<HTMLButtonElement>(
        'button.markdown-literal-block-primary',
      )
      expect(fixBtn?.textContent).toBe('一键修复并还原')

      const before = collectRecoveryBlocks(minimal)
      expect(before).toHaveLength(1)
      expect(before[0].state.status).toBe('auto-fixable')
      expect(before[0].state.reason).toContain('U+00A0')
      expect(before[0].state.fixedMarkdown).toBe('## 今日打卡')

      const result = repairAllFixableRecoveryBlocks(minimal)
      expect(result).toEqual({ fixedCount: 1, remainingCount: 0 })
      expect(collectRecoveryBlocks(minimal)).toEqual([])
      expect(minimal.getJSON().content?.map((n) => n.type)).toEqual([
        'heading',
        'heading',
        'paragraph',
      ])
      expect(inspectMarkdownEditorBeforeSave(minimal).safeToSave).toBe(true)

      expect(minimal.commands.undo()).toBe(true)
      expect(collectRecoveryBlocks(minimal)).toHaveLength(1)
    } finally {
      minimal.destroy()
      minimalHost.remove()
    }
  })

  it('refuses auto-fix when a round-trip mismatch loses non-whitespace content', () => {
    const serialize = editor.markdown!.serialize.bind(editor.markdown)
    vi.spyOn(editor.markdown!, 'serialize').mockImplementation((doc) => {
      const out = serialize(doc)
      return out.includes('重要内容') ? out.replace('重要内容', '') : out
    })

    const state = inspectLiteralBlockRecovery(editor, '保留重要内容\u00a0')
    expect(state.status).toBe('manual')
    expect(state.mismatchLabels).toContain('正文内容')
    expect(state.beforePreview).toContain('重要内容')
    expect(state.afterPreview).not.toContain('重要内容')
  })
})
