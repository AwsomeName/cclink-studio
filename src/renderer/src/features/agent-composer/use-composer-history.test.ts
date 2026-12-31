// @vitest-environment jsdom
import { composerHandles, type ComposerEditorHandle } from './composer-handle'
import { act, createElement, type KeyboardEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { AgentMessage } from '../../types'
import {
  canStartComposerHistory,
  collectComposerHistory,
  navigateComposerHistory,
  useComposerHistory,
  type ComposerHistoryNavigation,
} from './use-composer-history'

describe('composer history', () => {
  it('collects only non-empty user messages in send order', () => {
    const messages: AgentMessage[] = [
      message('assistant', '回复'),
      message('user', '第一条'),
      message('system', '连接错误'),
      message('user', '第二条\n多行'),
      message('user', '   '),
    ]

    expect(collectComposerHistory(messages)).toEqual(['第一条', '第二条\n多行'])
  })

  it('moves backward and forward, then restores the draft', () => {
    const entries = ['第一条', '第二条', '第三条']
    let navigation: ComposerHistoryNavigation = { index: null, draft: '' }

    let result = navigateComposerHistory(entries, navigation, '正在写的草稿', 'older')!
    expect(result.value).toBe('第三条')
    navigation = result.navigation

    result = navigateComposerHistory(entries, navigation, result.value, 'older')!
    expect(result.value).toBe('第二条')
    navigation = result.navigation

    result = navigateComposerHistory(entries, navigation, result.value, 'newer')!
    expect(result.value).toBe('第三条')
    navigation = result.navigation

    result = navigateComposerHistory(entries, navigation, result.value, 'newer')!
    expect(result.value).toBe('正在写的草稿')
    expect(result.navigation).toEqual({ index: null, draft: '' })
  })

  it('leaves browsing when undo restores the preceding history entry', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const root = createRoot(document.createElement('div'))
    const messages = [message('user', '第一条'), message('user', '第二条')]
    const onValueChange = vi.fn()
    let navigate: ReturnType<typeof useComposerHistory>
    function Composer({ value }: { value: string }) {
      navigate = useComposerHistory({ conversationId: 'a', messages, value, onValueChange })
      return null
    }
    const show = (value: string) => act(() => root.render(createElement(Composer, { value })))
    const element = document.createElement('div')
    element.className = 'agent-input'
    composerHandles.set(element, {
      selectionStart: 0,
      selectionEnd: 0,
      recall: vi.fn(),
    } as unknown as ComposerEditorHandle)
    const press = (key: string) =>
      navigate({
        key,
        preventDefault: vi.fn(),
        currentTarget: element,
      } as unknown as KeyboardEvent<HTMLDivElement>)
    try {
      show('草稿')
      press('ArrowUp')
      show('第二条')
      press('ArrowUp')
      show('第一条')
      show('第二条') // Undo, without ArrowDown.
      expect(press('ArrowDown')).toBe(false)
      expect(onValueChange.mock.calls).toEqual([['第二条'], ['第一条']])
    } finally {
      act(() => root.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('stays at the oldest entry when pressing up again', () => {
    const result = navigateComposerHistory(
      ['第一条', '第二条'],
      { index: 0, draft: '草稿' },
      '第一条',
      'older',
    )

    expect(result).toEqual({
      navigation: { index: 0, draft: '草稿' },
      value: '第一条',
    })
  })

  it('starts only for an empty composer or a collapsed caret at the beginning', () => {
    expect(canStartComposerHistory('', 0, 0)).toBe(true)
    expect(canStartComposerHistory('草稿', 0, 0)).toBe(true)
    expect(canStartComposerHistory('草稿', 2, 2)).toBe(false)
    expect(canStartComposerHistory('草稿', 0, 2)).toBe(false)
  })
})

function message(role: AgentMessage['role'], rawText: string): AgentMessage {
  return {
    id: `${role}-${rawText}`,
    role,
    content: [{ type: 'text', text: rawText }],
    rawText,
    timestamp: 1,
  }
}
