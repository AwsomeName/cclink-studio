import { describe, expect, it, vi } from 'vitest'
import { parseAgentStreamEvent } from '../../../shared/ipc/agent'
import { parseSettingsUpdate } from '../../../shared/ipc/settings-schema'
import { DEFAULT_SETTINGS } from '../../../shared/settings-constants'
import { CodexSuggestionLine, waitForSuggestion } from './prompt-suggestion'

describe('next prompt boundaries', () => {
  it('defaults on, accepts only a boolean and validates the complete source identity', () => {
    expect(DEFAULT_SETTINGS.promptSuggestions).toBe(true)
    expect(parseSettingsUpdate({ promptSuggestions: false })).toEqual({ promptSuggestions: false })
    expect(() => parseSettingsUpdate({ promptSuggestions: 1 })).toThrow()
    const event = {
      type: 'prompt_suggestion',
      suggestion: '再试一次',
      conversationId: 'c',
      workspaceKey: '/dev',
      runId: 'r',
    }
    expect(parseAgentStreamEvent(event)).toEqual(event)
    for (const field of ['conversationId', 'workspaceKey', 'runId', 'suggestion']) {
      expect(parseAgentStreamEvent({ ...event, [field]: '' })).toBeNull()
    }
    expect(parseAgentStreamEvent({ ...event, suggestion: 'x'.repeat(241) })).toBeNull()
  })

  it('separates only the trailing Codex hint at every possible chunk boundary', () => {
    const body = '检查完成。\n\n- [x] 移动端\n- [x] 网页端'
    const value = body + '\n[[CCLINK_NEXT:再试试横屏]]\n'
    for (let cut = 0; cut <= value.length; cut++) {
      const line = new CodexSuggestionLine()
      const output = line.push(value.slice(0, cut)) + line.push(value.slice(cut)) + line.finish()
      expect(output).toBe(body)
      expect(line.suggestion).toBe('再试试横屏')
    }
    for (const original of [
      '第一行\n[链接](url)\n',
      '保留文字\n[[CCLINK_NEXT:不完整',
      '示例\n[[CCLINK_NEXT:保留]]\n后文',
      '正文和 [[CCLINK_NEXT:示例]]',
    ]) {
      const line = new CodexSuggestionLine()
      expect(
        Array.from(original)
          .map((char) => line.push(char))
          .join('') + line.finish(),
      ).toBe(original)
      expect(line.suggestion).toBeUndefined()
    }
  })

  it('drops late results on disable or timeout and releases exactly once', () => {
    vi.useFakeTimers()
    try {
      for (const disable of [true, false]) {
        const controller = new AbortController()
        const close = vi.fn(),
          publish = vi.fn()
        const finish = waitForSuggestion({ signal: controller.signal, publish }, close)
        if (disable) controller.abort()
        else vi.advanceTimersByTime(8000)
        expect(close).toHaveBeenCalledOnce()
        finish('received', '迟到的结果')
        expect(publish).not.toHaveBeenCalled()
        expect(close).toHaveBeenCalledOnce()
      }
    } finally {
      vi.useRealTimers()
    }
  })
  it('discards empty, command, multiline, hidden and sensitive suggestions', () => {
    for (const text of [
      null,
      ' ',
      '/compact',
      '两行\n文本',
      'abc\u202e',
      '确认发布',
      'delete it',
      'x'.repeat(241),
    ]) {
      const publish = vi.fn()
      waitForSuggestion({ signal: new AbortController().signal, publish }, vi.fn())(
        'received',
        text,
      )
      expect(publish).not.toHaveBeenCalled()
    }
  })
})
