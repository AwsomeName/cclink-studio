import * as React from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EditorToolbar,
  formatPageBarFilePath,
  resolveEditorSaveControl,
  resolveEditorToolbarLayout,
} from './EditorToolbar'

afterEach(() => vi.unstubAllGlobals())

describe('formatPageBarFilePath', () => {
  it('returns fallback name when filePath is missing', () => {
    expect(formatPageBarFilePath(undefined)).toBe('未命名.md')
  })

  it('strips matching workspace root prefix', () => {
    expect(
      formatPageBarFilePath(
        '/Users/apple/workspace/docs/design/architecture.md',
        '/Users/apple/workspace/',
      ),
    ).toBe('docs/design/architecture.md')
  })

  it('keeps short paths and trims deep outside paths to trailing segments', () => {
    expect(formatPageBarFilePath('/workspace/notes.md', null)).toBe('/workspace/notes.md')
    expect(formatPageBarFilePath('/a/b/c/d/notes.md', '/other/root')).toBe('c/d/notes.md')
  })
})

describe('resolveEditorToolbarLayout', () => {
  it('progressively collapses formatting tiers as width narrows', () => {
    expect(
      resolveEditorToolbarLayout(960, { hasEditor: true, inTable: false, findOpen: false }),
    ).toEqual({
      formatTier: 'full',
      showTableInline: false,
      keepErrorSaveVisible: true,
    })
    expect(
      resolveEditorToolbarLayout(720, { hasEditor: true, inTable: false, findOpen: false }),
    ).toEqual({
      formatTier: 'core',
      showTableInline: false,
      keepErrorSaveVisible: true,
    })
    expect(
      resolveEditorToolbarLayout(500, { hasEditor: true, inTable: false, findOpen: false }),
    ).toEqual({
      formatTier: 'collapsed',
      showTableInline: false,
      keepErrorSaveVisible: true,
    })
  })

  it('moves the entire table group to the menu before it crowds out search or save', () => {
    expect(
      resolveEditorToolbarLayout(620, { hasEditor: true, inTable: true, findOpen: false })
        .showTableInline,
    ).toBe(true)
    expect(
      resolveEditorToolbarLayout(620, { hasEditor: true, inTable: true, findOpen: true })
        .showTableInline,
    ).toBe(false)
    expect(
      resolveEditorToolbarLayout(420, { hasEditor: true, inTable: true, findOpen: true }),
    ).toEqual({
      formatTier: 'collapsed',
      showTableInline: false,
      keepErrorSaveVisible: true,
    })
  })
})

describe('resolveEditorSaveControl', () => {
  it('shows a quiet status instead of a disabled button after saving', () => {
    expect(resolveEditorSaveControl('/workspace/notes.md', false)).toEqual({
      kind: 'status',
      label: '已保存',
      title: '所有更改均已保存',
    })
  })

  it('shows a save action when an existing document has changes', () => {
    expect(resolveEditorSaveControl('/workspace/notes.md', true)).toEqual({
      kind: 'action',
      label: '保存',
      title: '保存',
    })
  })

  it('keeps Save As available for a document without a file path', () => {
    expect(resolveEditorSaveControl(undefined, false)).toEqual({
      kind: 'action',
      label: '另存为',
      title: '另存为',
    })
  })

  it('renders the diagnostic count in PageBar without an empty overflow button', () => {
    vi.stubGlobal('React', React)
    const markup = renderToStaticMarkup(
      createElement(EditorToolbar, {
        editor: null,
        filePath: '/workspace/notes.md',
        dirty: false,
        diagnosticsCount: 1,
        onCopyDiagnostics: vi.fn(),
        onSave: vi.fn(),
        onInsertLink: vi.fn(),
        onInsertImage: vi.fn(),
        onInsertTable: vi.fn(),
        onEditImage: vi.fn(),
      }),
    )

    expect(markup).toContain('class="page-bar editor-page-bar"')
    expect(markup).toContain('<button type="button" class="toolbar-diagnostics"')
    expect(markup).toContain('title="点击复制完整诊断日志"')
    expect(markup).toContain('1 项提示</button>')
    expect(markup).not.toContain('兼容性提示')
    expect(markup).not.toContain('•••')
  })

  it('replaces the PageBar main path in-place when find is open and preserves compact shell', () => {
    vi.stubGlobal('React', React)
    const findMarkup = renderToStaticMarkup(
      createElement(EditorToolbar, {
        editor: null,
        filePath: '/workspace/notes.md',
        dirty: true,
        persistenceStatus: { kind: 'error', title: '文件保存失败：磁盘已满' },
        diagnosticsCount: 0,
        find: {
          open: true,
          query: '标题',
          matchCount: 2,
          activeIndex: 0,
          onOpen: vi.fn(),
          onClose: vi.fn(),
          onQueryChange: vi.fn(),
          onMove: vi.fn(),
        },
        onCopyDiagnostics: vi.fn(),
        onSave: vi.fn(),
        onInsertLink: vi.fn(),
        onInsertImage: vi.fn(),
        onInsertTable: vi.fn(),
        onEditImage: vi.fn(),
      }),
    )

    expect(findMarkup).toContain('class="page-bar-find"')
    expect(findMarkup).toContain('aria-label="查找 Markdown 文本"')
    expect(findMarkup).toContain('1/2')
    expect(findMarkup).toContain('重试保存')
    expect(findMarkup).not.toContain('/workspace/notes.md')

    const compactMarkup = renderToStaticMarkup(
      createElement(EditorToolbar, {
        compact: true,
        editor: null,
        filePath: '/workspace/notes.md',
        dirty: false,
        diagnosticsCount: 0,
        onCopyDiagnostics: vi.fn(),
        onSave: vi.fn(),
        onInsertLink: vi.fn(),
        onInsertImage: vi.fn(),
        onInsertTable: vi.fn(),
        onEditImage: vi.fn(),
      }),
    )

    expect(compactMarkup).toContain('class="editor-toolbar compact"')
  })
})
