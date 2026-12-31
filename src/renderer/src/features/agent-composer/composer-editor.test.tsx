// @vitest-environment jsdom
import React, { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { insertReferenceAt, parseMessageParts, withMessageParts } from '@shared/message-parts'
import { ComposerEditor, mergeComposition } from './composer-editor'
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
      edit.focus()
      edit.setSelectionRange(2, 2)
      document.getSelection()!.collapse(node.firstChild!.firstChild!, 1)
      node.blur()
      document.getSelection()!.removeAllRanges()
      expect(edit.selectionStart).toBe(1)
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
    await render('', 'placeholder')
    const composed = ref.current!.element
    const preedit = async (text: string) =>
      act(async () => {
        composed.querySelector('div')!.textContent = text
      })
    expect(composed.dataset.empty).toBe('true')
    change.mockClear()
    await fire(new CompositionEvent('compositionstart', { bubbles: true }))
    await preedit('zen me')
    expect(change).not.toHaveBeenCalled()
    expect(composed.dataset.empty).toBe('false')
    await preedit('')
    expect(composed.dataset.empty).toBe('true')
    await fire(new CompositionEvent('compositionend', { bubbles: true }))
    expect(change).not.toHaveBeenCalled()
    expect(composed.dataset.empty).toBe('true')
  } finally {
    await act(async () => root.unmount())
    dom.remove()
    Reflect.deleteProperty(Range.prototype, 'getClientRects')
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    vi.unstubAllGlobals()
  }
})

function pill(value: string, label = '段落', text = '原文') {
  const end = parseMessageParts(value).body.length
  const result = insertReferenceAt(
    value,
    {
      label,
      kind: 'file-range',
      ref: { type: 'file-range', path: '/p', selectedText: text, sourceSnapshot: text },
    },
    { start: end, end },
  )
  if (result.status !== 'inserted') throw Error(result.reason)
  return result.value
}

const externalPill = pill('看')
const anchor = '[引用1: 段落]'
const conflicts = [
  ['overlapping deletion', '甲乙丙乙丁', '甲中丙乙丁', '乙丁', '中乙丁', 1, 2],
  ['new reference', '看[原文]', '看[原文中]', externalPill, '看' + anchor + '中', 4, 4],
] as const

it.each(conflicts)(
  'publishes once and undoes both steps after %s',
  async (name, base, composed, external, expected, from, to) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const dom = document.body.appendChild(document.createElement('div'))
    const root = createRoot(dom)
    const ref = createRef<ComposerEditorHandle>()
    const change = vi.fn()
    const render = async (draft: string) =>
      act(async () => {
        root.render(
          <ComposerEditor
            ref={ref}
            draft={draft}
            session={name}
            placeholder=""
            onChange={change}
          />,
        )
      })
    try {
      await render(base)
      const editor = ref.current!
      const node = editor.element
      const fire = async (event: Event) =>
        act(async () => {
          node.dispatchEvent(event)
        })
      editor.setSelectionRange(from, to)
      await fire(new CompositionEvent('compositionstart', { bubbles: true }))
      await act(async () => {
        node.querySelector('div')!.firstChild!.textContent = composed
      })
      await render(external)
      expect(change).not.toHaveBeenCalled()
      await fire(new CompositionEvent('compositionend', { bubbles: true }))
      expect(change.mock.calls).toEqual([[editor.draft]])
      expect(parseMessageParts(editor.draft)).toEqual({
        ...parseMessageParts(external),
        body: expected,
      })
      const undo = () =>
        fire(
          new KeyboardEvent('keydown', {
            key: 'z',
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      await undo()
      expect(editor.draft).toBe(external)
      await undo()
      expect(editor.draft).toBe(base)
      expect([editor.selectionStart, editor.selectionEnd]).toEqual([from, to])
    } finally {
      await act(async () => root.unmount())
      dom.remove()
      vi.unstubAllGlobals()
    }
  },
)

const one = '看' + anchor
const two = pill(externalPill, '后段')
const second = '[引用2: 后段]'
const updated = parseMessageParts(externalPill)
const updatedPill = withMessageParts({
  ...updated,
  refs: updated.refs.map((item) => ({
    ...item,
    ref: { ...item.ref, selectedText: '新值', sourceSnapshot: '新值' },
  })),
})
const files = [{ id: 1, text: '长粘贴原文  '.repeat(500) }]
const pasted = withMessageParts({ body: '', refs: [], files })

it.each([
  ['concurrent append', 'A', 'A中文', 'A-other', 'A中文-other'],
  ['competing replacement', '甲乙丙', '甲中丙', '甲外丙', '甲中外丙'],
  ['shortened body', '甲乙丙', '甲乙丙中', '甲', '甲中'],
  ['cleared body', '甲乙丙', '甲乙丙中', '', '中'],
  ...conflicts.map(([name, base, composed, external, expected]) => [
    name,
    base,
    composed,
    external,
    expected,
  ]),
  ['updated snapshot', one, '看中' + anchor, updatedPill, '看中' + anchor],
  ['removed reference', one, '看中' + anchor, '看', '看中'],
  ['left of pill', one, '看中' + anchor, '请' + externalPill, '请看中' + anchor],
  ['right of pill', one, one + '中', '请' + externalPill, '请' + one + '中'],
  ['between two pills', one + second, one + '中' + second, '请' + two, '请' + one + '中' + second],
  ['ambiguous repeated deletion', '甲乙乙丙', '甲中乙丙', '甲乙丙', '甲中乙丙'],
  ['partially deleted selection', '甲乙丙丁', '甲中丁', '甲乙丁', '甲中乙丁'],
  ['intact selection after prefix edit', '甲乙丙', '甲中丙', '外甲乙丙', '外甲中丙'],
  ['intact selection before suffix edit', '甲乙丙', '甲中丙', '甲乙丙外', '甲中丙外'],
  ['replacement ends inside new pill', '看[原文]', '中原文]', externalPill, '中' + one],
  ['replacement starts inside new pill', '看[原文]', '看[原文中', externalPill, one + '中'],
  ['paste only', '甲乙丙', '甲乙丙中', pasted, '中'],
  ['paste and pill', '看[原文]', '看[原文中]', withMessageParts({ ...updated, files }), one + '中'],
])(
  'mergeComposition preserves the external draft for %s',
  (_name, base, composed, external, expected) => {
    const { before, after } = mergeComposition(base, composed, external)
    const incoming = parseMessageParts(external)
    expect(parseMessageParts(after.value)).toEqual({ ...incoming, body: expected })
    expect(before.value).toBe(external)
    expect(after.start).toBe(after.end)
    expect(after.start).toBe(expected.indexOf('中') + (expected.includes('中文') ? 2 : 1))
    if (incoming.refs.length) {
      expect(before.start).not.toBeGreaterThan(incoming.body.length)
      for (const boundary of [before.start, before.end]) {
        const left = incoming.body.slice(0, boundary)
        expect(left.lastIndexOf('[')).toBeLessThanOrEqual(left.lastIndexOf(']'))
      }
    }
  },
)

it('uses the original caret for an insertion among repeated characters', () => {
  const { after } = mergeComposition('乙乙', '乙乙乙', '乙外乙', 1)
  expect(after).toEqual({ value: '乙乙外乙', start: 2, end: 2 })
})
