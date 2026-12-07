import { describe, expect, it, vi } from 'vitest'
import { insertIntoTextarea } from './use-composer-voice-input'

function fakeTextarea(value: string, start: number, end = start, focused = false) {
  const doc = {
    activeElement: null as unknown,
    execCommand: vi.fn((_command: string, _ui: boolean, text: string) => {
      textarea.value =
        textarea.value.slice(0, textarea.selectionStart) +
        text +
        textarea.value.slice(textarea.selectionEnd)
      textarea.selectionStart = textarea.selectionEnd = textarea.selectionStart + text.length
      return true
    }),
  }
  const textarea = {
    value,
    selectionStart: start,
    selectionEnd: end,
    isConnected: true,
    ownerDocument: doc,
    setSelectionRange(a: number, b: number) {
      textarea.selectionStart = a
      textarea.selectionEnd = b
    },
  }
  if (focused) doc.activeElement = textarea
  return textarea
}

describe('insertIntoTextarea', () => {
  it('inserts at the caret without stealing focus when the box is not focused', () => {
    const textarea = fakeTextarea('先看日志然后改', 4)
    const onChange = vi.fn()
    const result = insertIntoTextarea(textarea as never, '，找出原因', { onChange })
    expect(result).toEqual({ inserted: true, truncated: false })
    expect(onChange).toHaveBeenCalledWith('先看日志，找出原因然后改')
    expect(textarea.selectionStart).toBe(9)
    expect(textarea.ownerDocument.execCommand).not.toHaveBeenCalled()
  })

  it('uses native editing when focused so one undo removes the sentence', () => {
    const textarea = fakeTextarea('run pnpm', 8, 8, true)
    const onChange = vi.fn()
    insertIntoTextarea(textarea as never, 'typecheck', { onChange })
    expect(textarea.ownerDocument.execCommand).toHaveBeenCalledWith(
      'insertText',
      false,
      ' typecheck',
    )
    expect(textarea.value).toBe('run pnpm typecheck')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('replaces the selected words', () => {
    const textarea = fakeTextarea('把 Zustand 换成 Redux', 2, 9)
    const onChange = vi.fn()
    insertIntoTextarea(textarea as never, 'Jotai', { onChange })
    expect(onChange).toHaveBeenCalledWith('把 Jotai 换成 Redux')
  })

  it('consecutive sentences in one batch read the DOM value, not stale React state', () => {
    const textarea = fakeTextarea('', 0)
    const onChange = vi.fn()
    insertIntoTextarea(textarea as never, '第一句。', { onChange })
    insertIntoTextarea(textarea as never, '第二句。', { onChange })
    expect(onChange).toHaveBeenLastCalledWith('第一句。第二句。')
  })

  it('truncates at maxLength instead of silently overflowing', () => {
    const textarea = fakeTextarea('12345678', 8)
    const onChange = vi.fn()
    expect(insertIntoTextarea(textarea as never, '九十一二', { onChange, maxLength: 10 })).toEqual({
      inserted: true,
      truncated: true,
    })
    expect(onChange).toHaveBeenCalledWith('12345678九十')
  })

  it('reports a closed box so the controller can keep the text for copying', () => {
    const textarea = fakeTextarea('', 0)
    textarea.isConnected = false
    expect(insertIntoTextarea(textarea as never, '话', { onChange: vi.fn() })).toEqual({
      inserted: false,
      truncated: false,
    })
    expect(insertIntoTextarea(null, '话', { onChange: vi.fn() }).inserted).toBe(false)
  })
})
