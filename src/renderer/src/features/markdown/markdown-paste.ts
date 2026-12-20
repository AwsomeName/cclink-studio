import { useToastStore } from '../../components/common/Toast'
import { Extension, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, Slice } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { normalizePastedMarkdownTables } from './markdown-table-paste'
import { analyzeEditableMarkdown, hasMarkdownClipboardBlock } from './markdown-codec'
import {
  parseMarkdownEditorDocument,
  serializeMarkdownEditorDocument,
} from './markdown-editor-document'

function insertClipboardText(editor: Editor, text: string, literal: boolean): boolean {
  if (!editor.isEditable || !text) return false
  const { state, view } = editor
  const tr = closeHistory(state.tr)
  const code = state.selection.$from.parent.type.spec.code
  let parsed = false
  if (!literal && !code && !editor.isActive('code')) {
    const analysis = analyzeEditableMarkdown(text)
    const block = hasMarkdownClipboardBlock(text)
    const inlineSyntax =
      (state.schema.nodes.inlineMath && text.includes('$')) ||
      (state.schema.nodes.image && (text.includes('![') || /<img\s/i.test(text)))
    if (analysis.safeToEdit && (block || inlineSyntax)) {
      const json = parseMarkdownEditorDocument(editor, text)
      const doc = state.schema.nodeFromJSON(json)
      let hasPreviewOrImage = false
      if (!block)
        doc.descendants((node) => {
          if (['inlineMath', 'displayMath', 'image', 'inlineImage'].includes(node.type.name))
            hasPreviewOrImage = true
        })
      if (
        (block || hasPreviewOrImage) &&
        analyzeEditableMarkdown(text, serializeMarkdownEditorDocument(editor, text, json))
          .safeToSave
      ) {
        doc.check()
        tr.replaceSelection(
          new Slice(
            doc.content,
            !block && doc.firstChild?.type.name === 'paragraph' ? 1 : 0,
            !block && doc.lastChild?.type.name === 'paragraph' ? 1 : 0,
          ),
        )
        parsed = true
      }
    }
  }
  if (!parsed) {
    const normalized = text.replace(/\r\n?/g, '\n')
    if (code || !normalized.includes('\n')) tr.insertText(normalized)
    else {
      const marks = state.storedMarks ?? state.selection.$from.marks()
      const paragraphs = normalized
        .split('\n')
        .map((line) =>
          state.schema.nodes.paragraph.create(null, line ? state.schema.text(line, marks) : null),
        )
      tr.replaceSelection(Slice.maxOpen(Fragment.fromArray(paragraphs)))
    }
  }
  view.dispatch(tr.scrollIntoView())
  view.dispatch(closeHistory(view.state.tr))
  return true
}

export function pasteMarkdownText(editor: Editor, text: string, literal = false): boolean {
  try {
    return insertClipboardText(editor, text, literal)
  } catch (error) {
    if (literal) throw error
    return insertClipboardText(editor, text, true)
  }
}

export const MarkdownClipboard = Extension.create({
  name: 'markdownClipboard',
  priority: 1200,
  addProseMirrorPlugins() {
    const readText = async () => navigator.clipboard.readText()
    let held: { inserted: boolean } | undefined
    let request: typeof held
    const invalidTable = new Slice(Fragment.empty, 0, 0)
    let menuText: string | undefined
    let expiry: ReturnType<typeof setTimeout>
    return [
      new Plugin({
        view: () => ({
          destroy() {
            held = request = undefined
            clearTimeout(expiry)
          },
        }),
        props: {
          transformPasted(slice) {
            return normalizePastedMarkdownTables(slice) ?? invalidTable
          },
          handleDrop(_view, _event, slice) {
            if (slice !== invalidTable) return false
            useToastStore.getState().show('合并表格过大或单元格重叠，请先取消合并', 'error')
            return true
          },
          handlePaste(_view, _event, slice) {
            if (slice !== invalidTable) return false
            useToastStore
              .getState()
              .show('合并表格过大或单元格重叠，请分段粘贴或先取消合并', 'error')
            return true
          },
          handleDOMEvents: {
            keydown: (view, event) => {
              if (
                !view.editable ||
                event.isComposing ||
                !event.shiftKey ||
                !(event.metaKey || event.ctrlKey) ||
                (event.code !== 'KeyV' && event.key.toLowerCase() !== 'v')
              )
                return false
              event.preventDefault()
              const operation = { inserted: false }
              held = request = operation
              const { doc, selection } = view.state
              void readText()
                .then((text) => {
                  if (
                    request !== operation ||
                    operation.inserted ||
                    this.editor.isDestroyed ||
                    view.state.doc !== doc ||
                    !selection.eq(view.state.selection)
                  )
                    return
                  operation.inserted = true
                  pasteMarkdownText(this.editor, text, true)
                })
                .catch(() => {
                  if (request === operation && !operation.inserted)
                    useToastStore.getState().show('无法读取剪贴板文本', 'error')
                })
              return true
            },
            keyup: () => {
              held = undefined
              return false
            },
            blur: () => {
              held = request = undefined
              menuText = undefined
              return false
            },
            textInput: (_view, event: Event) => {
              if (menuText === undefined) return false
              const text = menuText
              menuText = undefined
              clearTimeout(expiry)
              // Blink's ordinary Paste dispatches a fragment TextEvent (empty data), even
              // with a plain-only clipboard. PasteAndMatchStyle dispatches the literal data.
              const literal = Boolean((event as InputEvent).data)
              event.preventDefault()
              pasteMarkdownText(this.editor, text, literal)
              return true
            },
            paste: (_view, event) => {
              const data = event.clipboardData
              menuText = undefined
              if (!data) return false
              if (held) {
                event.preventDefault()
                if (!held.inserted) {
                  held.inserted = true
                  pasteMarkdownText(this.editor, data.getData('text/plain'), true)
                }
                return true
              }
              if (data.files.length) return false
              const vscode = data.getData('vscode-editor-data')
              let mode: unknown
              try {
                mode = vscode && JSON.parse(vscode)?.mode
              } catch {
                mode = 'invalid'
              }
              const text = data.getData('text/plain')
              const inCode =
                this.editor.state.selection.$from.parent.type.spec.code ||
                this.editor.isActive('code')
              if (!inCode && text && data.types.length === 1 && data.types[0] === 'text/plain') {
                // Cocoa menu roles can bypass keydown. Both roles expose the same plain
                // ClipboardEvent; let Blink reach its cancelable textInput default action.
                menuText = text
                clearTimeout(expiry)
                expiry = setTimeout(() => {
                  menuText = undefined
                }, 0)
                return true
              }
              if (!inCode && mode !== 'markdown') return false
              if (!pasteMarkdownText(this.editor, text, Boolean(inCode))) return false
              event.preventDefault()
              return true
            },
          },
        },
      }),
    ]
  },
})

// Prefer the native event so platform clipboard flavors (including VSCode metadata) reach the
// same handlers as Cmd+V. Some hosts expose only the asynchronous Clipboard API to menu actions.
export async function pasteFromMarkdownMenu(editor: Editor): Promise<void> {
  if (!editor.isEditable) return
  editor.view.focus()
  if (document.execCommand('paste')) return
  if (navigator.clipboard.read) {
    const items = await navigator.clipboard.read()
    const data = new DataTransfer()
    for (const item of items) {
      for (const type of item.types) {
        if (type === 'text/plain' || type === 'text/html' || type === 'vscode-editor-data') {
          data.setData(type, await (await item.getType(type)).text())
        } else if (type.startsWith('image/')) {
          data.items.add(new File([await item.getType(type)], 'clipboard-image', { type }))
        }
      }
    }
    if (editor.isDestroyed || !editor.isEditable) return
    if (data.types.length === 1 && data.types[0] === 'text/plain') {
      pasteMarkdownText(editor, data.getData('text/plain'))
    } else
      editor.view.dom.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    return
  }
  const text = await navigator.clipboard.readText()
  if (!editor.isDestroyed) pasteMarkdownText(editor, text)
}
