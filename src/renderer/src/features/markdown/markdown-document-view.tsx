import { sourceSelectionRange } from '../../components/workbench/source-text-surface'
import { registerRemoteSelection } from '../context-actions/remote-editor-selection'
import { IconList, IconSearch } from '../../components/common/Icons'
import { MarkdownOutline } from './markdown-outline'
import { MarkdownSearchHighlights } from './markdown-search'
import { MarkdownFindBar, useMarkdownFind } from './markdown-find-bar'
import type { Editor, JSONContent } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { revealReadingLine } from './markdown-reading-position'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'
import {
  stripCclinkMarkdownMetadata,
  cclinkMarkdownMetadataLineOffset,
} from '@shared/markdown-document'
import { normalizeHttpUrl, openHttpUrlInNewBrowserTab } from '../browser/browser-link-navigation'
import { useSettingsStore } from '../../stores/settings-store'
import {
  MarkdownCodeBlock,
  MarkdownInlineMath,
  MarkdownDisplayMath,
  previewDraftChanged,
  previewDraftDocument,
} from './markdown-preview'
import { MarkdownImage, MarkdownInlineImage, type MarkdownImageOptions } from './MarkdownImage'
import {
  editableMarkdownDocument,
  serializeMarkdownEditorDocument,
} from './markdown-editor-document'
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
import {
  MarkdownEntity,
  MarkdownLiteralBlock,
  MarkdownFootnote,
  MarkdownFootnoteReference,
} from './markdown-literal-block'

const lowlight = createLowlight(common)

// Escape literal pipes while rendering each cell, before Tiptap adds column separators.
const MarkdownTable = Table.extend({
  renderMarkdown(node, helpers) {
    // Tiptap collapses all whitespace in the rendered cells. Preserve Unicode spaces
    // and any literal marker in row order, one character per column position.
    const spaces: string[] = []
    const table = renderTableToMarkdown(node, {
      ...helpers,
      renderChildren: (...args) =>
        helpers
          .renderChildren(...args)
          .replaceAll('|', '\\|')
          .replace(/[^\S \t\r\n]|\uE000/g, (char) => {
            spaces.push(char)
            return '\uE000'
          }),
    })
    let index = 0
    return table.replaceAll('\uE000', () => spaces[index++])
  },
})

// Keep destinations containing spaces a single token when Tiptap serializes links.
const MarkdownLink = Link.extend({
  renderMarkdown(node, helpers) {
    const href = String(node.attrs?.href ?? '')
    const destination = /\s/.test(href) ? '<' + href + '>' : href
    const title = node.attrs?.title
    return (
      '[' +
      helpers.renderChildren(node) +
      '](' +
      destination +
      (title ? ' "' + title + '"' : '') +
      ')'
    )
  },
})

// A document using scoped resources must never let Chromium follow a file path.
const DocumentLink = MarkdownLink.extend({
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
    MarkdownEntity,
    MarkdownLiteralBlock,
    MarkdownFootnote,
    MarkdownFootnoteReference,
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
    (resources ? DocumentLink : MarkdownLink).configure({
      openOnClick: false,
      autolink: !resources,
    }),
  ]
}

export function loadMarkdownDocument(
  editor: Editor,
  source: string,
  resources?: MarkdownImageOptions['resources'],
) {
  const { doc, diagnostics } = editableMarkdownDocument(editor, source)
  if (resources) {
    // Do not expose an unverified src to the default DOM serializer, including during mount/copy.
    let count = 0
    function scope(node: JSONContent) {
      if (node.type === 'image' || node.type === 'inlineImage') {
        node.attrs = {
          ...node.attrs,
          src: null,
          markdownSrc: String(node.attrs?.markdownSrc ?? node.attrs?.src ?? ''),
          resourceOverLimit: ++count > 24,
        }
      }
      node.content?.forEach(scope)
    }
    scope(doc)
  }
  const loaded = editor
    .chain()
    .setMeta('addToHistory', false)
    .setContent(doc, { emitUpdate: false, errorOnInvalidContent: true })
    .run()
  if (!loaded) throw Error('正文载入未完成')
  return diagnostics
}

export function MarkdownDocumentView({
  editor,
  children,
  ...props
}: React.ComponentPropsWithRef<'div'> & { editor: Editor | null }) {
  const { editorFontFamily, editorFontSize, editorWordWrap } = useSettingsStore((s) => s.settings)
  return (
    <div
      {...props}
      className={['tiptap-editor', editorWordWrap ? '' : 'no-wrap'].filter(Boolean).join(' ')}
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

interface ScopedMarkdownProps {
  journalImages?: boolean
  remoteTabId?: string
  renderToolbar?: (tools: React.ReactNode) => React.ReactNode
  title: string
  source: string
  resources: NonNullable<MarkdownImageOptions['resources']>
  onSource: () => void
  line?: number
}

export function ReadonlyMarkdownDocument(props: ScopedMarkdownProps) {
  return <ScopedMarkdownDocument {...props} />
}

/** Remote drafts and write permission remain with RemoteFileViewer. Never route
 * scoped links, image resolution, saves or paste through the local document store. */
export function ScopedMarkdownDocument({
  remoteTabId,
  journalImages,
  title,
  source,
  resources,
  onSource,
  line,
  onChange,
  disabled,
  saveCheck,
  renderToolbar = (tools) => <div className="page-bar">{tools}</div>,
}: ScopedMarkdownProps & {
  onChange?: (markdown: string) => void
  disabled?: boolean
  saveCheck?: React.MutableRefObject<(() => void) | null>
}) {
  const current = useRef(source)
  const loaded = useRef<Editor | null>(null)
  const editable = Boolean(onChange && !disabled)
  const tabSize = useSettingsStore((s) => s.settings.editorTabSize)
  const extensions = useMemo(
    () => markdownDocumentExtensions(tabSize, { resources, journalImages }),
    [resources, tabSize, journalImages],
  )
  const editor = useEditor(
    {
      extensions,
      editable,
      editorProps: {
        handleDOMEvents: {
          // Remote documents accept text only; browser HTML and dropped files must
          // never introduce an unscoped image, iframe or URL in the editable surface.
          paste(view, event) {
            event.preventDefault()
            const text = event.clipboardData?.getData('text/plain')
            if (view.editable && text) view.pasteText(text, event)
            return true
          },
          drop(_view, event) {
            event.preventDefault()
            return true
          },
        },
      },
      onTransaction({ editor, transaction }) {
        if (
          !editable ||
          !onChange ||
          loaded.current !== editor ||
          transaction.getMeta('preventUpdate') ||
          (!transaction.docChanged && !transaction.getMeta(previewDraftChanged))
        )
          return
        const body = stripCclinkMarkdownMetadata(current.current)
        const prefix = current.current.slice(0, current.current.length - body.length)
        const next =
          prefix +
          serializeMarkdownEditorDocument(editor, body, previewDraftDocument(editor)?.toJSON())
        current.current = next
        onChange(next)
      },
      injectCSS: false,
      enableInputRules: false,
      enablePasteRules: false,
      shouldRerenderOnTransaction: false,
    },
    [extensions],
  )
  useLayoutEffect(() => {
    if (editor) editor.setEditable(editable, false)
  }, [editor, editable])
  useLayoutEffect(() => {
    if (!saveCheck || !editor || !onChange) return
    saveCheck.current = () => {
      if (loaded.current !== editor) throw Error('正文尚未载入，已停止保存')
      const body = stripCclinkMarkdownMetadata(current.current)
      const inspection = inspectMarkdownEditorBeforeSave(editor, body)
      if (!inspection.safeToSave || inspection.markdown !== body)
        throw Error(inspection.diagnostics[0]?.message ?? '正文与草稿不一致，已停止保存')
    }
    return () => {
      saveCheck.current = null
    }
  }, [editor, saveCheck, onChange])
  const [error, setError] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const find = useMarkdownFind(editor, title)
  useLayoutEffect(() => {
    if (!remoteTabId || !editor || disabled || !container) return
    return registerRemoteSelection(
      remoteTabId,
      container,
      () => {
        const { doc, selection } = editor.state
        const selectedText = doc.textBetween(selection.from, selection.to, '\n')
        if (!selectedText) return null
        const body = current.current.replaceAll('\r\n', '\n')
        const offset = body.indexOf(selectedText)
        return offset < 0 || offset !== body.lastIndexOf(selectedText)
          ? { textOnly: true, selectedText, sourceSnapshot: selectedText }
          : sourceSelectionRange(body, offset, offset + selectedText.length)
      },
      true,
    )
  }, [remoteTabId, editor, container, disabled, source])
  useLayoutEffect(() => {
    if (!editor) return
    if (loaded.current === editor && current.current === source) return
    loaded.current = null
    // Image node views use flushSync. Mount them outside React's own commit.
    let active = true
    queueMicrotask(() => {
      if (!active || editor.isDestroyed) return
      try {
        loadMarkdownDocument(editor, stripCclinkMarkdownMetadata(source), resources)
        current.current = source
        loaded.current = editor
        setError(false)
      } catch {
        setError(true)
      }
    })
    return () => {
      active = false
    }
  }, [editor, source, resources])
  useLayoutEffect(() => {
    if (!line || !editor || !container) return
    const frame = requestAnimationFrame(() => {
      if (loaded.current !== editor) return
      const text = current.current
      revealReadingLine(
        container,
        editor.view.dom,
        stripCclinkMarkdownMetadata(text),
        Math.max(1, line - cclinkMarkdownMetadataLineOffset(text)),
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [line, editor, container])
  function follow(event: React.MouseEvent | React.KeyboardEvent) {
    if (editable && !(event.ctrlKey || event.metaKey)) return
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
        aria-label={title + (onChange ? ' Markdown 正文' : ' Markdown 预览')}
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
