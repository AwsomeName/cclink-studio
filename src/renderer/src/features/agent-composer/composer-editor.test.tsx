// @vitest-environment jsdom
import React, { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { parseMessageParts } from '@shared/message-parts'
import { ComposerEditor } from './composer-editor'
import type { ComposerEditorHandle } from './composer-handle'

it('edits atoms, restores the selection, groups IME, and shares native history only within one session', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // jsdom has no layout metrics. ProseMirror scrolls the DOM selection after composition.
  Object.assign(Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  })
  const dom = document.body.appendChild(document.createElement('div'))
  const root = createRoot(dom)
  const ref = createRef<ComposerEditorHandle>()
  const change = vi.fn()
  const keyDown = vi.fn()
  const render = async (draft: string, session = 'editor-a') =>
    act(async () => {
      root.render(
        <ComposerEditor
          session={session}
          ref={ref}
          placeholder="测试"
          draft={draft}
          onChange={change}
          onKeyDown={keyDown}
        />,
      )
    })
  try {
    await render('AB')
    const edit = ref.current!
    const node = edit.element
    const fire = async (event: Event) =>
      act(async () => {
        node.dispatchEvent(event)
      })
    const undo = () =>
      fire(
        new InputEvent('beforeinput', {
          inputType: 'historyUndo',
          bubbles: true,
          cancelable: true,
        }),
      )
    await act(async () => {
      edit.setSelectionRange(1, 1)
      edit.insertReference({
        kind: 'file-range',
        label: '段落',
        ref: { type: 'file-range', selectedText: '原文', sourceSnapshot: '原文', path: '/p' },
      })
    })
    const original = edit.draft
    const end = edit.selectionStart
    expect(edit.value).toBe('A[引用1: 段落]B')
    const key = (key: string, opts: KeyboardEventInit = {}) =>
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts })
    const buttons = dom.querySelectorAll<HTMLButtonElement>('.reference-pill button')
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      await act(async () => {
        button.focus()
        const enter = key('Enter')
        button.dispatchEvent(enter)
        expect(enter.defaultPrevented).toBe(false)
        button.dispatchEvent(key('z', { metaKey: true }))
        button.dispatchEvent(key('Backspace'))
      })
      expect(keyDown).not.toHaveBeenCalled()
      expect(edit.draft).toBe(original)
    }
    await act(async () => edit.focus())
    const caret = () => [edit.selectionStart, edit.selectionEnd]
    await fire(key('ArrowLeft'))
    expect(caret()).toEqual([1, 1])
    await fire(key('ArrowRight'))
    expect(caret()).toEqual([end, end])
    await fire(key('ArrowLeft', { shiftKey: true }))
    expect(caret()).toEqual([1, end])
    await fire(key('ArrowRight', { shiftKey: true }))
    expect(caret()).toEqual([end, end])
    for (const event of [key('Home'), key('ArrowLeft', { metaKey: true })]) {
      node.blur()
      edit.setSelectionRange(end, end)
      edit.focus()
      await fire(event)
      expect(caret()).toEqual([0, 0])
    }
    edit.setSelectionRange(end, end)
    await fire(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    expect(edit.draft).toBe('AB')
    await undo()
    expect(edit.draft).toBe(original)
    expect(edit.selectionStart).toBe(end)
    await act(async () => {
      dom.querySelector<HTMLButtonElement>('[aria-label^=移除引用]')!.click()
    })
    expect(edit.draft).toBe('AB')
    await undo()
    edit.setSelectionRange(1, end)
    let text = ''
    const transfer = {
      getData: () => text,
      setData: (_: string, value: string) => {
        text = value
      },
    }
    const clip = (type: string) =>
      fire(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          clipboardData: transfer,
        }),
      )
    await clip('cut')
    expect(edit.draft).toBe('AB')
    expect(text).toBe('[引用1: 段落]')
    await clip('paste')
    expect(edit.draft).toBe(original)
    edit.select()
    await fire(new KeyboardEvent('keydown', { key: 'Delete', cancelable: true }))
    expect(edit.draft).toBe('')
    await undo()
    expect(edit.selectionStart).toBe(0)
    expect(edit.selectionEnd).toBe(edit.value.length)
    edit.setSelectionRange(1, 1)
    await render(original + '')
    await render('++' + original)
    expect(edit.selectionStart).toBe(3)
    await render('other', 'editor-b')
    await undo()
    expect(ref.current!.draft).toBe('other')
    await render('++' + original)
    await undo()
    expect(ref.current!.draft).toBe(original)
    change.mockClear()
    const next = ref.current!
    await fire(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(next.isComposing).toBe(true)
    await fire(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    expect(next.draft).toBe(original)
    const start = node.querySelector('div')!.firstChild!
    await act(async () => {
      start.textContent = 'A拼'
      await Promise.resolve()
      start.textContent = 'A拼音'
    })
    expect(change).not.toHaveBeenCalled()
    await fire(new CompositionEvent('compositionend', { bubbles: true }))
    expect(change).toHaveBeenCalledTimes(1)
    expect(parseMessageParts(next.draft).body).toBe('A拼音[引用1: 段落]B')
    await undo()
    expect(next.draft).toBe(original)
    await render('A', 'concurrent')
    const concurrent = ref.current!
    change.mockClear()
    await fire(new CompositionEvent('compositionstart', { bubbles: true }))
    await act(async () => {
      node.querySelector('div')!.firstChild!.textContent = 'A中文'
    })
    await render('A-other', 'concurrent')
    expect(change).not.toHaveBeenCalled()
    await fire(new CompositionEvent('compositionend', { bubbles: true }))
    expect(change.mock.calls).toEqual([['A中文-other']])
    expect(concurrent.draft).toBe('A中文-other')
    await undo()
    expect(concurrent.draft).toBe('A-other')
    await undo()
    expect(concurrent.draft).toBe('A')
  } finally {
    await act(async () => root.unmount())
    dom.remove()
    Reflect.deleteProperty(Range.prototype, 'getClientRects')
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    vi.unstubAllGlobals()
  }
})
