// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorView } from '@codemirror/view'
import { undo, redo } from '@codemirror/commands'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { getEditorContextSurface } from '../context-actions/editor-context-surface'
import { MarkdownSourceView } from './markdown-source-pane'
import { useMarkdownFind } from './markdown-find-bar'
import { MarkdownSearchHighlights } from './markdown-search'

let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function renderSource(content: string) {
  act(() =>
    root.render(
      <MarkdownSourceView
        filePath="/notes/source.md"
        tabId="source"
        content={content}
        onChange={() => {}}
        onSave={() => {}}
      />,
    ),
  )
  return EditorView.findFromDOM(host.querySelector('.cm-content')!)!
}

it('keeps local history across a save but resets undo and redo on external replacement', () => {
  const view = renderSource('A\nB\nC')
  view.dispatch({ changes: { from: 2, to: 4, insert: '' } })
  renderSource('A\nC')
  expect(undo(view)).toBe(true)
  expect(redo(view)).toBe(true)
  renderSource('external\nother')
  expect(undo(view)).toBe(false)
  expect(redo(view)).toBe(false)
  expect(view.state.sliceDoc()).toBe('external\nother')
  view.dispatch({ changes: { from: 0, insert: 'x' } })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe('external\nother')
  renderSource('new\r\nversion')
  expect(redo(view)).toBe(false)
  expect(view.state.sliceDoc()).toBe('new\r\nversion')
})

it('does not paste over a later selection or into a replaced document', async () => {
  const view = renderSource('开头\n重要说明')
  vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: async () => '新增' } })
  const surface = getEditorContextSurface('source')!
  const pending = surface.paste()
  view.dispatch({ selection: { anchor: 3, head: 7 } })
  await pending
  expect(view.state.sliceDoc()).toBe('开头\n重要说明')
  const second = surface.paste()
  renderSource('外部更新')
  await second
  expect(view.state.sliceDoc()).toBe('外部更新')
  view.dispatch({ selection: { anchor: 0 } })
  await surface.paste()
  expect(view.state.sliceDoc()).toBe('新增外部更新')
})

it('refreshes live matches after a silent external hydration without moving the selection', () => {
  const editor = new Editor({
    extensions: [StarterKit, MarkdownSearchHighlights],
    content: '<p>命中</p>',
  })
  let find!: ReturnType<typeof useMarkdownFind>
  function Bar() {
    find = useMarkdownFind(editor, 'file')
    return null
  }
  try {
    act(() => root.render(<Bar />))
    act(() => {
      find.openFind()
      find.setFindQuery('命中')
    })
    expect(find.findMatches).toHaveLength(1)
    act(() => {
      editor.commands.setContent('<p>重要记录</p><p>命中和命中</p>', { emitUpdate: false })
      editor.commands.setTextSelection(2)
    })
    expect(find.findMatches).toHaveLength(2)
    expect(editor.state.selection.from).toBe(2)
    act(() => find.moveFindSelection(1))
    const { selection, doc } = editor.state
    expect(doc.textBetween(selection.from, selection.to)).toBe('命中')
  } finally {
    editor.destroy()
  }
})
