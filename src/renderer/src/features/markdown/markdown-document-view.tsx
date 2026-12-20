import { IconList, IconSearch } from '../../components/common/Icons'
import { MarkdownOutline } from './markdown-outline'
import { MarkdownSearchHighlights } from './markdown-search'
import { MarkdownFindBar, useMarkdownFind } from './markdown-find-bar'
import type { Editor, JSONContent } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import { useLayoutEffect, useMemo, useState } from 'react'
import { stripCclinkMarkdownMetadata } from '@shared/markdown-document'
import { normalizeHttpUrl, openHttpUrlInNewBrowserTab } from '../browser/browser-link-navigation'
import { useSettingsStore } from '../../stores/settings-store'
import { MarkdownCodeBlock, MarkdownInlineMath, MarkdownDisplayMath } from './markdown-preview'
import { MarkdownImage, MarkdownInlineImage, type MarkdownImageOptions } from './MarkdownImage'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { Table, renderTableToMarkdown } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import Link from '@tiptap/extension-link'
import { common, createLowlight } from 'lowlight'
import { MarkdownParagraph } from './markdown-paragraph'
import { MarkdownListItem } from './markdown-list-item'
import { MarkdownCode } from './markdown-code-mark'
import { MarkdownCellBreak } from './markdown-table-breaks'
import { MarkdownLiteralBlock } from './markdown-literal-block'

const lowlight = createLowlight(common)

// Escape literal pipes while rendering each cell, before Tiptap adds column separators.
const MarkdownTable = Table.extend({
  renderMarkdown(node, helpers) {
    return renderTableToMarkdown(node, {
      ...helpers,
      renderChildren: (...args) => helpers.renderChildren(...args).replaceAll('|', '\\|'),
    })
  },
})

// A document using scoped resources must never let Chromium follow a file path.
const DocumentLink = Link.extend({
  renderHTML({ mark }) {
    return [
      'a',
      { 'data-document-link': String(mark.attrs.href ?? ''), role: 'link', tabindex: '0' },
      0,
    ]
  },
})

export function markdownDocumentExtensions(
  tabSize: number,
  imageOptions: Partial<MarkdownImageOptions>,
) {
  const resources = imageOptions.resources
  return [
    StarterKit.configure({
      paragraph: false,
      codeBlock: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      listItem: false,
      link: false,
      underline: false,
      // Replaced by MarkdownCode, which can share text with bold, italic, strike and links.
      code: false,
    }),
    MarkdownCode,
    MarkdownInlineMath,
    MarkdownDisplayMath,
    MarkdownCellBreak,
    MarkdownSearchHighlights,
    Markdown,
    MarkdownParagraph,
    MarkdownListItem,
    MarkdownLiteralBlock,
    MarkdownCodeBlock.configure({
      lowlight,
      defaultLanguage: null,
      enableTabIndentation: true,
      tabSize,
    }),

    MarkdownImage.configure({ ...imageOptions, inline: false }),
    MarkdownInlineImage.configure({ ...imageOptions, inline: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    // Markdown has no column widths: a dragged width is remembered by Studio on this machine
    // for this document and never written to the file (design D1, revised 2026-11-26).
    MarkdownTable.configure({ resizable: !resources, cellMinWidth: 48 }),
    TableRow,
    TableCell,
    TableHeader,
    (resources ? DocumentLink : Link).configure({ openOnClick: false, autolink: !resources }),
  ]
}

export function loadMarkdownDocument(
  editor: Editor,
  source: string,
  resources?: MarkdownImageOptions['resources'],
) {
  const doc = parseMarkdownEditorDocument(editor, source)
  if (resources) {
    // Do not expose an unverified src to the default DOM serializer, including during mount/copy.
    let count = 0
    function scope(node: JSONContent) {
      if (node.type === 'image' || node.type === 'inlineImage') {
        node.attrs = {
          ...node.attrs,
          src: null,
          markdownSrc:
            ++count > 24 ? null : String(node.attrs?.markdownSrc ?? node.attrs?.src ?? ''),
        }
      }
      node.content?.forEach(scope)
    }
    scope(doc)
  }
  editor.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run()
}

export function MarkdownDocumentView({
  editor,
  protectedView,
  children,
  ...props
}: React.ComponentPropsWithRef<'div'> & { editor: Editor | null; protectedView?: boolean }) {
  const { editorFontFamily, editorFontSize, editorWordWrap } = useSettingsStore((s) => s.settings)
  return (
    <div
      {...props}
      className={[
        'tiptap-editor',
        editorWordWrap ? '' : 'no-wrap',
        protectedView ? 'protected' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--markdown-font-family': editorFontFamily,
          '--markdown-font-size': editorFontSize + 'px',
        } as React.CSSProperties
      }
    >
      {editor && <EditorContent editor={editor} />}
      {children}
    </div>
  )
}

export function ReadonlyMarkdownDocument({
  title,
  source,
  resources,
  onSource,
  renderToolbar = (tools) => <div className="page-bar">{tools}</div>,
}: {
  renderToolbar?: (tools: React.ReactNode) => React.ReactNode
  title: string
  source: string
  resources: NonNullable<MarkdownImageOptions['resources']>
  onSource: () => void
}) {
  const tabSize = useSettingsStore((s) => s.settings.editorTabSize)
  const extensions = useMemo(
    () => markdownDocumentExtensions(tabSize, { resources }),
    [resources, tabSize],
  )
  const editor = useEditor(
    {
      extensions,
      editable: false,
      injectCSS: false,
      enableInputRules: false,
      enablePasteRules: false,
      shouldRerenderOnTransaction: false,
    },
    [extensions],
  )
  const [error, setError] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const find = useMarkdownFind(editor, title, source)
  useLayoutEffect(() => {
    if (!editor) return
    // Image node views use flushSync. Mount them outside React's own commit.
    let active = true
    queueMicrotask(() => {
      if (!active || editor.isDestroyed) return
      try {
        loadMarkdownDocument(editor, stripCclinkMarkdownMetadata(source), resources)
        setError(false)
      } catch {
        setError(true)
      }
    })
    return () => {
      active = false
    }
  }, [editor, source, resources])
  function follow(event: React.MouseEvent | React.KeyboardEvent) {
    if (!(event.target instanceof Element)) return
    const link = event.target.closest('a[data-document-link]')
    if (!link) return
    event.preventDefault()
    const href = link.getAttribute('data-document-link')!
    const url = normalizeHttpUrl(href)
    if (url) void openHttpUrlInNewBrowserTab({ url, title: link.textContent ?? undefined })
    else {
      const path = resources.resolve(href)
      if (path) resources.open(path)
    }
  }
  if (error)
    return (
      <>
        {renderToolbar(null)}
        <div role="alert">
          Markdown 解析失败。<button onClick={onSource}>查看源码</button>
        </div>
      </>
    )
  return (
    <>
      {renderToolbar(
        <>
          <button
            className="page-bar-button collapsible"
            type="button"
            title="大纲"
            aria-label="大纲"
            aria-expanded={outlineOpen}
            onClick={() => setOutlineOpen(!outlineOpen)}
          >
            <IconList size={14} />
            <span className="page-bar-label">大纲</span>
          </button>
          <button
            className="page-bar-button collapsible"
            type="button"
            title="查找"
            aria-label="查找"
            onClick={find.openFind}
          >
            <IconSearch size={14} />
            <span className="page-bar-label">查找</span>
          </button>
        </>,
      )}
      {find.findOpen && <MarkdownFindBar find={find} />}
      {outlineOpen && editor && container && (
        <MarkdownOutline editor={editor} container={container} doc={editor.state.doc} />
      )}
      <MarkdownDocumentView
        ref={setContainer}
        editor={editor}
        role="document"
        aria-label={title + ' Markdown 预览'}
        onClick={follow}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
            event.preventDefault()
            find.openFind()
          } else if (event.key === 'Enter') follow(event)
        }}
      />
    </>
  )
}
