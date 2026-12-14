// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import { TableKit } from '@tiptap/extension-table'
import { common, createLowlight } from 'lowlight'
import { MarkdownCodeBlock } from './markdown-preview'
import { MarkdownInput } from './markdown-input'
import { MarkdownClipboard } from './markdown-paste'
import { MarkdownKeyboardShortcuts } from './markdown-editor-shortcuts'
import { MarkdownParagraph } from './markdown-paragraph'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import { MarkdownLiteralBlock } from './markdown-literal-block'
import { MarkdownCellBreak } from './markdown-table-breaks'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'

let editor: Editor
beforeEach(() => {
  editor = new Editor({
    extensions: [
      StarterKit.configure({ codeBlock: false, paragraph: false }),
      MarkdownParagraph,
      Markdown,
      MarkdownCodeBlock.configure({ lowlight: createLowlight(common) }),
      MarkdownInput,
      MarkdownClipboard,
      MarkdownKeyboardShortcuts,
      TaskItem,
      TaskList,
      TableKit,
      MarkdownCellBreak,
      MarkdownLiteralBlock,
    ],
  })
})
afterEach(() => editor.destroy())
function type(text: string) {
  for (const char of text) {
    const { view } = editor
    const { from, to } = view.state.selection
    const input = () => view.state.tr.insertText(char, from, to)
    if (!view.someProp('handleTextInput', (f) => f(view, from, to, char, input)))
      view.dispatch(input())
  }
}
function press(key: string, extra?: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { key, ...extra })
  return editor.view.someProp('handleKeyDown', (f) => f(editor.view, event))
}
function dispatchPaste(text: string, flavors: Record<string, string> = {}) {
  const data: Record<string, string> = { 'text/plain': text, ...flavors }
  const event = new Event('paste', { cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { types: Object.keys(data), files: [], getData: (key: string) => data[key] ?? '' },
  })
  return editor.view.dom.dispatchEvent(event)
}
function paste(text: string, flavors: Record<string, string> = {}) {
  if (dispatchPaste(text, flavors)) {
    editor.view.dom.dispatchEvent(
      new InputEvent('textInput', { data: '', bubbles: true, cancelable: true }),
    )
  }
}
describe('fence input at the editor surface', () => {
  it.each(['```', '···c++', '｀｀｀C#', '```TS-NODE', '~~~js'])(
    'accepts %s with both triggers and restores the marker',
    (marker) => {
      for (const trigger of ['Enter', ' '])
        for (const undo of ['Backspace', 'history']) {
          editor.commands.clearContent()
          type(marker)
          if (trigger === 'Enter') press('Enter')
          else type(' ')
          expect(editor.isActive('codeBlock')).toBe(true)
          expect(editor.getMarkdown().split('\n')[0]).toBe('```' + marker.slice(3))
          if (undo === 'Backspace') press('Backspace')
          else editor.commands.undo()
          expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')
          expect(editor.state.doc.textContent, 'undo path ' + trigger + undo).toBe(marker)
        }
    },
  )
  it.each(['……', '…', '...', '文···', '····', ' ···'])('leaves %s as text', (marker) => {
    type(marker)
    press('Enter')
    expect(editor.isActive('codeBlock')).toBe(false)
    expect(editor.state.doc.textContent).toBe(marker)
  })
  it('ignores composing Enter', () => {
    type('···')
    press('Enter', { isComposing: true })
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
  })
})

describe('Chinese inline and block shortcuts', () => {
  it.each([
    ['这是**重点**', 'bold', '重点'],
    ['，*重点*', 'italic', '重点'],
    ['是~~删~~', 'strike', '删'],
  ])('formats %s without consuming its prefix', (text, mark, body) => {
    type(text)
    const last = editor.state.doc.firstChild?.lastChild
    expect(last?.text).toBe(body)
    expect(last?.marks.map((m) => m.type.name)).toContain(mark)
    expect(editor.state.doc.textContent).toBe(text.split(/[*~]/)[0] + body)
  })
  it.each(['user_id_list', 'a__b__c', '·文字·', '——', '这是_x_'])('keeps %s literal', (text) => {
    type(text)
    expect(editor.state.doc.firstChild?.firstChild?.marks).toEqual([])
    expect(editor.state.doc.textContent).toBe(text)
  })
  it.each([
    ['1。', 'orderedList'],
    ['》', 'blockquote'],
    ['＞', 'blockquote'],
  ])('undoes %s with Backspace', (marker, kind) => {
    type(marker + ' ')
    expect(editor.isActive(kind)).toBe(true)
    press('Backspace')
    expect(editor.state.doc.textContent).toBe(marker + ' ')
  })
  // Chrome inserts a trailing NBSP when the editor loses white-space: break-spaces.
  it.each([
    ['1。', 'orderedList'],
    ['》', 'blockquote'],
  ])('converts %s followed by a browser NBSP', (marker, kind) => {
    type(marker + ' ')
    expect(editor.isActive(kind)).toBe(true)
  })
  it.each(['[ ]', '【】'])('replaces only the current list item for %s', (marker) => {
    editor.commands.setContent('- before\n- middle\n- after', { contentType: 'markdown' })
    let pos = 0
    editor.state.doc.descendants((node, at) => {
      if (node.text === 'middle') pos = at
    })
    editor.commands.setTextSelection({ from: pos, to: pos + 6 })
    type(marker)
    if (marker === '【】') type(' ')
    else press(' ')
    expect(editor.getMarkdown().trimEnd()).toMatch(/^- before\s+- \[ \] *\s+- after$/)
    expect(editor.state.selection.$from.node(-1).type.name).toBe('taskItem')
    expect(inspectMarkdownEditorBeforeSave(editor).safeToSave).toBe(true)
  })
})

describe('clipboard routing', () => {
  const source =
    '# 标题\n\n```c++\nx\n```\n\n| A | B |\n| --- | --- |\n| a<br>b | c |\n\n- [ ] todo\n\n<div>raw</div>'
  const flavorsToParse: Record<string, string>[] = [
    {},
    { 'text/html': '<b>html</b>', 'vscode-editor-data': '{"mode":"markdown"}' },
  ]
  it.each(flavorsToParse)('uses the full parser and one undo', (flavors) => {
    type('before')
    paste(source, flavors)
    expect(editor.getJSON().content?.map((node) => node.type)).toEqual([
      'paragraph',
      'heading',
      'codeBlock',
      'table',
      'taskList',
      'markdownLiteralBlock',
      'paragraph',
    ])
    const result = inspectMarkdownEditorBeforeSave(editor)
    expect(result.safeToSave).toBe(true)
    expect(result.markdown).toContain('a<br>b')
    expect(result.markdown).toContain('- [ ] todo')
    editor.commands.undo()
    expect(editor.getMarkdown()).toBe('before')
  })
  it.each([{ metaKey: true }, { ctrlKey: true }, { metaKey: true, altKey: true }])(
    'reads plain text on keydown without a paste event (%j)',
    async (keys) => {
      const readText = vi.fn(async () => '# hi\n**bold**')
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
      const event = new KeyboardEvent('keydown', {
        key: 'v',
        shiftKey: true,
        ...keys,
        cancelable: true,
      })
      editor.view.dom.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(editor.state.doc.lastChild?.textContent).toBe('**bold**'))
      expect(readText).toHaveBeenCalledOnce()
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(editor.state.doc.lastChild?.textContent).toBe('**bold**')
      const result = inspectMarkdownEditorBeforeSave(editor)
      expect(result.safeToSave).toBe(true)
      expect(parseMarkdownEditorDocument(editor, result.markdown)).toMatchObject({
        content: [
          { type: 'paragraph', content: [{ text: '# hi' }] },
          { type: 'paragraph', content: [{ text: '**bold**' }] },
        ],
      })
    },
  )
  it('inserts once if the host also delivers native paste while a clipboard read is pending', async () => {
    let finish!: (value: string) => void
    const pending = new Promise<string>((resolve) => {
      finish = resolve
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: () => pending },
    })
    editor.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true, cancelable: true }),
    )
    paste('# heading', { 'text/html': '<h1>heading</h1>' })
    finish('# heading')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(editor.state.doc.textContent).toBe('# heading')
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
  })
  it.each([true, false])(
    'handles a Cocoa menu paste without keydown (match style %s)',
    (literal) => {
      const text = '# 标题\n- 项目'
      expect(dispatchPaste(text)).toBe(true)
      expect(editor.state.doc.textContent).toBe('')
      const event = new InputEvent('textInput', {
        data: literal ? text : '',
        cancelable: true,
        bubbles: true,
      })
      editor.view.dom.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(editor.state.doc.firstChild?.type.name).toBe(literal ? 'paragraph' : 'heading')
      expect(editor.state.doc.firstChild?.textContent).toBe(literal ? '# 标题' : '标题')
      editor.commands.undo()
      expect(editor.state.doc.textContent).toBe('')
    },
  )
  it.each(['code', 'codeBlock'])('pastes literally in %s', (kind) => {
    if (kind === 'code') editor.commands.toggleCode()
    else editor.commands.setCodeBlock()
    paste('# heading\n- item')
    expect(editor.getJSON().content?.some((n) => n.type === 'heading')).toBe(false)
    expect(editor.state.doc.textContent).toContain('# heading')
  })
  it('preserves the HTML flavor when copying rich text', () => {
    paste('# heading', { 'text/html': '<p><strong>rich</strong></p>' })
    expect(editor.state.doc.textContent).toBe('rich')
  })
})
