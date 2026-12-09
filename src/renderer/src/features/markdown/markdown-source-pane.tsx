import { useLayoutEffect, useRef } from 'react'
import { EditorSelection, EditorState, Transaction, Compartment } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, type Command } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { defaultHighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { closeSearchPanel, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { useEditorStore } from '../../stores/editor-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  registerEditorContextSurface,
  type EditorSelectionTarget,
  type MarkdownEditorAction,
} from '../context-actions/editor-context-surface'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'
import { sourceSearchPanel } from './markdown-source-search'
import { trackMarkdownModeSwitch, restoreMarkdownLine } from './markdown-reading-position'

function formatSource(before: string, after: string): Command {
  return (view) => {
    const { from, to } = view.state.selection.main
    const text = view.state.sliceDoc(from, to)
    view.dispatch({
      changes: { from, to, insert: before + text + after },
      selection: EditorSelection.range(from + before.length, to + before.length),
      userEvent: 'input.format',
    })
    return true
  }
}

const formatCommands: Partial<Record<MarkdownEditorAction, Command>> = {
  bold: formatSource('**', '**'),
  italic: formatSource('*', '*'),
  link: formatSource('[', '](https://)'),
}

const sourceKeymap = [indentWithTab, ...historyKeymap, ...defaultKeymap, ...searchKeymap]

interface Props {
  filePath: string
  tabId: string
  embedded?: boolean
  onSave: () => void | Promise<void | boolean>
}

export function MarkdownSourcePane({ filePath, tabId, embedded, onSave }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const save = useRef(onSave)
  save.current = onSave
  const fileContent = useEditorStore((state) => state.files[filePath]?.currentContent ?? '')
  const wrap = useSettingsStore((state) => state.settings.editorWordWrap)
  const size = useSettingsStore((state) => state.settings.editorTabSize)
  const fontFamily = useSettingsStore((state) => state.settings.editorFontFamily)
  const fontSize = useSettingsStore((state) => state.settings.editorFontSize)
  const config = useRef(new Compartment())

  useLayoutEffect(() => {
    if (!host.current) return
    const key = JSON.stringify([tabId, filePath])
    const source = useEditorStore.getState().files[filePath]?.currentContent ?? ''
    const separator = source.match(/\r\n?|\n/)?.[0] ?? '\n'
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: source,
        extensions: [
          EditorState.lineSeparator.of(separator),
          lineNumbers(),
          markdown(),
          history(),
          search({ top: true, literal: true, createPanel: sourceSearchPanel }),
          syntaxHighlighting(defaultHighlightStyle),
          keymap.of(sourceKeymap),
          EditorView.contentAttributes.of({ 'aria-label': '文件源码', spellcheck: 'false' }),
          config.current.of([]),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              !update.transactions.some((tr) => tr.annotation(Transaction.remote))
            ) {
              useEditorStore.getState().updateContent(filePath, update.state.sliceDoc())
            }
          }),
          EditorView.domEventHandlers({
            contextmenu(event) {
              event.preventDefault()
              useContextMenuStore.getState().show({
                target: target(),
                x: event.clientX,
                y: event.clientY,
                focusReturn: view.contentDOM,
              })
              return true
            },
            keydown(event) {
              if (!isContextMenuKeyboardEvent(event)) return false
              event.preventDefault()
              useContextMenuStore
                .getState()
                .show(buildKeyboardContextMenuInput(target(), view.contentDOM))
              return true
            },
          }),
        ],
      }),
    })
    viewRef.current = view
    const cancelRestore = restoreMarkdownLine(key, 'source', (line) => {
      view.dispatch({
        effects: EditorView.scrollIntoView(
          view.state.doc.line(Math.min(line, view.state.doc.lines)).from,
          { y: 'start', yMargin: 0 },
        ),
      })
    })
    const stopTracking = trackMarkdownModeSwitch(tabId, filePath, 'source', () => {
      const top = view.scrollDOM.getBoundingClientRect().top - view.documentTop
      return view.state.doc.lineAt(view.lineBlockAtHeight(top).from).number
    })
    const selected = () => {
      const { from, to } = view.state.selection.main
      return view.state.sliceDoc(from, to)
    }
    function target(): EditorSelectionTarget {
      const { doc, selection } = view.state
      const { from, to, empty } = selection.main
      const start = doc.lineAt(from),
        end = doc.lineAt(to)
      const text = selected()
      const file = useEditorStore.getState().files[filePath]
      const offset = file?.sourceLineOffset ?? 0
      return {
        kind: 'editor',
        editorKind: 'source',
        filePath,
        tabId,
        workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
        dirty: file?.dirty ?? false,
        range: empty
          ? null
          : {
              startLine: start.number + offset,
              endLine: end.number + offset,
              startColumn: from - start.from + 1,
              endColumn: to - end.from + 1,
              selectedText: text,
              sourceSnapshot: text,
            },
      }
    }
    const replace = (text: string) => {
      view.dispatch(view.state.replaceSelection(text))
      view.focus()
    }
    const unregister = registerEditorContextSurface(
      tabId,
      {
        isFocused: () => view.hasFocus,
        getSelectionTarget: target,
        getSelectionText: selected,
        copy: () => copyTextToClipboard(selected()),
        cut: async () => {
          const state = view.state
          await copyTextToClipboard(selected())
          if (viewRef.current === view && state === view.state) replace('')
        },
        paste: async () => {
          const text = await navigator.clipboard.readText()
          if (viewRef.current === view) replace(text)
        },
        selectAll: () => {
          view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length) })
          view.focus()
        },
        openFind: () => openSearchPanel(view),
        closeFind: () => closeSearchPanel(view),
        supportsMarkdownAction: (action) => Boolean(formatCommands[action]),
        runMarkdownAction: (action) => {
          const command = formatCommands[action]
          if (!command) return false
          view.focus()
          return command(view)
        },
        save: () => save.current(),
      },
      { embedded },
    )
    return () => {
      cancelRestore?.()
      stopTracking()
      unregister()
      view.destroy()
      viewRef.current = null
    }
  }, [filePath, tabId, embedded])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || view.state.sliceDoc() === fileContent) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: fileContent },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    })
  }, [fileContent])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({
      effects: config.current.reconfigure([
        wrap ? EditorView.lineWrapping : [],
        EditorState.tabSize.of(size),
        indentUnit.of(' '.repeat(Math.max(1, size))),
      ]),
    })
  }, [wrap, size, filePath, tabId, embedded])

  return <div ref={host} className="markdown-source-pane" style={{ fontFamily, fontSize }} />
}
